// Pure game rules: deck, hand detection, scoring and jokers.
// No DOM here, so it also runs under Node for tests.
(function (root) {
  'use strict';

  const SUITS = ['S', 'H', 'C', 'D'];
  const SUIT_SYMBOL = { S: '♠', H: '♥', C: '♣', D: '♦' };
  const SUIT_NAME = { S: 'Spades', H: 'Hearts', C: 'Clubs', D: 'Diamonds' };
  // rank value 2..14 (14 = Ace)
  const RANK_LABEL = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
  const rankLabel = (r) => RANK_LABEL[r] || String(r);
  const cardChips = (r) => (r === 14 ? 11 : r >= 11 ? 10 : r);
  const isFace = (r) => r >= 11 && r <= 13;

  // Base values and level-up gains, strongest hand first.
  const HANDS = [
    { id: 'straight_flush', name: 'Straight Flush', chips: 115, mult: 10, up: [40, 4] },
    { id: 'four', name: 'Four of a Kind', chips: 75, mult: 9, up: [30, 3] },
    { id: 'full_house', name: 'Full House', chips: 55, mult: 6, up: [25, 2] },
    { id: 'flush', name: 'Flush', chips: 50, mult: 6, up: [15, 2] },
    { id: 'straight', name: 'Straight', chips: 45, mult: 6, up: [30, 3] },
    { id: 'three', name: 'Three of a Kind', chips: 45, mult: 5, up: [25, 3] },
    { id: 'two_pair', name: 'Two Pair', chips: 35, mult: 4, up: [20, 1] },
    { id: 'pair', name: 'Pair', chips: 25, mult: 4, up: [15, 1] },
    { id: 'high', name: 'High Card', chips: 20, mult: 3, up: [15, 1] },
  ];
  const HAND_BY_ID = Object.fromEntries(HANDS.map((h) => [h.id, h]));

  function handValues(handId, level) {
    const h = HAND_BY_ID[handId];
    const l = Math.max(1, level || 1) - 1;
    return { chips: h.chips + h.up[0] * l, mult: h.mult + h.up[1] * l };
  }

  function newDeck() {
    const d = [];
    let id = 0;
    for (const s of SUITS) for (let r = 2; r <= 14; r++) d.push({ id: id++, r, s });
    return d;
  }

  function shuffle(a, rnd) {
    rnd = rnd || Math.random;
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // "Contains" checks, used by jokers ("if played hand contains a Pair").
  function rankGroups(cards) {
    const m = new Map();
    for (const c of cards) {
      if (!m.has(c.r)) m.set(c.r, []);
      m.get(c.r).push(c);
    }
    // biggest group first, then highest rank
    return [...m.values()].sort((a, b) => b.length - a.length || b[0].r - a[0].r);
  }

  function straightCards(cards) {
    if (cards.length !== 5) return null;
    const rs = [...new Set(cards.map((c) => c.r))].sort((a, b) => a - b);
    if (rs.length !== 5) return null;
    if (rs[4] - rs[0] === 4) return cards;
    if (rs.join() === '2,3,4,5,14') return cards; // A-2-3-4-5
    return null;
  }

  function isFlush(cards) {
    return cards.length === 5 && cards.every((c) => c.s === cards[0].s);
  }

  // Returns { id, scoring: [cards that score], contains: Set of hand ids }
  function evaluate(cards) {
    const groups = rankGroups(cards);
    const flush = isFlush(cards);
    const straight = !!straightCards(cards);
    const sizes = groups.map((g) => g.length);
    const contains = new Set(['high']);
    if (sizes[0] >= 2) contains.add('pair');
    if (sizes[0] >= 3) contains.add('three');
    if (sizes[0] >= 4) contains.add('four');
    if (sizes.filter((n) => n >= 2).length >= 2) contains.add('two_pair');
    if (sizes[0] >= 3 && sizes[1] >= 2) contains.add('full_house');
    if (flush) contains.add('flush');
    if (straight) contains.add('straight');
    if (flush && straight) contains.add('straight_flush');

    let id, scoring;
    if (flush && straight) { id = 'straight_flush'; scoring = cards; }
    else if (sizes[0] === 4) { id = 'four'; scoring = groups[0]; }
    else if (sizes[0] === 3 && sizes[1] === 2) { id = 'full_house'; scoring = cards; }
    else if (flush) { id = 'flush'; scoring = cards; }
    else if (straight) { id = 'straight'; scoring = cards; }
    else if (sizes[0] === 3) { id = 'three'; scoring = groups[0]; }
    else if (sizes[0] === 2 && sizes[1] === 2) { id = 'two_pair'; scoring = groups[0].concat(groups[1]); }
    else if (sizes[0] === 2) { id = 'pair'; scoring = groups[0]; }
    else if (cards.length) { id = 'high'; scoring = [cards.reduce((a, b) => (b.r > a.r ? b : a))]; }
    else return null;
    // keep scoring cards in the order they were played (left to right)
    const set = new Set(scoring);
    scoring = cards.filter((c) => set.has(c));
    return { id, scoring, contains };
  }

  // ---------------------------------------------------------------- Jokers
  // Original jokers. kind: 'card' runs once per scoring card,
  // 'hand' runs once after all cards have scored.
  // ctx: { hand, contains, cards, scoring, discardsLeft }
  const JOKERS = [
    { id: 'tip_jar', name: 'Gold Coin', rarity: 1, text: '+4 Mult',
      hand: () => ({ mult: 4 }) },
    { id: 'chip_stack', name: 'Silver Coin', rarity: 1, text: '+50 Chips',
      hand: () => ({ chips: 50 }) },
    { id: 'twin_flame', name: 'Twin Flame', rarity: 1, text: '+6 Mult if hand contains a Pair',
      hand: (x) => x.contains.has('pair') && { mult: 6 } },
    { id: 'crystal_trio', name: 'Crystal Trio', rarity: 1, text: '+12 Mult if hand contains Three of a Kind',
      hand: (x) => x.contains.has('three') && { mult: 12 } },
    { id: 'sweetheart', name: 'Sweetheart', rarity: 1, text: '+120 Chips if hand contains Two Pair',
      hand: (x) => x.contains.has('two_pair') && { chips: 120 } },
    { id: 'road_map', name: 'Road Map', rarity: 1, text: '+200 Chips if hand contains a Straight',
      hand: (x) => x.contains.has('straight') && { chips: 200 } },
    { id: 'inkwell', name: 'Inkwell', rarity: 1, text: '+10 Mult if hand contains a Flush',
      hand: (x) => x.contains.has('flush') && { mult: 10 } },
    { id: 'ruby', name: 'Ruby', rarity: 1, text: 'Scored Hearts give +3 Mult',
      card: (c) => c.s === 'H' && { mult: 3 } },
    { id: 'gem_cutter', name: 'Gem Cutter', rarity: 1, text: 'Scored Diamonds give +3 Mult',
      card: (c) => c.s === 'D' && { mult: 3 } },
    { id: 'gravedigger', name: 'Gravedigger', rarity: 1, text: 'Scored Spades give +50 Chips',
      card: (c) => c.s === 'S' && { chips: 50 } },
    { id: 'clover', name: 'Four-Leaf', rarity: 1, text: 'Scored Clubs give +50 Chips',
      card: (c) => c.s === 'C' && { chips: 50 } },
    { id: 'royal_guard', name: 'Royal Guard', rarity: 1, text: 'Scored J, Q, K give +3 Mult',
      card: (c) => isFace(c.r) && { mult: 3 } },
    { id: 'odd_eye', name: 'Odd Eye', rarity: 1, text: 'Scored A, 9, 7, 5, 3 give +2 Mult',
      card: (c) => (c.r === 14 || c.r % 2 === 1) && { mult: 2 } },
    { id: 'even_keel', name: 'Even Keel', rarity: 1, text: 'Scored 10, 8, 6, 4, 2 give +40 Chips',
      card: (c) => c.r <= 10 && c.r % 2 === 0 && { chips: 40 } },
    { id: 'small_fry', name: 'Small Fry', rarity: 1, text: 'Scored 2, 3, 4, 5 give +3 Mult',
      card: (c) => c.r <= 5 && { mult: 3 } },
    { id: 'master_key', name: 'Master Key', rarity: 2, text: 'Scored Aces give +30 Chips and +3 Mult',
      card: (c) => c.r === 14 && { chips: 30, mult: 3 } },
    { id: 'lucky_star', name: 'Lucky Star', rarity: 2, text: 'Scored 7s give x1.5 Mult',
      card: (c) => c.r === 7 && { xmult: 1.5 } },
    { id: 'pebble', name: 'Pebble', rarity: 2, text: 'x1.5 Mult if 3 or fewer cards played',
      hand: (x) => x.cards.length <= 3 && { xmult: 1.5 } },
    { id: 'cannonball', name: 'Cannonball', rarity: 2, text: 'x1.5 Mult if 5 cards played',
      hand: (x) => x.cards.length === 5 && { xmult: 1.5 } },
    { id: 'fireworks', name: 'Fireworks', rarity: 2, text: 'x1.5 Mult if hand is exactly a Pair',
      hand: (x) => x.hand === 'pair' && { xmult: 1.5 } },
    { id: 'wildfire', name: 'Wildfire', rarity: 3, text: 'x2 Mult if hand contains a Flush',
      hand: (x) => x.contains.has('flush') && { xmult: 2 } },
    { id: 'patience', name: 'Pocket Watch', rarity: 2, text: '+4 Mult per discard left',
      hand: (x) => x.discardsLeft > 0 && { mult: 4 * x.discardsLeft } },
    { id: 'glass_cannon', name: 'Glass Cannon', rarity: 3, text: 'x2 Mult if hand contains a Full House',
      hand: (x) => x.contains.has('full_house') && { xmult: 2 } },
  ];
  const JOKER_BY_ID = Object.fromEntries(JOKERS.map((j) => [j.id, j]));

  // Full scoring of one played hand. Returns totals plus a step list
  // that the UI replays as an animation.
  function scoreHand(cards, opts) {
    opts = opts || {};
    const ev = evaluate(cards);
    if (!ev) return null;
    const level = (opts.levels && opts.levels[ev.id]) || 1;
    const base = handValues(ev.id, level);
    let chips = base.chips;
    let mult = base.mult;
    const steps = [{ type: 'base', chips, mult, label: `${HAND_BY_ID[ev.id].name} lvl.${level}` }];
    const ctx = {
      hand: ev.id, contains: ev.contains, cards, scoring: ev.scoring,
      discardsLeft: opts.discardsLeft || 0,
    };
    const jokers = (opts.jokers || []).map((id) => JOKER_BY_ID[id]).filter(Boolean);
    const apply = (fx, src) => {
      if (!fx) return;
      if (fx.chips) { chips += fx.chips; steps.push({ type: 'chips', src, add: fx.chips, chips, mult }); }
      if (fx.mult) { mult += fx.mult; steps.push({ type: 'mult', src, add: fx.mult, chips, mult }); }
      if (fx.xmult) { mult = round2(mult * fx.xmult); steps.push({ type: 'xmult', src, add: fx.xmult, chips, mult }); }
    };
    const later = []; // x Mult from cards, applied with the other x Mult at the end
    for (const c of ev.scoring) {
      chips += cardChips(c.r);
      steps.push({ type: 'card', cardId: c.id, add: cardChips(c.r), chips, mult });
      for (const j of jokers) {
        const f = j.card && j.card(c, ctx);
        if (!f) continue;
        apply({ chips: f.chips, mult: f.mult }, { joker: j.id, cardId: c.id });
        if (f.xmult) later.push([{ xmult: f.xmult }, { joker: j.id, cardId: c.id }]);
      }
    }
    // Hand jokers: all +Chips/+Mult first, then x Mult, so joker order never matters.
    const fx = jokers.filter((j) => j.hand).map((j) => [j, j.hand(ctx)]).filter(([, f]) => f);
    for (const [j, f] of fx) apply({ chips: f.chips, mult: f.mult }, { joker: j.id });
    for (const [f, src] of later) apply(f, src);
    for (const [j, f] of fx) apply({ xmult: f.xmult }, { joker: j.id });
    const total = Math.floor(chips * mult);
    return { hand: ev.id, level, scoringIds: ev.scoring.map((c) => c.id), chips, mult, total, steps };
  }

  function round2(n) { return Math.round(n * 100) / 100; }

  // Offers in the draft between rounds: jokers and hand level-ups.
  // A random joker you don't own, rarer ones less often.
  function randomJoker(owned, rnd) {
    rnd = rnd || Math.random;
    const weighted = [];
    for (const j of JOKERS) if (!owned.includes(j.id)) for (let i = 0; i < (j.rarity === 1 ? 4 : j.rarity === 2 ? 2 : 1); i++) weighted.push(j.id);
    return weighted.length ? weighted[Math.floor(rnd() * weighted.length)] : null;
  }

  function makeOffers(count, owned, rnd) {
    rnd = rnd || Math.random;
    const offers = [];
    const pool = JOKERS.filter((j) => !owned.includes(j.id));
    const weighted = [];
    for (const j of pool) for (let i = 0; i < (j.rarity === 1 ? 4 : j.rarity === 2 ? 2 : 1); i++) weighted.push(j.id);
    const used = new Set();
    const nUp = 1;
    while (offers.length < count - nUp && weighted.length) {
      const id = weighted[Math.floor(rnd() * weighted.length)];
      if (used.has(id)) { if (used.size >= pool.length) break; continue; }
      used.add(id);
      offers.push({ kind: 'joker', id });
    }
    const upUsed = new Set();
    while (offers.length < count) {
      const h = HANDS[Math.floor(rnd() * HANDS.length)].id;
      if (upUsed.has(h)) continue;
      upUsed.add(h);
      offers.push({ kind: 'level', id: h });
    }
    return offers;
  }

  const api = {
    SUITS, SUIT_SYMBOL, SUIT_NAME, HANDS, HAND_BY_ID, JOKERS, JOKER_BY_ID,
    rankLabel, cardChips, handValues, newDeck, shuffle, evaluate, scoreHand, makeOffers, randomJoker,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Rules = api;
})(typeof window !== 'undefined' ? window : globalThis);
