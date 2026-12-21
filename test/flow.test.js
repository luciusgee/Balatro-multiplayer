// Edge cases in game flow: ties, disconnects, rejoin, full joker slots, restart.
const assert = require('assert');
const Game = require('../js/game.js');
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const playAll = (g, id) => { const p = g.player(id); while (p.handsLeft > 0) assert.equal(g.act(id, { t: 'play', ids: p.hand.slice(0, 5).map((x) => x.id) }), null); };
const rigHand = (g, id, cards) => { g.player(id).hand = cards.map((c, i) => ({ id: 900 + i, ...c })); };

// --- validation
let g = new Game({ rnd });
const A = g.join('A', { token: 't1' }).id, B = g.join('B', { token: 't2' }).id;
g.act(A, { t: 'settings', settings: { target: 2, hands: 1, discards: 3 } });
g.act(A, { t: 'start' });
assert.equal(g.player(A).discardsLeft, 3);
const hA = g.player(A).hand;
assert.ok(g.act(A, { t: 'play', ids: [] }));
assert.ok(g.act(A, { t: 'play', ids: hA.slice(0, 6).map((c) => c.id) }));
assert.ok(g.act(A, { t: 'play', ids: [hA[0].id, hA[0].id] }));
assert.ok(g.act(A, { t: 'play', ids: [12345] }));
for (let i = 0; i < 3; i++) assert.equal(g.act(A, { t: 'discard', ids: [g.player(A).hand[0].id] }), null);
assert.equal(g.act(A, { t: 'discard', ids: [g.player(A).hand[0].id] }), 'No discards left');
assert.equal(g.player(A).hand.length, 8);

// --- tie: both get a point
rigHand(g, A, [{ r: 14, s: 'S' }]);
rigHand(g, B, [{ r: 14, s: 'H' }]);
g.act(A, { t: 'play', ids: [900] });
assert.equal(g.phase, 'play');
g.act(B, { t: 'play', ids: [900] });
assert.equal(g.phase, 'reveal');
assert.deepEqual(g.reveal.winners.sort(), [A, B].sort());
assert.equal(g.player(A).points, 1); assert.equal(g.player(B).points, 1);
g.act(A, { t: 'continue' }); g.act(B, { t: 'continue' });
assert.equal(g.phase, 'draft');
assert.equal(g.player(A).offers.length, 3);
g.act(A, { t: 'pick', index: -1 }); g.act(B, { t: 'pick', index: -1 });

// --- both reach target on a tie: no winner, game continues
rigHand(g, A, [{ r: 14, s: 'S' }]); rigHand(g, B, [{ r: 14, s: 'H' }]);
g.act(A, { t: 'play', ids: [900] }); g.act(B, { t: 'play', ids: [900] });
assert.equal(g.winners.length, 0);
g.act(A, { t: 'continue' }); g.act(B, { t: 'continue' });
assert.equal(g.phase, 'draft');
g.act(A, { t: 'pick', index: -1 }); g.act(B, { t: 'pick', index: -1 });
// A wins outright -> game over
rigHand(g, A, [{ r: 14, s: 'S' }, { r: 14, s: 'H' }]); rigHand(g, B, [{ r: 2, s: 'H' }]);
g.act(A, { t: 'play', ids: [900, 901] }); g.act(B, { t: 'play', ids: [900] });
assert.deepEqual(g.winners, [A]);
g.act(A, { t: 'continue' }); g.act(B, { t: 'continue' });
assert.equal(g.phase, 'over');
// restart keeps players, resets points
assert.ok(g.act(B, { t: 'again' }));
g.act(A, { t: 'again' });
assert.equal(g.phase, 'lobby');
assert.equal(g.player(B).points, 0);
assert.equal(g.round, 0);

