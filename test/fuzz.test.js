// Random games with random actions, disconnects and rejoins. After every
// action the game must still make sense, and every game must finish.
const assert = require('assert');
const Game = require('../js/game.js');
let seed = 12345;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pick = (a) => a[Math.floor(rnd() * a.length)];

function check(g) {
  const ids = new Set();
  for (const p of g.players) {
    assert.ok(!ids.has(p.id)); ids.add(p.id);
    assert.ok(p.jokers.length <= 5, 'too many jokers');
    assert.equal(new Set(p.jokers).size, p.jokers.length, 'duplicate joker');
    assert.ok(p.points >= 0);
    assert.ok((p.coins || 0) >= 0, 'coins never negative');
    if (g.phase === 'play') {
      assert.ok(p.hand.length <= 8);
      assert.ok(p.handsLeft >= 0 && p.handsLeft <= 1 && p.discardsLeft >= 0 && p.discardsLeft <= g.settings.discards);
      assert.ok(g.handNo <= g.handsInRound(), 'too many hands in a round');
      if (!p.out && p.handsLeft > 0) assert.equal(p.hand.length, 8, 'hand not refilled');
      const cardIds = p.hand.map((c) => c.id);
      assert.equal(new Set(cardIds).size, cardIds.length, 'duplicate card in hand');
    }
  }
  assert.ok(['lobby', 'play', 'reveal', 'draft', 'over'].includes(g.phase));
  if (g.phase === 'over') assert.equal(g.winners.length, 1, 'game over needs exactly one winner');
  if (g.sudden) assert.ok(g.sudden.length >= 2 || g.phase === 'over' || g.winners.length);
  for (const p of g.players) { const v = g.viewFor(p.id); assert.ok(v.me); JSON.stringify(v); }
}

let games = 0, sudden = 0, drops = 0, skips = 0, totalActions = 0;
for (let n = 0; n < 1500; n++) {
  const g = new Game({ rnd });
  const np = 1 + Math.floor(rnd() * 4);
  const names = ['A', 'B', 'C', 'D'].slice(0, np);
  const ids = names.map((nm) => g.join(nm, { token: nm }).id);
  const host = ids[0];
  g.act(host, { t: 'settings', settings: { target: pick([1, 2, 3, 5]), hands: pick([1, 2, 3, 5]), discards: pick([1, 2, 3, 4]) } });
  g.act(host, { t: 'start' });
  let steps = 0, sawSudden = false;
  while (g.phase !== 'over' && steps < 5000) {
    steps++; totalActions++;
    const live = g.players.filter((p) => p.connected);
    const p = pick(g.players);
    const r = rnd();
    if (r < 0.01 && p.id !== host && p.connected) g.setConnected(p.id, false);
    else if (r < 0.03 && !p.connected) { const j = g.join(p.name, { token: p.name }); assert.equal(j.id, p.id); }
    else if (r < 0.035 && g.players.some((q) => !q.connected)) { g.act(host, { t: 'dropOffline' }); drops++; }
    else if (r < 0.045 && g.players.some((q) => !q.connected)) { assert.equal(g.act(host, { t: 'skipOffline' }), null); skips++; }
    else if (!p.connected) { /* offline players do nothing */ }
    else if (g.phase === 'play' && p.handsLeft > 0) {
      const k = 1 + Math.floor(rnd() * 5);
      const cards = p.hand.slice().sort(() => rnd() - 0.5).slice(0, k).map((c) => c.id);
      if (p.discardsLeft > 0 && rnd() < 0.3) assert.equal(g.act(p.id, { t: 'discard', ids: cards }), null);
      else assert.equal(g.act(p.id, { t: 'play', ids: cards }), null);
    } else if (g.phase === 'reveal') g.act(p.id, { t: 'continue' });
    else if (g.phase === 'draft' && !p.picked && rnd() < 0.3) {
      // reroll or gamble sometimes; refused when used up
      const r2 = rnd(); if (r2 < 0.33) g.act(p.id, { t: 'reroll' }); else if (r2 < 0.66) g.act(p.id, { t: 'gamble', index: Math.floor(rnd() * 5) }); else if (r2 < 0.8) g.act(p.id, { t: 'shopReroll' }); else g.act(p.id, { t: 'buy', index: Math.floor(rnd() * 4), replace: rnd() < 0.5 ? Math.floor(rnd() * 5) : undefined });
    } else if (g.phase === 'draft' && !p.picked) {
      const i = rnd() < 0.2 ? -1 : p.offers.findIndex((o) => o.kind !== 'joker' || !p.jokers.includes(o.id));
      const stay = rnd() < 0.5;
      assert.equal(g.act(p.id, { t: 'pick', index: i, stay, replace: rnd() < 0.5 ? Math.floor(rnd() * 5) : undefined }) === null || p.jokers.length >= 5, true);
      if (stay && rnd() < 0.5) g.act(p.id, { t: 'buy', index: Math.floor(rnd() * 4) });
      if (stay || rnd() < 0.3) g.act(p.id, { t: 'done' });
    } else {
      // junk actions must be refused without breaking anything
      g.act(p.id, pick([{ t: 'play', ids: [999] }, { t: 'pick', index: 7 }, { t: 'start' }, { t: 'again' }, { t: 'bogus' }, { t: 'discard', ids: [] }]));
    }
    if (g.sudden) sawSudden = true;
    // if everyone but the host is offline in play, the host removes them (what a real host would do)
    if (steps % 200 === 0 && g.players.some((q) => !q.connected)) g.act(host, { t: 'dropOffline' });
    check(g);
  }
  assert.equal(g.phase, 'over', `game ${n} did not finish (${g.phase}, ${steps} steps)`);
  const w = g.player(g.winners[0]);
  assert.ok(w, 'winner still in game');
  assert.ok(w.points >= g.settings.target || g.players.length === 1 || sawSudden, 'winner reached target');
  const top = Math.max(...g.players.map((q) => q.points));
  assert.equal(w.points, top, 'winner has the most points');
  assert.equal(g.players.filter((q) => q.points === top).length, 1, 'winner is unique on points');
  games++; if (sawSudden) sudden++;
}
console.log(`fuzz: ${games} games, ${totalActions} actions, ${sudden} with sudden death, ${drops} drops, ${skips} carry-ons, all pass`);
