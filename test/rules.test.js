const assert = require('assert');
const R = require('../js/logic.js');
const Game = require('../js/game.js');
const c = (r, s, id) => ({ r, s, id: id ?? r * 10 + 'SHCD'.indexOf(s) });

// hand detection
const ev = (cards) => R.evaluate(cards).id;
assert.equal(ev([c(14,'S'),c(13,'S'),c(12,'S'),c(11,'S'),c(10,'S')]), 'straight_flush');
assert.equal(ev([c(14,'S'),c(2,'H'),c(3,'S'),c(4,'C'),c(5,'S')]), 'straight');
assert.equal(ev([c(13,'S'),c(14,'H'),c(2,'S'),c(3,'C'),c(4,'S')]), 'high');
assert.equal(ev([c(9,'S'),c(9,'H'),c(9,'D'),c(4,'C'),c(4,'S')]), 'full_house');
assert.equal(ev([c(9,'S'),c(9,'H'),c(9,'D'),c(9,'C'),c(4,'S')]), 'four');
assert.equal(ev([c(2,'H'),c(5,'H'),c(9,'H'),c(11,'H'),c(13,'H')]), 'flush');
assert.equal(ev([c(2,'H'),c(5,'H'),c(9,'H'),c(11,'H')]), 'high');
assert.equal(ev([c(5,'S'),c(5,'H'),c(9,'D'),c(9,'C')]), 'two_pair');
assert.equal(ev([c(5,'S'),c(5,'H')]), 'pair');

// scoring: pair of kings + junk = (25 + 10 + 10) x 4 = 180
let s = R.scoreHand([c(13,'S'),c(13,'H'),c(4,'D'),c(7,'C'),c(2,'S')]);
assert.equal(s.total, 180); assert.equal(s.scoringIds.length, 2);
// high card ace: (20+11) x 3
assert.equal(R.scoreHand([c(14,'S'),c(4,'D')]).total, 93);
// jokers: pair of aces, Gold Coin (+4) and Fireworks (x1.5): (25+22) x (4+4)*1.5 = 564
s = R.scoreHand([c(14,'S'),c(14,'H')], { jokers: ['tip_jar','fireworks'] });
assert.equal(s.total, 564);
// level 2 pair = 40 x 5
assert.deepEqual(R.handValues('pair', 2), { chips: 40, mult: 5 });

// full game simulation with 3 players
let seed = 1; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const g = new Game({ rnd });
const a = g.join('Ann').id, b = g.join('Bob').id, d = g.join('Cat').id;
assert.ok(g.join('ann').error);
assert.equal(g.act(b, { t: 'start' }), 'Only the host can start');
g.act(a, { t: 'settings', settings: { target: 3, hands: 3, discards: 2 } });
g.act(a, { t: 'start' });
let rounds = 0;
while (g.phase !== 'over' && rounds < 200) {
  assert.equal(g.phase, 'play');
  [a, b, d].forEach((id, k) => {
    const p = g.player(id);
    if (p.out) { assert.equal(p.handsLeft, 0); return; } // watching sudden death
    assert.equal(p.hand.length, 8);
    if (p.discardsLeft > 0) assert.equal(g.act(id, { t: 'discard', ids: p.hand.slice(0, 3).map((x) => x.id) }), null);
    // each test player plays differently, like real people
    while (p.handsLeft > 0) assert.equal(g.act(id, { t: 'play', ids: p.hand.slice(k, k + 3 + k).map((x) => x.id) }), null);
  });
  assert.equal(g.phase, 'reveal');
  for (const id of [a, b, d]) g.act(id, { t: 'continue' });
  if (g.phase === 'draft') {
    for (const id of [a, b, d]) {
      const p = g.player(id);
      assert.ok(p.offers.length >= 3);
      const r = g.act(id, { t: 'pick', index: p.offers.findIndex((o) => !o.owned), replace: 0 });
      assert.equal(r, null, r);
    }
  }
  rounds++;
}
assert.equal(g.phase, 'over');
const w = g.player(g.winners[0]);
assert.ok(w.points >= 3);
console.log('rounds', rounds, 'winner', w.name, g.players.map((p) => p.name + ':' + p.points + ' ' + p.jokers.join(',')).join(' | '));
// view hides other hands
const v = g.viewFor(b);
assert.ok(!('hand' in v.players[0]));
// restore from JSON
const g2 = Game.restore(JSON.parse(JSON.stringify(g)));
assert.equal(g2.players.length, 3);
console.log('all tests passed');
