// Authoritative game state. Runs only on the host's phone; other phones
// send actions and receive a personal view. No DOM, testable under Node.
(function (root) {
  'use strict';
  const R = typeof module !== 'undefined' && module.exports ? require('./logic.js') : root.Rules;

  const MAX_PLAYERS = 4;
  const HAND_SIZE = 8;
  const MAX_PLAY = 5;
  const MAX_JOKERS = 5;

  class Game {
    constructor(opts) {
      opts = opts || {};
      this.rnd = opts.rnd || Math.random;
      this.phase = 'lobby';
      // target: rounds to win the game. hands: hands per round; the best
      // total over those hands takes the round.
      this.settings = { target: 3, hands: 3, discards: 3 };
      this.round = 0;
      this.handNo = 0; // hand number inside the round
      this.handSeq = 0; // counts every hand played, never resets
      this.players = [];
      this.hostId = null;
      this.reveal = null;
      this.winners = [];
      this.sudden = null; // player ids in sudden death, or null
      this.nextId = 1;
    }

    static restore(data, opts) {
      const g = new Game(opts);
      Object.assign(g, data);
      g.settings = Object.assign({ target: 3, hands: 3, discards: 3 }, data.settings);
      delete g.settings.wins;
      g.handNo = g.handNo || 0;
      g.handSeq = g.handSeq || 0;
      g.players.forEach((p) => { p.roundScore = p.roundScore || 0; p.handScore = p.handScore || 0; });
      g.players.forEach((p) => { p.connected = false; });
      if (g.phase === 'lobby') g.players = g.players.filter((p) => p.id === g.hostId);
      return g;
    }

    toJSON() {
      const { rnd, ...rest } = this;
      return rest;
    }


    player(id) { return this.players.find((p) => p.id === id); }

    // Returns { id } or { error }
    join(name, opts) {
      name = String(name || '').trim().slice(0, 14) || 'Player';
      const existing = this.players.find((p) => p.name.toLowerCase() === name.toLowerCase());
      if (existing) {
        const sameDevice = opts && opts.token && existing.token === opts.token;
        if (existing.connected && !sameDevice) return { error: `Someone called "${name}" is already here` };
        existing.connected = true;
        return { id: existing.id, rejoined: true };
      }
      if (this.phase !== 'lobby') return { error: 'Game already started. Rejoin with the same name you used.' };
      if (this.players.length >= MAX_PLAYERS) return { error: 'Room is full (4 players max)' };
      const p = {
        id: 'p' + this.nextId++, name, connected: true, points: 0, token: (opts && opts.token) || null,
        jokers: [], levels: {}, handCounts: {},
        hand: [], deck: [], handsLeft: 0, discardsLeft: 0, handScore: 0, roundScore: 0, plays: [],
        ready: false, offers: null, picked: false,
      };
      this.players.push(p);
      if (!this.hostId) this.hostId = p.id;
      return { id: p.id };
    }

    setConnected(id, on) {
      const p = this.player(id);
      if (!p) return;
      p.connected = on;
      if (!on && this.phase === 'lobby' && id !== this.hostId) {
        this.players = this.players.filter((x) => x.id !== id);
      }
      if (!on) this.maybeAdvance();
    }

    // Main entry point for every action. Returns error string or null.
    act(id, msg) {
      const p = this.player(id);
      if (!p) return 'Unknown player';
      const isHost = id === this.hostId;
      switch (msg.t) {
        case 'settings':
          if (!isHost || this.phase !== 'lobby') return 'Only the host can change settings';
          for (const k of ['target', 'hands', 'discards']) {
            const v = Number(msg.settings && msg.settings[k]);
            if (Number.isInteger(v) && v >= 1 && v <= (k === 'hands' ? 5 : 20)) this.settings[k] = v;
          }
          return null;
        case 'start':
          if (!isHost || this.phase !== 'lobby') return 'Only the host can start';
          this.startGame();
          return null;
        case 'play': return this.play(p, msg.ids);
        case 'discard': return this.discard(p, msg.ids);
        case 'continue':
          if (this.phase !== 'reveal') return null;
          p.ready = true;
          this.maybeAdvance();
          return null;
        case 'pick': return this.pick(p, msg.index, msg.replace);
        case 'skipOffline':
          // Carry on without players whose phones dropped out, keeping them in
          // the game: an unplayed hand scores 0, a pick is skipped.
          if (!isHost) return 'Only the host can do that';
          for (const q of this.players) {
            if (q.connected) continue;
            if (this.phase === 'play') q.handsLeft = 0;
            if (this.phase === 'draft') q.picked = true;
            if (this.phase === 'reveal') q.ready = true;
          }
          this.maybeAdvance();
          return null;
        case 'dropOffline':
          if (!isHost) return 'Only the host can remove players';
          // Keep the host, and a player who has already won the game.
          this.players = this.players.filter((x) => x.connected || x.id === this.hostId || this.winners.includes(x.id));
          if (this.sudden) this.sudden = this.sudden.filter((sid) => this.player(sid));
          this.maybeAdvance();
          return null;
        case 'again':
          if (!isHost || this.phase !== 'over') return 'Only the host can restart';
          this.phase = 'lobby';
          this.round = 0;
          this.handNo = 0;
          this.reveal = null;
          this.winners = [];
          this.sudden = null;
          for (const q of this.players) Object.assign(q, { points: 0, roundScore: 0, handScore: 0, jokers: [], levels: {}, handCounts: {}, hand: [], plays: [], offers: null });
          return null;
        default: return 'Unknown action';
      }
    }

    startGame() {
      this.round = 0;
      this.winners = [];
      this.sudden = null;
      for (const p of this.players) Object.assign(p, { points: 0, roundScore: 0, jokers: [], levels: {}, handCounts: {} });
      this.startRound();
    }

    // A round is a run of hands. Fresh deck and discards at the start;
    // cards left in your hand carry over from one hand to the next.
    startRound() {
      this.round++;
      this.handNo = 0;
      for (const p of this.players) {
        p.deck = R.shuffle(R.newDeck(), this.rnd); // everyone has their own deck
        p.hand = [];
        p.out = !!this.sudden && !this.sudden.includes(p.id); // watching sudden death
        if (!p.out) this.draw(p);
        p.discardsLeft = this.settings.discards;
        p.roundScore = 0;
        p.offers = null;
        p.picked = false;
      }
      this.startHand();
    }

    // Everyone plays one poker hand. Scores add up over the round.
    startHand() {
      this.handNo++;
      this.handSeq++;
      this.phase = 'play';
      this.reveal = null;
      for (const p of this.players) {
        p.handsLeft = p.out ? 0 : 1;
        p.handScore = 0;
        p.plays = [];
        p.ready = false;
      }
    }

    // Hands in this round. Sudden death is a single hand.
    handsInRound() { return this.sudden ? 1 : this.settings.hands; }

    draw(p) {
      while (p.hand.length < HAND_SIZE) {
        if (!p.deck.length) {
          // Deck used up in a long round: shuffle in a new one, minus the cards in hand.
          const held = new Set(p.hand.map((c) => c.id));
          p.deck = R.shuffle(R.newDeck().filter((c) => !held.has(c.id)), this.rnd);
          if (!p.deck.length) break;
        }
        p.hand.push(p.deck.pop());
      }
    }

    takeCards(p, ids) {
      if (!Array.isArray(ids) || !ids.length || ids.length > MAX_PLAY) return null;
      if (new Set(ids).size !== ids.length) return null;
      const cards = ids.map((id) => p.hand.find((c) => c.id === id));
      if (cards.some((c) => !c)) return null;
      return cards;
    }

    play(p, ids) {
      if (this.phase !== 'play') return 'Not playing right now';
      if (p.handsLeft <= 0) return 'You have played this hand';
      const cards = this.takeCards(p, ids);
      if (!cards) return 'Pick 1 to 5 cards';
      const result = R.scoreHand(cards, { levels: p.levels, jokers: p.jokers, discardsLeft: p.discardsLeft });
      p.hand = p.hand.filter((c) => !ids.includes(c.id));
      p.handsLeft--;
      p.handScore = result.total;
      p.roundScore += result.total;
      p.handCounts[result.hand] = (p.handCounts[result.hand] || 0) + 1;
      p.plays.push({ cards, result });
      this.draw(p);
      this.maybeAdvance();
      return null;
    }

    discard(p, ids) {
      if (this.phase !== 'play') return 'Not playing right now';
      if (p.discardsLeft <= 0) return 'No discards left';
      if (p.handsLeft <= 0) return 'You have played this hand';
      const cards = this.takeCards(p, ids);
      if (!cards) return 'Pick 1 to 5 cards';
      p.hand = p.hand.filter((c) => !ids.includes(c.id));
      p.discardsLeft--;
      this.draw(p);
      return null;
    }

    pick(p, index, replace) {
      if (this.phase !== 'draft' || p.picked || !p.offers) return 'Nothing to pick';
      if (index === -1) { p.picked = true; this.maybeAdvance(); return null; }
      const o = p.offers[index];
      if (!o) return 'Bad pick';
      if (o.owned) return 'You already have that joker';
      if (o.kind === 'joker') {
        if (p.jokers.length >= MAX_JOKERS) {
          if (!(replace >= 0 && replace < p.jokers.length)) return 'Joker slots full. Tap one to replace';
          p.jokers.splice(replace, 1);
        }
        p.jokers.push(o.id);
      } else {
        p.levels[o.id] = (p.levels[o.id] || 1) + 1;
      }
      p.picked = true;
      this.maybeAdvance();
      return null;
    }

    // Moves the game on once every connected player has finished the phase.
    maybeAdvance() {
      const active = this.players.filter((p) => p.connected);
      if (!active.length) return;
      // Sudden death with only one player left (others removed): they win.
      if (this.sudden && this.sudden.length === 1 && this.phase !== 'over' && !this.winners.length) {
        this.winners = [this.sudden[0]];
        if (this.phase === 'play' || this.phase === 'draft') this.phase = 'over';
        return;
      }
      if (this.phase === 'play' && this.players.every((p) => p.handsLeft <= 0)) this.endHand();
      else if (this.phase === 'reveal' && active.every((p) => p.ready)) this.afterReveal();
      else if (this.phase === 'draft' && this.players.every((p) => p.picked)) this.startRound();
    }

    endHand() {
      const wasSudden = !!this.sudden;
      const playing = this.players.filter((p) => !p.out);
      // Best single hand this time, just for show.
      const bestHand = Math.max(...playing.map((p) => p.handScore));
      const winners = playing.filter((p) => p.handScore === bestHand).map((p) => p.id);
      const need = this.handsInRound();
      // After the last hand, the best total takes the round. A tie gives everyone tied the point.
      const roundOver = this.handNo >= need;
      const bestTotal = Math.max(...playing.map((p) => p.roundScore));
      const roundWinners = roundOver ? playing.filter((p) => p.roundScore === bestTotal).map((p) => p.id) : [];
      if (roundOver && wasSudden) {
        // Sudden death: one winner ends the game, a tie goes again.
        if (roundWinners.length === 1) { this.player(roundWinners[0]).points++; this.winners = roundWinners; this.sudden = null; }
        else this.sudden = roundWinners;
      } else if (roundOver) {
        for (const id of roundWinners) this.player(id).points++;
        const top = Math.max(...this.players.map((p) => p.points));
        const leaders = this.players.filter((p) => p.points === top).map((p) => p.id);
        if (top >= this.settings.target) {
          if (leaders.length === 1) this.winners = leaders;
          else this.sudden = leaders;
        }
      }
      this.reveal = {
        seq: this.handSeq,
        round: this.round,
        hand: this.handNo,
        need,
        winners,
        roundOver,
        roundWinners,
        sudden: wasSudden,
        suddenNext: this.sudden ? this.sudden.slice() : null,
        results: playing
          .map((p) => ({ id: p.id, name: p.name, score: p.handScore, total: p.roundScore, plays: p.plays, jokers: p.jokers.slice() }))
          .sort((a, b) => b.total - a.total || b.score - a.score),
      };
      this.phase = 'reveal';
      for (const p of this.players) p.ready = !p.connected;
    }

    afterReveal() {
      if (this.winners.length) { this.phase = 'over'; return; }
      if (!this.reveal.roundOver) { this.startHand(); return; }
      if (this.sudden) { this.startRound(); return; } // no rewards in sudden death
      this.phase = 'draft';
      // Everyone gets their own random choices, never a joker they already have.
      for (const p of this.players) {
        p.offers = R.makeOffers(3, p.jokers, this.rnd);
        p.picked = false; // wait for everyone, even if their phone dropped out
      }
      this.maybeAdvance();
    }

    status(p) {
      if (!p.connected) return 'offline';
      if (this.phase === 'play') {
        if (p.out) return 'watching';
        return p.handsLeft <= 0 ? 'done' : 'playing';
      }
      if (this.phase === 'reveal') return p.ready ? 'ready' : 'watching';
      if (this.phase === 'draft') return p.picked ? 'ready' : 'picking';
      return '';
    }

    viewFor(id) {
      const me = this.player(id);
      return {
        phase: this.phase,
        settings: this.settings,
        round: this.round,
        handNo: this.handNo,
        handSeq: this.handSeq,
        need: this.handsInRound(),
        you: id,
        hostId: this.hostId,
        players: this.players.map((p) => ({
          id: p.id, name: p.name, connected: p.connected, points: p.points, roundScore: p.roundScore || 0, out: !!p.out,
          jokers: p.jokers, status: this.status(p),
        })),
        me: me && {
          hand: me.hand, handsLeft: me.handsLeft, discardsLeft: me.discardsLeft,
          handScore: me.handScore, roundScore: me.roundScore || 0, plays: me.plays, levels: me.levels,
          handCounts: me.handCounts, jokers: me.jokers, offers: me.offers,
          picked: me.picked, ready: me.ready, deckCount: me.deck ? me.deck.length : 0, out: !!me.out,
        },
        reveal: this.phase === 'reveal' || this.phase === 'over' ? this.reveal : null,
        winners: this.winners,
        sudden: this.sudden,
      };
    }
  }

  Game.MAX_JOKERS = MAX_JOKERS;
  Game.MAX_PLAY = MAX_PLAY;
  if (typeof module !== 'undefined' && module.exports) module.exports = Game;
  else root.Game = Game;
})(typeof window !== 'undefined' ? window : globalThis);
