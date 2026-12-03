const test = require('node:test');
const assert = require('node:assert');
const G = require('../public/game');
const { handle, setStore } = require('../server/api');
const { memoryStore } = require('../server/store');

const last = (msgs, type) => msgs.filter((m) => m.type === type).pop();

test('online lobby: join by code, moderated chat, secret info, full game with a bot', async () => {
  setStore(memoryStore());
  let now = 1_000_000;
  const call = (body) => handle(body, now);

  const created = await call({ type: 'create', name: 'Anne' });
  const ja = last(created, 'joined');
  assert.match(ja.code, /^[A-Z]{6}$/);
  const A = { code: ja.code, token: ja.token };

  assert.strictEqual(last(await call({ type: 'join', code: 'ZZZZZZ', name: 'Bonny' }), 'error').type, 'error');
  const jb = last(await call({ type: 'join', code: ja.code.toLowerCase(), name: 'Bonny' }), 'joined');
  const B = { code: jb.code, token: jb.token };

  // Chat is moderated before anyone sees it.
  await call({ type: 'chat', text: 'ahoy you sh1t pirate', ...B });
  const hist = last(await call({ type: 'poll', ...A }), 'chatHistory').messages;
  const bonny = hist.find((m) => m.name === 'Bonny');
  assert.deepStrictEqual(bonny.parts, [{ text: 'ahoy you ' }, { blur: 4 }, { text: ' pirate' }]);
  // Only new lines come back once the client says what it has seen.
  const since = hist[hist.length - 1].id;
  await call({ type: 'chat', text: 'ahoy!', ...A });
  const fresh = (await call({ type: 'poll', chatSince: since, ...B })).filter((m) => m.type === 'chat');
  assert.strictEqual(fresh.length, 1);

  await call({ type: 'settings', autoCall: true, callDelay: 2, ...A });
  await call({ type: 'addBot', ...A });
  await call({ type: 'start', ...B }); // not host: ignored
  assert.strictEqual(last(await call({ type: 'poll', ...B }), 'state').phase, 'lobby');
  await call({ type: 'start', ...A });
  await call({ type: 'grid', grid: G.randomGrid(), ready: true, ...A });
  const st = last(await call({ type: 'grid', grid: G.randomGrid(), ready: true, ...B }), 'state');
  assert.strictEqual(st.phase, 'game');
  assert.strictEqual(st.game.grids, null);

  // Play: time moves on; humans answer prompts; the server calls squares by itself.
  let state;
  for (let i = 0; i < 2000; i++) {
    now += 700;
    for (const P of [A, B]) {
      state = last(await call({ type: 'poll', ...P }), 'state');
      const g = state.game;
      for (const p of g.players) if (p.id !== state.youId && g.phase !== 'over') assert.strictEqual(p.cash, null, 'others\' cash is hidden');
      if (g.myPending && !g.myPending.chosen) await call({ type: 'decide', target: g.players.find((p) => p.id !== state.youId).id, ...P });
      if (g.phase === 'choosing' && g.chooserId === state.youId) await call({ type: 'choose', idx: [...Array(49).keys()].find((x) => !g.called.includes(x)), ...P });
    }
    if (state.game.phase === 'over') break;
  }
  assert.strictEqual(state.game.phase, 'over');
  assert.strictEqual(state.game.called.length, 49);
  assert.strictEqual(Object.keys(state.game.grids).length, 3);
  assert.ok(state.game.players.every((p) => p.cash !== null), 'everything is revealed at the end');
});

test('a player who disconnects is put on autopilot; kicked players are told', async () => {
  setStore(memoryStore());
  let now = 5_000_000;
  const call = (body) => handle(body, now);
  const ja = last(await call({ type: 'create', name: 'Anne' }), 'joined');
  const jb = last(await call({ type: 'join', code: ja.code, name: 'Bonny' }), 'joined');
  const jc = last(await call({ type: 'join', code: ja.code, name: 'Cal' }), 'joined');
  const A = { code: ja.code, token: ja.token };
  await call({ type: 'kick', id: jc.id, ...A });
  assert.deepStrictEqual(await call({ type: 'poll', code: ja.code, token: jc.token }), [{ type: 'left', reason: 'kicked' }]);

  await call({ type: 'settings', autoCall: true, callDelay: 2, ...A });
  await call({ type: 'start', ...A });
  await call({ type: 'grid', grid: G.randomGrid(), ready: true, ...A });
  // Bonny never places a map and goes quiet: after a while a random map is used.
  now += 20000;
  let st = last(await call({ type: 'poll', ...A }), 'state');
  assert.strictEqual(st.phase, 'game');
  assert.ok(!st.members.find((m) => m.id === jb.id).connected);
  // Anne alone keeps polling; Bonny's turns are taken for her and the game ends.
  for (let i = 0; i < 1000 && st.game.phase !== 'over'; i++) {
    now += 1500;
    st = last(await call({ type: 'poll', ...A }), 'state');
    const g = st.game;
    if (g.myPending && !g.myPending.chosen) await call({ type: 'decide', target: jb.id, ...A });
    if (g.phase === 'choosing' && g.chooserId === st.youId) await call({ type: 'choose', idx: [...Array(49).keys()].find((x) => !g.called.includes(x)), ...A });
  }
  assert.strictEqual(st.game.phase, 'over');
});
