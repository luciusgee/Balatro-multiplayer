// Edge cases in game flow: ties, disconnects, rejoin, full joker slots, restart.
const assert = require('assert');
const Game = require('../js/game.js');
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const playAll = (g, id) => { const p = g.player(id); while (p.handsLeft > 0) assert.equal(g.act(id, { t: 'play', ids: p.hand.slice(0, 5).map((x) => x.id) }), null); };
const rigHand = (g, id, cards) => { g.player(id).hand = cards.map((c, i) => ({ id: 900 + i, ...c })); };

// --- validation
let g = new Game({ rnd });
const A = g.join('A', { token: 't1' }).id, B = g.join('B', { token: 't2' }).id;
g.act(A, { t: 'settings', settings: { target: 2, wins: 1, discards: 3 } });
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

// --- both reach target on a tie: sudden death
rigHand(g, A, [{ r: 14, s: 'S' }]); rigHand(g, B, [{ r: 14, s: 'H' }]);
g.act(A, { t: 'play', ids: [900] }); g.act(B, { t: 'play', ids: [900] });
assert.equal(g.winners.length, 0);
g.act(A, { t: 'continue' }); g.act(B, { t: 'continue' });
assert.equal(g.phase, 'play');
assert.deepEqual(g.sudden.sort(), [A, B].sort());
// A wins sudden death -> game over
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
g.act(H, { t: 'settings', settings: { target: 3, wins: 1, discards: 3 } });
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
assert.equal(g.phase, 'draft', 'waits for the offline player to pick');
assert.equal(g.act(P, { t: 'skipOffline' }), 'Only the host can do that');
g.join('Pat', { token: 'p' });
assert.equal(g.act(P, { t: 'pick', index: 0, replace: 0 }), null, 'back online, still gets their pick');
assert.equal(g.phase, 'play');
assert.equal(g.player(P).hand.length, 8);

// --- full joker slots require a replacement; level ups stack
g = new Game({ rnd });
const J = g.join('J').id;
g.act(J, { t: 'settings', settings: { target: 20, wins: 1, discards: 3 } });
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
// --- everyone has their own deck: hands differ
{
  const g = new Game({ rnd });
  const d1 = g.join('D1').id, d2 = g.join('D2').id;
  g.act(d1, { t: 'start' });
  const key = (id) => g.player(id).hand.map((c) => c.id).sort().join();
  assert.notEqual(key(d1), key(d2), 'players should get different hands');
  assert.equal(g.player(d1).deck.length, 44); assert.equal(g.player(d2).deck.length, 44);
}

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
assert.equal(g2.players.length, g.players.length);
assert.equal(g2.phase, g.phase);
console.log('flow: all pass');

