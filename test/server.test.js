const test = require('node:test');
const assert = require('node:assert');
const WebSocket = require('ws');
const { server, wss } = require('../server');

function client(port) {
  const ws = new WebSocket(`ws://localhost:${port}/ws`);
  const inbox = [];
  const waiters = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    inbox.push(m);
    for (const w of waiters.slice()) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
  });
  return {
    ws, inbox,
    open: () => new Promise((r) => ws.once('open', r)),
    send: (o) => ws.send(JSON.stringify(o)),
    wait(pred, ms = 4000) {
      const found = inbox.slice().reverse().find(pred);
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        waiters.push({ pred, resolve });
        setTimeout(() => reject(new Error('timeout waiting for message')), ms);
      });
    },
    next(pred, ms = 4000) {
      return new Promise((resolve, reject) => {
        waiters.push({ pred, resolve });
        setTimeout(() => reject(new Error('timeout waiting for message')), ms);
      });
    },
  };
}

test('online lobby: join by code, moderated chat, full game with a bot', { timeout: 60000 }, async () => {
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  try {
    const a = client(port); await a.open();
    a.send({ type: 'create', name: 'Anne' });
    const joined = await a.wait((m) => m.type === 'joined');
    assert.match(joined.code, /^[A-Z]{6}$/);

    const b = client(port); await b.open();
    b.send({ type: 'join', code: 'ZZZZZZ', name: 'Bonny' });
    await b.wait((m) => m.type === 'error');
    b.send({ type: 'join', code: joined.code.toLowerCase(), name: 'Bonny' });
    await b.wait((m) => m.type === 'joined');

    // Chat is moderated before anyone sees it.
    b.send({ type: 'chat', text: 'ahoy you sh1t pirate' });
    const chat = await a.wait((m) => m.type === 'chat' && m.msg.name === 'Bonny');
    assert.deepStrictEqual(chat.msg.parts, [{ text: 'ahoy you ' }, { blur: 4 }, { text: ' pirate' }]);

    a.send({ type: 'settings', autoCall: false });
    a.send({ type: 'addBot' });
    await a.wait((m) => m.type === 'state' && m.members.length === 3 && !m.settings.autoCall);
    b.send({ type: 'start' }); // not host: ignored
    a.send({ type: 'start' });
    await b.wait((m) => m.type === 'state' && m.phase === 'setup');

    const G = require('../shared/game');
    a.send({ type: 'grid', grid: G.randomGrid(), ready: true });
    b.send({ type: 'grid', grid: G.randomGrid(), ready: true });
    let st = await a.wait((m) => m.type === 'state' && m.phase === 'game');
    assert.ok(st.game.myGrid && st.game.grids === null);

    // Play: host calls; each human answers prompts with their first option.
    const players = [a, b];
    for (let guard = 0; guard < 400; guard++) {
      st = a.inbox.filter((m) => m.type === 'state').pop();
      if (st.game.phase === 'over') break;
      for (const c of players) {
        const v = c.inbox.filter((m) => m.type === 'state').pop();
        const g = v && v.game;
        if (!g) continue;
        if (g.myPending && !g.myPending.chosen) c.send({ type: 'decide', target: g.players.find((p) => p.id !== v.youId).id });
        if (g.phase === 'choosing' && g.chooserId === v.youId) c.send({ type: 'choose', idx: [...Array(49).keys()].find((i) => !g.called.includes(i)) });
      }
      if (st.game.phase === 'ready') a.send({ type: 'call' });
      await a.next((m) => m.type === 'state', 3000).catch(() => {});
    }
    st = a.inbox.filter((m) => m.type === 'state').pop();
    assert.strictEqual(st.game.phase, 'over');
    assert.strictEqual(st.game.called.length, 49);
    assert.strictEqual(Object.keys(st.game.grids).length, 3);
    a.ws.close(); b.ws.close();
  } finally {
    for (const c of wss.clients) c.terminate();
    server.close();
  }
});