// --- disconnects and rejoin
g = new Game({ rnd });
const H = g.join('Host', { token: 'h' }).id, P = g.join('Pat', { token: 'p' }).id, Q = g.join('Quin', { token: 'q' }).id;
assert.ok(g.join('Zed').id);
assert.equal(g.join('Five').error, 'Room is full (4 players max)');
g.setConnected(g.players[3].id, false); // leaving the lobby frees the seat
assert.equal(g.players.length, 3);
g.act(H, { t: 'settings', settings: { target: 3, hands: 2, discards: 3 } });
g.act(H, { t: 'start' });
assert.ok(g.join('Newbie').error, 'no new players mid game');
assert.ok(g.join('pat', { token: 'other' }).error, 'name taken while connected');
assert.equal(g.join('pat', { token: 'p' }).id, P, 'same device reclaims seat');
g.setConnected(Q, false);
assert.equal(g.join('Quin').id, Q, 'offline seat can be rejoined');
g.setConnected(Q, false);
playAll(g, H); playAll(g, P);
assert.equal(g.phase, 'play', 'waits for the offline player');
assert.equal(g.act(P, { t: 'dropOffline' }), 'Only the host can remove players');
g.act(H, { t: 'dropOffline' });
assert.equal(g.phase, 'reveal');
assert.equal(g.players.length, 2);
// someone disconnecting during reveal/draft does not block
g.act(H, { t: 'continue' });
g.setConnected(P, false);
assert.equal(g.phase, 'draft');
g.act(H, { t: 'pick', index: -1 });
assert.equal(g.phase, 'play', 'offline player skipped in draft');
g.join('Pat', { token: 'p' });
assert.equal(g.player(P).hand.length, 8);

// --- full joker slots require a replacement; level ups stack
g = new Game({ rnd });
const J = g.join('J').id;
g.act(J, { t: 'settings', settings: { target: 20, hands: 1, discards: 3 } });
g.act(J, { t: 'start' });
const pj = g.player(J);
pj.jokers = ['tip_jar', 'chip_stack', 'ruby', 'clover', 'pebble'];
playAll(g, J); g.act(J, { t: 'continue' });
assert.equal(g.phase, 'draft');
pj.offers = [{ kind: 'joker', id: 'wildfire' }, { kind: 'level', id: 'flush' }, { kind: 'joker', id: 'glass_cannon' }];
assert.ok(g.act(J, { t: 'pick', index: 0 }), 'needs replace when full');
assert.equal(g.act(J, { t: 'pick', index: 0, replace: 1 }), null);
assert.deepEqual(pj.jokers, ['tip_jar', 'ruby', 'clover', 'pebble', 'wildfire']);
assert.equal(g.phase, 'play');
playAll(g, J); g.act(J, { t: 'continue' });
pj.offers = [{ kind: 'level', id: 'flush' }];
g.act(J, { t: 'pick', index: 0 });
playAll(g, J); g.act(J, { t: 'continue' });
pj.offers = [{ kind: 'level', id: 'flush' }];
g.act(J, { t: 'pick', index: 0 });
assert.equal(pj.levels.flush, 3);
// --- same deal: everyone draws the same cards
g = new Game({ rnd });
const D1 = g.join('D1').id, D2 = g.join('D2').id;
g.act(D1, { t: 'start' });
assert.deepEqual(g.player(D1).hand, g.player(D2).hand);
g.act(D1, { t: 'discard', ids: g.player(D1).hand.slice(0, 2).map((c) => c.id) });
g.act(D2, { t: 'discard', ids: g.player(D2).hand.slice(0, 2).map((c) => c.id) });
assert.deepEqual(g.player(D1).hand, g.player(D2).hand);
// --- offers never include jokers you own
const R = require('../js/logic.js');
for (let i = 0; i < 200; i++) {
  const owned = ['tip_jar', 'ruby', 'wildfire'];
  const o = R.makeOffers(3, owned, rnd);
  assert.equal(o.length, 3);
  assert.ok(o.every((x) => x.kind !== 'joker' || !owned.includes(x.id)));
  assert.equal(new Set(o.map((x) => x.kind + x.id)).size, 3);
}
// restore keeps game, drops lobby guests
const g2 = Game.restore(JSON.parse(JSON.stringify(g)));
assert.equal(g2.players.length, 2);
console.log('flow: all pass');
