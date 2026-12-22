// Every joker checked against a hand where it should fire and one where it should not.
const assert = require('assert');
const R = require('../js/logic.js');
let n = 0;
const c = (r, s) => ({ r, s, id: n++ });
const score = (cards, jokers, opts) => R.scoreHand(cards, Object.assign({ jokers }, opts || {}));
const delta = (cards, joker, opts) => {
  const a = score(cards, [], opts), b = score(cards, [joker], opts);
  return { chips: b.chips - a.chips, mult: Math.round((b.mult - a.mult) * 100) / 100, x: Math.round(b.mult / a.mult * 100) / 100, total: b.total };
};
const pairK = () => [c(13, 'S'), c(13, 'H'), c(4, 'D'), c(7, 'C'), c(2, 'S')];   // Pair, scores K♠ K♥
const trips = () => [c(9, 'S'), c(9, 'H'), c(9, 'D')];
const twoPair = () => [c(5, 'S'), c(5, 'H'), c(9, 'D'), c(9, 'C'), c(2, 'S')];
const straight = () => [c(5, 'S'), c(6, 'H'), c(7, 'D'), c(8, 'C'), c(9, 'S')];
const flush = () => [c(2, 'H'), c(5, 'H'), c(9, 'H'), c(11, 'H'), c(13, 'H')];
const high = () => [c(14, 'S'), c(4, 'D')];

const cases = {
  tip_jar: () => { assert.equal(delta(high(), 'tip_jar').mult, 4); },
  chip_stack: () => { assert.equal(delta(high(), 'chip_stack').chips, 50); },
  twin_flame: () => { assert.equal(delta(pairK(), 'twin_flame').mult, 6); assert.equal(delta(high(), 'twin_flame').mult, 0); },
  crystal_trio: () => { assert.equal(delta(trips(), 'crystal_trio').mult, 12); assert.equal(delta(pairK(), 'crystal_trio').mult, 0); },
  sweetheart: () => { assert.equal(delta(twoPair(), 'sweetheart').chips, 120); assert.equal(delta(pairK(), 'sweetheart').chips, 0); },
  road_map: () => { assert.equal(delta(straight(), 'road_map').chips, 200); assert.equal(delta(flush(), 'road_map').chips, 0); },
  inkwell: () => { assert.equal(delta(flush(), 'inkwell').mult, 10); assert.equal(delta(straight(), 'inkwell').mult, 0); },
  ruby: () => { assert.equal(delta(pairK(), 'ruby').mult, 3); assert.equal(delta(flush(), 'ruby').mult, 15); },
  gem_cutter: () => { assert.equal(delta(pairK(), 'gem_cutter').mult, 0); assert.equal(delta(trips(), 'gem_cutter').mult, 3); },
  gravedigger: () => { assert.equal(delta(pairK(), 'gravedigger').chips, 50); assert.equal(delta(straight(), 'gravedigger').chips, 100); },
  clover: () => { assert.equal(delta(pairK(), 'clover').chips, 0); assert.equal(delta(straight(), 'clover').chips, 50); },
  royal_guard: () => { assert.equal(delta(pairK(), 'royal_guard').mult, 6); assert.equal(delta(flush(), 'royal_guard').mult, 6); },
  odd_eye: () => { assert.equal(delta(trips(), 'odd_eye').mult, 6); assert.equal(delta(straight(), 'odd_eye').mult, 6); assert.equal(delta(high(), 'odd_eye').mult, 2); },
  even_keel: () => { assert.equal(delta(straight(), 'even_keel').chips, 80); assert.equal(delta(pairK(), 'even_keel').chips, 0); },
  small_fry: () => { assert.equal(delta(straight(), 'small_fry').mult, 3); assert.equal(delta(twoPair(), 'small_fry').mult, 6); },
  master_key: () => { const d = delta(high(), 'master_key'); assert.equal(d.chips, 30); assert.equal(d.mult, 3); },
  lucky_star: () => { assert.equal(delta(straight(), 'lucky_star').x, 1.5); assert.equal(delta(pairK(), 'lucky_star').x, 1); },
  pebble: () => { assert.equal(delta(trips(), 'pebble').x, 1.5); assert.equal(delta(pairK(), 'pebble').x, 1); },
  cannonball: () => { assert.equal(delta(pairK(), 'cannonball').x, 1.5); assert.equal(delta(trips(), 'cannonball').x, 1); },
  fireworks: () => { assert.equal(delta(pairK(), 'fireworks').x, 1.5); assert.equal(delta(twoPair(), 'fireworks').x, 1); },
  wildfire: () => { assert.equal(delta(flush(), 'wildfire').x, 2); assert.equal(delta(straight(), 'wildfire').x, 1); },
  patience: () => { assert.equal(delta(high(), 'patience', { discardsLeft: 3 }).mult, 12); assert.equal(delta(high(), 'patience').mult, 0); },
  glass_cannon: () => { assert.equal(delta([c(9, 'S'), c(9, 'H'), c(9, 'D'), c(4, 'C'), c(4, 'S')], 'glass_cannon').x, 2); assert.equal(delta(trips(), 'glass_cannon').x, 1); },
};
for (const j of R.JOKERS) {
  assert.ok(cases[j.id], 'no test for joker ' + j.id);
  cases[j.id]();
}
assert.equal(Object.keys(cases).length, R.JOKERS.length);

// x Mult always applies after +Mult, whatever the joker order
const a = score(high(), ['tip_jar', 'pebble']).total;   // (20+11) x (3+4)*1.5 = 325
const b = score(high(), ['pebble', 'tip_jar']).total;
assert.equal(a, 325); assert.equal(b, 325);
// Lucky Star x1.5 also applies after +Mult: 7,7 pair + Gold Coin = (25+14) x (4+4)*1.5*1.5
assert.equal(score([c(7, 'S'), c(7, 'H')], ['lucky_star', 'tip_jar']).total, Math.floor(39 * 8 * 2.25));
// tutorial examples
assert.equal(score([c(13, 'S'), c(13, 'H')], []).total, 180);
assert.equal(score([c(13, 'S'), c(13, 'H')], ['tip_jar']).total, 360);

// Hand levels for every hand
for (const h of R.HANDS) {
  assert.deepEqual(R.handValues(h.id, 1), { chips: h.chips, mult: h.mult });
  assert.deepEqual(R.handValues(h.id, 3), { chips: h.chips + 2 * h.up[0], mult: h.mult + 2 * h.up[1] });
}
// Base values (raised from the usual table so jokers don't swamp everything)
assert.deepEqual(R.HANDS.map((h) => [h.chips, h.mult]), [[115, 10], [75, 9], [55, 6], [50, 6], [45, 6], [45, 5], [35, 4], [25, 4], [20, 3]]);
console.log('jokers: all', R.JOKERS.length, 'pass');
