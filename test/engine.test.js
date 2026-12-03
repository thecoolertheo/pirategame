const test = require('node:test');
const assert = require('node:assert');
const G = require('../public/game');

test('the item bag has exactly 49 items', () => {
  assert.strictEqual(G.bag().length, 49);
  assert.ok(G.validGrid(G.randomGrid()));
  assert.ok(!G.validGrid(G.bag().slice(0, -1).concat(['M5000'])));
});

test('completeGrid keeps placed items and fills the rest', () => {
  const partial = new Array(49).fill(null);
  partial[0] = 'ROB'; partial[48] = 'M5000';
  const g = G.completeGrid(partial);
  assert.ok(G.validGrid(g));
  assert.strictEqual(g[0], 'ROB');
  assert.strictEqual(g[48], 'M5000');
});

function gridWith(map) {
  // Put the given items at the given squares, rest random-but-valid.
  const partial = new Array(49).fill(null);
  for (const [i, id] of Object.entries(map)) partial[i] = id;
  return G.completeGrid(partial);
}

test('rob, shield and mirror', () => {
  const s = G.createGame([
    { id: 'a', name: 'A', grid: gridWith({ 0: 'M5000', 1: 'ROB' }) },
    { id: 'b', name: 'B', grid: gridWith({ 0: 'M3000', 1: 'M200' }) },
  ]);
  G.callSquare(s, 0);
  assert.strictEqual(s.players[0].cash, 5000);
  assert.strictEqual(s.players[1].cash, 3000);
  G.callSquare(s, 1);
  assert.strictEqual(s.phase, 'deciding');
  assert.ok(G.decide(s, 'a', 'a')); // cannot target yourself
  assert.strictEqual(G.decide(s, 'a', 'b'), null);
  assert.strictEqual(s.players[0].cash, 8200);
  assert.strictEqual(s.players[1].cash, 0);
  assert.strictEqual(s.phase, 'ready');
});

test('mirror reflects a kill', () => {
  const s = G.createGame([
    { id: 'a', name: 'A', grid: gridWith({ 0: 'M5000', 1: 'KILL' }) },
    { id: 'b', name: 'B', grid: gridWith({ 0: 'MIRROR', 1: 'M200' }) },
  ]);
  G.callSquare(s, 0);
  G.callSquare(s, 1);
  G.decide(s, 'a', 'b');
  assert.strictEqual(s.players[0].cash, 0, 'attacker killed by reflection');
  assert.strictEqual(s.players[1].cash, 200);
  assert.strictEqual(s.players[1].mirrors, 0);
});

test('bank protects gold; double, bomb, skull', () => {
  const s = G.createGame([{ id: 'a', name: 'A', grid: gridWith({ 0: 'M1000', 1: 'DOUBLE', 2: 'BANK', 3: 'M3000', 4: 'SKULL', 5: 'BOMB' }) }]);
  for (let i = 0; i < 6; i++) G.callSquare(s, i);
  const a = s.players[0];
  assert.strictEqual(a.bank, 2000);
  assert.strictEqual(a.cash, 0);
});

test('choose next square, then a full game finishes', () => {
  const s = G.createGame([
    { id: 'a', name: 'A', grid: gridWith({ 0: 'CHOOSE' }) },
    { id: 'b', name: 'B', bot: true },
    { id: 'c', name: 'C', bot: true },
  ]);
  G.callSquare(s, 0);
  if (s.phase === 'deciding') for (const id of Object.keys(s.pending)) G.autoDecide(s, id);
  assert.strictEqual(s.phase, 'choosing');
  assert.ok(G.choose(s, 'b', 5), 'only the chooser may choose');
  assert.strictEqual(G.choose(s, 'a', 10), null);
  assert.strictEqual(s.current, 10);
  let guard = 0;
  while (s.phase !== 'over' && guard++ < 500) {
    if (s.phase === 'deciding') {
      for (const id of Object.keys(s.pending)) if (!s.pending[id].target) G.autoDecide(s, id);
    } else if (s.phase === 'choosing') G.choose(s, s.chooser, G.randomSquare(s));
    else if (s.phase === 'ready') G.callSquare(s, G.randomSquare(s));
  }
  assert.strictEqual(s.phase, 'over');
  assert.strictEqual(s.called.length, 49);
  const v = G.publicView(s, 'a');
  assert.strictEqual(v.results.length, 3);
});

test('other players grids are hidden until the end', () => {
  const s = G.createGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
  const v = G.publicView(s, 'a');
  assert.strictEqual(v.grids, null);
  assert.ok(!JSON.stringify(v.players).includes('grid'));
});

test('cash, bank, defences and private events are secret until the end', () => {
  const s = G.createGame([
    { id: 'a', name: 'A', grid: gridWith({ 0: 'M5000', 1: 'BANK', 2: 'SHIELD', 3: 'ROB' }) },
    { id: 'b', name: 'B', grid: gridWith({ 0: 'M3000', 1: 'M1000', 2: 'M200', 3: 'M200' }) },
  ]);
  for (let i = 0; i < 4; i++) G.callSquare(s, i);
  G.decide(s, 'a', 'b');
  const vb = G.publicView(s, 'b');
  const a = vb.players.find((p) => p.id === 'a');
  assert.strictEqual(a.cash, null);
  assert.strictEqual(a.bank, null);
  assert.strictEqual(a.shields, null);
  assert.strictEqual(a.lastItem, null);
  assert.ok(a.secret);
  const text = vb.log.map((l) => l.text).join('\n');
  assert.ok(!/banks|Shield|5,000|finds 5,000/.test(text), text);
  assert.ok(text.includes('A robs B!'), 'robs are public');
  assert.ok(text.includes('took 4,400 gold'), 'the victim learns how much was taken');
  // A third party would not see the amount.
  const own = vb.players.find((p) => p.id === 'b');
  assert.strictEqual(own.cash, 0);
});