// --- sudden death
{
  const g = new Game({ rnd });
  const a = g.join('A').id, b = g.join('B').id, c = g.join('C').id;
  g.act(a, { t: 'settings', settings: { target: 1, wins: 1, discards: 3 } });
  g.act(a, { t: 'start' });
  const rig = (id, cards) => { g.player(id).hand = cards.map((x, i) => ({ id: 900 + i, ...x })); };
  const go = (id) => assert.equal(g.act(id, { t: 'play', ids: [900] }), null);
  const contAll = () => { for (const id of [a, b, c]) g.act(id, { t: 'continue' }); };
  // A and B tie on the winning score
  rig(a, [{ r: 14, s: 'S' }]); rig(b, [{ r: 14, s: 'H' }]); rig(c, [{ r: 2, s: 'H' }]);
  go(a); go(b); go(c);
  assert.deepEqual(g.sudden.sort(), [a, b].sort());
  assert.equal(g.winners.length, 0);
  assert.deepEqual(g.reveal.suddenNext.sort(), [a, b].sort());
  contAll();
  assert.equal(g.phase, 'play', 'no rewards before sudden death');
  assert.equal(g.player(c).out, true);
  assert.equal(g.player(c).handsLeft, 0);
  assert.equal(g.viewFor(c).players.find((p) => p.id === c).status, 'watching');
  assert.ok(g.act(c, { t: 'play', ids: [1] }), 'watcher cannot play');
  // sudden death tie again
  rig(a, [{ r: 10, s: 'S' }]); rig(b, [{ r: 10, s: 'H' }]);
  go(a); go(b);
  assert.equal(g.phase, 'reveal');
  assert.equal(g.reveal.results.length, 2, 'only sudden death players shown');
  assert.equal(g.reveal.sudden, true);
  assert.deepEqual(g.sudden.sort(), [a, b].sort());
  contAll();
  // B wins sudden death
  rig(a, [{ r: 3, s: 'S' }]); rig(b, [{ r: 13, s: 'H' }]);
  go(a); go(b);
  assert.deepEqual(g.winners, [b]);
  assert.equal(g.sudden, null);
  assert.equal(g.player(b).points, 2);
  contAll();
  assert.equal(g.phase, 'over');
  // restart clears it all
  g.act(a, { t: 'again' });
  g.act(a, { t: 'start' });
  assert.equal(g.player(c).out, false);
  assert.equal(g.player(c).hand.length, 8);
}
// --- sudden death player removed: the other one wins
{
  const g = new Game({ rnd });
  const a = g.join('A').id, b = g.join('B').id;
  g.act(a, { t: 'settings', settings: { target: 1, wins: 1, discards: 3 } });
  g.act(a, { t: 'start' });
  g.player(a).hand = [{ id: 900, r: 14, s: 'S' }]; g.player(b).hand = [{ id: 900, r: 14, s: 'H' }];
  g.act(a, { t: 'play', ids: [900] }); g.act(b, { t: 'play', ids: [900] });
  g.act(a, { t: 'continue' }); g.act(b, { t: 'continue' });
  assert.equal(g.phase, 'play');
  g.setConnected(b, false);
  assert.equal(g.phase, 'play', 'just offline: wait for them');
  g.act(a, { t: 'dropOffline' });
  assert.deepEqual(g.winners, [a]);
  assert.equal(g.phase, 'over');
}
// --- three-way tie for the game: all three in sudden death
{
  const g = new Game({ rnd });
  const ids = ['A', 'B', 'C'].map((n) => g.join(n).id);
  g.act(ids[0], { t: 'settings', settings: { target: 1, wins: 1, discards: 3 } });
  g.act(ids[0], { t: 'start' });
  ids.forEach((id) => { g.player(id).hand = [{ id: 900, r: 9, s: 'S' }]; });
  ids.forEach((id) => g.act(id, { t: 'play', ids: [900] }));
  assert.equal(g.sudden.length, 3);
  ids.forEach((id) => g.act(id, { t: 'continue' }));
  assert.ok(ids.every((id) => !g.player(id).out));
}
// --- the player who loses a round can still go on to win (points race)
{
  const g = new Game({ rnd });
  const a = g.join('A').id, b = g.join('B').id;
  g.act(a, { t: 'settings', settings: { target: 2, wins: 1, discards: 3 } });
  g.act(a, { t: 'start' });
  const round = (wa) => {
    g.player(a).hand = [{ id: 900, r: wa ? 14 : 2, s: 'S' }]; g.player(b).hand = [{ id: 900, r: wa ? 2 : 14, s: 'H' }];
    g.act(a, { t: 'play', ids: [900] }); g.act(b, { t: 'play', ids: [900] });
    g.act(a, { t: 'continue' }); g.act(b, { t: 'continue' });
    if (g.phase === 'draft') { g.act(a, { t: 'pick', index: -1 }); g.act(b, { t: 'pick', index: -1 }); }
  };
  round(true); round(false); assert.equal(g.sudden, null); assert.equal(g.phase, 'play');
  round(false); assert.deepEqual(g.winners, [b]); assert.equal(g.phase, 'over');
}
// --- everyone gets their own reward choices, never a joker they own
{
  const g = new Game({ rnd });
  const a = g.join('A').id, b = g.join('B').id, c = g.join('C').id;
  g.act(a, { t: 'settings', settings: { target: 9, wins: 1, discards: 3 } });
  g.act(a, { t: 'start' });
  let differed = 0;
  for (let r = 0; r < 6; r++) {
    for (const id of [a, b, c]) g.act(id, { t: 'play', ids: [g.player(id).hand[0].id] });
    for (const id of [a, b, c]) g.act(id, { t: 'continue' });
    if (g.phase !== 'draft') break;
    const key = (id) => g.player(id).offers.map((o) => o.kind + o.id).join();
    if (key(a) !== key(b) || key(b) !== key(c)) differed++;
    for (const id of [a, b, c]) {
      const p = g.player(id);
      assert.equal(p.offers.length, 3);
      assert.ok(p.offers.every((o) => o.kind !== 'joker' || !p.jokers.includes(o.id)), 'offered a joker already owned');
      assert.equal(g.act(id, { t: 'pick', index: 0, replace: 0 }), null);
      assert.equal(new Set(p.jokers).size, p.jokers.length, 'no duplicate jokers');
    }
  }
  assert.ok(differed > 0, 'players should get different reward choices');
}
// --- carry on without a dropped player: they stay in, miss the turn
{
  const g = new Game({ rnd });
  const a = g.join('A').id, b = g.join('B').id, c = g.join('C').id;
  g.act(a, { t: 'settings', settings: { target: 5, wins: 1, discards: 3 } });
  g.act(a, { t: 'start' });
  g.act(a, { t: 'play', ids: [g.player(a).hand[0].id] });
  g.act(b, { t: 'play', ids: [g.player(b).hand[0].id] });
  g.setConnected(c, false);
  assert.equal(g.phase, 'play');
  g.act(a, { t: 'skipOffline' });
  assert.equal(g.phase, 'reveal');
  assert.equal(g.reveal.results.find((r) => r.id === c).score, 0);
  assert.equal(g.players.length, 3, 'still in the game');
  g.act(a, { t: 'continue' }); g.act(b, { t: 'continue' });
  assert.equal(g.phase, 'draft');
  g.act(a, { t: 'pick', index: 0 }); g.act(b, { t: 'pick', index: 0 });
  assert.equal(g.phase, 'draft', 'waiting on C');
  g.act(a, { t: 'skipOffline' });
  assert.equal(g.phase, 'play');
  g.join('C');
  assert.equal(g.player(c).hand.length, 8, 'C back in for the next round');
  assert.equal(g.player(c).handsLeft, 1);
}

