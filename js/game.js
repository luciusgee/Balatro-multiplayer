// Authoritative game state. Runs only on the host's phone; other phones
// send actions and receive a personal view. No DOM, testable under Node.
(function (root) {
  'use strict';
  const R = typeof module !== 'undefined' && module.exports ? require('./logic.js') : root.Rules;

  const MAX_PLAYERS = 4;
  const HAND_SIZE = 8;
  const MAX_PLAY = 5;
  const MAX_JOKERS = 5;
  const TIMER_GRACE = 3000; // time for the deal animation before the clock starts
  // Your line when you win. No filter, just trimmed to one short line.
  const cleanGloat = (t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const AVATARS = [
    'helm', 'spartan', 'knight', 'wizard', 'witch', 'skull', 'mushroom', 'cherry', 'banana',
    'melon', 'pineapple', 'strawberry', 'cheese', 'tentacle', 'chest', 'flame', 'bone',
    'lemon', 'orange', 'pear', 'grapes', 'greengrapes', 'carrot', 'radish', 'redpepper',
    'greenpepper', 'yellowpepper', 'bread', 'pie', 'meat', 'fish', 'rawfish', 'nut', 'mulberry',
    'agate', 'amethyst', 'diamond', 'jade', 'opal', 'ruby', 'sapphire', 'batwing', 'beak', 'fang',
    'fishtail', 'foxtail', 'frogleg', 'rabbitpaw', 'claw', 'snail', 'shell', 'wolf', 'eye',
    'feather', 'clock', 'mirror', 'telescope', 'map', 'book', 'key', 'torch', 'crystal',
    'bluecrystal', 'goldbar', 'goldcoin', 'scroll', 'bottle', 'redpotion', 'bluepotion',
    'greenpotion', 'medal', 'ring', 'necklace', 'boots', 'armour', 'sword', 'axe', 'bow', 'staff',
    'mace', 'thunder', 'ice', 'holy', 'shadow',
  ];
  // Coins for finishing 1st, 2nd, 3rd, 4th in a round. Close together, so a
  // runaway leader can't buy their way further ahead.
  const ROUND_COINS = [600, 500, 400, 350];
  // Shop prices. Income is about 425 a round, so a level up takes 1 to 2
  // rounds of saving, a common joker 2, uncommon 3, rare 4 to 5.
  const PRICE = { level: 500, 1: 800, 2: 1200, 3: 1800 };
  // Rerolling the shop: 150, then 50 more each time in the same round.
  const shopRerollCost = (n) => 150 + 50 * (n || 0);

  class Game {
    constructor(opts) {
      opts = opts || {};
      this.rnd = opts.rnd || Math.random;
      if (opts.clock) this.clock = opts.clock; // for tests
      this.phase = 'lobby';
      // target: rounds to win the game. hands: hands per round; the best
      // total over those hands takes the round.
      this.settings = { target: 3, hands: 3, discards: 3, timer: 45 };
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
      g.settings = Object.assign({ target: 3, hands: 3, discards: 3, timer: 45 }, data.settings);
      delete g.settings.wins;
      g.handNo = g.handNo || 0;
      g.handSeq = g.handSeq || 0;
      g.players.forEach((p) => { p.roundScore = p.roundScore || 0; p.handScore = p.handScore || 0; });
      g.players.forEach((p) => { p.connected = false; });
      if (g.phase === 'lobby') g.players = g.players.filter((p) => p.id === g.hostId);
      return g;
    }

    toJSON() {
      const { rnd, clock, ...rest } = this;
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
        if (opts && AVATARS.includes(opts.avatar) && this.phase === 'lobby') existing.avatar = opts.avatar;
        if (opts && typeof opts.gloat === 'string') existing.gloat = cleanGloat(opts.gloat);
        return { id: existing.id, rejoined: true };
      }
      if (this.phase !== 'lobby') return { error: 'Game already started. Rejoin with the same name you used.' };
      if (this.players.length >= MAX_PLAYERS) return { error: 'Room is full (4 players max)' };
      const p = {
        id: 'p' + this.nextId++, name, connected: true, points: 0, token: (opts && opts.token) || null,
        jokers: [], levels: {}, handCounts: {},
        hand: [], deck: [], handsLeft: 0, discardsLeft: 0, handScore: 0, roundScore: 0, coins: 0, plays: [],
        ready: false, offers: null, picked: false,
        avatar: this.freeAvatar(opts && opts.avatar),
        gloat: cleanGloat(opts && opts.gloat),
      };
      this.players.push(p);
      if (!this.hostId) this.hostId = p.id;
      return { id: p.id };
    }

    // The avatar asked for, or the first one nobody has yet.
    freeAvatar(want) {
      const used = this.players.map((p) => p.avatar);
      if (AVATARS.includes(want) && !used.includes(want)) return want;
      return AVATARS.find((a) => !used.includes(a)) || AVATARS[0];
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
          if (msg.settings && [0, 30, 45, 60].includes(Number(msg.settings.timer))) this.settings.timer = Number(msg.settings.timer);
          return null;
        case 'chat': {
          // Message board for the room. Kept short, last 60 messages.
          const text = String(msg.text || '').replace(/\s+/g, ' ').trim().slice(0, 140);
          if (!text) return 'Empty message';
          this.chat = (this.chat || []).concat({ n: (this.chatSeq = (this.chatSeq || 0) + 1), id: p.id, name: p.name, avatar: p.avatar, text }).slice(-60);
          return null;
        }
        case 'gloat':
          p.gloat = cleanGloat(msg.text);
          return null;
        case 'avatar':
          if (!AVATARS.includes(msg.id)) return 'Unknown avatar';
          if (this.players.some((q) => q.id !== p.id && q.avatar === msg.id)) return 'Someone already has that one';
          p.avatar = msg.id;
          return null;
        case 'turn':
          // Pass and play: start this player's clock when they see their cards.
          if (this.settings.timer && !p.deadline && this.waitingOn(p) && (this.phase === 'play' || this.phase === 'draft'))
            p.deadline = this.now() + this.settings.timer * 1000;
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
        case 'pick': return this.pick(p, msg.index, msg.replace, msg.stay);
        case 'done':
          // Finished with rewards and shop. Leaving without a pick skips it.
          if (this.phase !== 'draft' || p.picked) return 'Not now';
          p.took = true;
          p.picked = true;
          this.maybeAdvance();
          return null;
        case 'buy': return this.buy(p, msg.index, msg.replace);
        case 'shopReroll': {
          if (this.phase !== 'draft' || p.picked || !p.shop) return 'The shop is closed';
          if (p.bought) return 'You have already bought this round';
          const cost = shopRerollCost(p.shopRerolls);
          if ((p.coins || 0) < cost) return 'Not enough coins';
          p.coins -= cost;
          p.shopRerolls = (p.shopRerolls || 0) + 1;
          p.shop = this.makeShop(p);
          return null;
        }
        case 'reroll':
          // Once a round: swap the three choices for three new ones, for the
          // same price as a first shop reroll.
          if (this.phase !== 'draft' || p.picked || !p.offers || p.took) return 'Nothing to reroll';
          if (p.rewardRerolls) return 'Already rerolled this round';
          {
            const cost = shopRerollCost(0);
            if ((p.coins || 0) < cost) return 'Not enough coins';
            p.coins -= cost;
            p.rewardRerolls = (p.rewardRerolls || 0) + 1;
          }
          p.offers = R.makeOffers(3, p.jokers, this.rnd);
          return null;
        case 'gamble': {
          // Once per round: trade one of your jokers for a random one.
          if (this.phase !== 'draft' || p.picked) return 'Not now';
          if (p.gambled) return 'Already gambled this round';
          const i = msg.index;
          if (!(Number.isInteger(i) && i >= 0 && i < p.jokers.length)) return 'Pick one of your jokers';
          const to = R.randomJoker(p.jokers, this.rnd);
          if (!to) return 'No other jokers left';
          p.lastGamble = { from: p.jokers[i], to };
          p.jokers[i] = to;
          p.gambled = true;
          return null;
        }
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
          for (const q of this.players) Object.assign(q, { points: 0, roundScore: 0, handScore: 0, coins: 0, shop: null, jokers: [], levels: {}, handCounts: {}, hand: [], plays: [], offers: null });
          return null;
        default: return 'Unknown action';
      }
    }

    startGame() {
      this.round = 0;
      this.big = [];
      this.winners = [];
      this.sudden = null;
      for (const p of this.players) Object.assign(p, { points: 0, roundScore: 0, coins: 0, earned: 0, jokers: [], levels: {}, handCounts: {} });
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
        p.timedOut = false;
        // Online everyone's clock starts together. In pass and play each
        // player's clock starts when they take the phone ('turn').
        p.deadline = this.settings.timer && !this.passAndPlay && !p.out
          ? this.now() + this.settings.timer * 1000 + TIMER_GRACE : null;
      }
    }

    timeLeft(p) {
      if (!p.deadline || (this.phase !== 'play' && this.phase !== 'draft') || !this.waitingOn(p)) return null;
      return Math.max(0, p.deadline - this.now());
    }

    now() { return this.clock ? this.clock() : Date.now(); }

    // Called often by the host. Anyone out of time plays nothing and scores 0
    // for that hand. Returns true if anything changed.
    tick() {
      if ((this.phase !== 'play' && this.phase !== 'draft') || !this.settings.timer) return false;
      const t = this.now();
      let changed = false;
      for (const p of this.players) {
        if (!this.waitingOn(p) || !p.deadline || t < p.deadline) continue;
        if (this.phase === 'play') {
          p.handsLeft = 0;
          p.handScore = 0;
          p.timedOut = true;
        } else {
          // Rewards: keep whatever was taken or bought, lose the rest.
          p.took = true;
          p.picked = true;
        }
        changed = true;
      }
      if (changed) this.maybeAdvance();
      return changed;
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

    // Shop: buy one extra item per round with coins, on top of the free pick.
    buy(p, index, replace) {
      if (this.phase !== 'draft' || p.picked || !p.shop) return 'The shop is closed';
      if (p.bought) return 'You can buy one thing per round';
      const it = p.shop[index];
      if (!it) return 'Bad item';
      if ((p.coins || 0) < it.price) return 'Not enough coins';
      if (it.kind === 'joker') {
        if (p.jokers.includes(it.id)) return 'You already have that joker';
        const swap = Number.isInteger(replace) && replace >= 0 && replace < p.jokers.length;
        if (!swap && p.jokers.length >= MAX_JOKERS) return 'Joker slots full. Tap one to replace';
        if (swap) p.jokers[replace] = it.id;
        else p.jokers.push(it.id);
      } else {
        p.levels[it.id] = (p.levels[it.id] || 1) + 1;
      }
      p.coins -= it.price;
      p.bought = true;
      it.sold = true;
      return null;
    }

    makeShop(p) {
      const items = [];
      const taken = p.jokers.slice();
      for (let k = 0; k < 2; k++) {
        const id = R.randomJoker(taken, this.rnd);
        if (!id) break;
        taken.push(id);
        items.push({ kind: 'joker', id, price: PRICE[R.JOKER_BY_ID[id].rarity] });
      }
      const hands = R.HANDS.map((h) => h.id);
      while (items.filter((x) => x.kind === 'level').length < 2) {
        const id = hands[Math.floor(this.rnd() * hands.length)];
        if (!items.some((x) => x.id === id)) items.push({ kind: 'level', id, price: PRICE.level });
      }
      return items;
    }

    // stay: keep the rewards screen open (for the shop) until 'done'.
    pick(p, index, replace, stay) {
      if (this.phase !== 'draft' || p.picked || !p.offers) return 'Nothing to pick';
      if (p.took) return 'You have already taken your reward';
      const finish = () => { p.took = true; if (!stay) { p.picked = true; this.maybeAdvance(); } return null; };
      if (index === -1) return finish();
      const o = p.offers[index];
      if (!o) return 'Bad pick';
      if (o.kind === 'joker' && p.jokers.includes(o.id)) return 'You already have that joker';
      if (o.kind === 'joker') {
        // Swapping out a joker is allowed any time, not just when slots are full.
        const swap = Number.isInteger(replace) && replace >= 0 && replace < p.jokers.length;
        if (!swap && p.jokers.length >= MAX_JOKERS) return 'Joker slots full. Tap one to replace';
        if (swap) p.jokers[replace] = o.id;
        else p.jokers.push(o.id);
      } else {
        p.levels[o.id] = (p.levels[o.id] || 1) + 1;
      }
      return finish();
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
      // Biggest hands of the game, for the waiting screens. Only added once
      // the hand is over, so nothing leaks early.
      this.big = (this.big || []).concat(playing.filter((p) => p.handScore > 0).map((p) => {
        const last = p.plays[p.plays.length - 1];
        return { name: p.name, score: p.handScore, hand: last ? last.result.hand : 'high', round: this.round };
      })).sort((a, b) => b.score - a.score).slice(0, 5);
      if (roundOver && wasSudden) {
        // Sudden death: one winner ends the game, a tie goes again.
        if (roundWinners.length === 1) { this.player(roundWinners[0]).points++; this.winners = roundWinners; this.sudden = null; }
        else this.sudden = roundWinners;
      } else if (roundOver) {
        for (const id of roundWinners) this.player(id).points++;
        // Coins by finishing place; tied players share the higher place.
        for (const p of playing) {
          const place = playing.filter((q) => q.roundScore > p.roundScore).length;
          const c = ROUND_COINS[Math.min(place, ROUND_COINS.length - 1)];
          p.coins = (p.coins || 0) + c;
          p.lastCoins = c;
          p.earned = (p.earned || 0) + c;
        }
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
          .map((p) => ({ id: p.id, name: p.name, avatar: p.avatar, score: p.handScore, total: p.roundScore, plays: p.plays, jokers: p.jokers.slice(),
            coins: roundOver && !wasSudden ? p.lastCoins || 0 : 0, timedOut: !!p.timedOut }))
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
        p.took = false;
        p.rewardRerolls = 0;
        p.gambled = false;
        p.lastGamble = null;
        p.shop = this.makeShop(p);
        p.bought = false;
        p.deadline = this.settings.timer && !this.passAndPlay ? this.now() + this.settings.timer * 1000 : null;
        p.shopRerolls = 0;
      }
      this.maybeAdvance();
    }

    // True while the game can't move on until this player acts.
    waitingOn(p) {
      if (this.phase === 'play') return !p.out && p.handsLeft > 0;
      if (this.phase === 'reveal') return !p.ready;
      if (this.phase === 'draft') return !p.picked;
      return false;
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
          id: p.id, name: p.name, avatar: p.avatar || AVATARS[0], gloat: p.gloat || '', waitingOn: this.waitingOn(p), earned: p.earned || 0,
          timeLeft: this.timeLeft(p), connected: p.connected, points: p.points, out: !!p.out,
          // Others' totals stay hidden until the hand is revealed.
          roundScore: this.phase === 'play' && p.id !== id ? null : p.roundScore || 0,
          jokers: p.jokers, status: this.status(p), coins: p.coins || 0,
        })),
        me: me && {
          hand: me.hand, handsLeft: me.handsLeft, discardsLeft: me.discardsLeft,
          handScore: me.handScore, roundScore: me.roundScore || 0, plays: me.plays, levels: me.levels,
          handCounts: me.handCounts, jokers: me.jokers, offers: me.offers,
          picked: me.picked, took: !!me.took, timedOut: !!me.timedOut,
          timeLeft: this.timeLeft(me), ready: me.ready, rerollCost: shopRerollCost(0), rerolled: !!me.rewardRerolls, gambled: !!me.gambled, lastGamble: me.lastGamble || null,
          coins: me.coins || 0, lastCoins: me.lastCoins || 0, shop: me.shop || null, bought: !!me.bought, shopRerollCost: shopRerollCost(me.shopRerolls), deckCount: me.deck ? me.deck.length : 0, out: !!me.out,
        },
        reveal: this.phase === 'reveal' || this.phase === 'over' ? this.reveal : null,
        winners: this.winners,
        big: this.big || [],
        chat: this.chat || [],
        sudden: this.sudden,
      };
    }
  }

  Game.MAX_JOKERS = MAX_JOKERS;
  Game.AVATARS = AVATARS;
  Game.ROUND_COINS = ROUND_COINS;
  Game.PRICE = PRICE;
  Game.shopRerollCost = shopRerollCost;
  Game.MAX_PLAY = MAX_PLAY;
  if (typeof module !== 'undefined' && module.exports) module.exports = Game;
  else root.Game = Game;
})(typeof window !== 'undefined' ? window : globalThis);
