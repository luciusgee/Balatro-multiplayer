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
      this.settings = { target: 3, hands: 2, discards: 3 };
      this.round = 0;
      this.players = [];
      this.hostId = null;
      this.reveal = null;
      this.winners = [];
      this.nextId = 1;
    }

    static restore(data, opts) {
      const g = new Game(opts);
      Object.assign(g, data);
      g.players.forEach((p) => { p.connected = false; });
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
        hand: [], deck: [], handsLeft: 0, discardsLeft: 0, roundScore: 0, plays: [],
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
            if (Number.isInteger(v) && v >= 1 && v <= 20) this.settings[k] = v;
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
        case 'sell': return this.sell(p, msg.index);
        case 'dropOffline':
          if (!isHost) return 'Only the host can remove players';
          this.players = this.players.filter((x) => x.connected || x.id === this.hostId);
          this.maybeAdvance();
          return null;
        case 'again':
          if (!isHost || this.phase !== 'over') return 'Only the host can restart';
          this.phase = 'lobby';
          this.round = 0;
          this.reveal = null;
          this.winners = [];
          for (const q of this.players) Object.assign(q, { points: 0, jokers: [], levels: {}, handCounts: {}, hand: [], plays: [], offers: null });
          return null;
        default: return 'Unknown action';
      }
    }

    startGame() {
      this.round = 0;
      this.winners = [];
      for (const p of this.players) Object.assign(p, { points: 0, jokers: [], levels: {}, handCounts: {} });
      this.startRound();
    }

    startRound() {
      this.round++;
      this.phase = 'play';
      this.reveal = null;
      const pts = this.players.map((p) => p.points);
      for (const p of this.players) {
        p.deck = R.shuffle(R.newDeck(), this.rnd);
        p.hand = [];
        this.draw(p);
        p.handsLeft = this.settings.hands;
        const penalty = p.jokers.reduce((n, j) => n + ((R.JOKER_BY_ID[j] || {}).discardPenalty || 0), 0);
        p.discardsLeft = Math.max(0, this.settings.discards - penalty);
        p.roundScore = 0;
        p.plays = [];
        p.ready = false;
        p.offers = null;
        p.picked = false;
        p.startPoints = p.points;
        p.allPoints = pts;
      }
    }

    draw(p) {
      while (p.hand.length < HAND_SIZE && p.deck.length) p.hand.push(p.deck.pop());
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
      if (p.handsLeft <= 0) return 'No hands left this round';
      const cards = this.takeCards(p, ids);
      if (!cards) return 'Pick 1 to 5 cards';
      const others = this.players.map((q) => q.startPoints);
      const min = Math.min(...others);
      const result = R.scoreHand(cards, {
        levels: p.levels, jokers: p.jokers, discardsLeft: p.discardsLeft,
        myPoints: p.startPoints, points: others,
        isLowest: p.startPoints === min && others.some((x) => x > min),
      });
      p.hand = p.hand.filter((c) => !ids.includes(c.id));
      p.handsLeft--;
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
      if (p.handsLeft <= 0) return 'Round finished';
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
      if (o.kind === 'joker') {
        if (p.jokers.length >= MAX_JOKERS) {
          if (!(replace >= 0 && replace < p.jokers.length)) return 'Joker slots full: choose one to replace';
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

    sell(p, index) {
      if (index >= 0 && index < p.jokers.length) p.jokers.splice(index, 1);
      return null;
    }

    // Moves the game on once every connected player has finished the phase.
    maybeAdvance() {
      const active = this.players.filter((p) => p.connected);
      if (!active.length) return;
      if (this.phase === 'play' && this.players.every((p) => p.handsLeft <= 0)) this.endRound();
      else if (this.phase === 'reveal' && active.every((p) => p.ready)) this.afterReveal();
      else if (this.phase === 'draft' && active.every((p) => p.picked)) this.startRound();
    }

    endRound() {
      const best = Math.max(...this.players.map((p) => p.roundScore));
      const winners = this.players.filter((p) => p.roundScore === best).map((p) => p.id);
      for (const id of winners) this.player(id).points++;
      this.reveal = {
        round: this.round,
        winners,
        results: this.players
          .map((p) => ({ id: p.id, name: p.name, score: p.roundScore, plays: p.plays, jokers: p.jokers.slice() }))
          .sort((a, b) => b.score - a.score),
      };
      this.phase = 'reveal';
      for (const p of this.players) p.ready = !p.connected;
      const top = Math.max(...this.players.map((p) => p.points));
      const leaders = this.players.filter((p) => p.points === top);
      if (top >= this.settings.target && leaders.length === 1) this.winners = [leaders[0].id];
    }

    afterReveal() {
      if (this.winners.length) { this.phase = 'over'; return; }
      this.phase = 'draft';
      const won = new Set(this.reveal.winners);
      for (const p of this.players) {
        p.offers = R.makeOffers(won.has(p.id) ? 3 : 4, p.jokers, this.rnd);
        p.picked = !p.connected;
      }
      this.maybeAdvance();
    }

    status(p) {
      if (!p.connected) return 'offline';
      if (this.phase === 'play') return p.handsLeft > 0 ? `playing ${this.settings.hands - p.handsLeft}/${this.settings.hands}` : 'done';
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
        you: id,
        hostId: this.hostId,
        players: this.players.map((p) => ({
          id: p.id, name: p.name, connected: p.connected, points: p.points,
          jokers: p.jokers, status: this.status(p),
        })),
        me: me && {
          hand: me.hand, handsLeft: me.handsLeft, discardsLeft: me.discardsLeft,
          roundScore: me.roundScore, plays: me.plays, levels: me.levels,
          handCounts: me.handCounts, jokers: me.jokers, offers: me.offers,
          picked: me.picked, ready: me.ready, deckCount: me.deck ? me.deck.length : 0,
        },
        reveal: this.phase === 'reveal' || this.phase === 'over' ? this.reveal : null,
        winners: this.winners,
      };
    }
  }

  Game.MAX_JOKERS = MAX_JOKERS;
  Game.MAX_PLAY = MAX_PLAY;
  if (typeof module !== 'undefined' && module.exports) module.exports = Game;
  else root.Game = Game;
})(typeof window !== 'undefined' ? window : globalThis);