// --- rounds are first to 2 hand wins; discards last the round
{
  const g = new Game({ rnd });
  const a = g.join('A').id, b = g.join('B').id;
  assert.deepEqual(g.settings, { target: 3, wins: 2, discards: 3 }, 'defaults');
  g.act(a, { t: 'start' });
  const A = g.player(a), B = g.player(b);
  const best = (p) => p.hand.slice().sort((x, y) => y.r - x.r).slice(0, 1).map((c) => c.id); // one high card
  // hand 1: A discards twice, then both play. Make A win by playing a better hand.
  assert.equal(g.act(a, { t: 'discard', ids: [A.hand[0].id] }), null);
  assert.equal(g.act(a, { t: 'discard', ids: [A.hand[0].id] }), null);
  assert.equal(A.discardsLeft, 1);
  const keep = A.hand.slice(5).map((c) => c.id);
  g.act(a, { t: 'play', ids: A.hand.slice(0, 5).map((c) => c.id) });
  assert.equal(g.act(a, { t: 'play', ids: [A.hand[0].id] }), 'You have played this hand');
  assert.equal(g.act(a, { t: 'discard', ids: [A.hand[0].id] }), 'You have played this hand');
  keep.forEach((id) => assert.ok(A.hand.some((c) => c.id === id), 'unplayed cards stay in hand'));
  g.act(b, { t: 'play', ids: best(B) });
  assert.equal(g.phase, 'reveal');
  assert.equal(g.reveal.hand, 1);
  const w1 = g.reveal.winners;
  assert.equal(g.reveal.roundOver, false, 'one hand win is not enough');
  g.act(a, { t: 'continue' }); g.act(b, { t: 'continue' });
  assert.equal(g.phase, 'play', 'next hand, no rewards yet');
  assert.equal(g.round, 1);
  assert.equal(g.handNo, 2);
  assert.equal(A.discardsLeft, 1, 'discards carry over to the next hand');
  assert.equal(A.hand.length, 8);
  // keep playing hands until someone has 2 wins
  let hands = 1;
  while (g.phase !== 'draft') {
    for (const id of [a, b]) { const p = g.player(id); g.act(id, { t: 'play', ids: p.hand.slice(0, 1 + (id === a ? 4 : 0)).map((c) => c.id) }); }
    assert.equal(g.phase, 'reveal');
    hands++;
    const done = g.reveal.roundOver;
    if (done) assert.ok(g.reveal.roundWinners.every((id) => g.player(id).handWins >= 2));
    else assert.ok([A, B].every((p) => p.handWins < 2));
    g.act(a, { t: 'continue' }); g.act(b, { t: 'continue' });
    if (!done) assert.equal(g.phase, 'play');
  }
  assert.ok(hands >= 2 && hands <= 3, 'best of 3 with two players: ' + hands);
  assert.equal(A.points + B.points >= 1, true);
  g.act(a, { t: 'pick', index: -1 }); g.act(b, { t: 'pick', index: -1 });
  assert.equal(g.round, 2);
  assert.equal(g.handNo, 1);
  assert.equal(A.discardsLeft, 3, 'discards reset on a new round');
  assert.equal(A.handWins, 0);
  assert.equal(A.deck.length, 44, 'fresh deck on a new round');
  void w1;
}

// --- a long round never runs out of cards
{
  const g = new Game({ rnd });
  const a = g.join('A').id;
  g.act(a, { t: 'settings', settings: { target: 1, wins: 5, discards: 20 } });
  g.act(a, { t: 'start' });
  const A = g.player(a);
  for (let i = 0; i < 20; i++) { assert.equal(g.act(a, { t: 'discard', ids: A.hand.slice(0, 5).map((c) => c.id) }), null); assert.equal(A.hand.length, 8); }
  const ids = A.hand.map((c) => c.id);
  assert.equal(new Set(ids).size, 8);
  ids.forEach((id) => assert.ok(!A.deck.some((c) => c.id === id), 'held cards not in the new deck'));
}
console.log('sudden death + rewards + dropouts + rounds: all pass');
