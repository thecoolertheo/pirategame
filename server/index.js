'use strict';
/*
 * Pirate Game server: serves the website and runs online lobbies over WebSocket.
 * Players join a lobby with its 6-letter code.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const Game = require('../shared/game');
const { moderate, cleanName, sanitizeMessage } = require('./moderation');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const MAX_PLAYERS = 12;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O (look like 1 and 0)
const DECISION_MS = 25000;
const CHOOSE_MS = 20000;
const EMPTY_LOBBY_MS = 10 * 60 * 1000;
const BOT_NAMES = ['Calico Cat', 'One-Eyed Ola', 'Barnacle Bea', 'Salty Sam', 'Peg-Leg Pip', 'Captain Kelp', 'Mad Maggie', 'Bilge Bob', 'Long Jen', 'Squawk'];

// ---------------------------------------------------------------- static files
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };

const server = http.createServer((req, res) => {
  let urlPath;
  try { urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400).end(); return; }
  if (urlPath === '/healthz') { res.writeHead(200, { 'content-type': 'text/plain' }).end('ok'); return; }
  let file;
  if (urlPath === '/shared/game.js') file = path.join(ROOT, 'shared', 'game.js');
  else {
    file = path.normalize(path.join(PUBLIC, urlPath === '/' ? 'index.html' : urlPath));
    if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403).end(); return; }
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      // Unknown paths fall back to the app (so /?code=ABCDEF links and refreshes work).
      fs.readFile(path.join(PUBLIC, 'index.html'), (e2, html) => {
        if (e2) { res.writeHead(404).end('Not found'); return; }
        res.writeHead(200, { 'content-type': MIME['.html'] }).end(html);
      });
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' }).end(data);
  });
});

// ---------------------------------------------------------------- lobbies
const lobbies = new Map(); // code -> lobby

function newCode() {
  for (;;) {
    let c = '';
    for (let i = 0; i < 6; i++) c += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    if (!lobbies.has(c)) return c;
  }
}
const newId = () => crypto.randomBytes(6).toString('hex');

function createLobby() {
  const lobby = {
    code: newCode(), hostId: null, members: [], chat: [], phase: 'lobby', game: null,
    settings: { autoCall: true, callDelay: 4 },
    timer: null, deadline: null, emptyTimer: null, chatSeq: 0,
  };
  lobbies.set(lobby.code, lobby);
  return lobby;
}

function uniqueName(lobby, name, selfId) {
  const taken = new Set(lobby.members.filter((m) => m.id !== selfId).map((m) => m.name.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  for (let i = 2; ; i++) if (!taken.has(`${name} ${i}`.toLowerCase())) return `${name} ${i}`;
}

function addMember(lobby, { name, bot }) {
  const m = { id: newId(), token: bot ? null : crypto.randomBytes(16).toString('hex'), name: uniqueName(lobby, name), bot: !!bot, ws: null, connected: !!bot, ready: !!bot, grid: bot ? Game.randomGrid() : null, chatTimes: [] };
  lobby.members.push(m);
  if (!lobby.hostId && !bot) lobby.hostId = m.id;
  return m;
}

const humans = (lobby) => lobby.members.filter((m) => !m.bot);
const member = (lobby, id) => lobby.members.find((m) => m.id === id);

function systemChat(lobby, text) {
  const msg = { id: ++lobby.chatSeq, system: true, parts: [{ text }], ts: Date.now() };
  lobby.chat.push(msg);
  if (lobby.chat.length > 100) lobby.chat.shift();
  broadcastRaw(lobby, { type: 'chat', msg });
}

function send(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}
function broadcastRaw(lobby, obj) {
  const s = JSON.stringify(obj);
  for (const m of lobby.members) if (m.ws && m.ws.readyState === 1) m.ws.send(s);
}

function viewFor(lobby, m) {
  const game = lobby.game ? Game.publicView(lobby.game, m.id) : null;
  return {
    type: 'state',
    code: lobby.code,
    youId: m.id,
    hostId: lobby.hostId,
    isHost: lobby.hostId === m.id,
    phase: lobby.phase, // lobby | setup | game
    settings: lobby.settings,
    members: lobby.members.map((x) => ({ id: x.id, name: x.name, bot: x.bot, connected: x.connected, ready: x.ready, host: x.id === lobby.hostId })),
    myGrid: lobby.phase === 'setup' ? m.grid : game ? game.myGrid : null,
    game,
    deadlineIn: lobby.deadline ? Math.max(0, lobby.deadline - Date.now()) : null,
  };
}

function broadcast(lobby) {
  for (const m of lobby.members) if (m.ws && m.ws.readyState === 1) send(m.ws, viewFor(lobby, m));
}

function clearTimer(lobby) {
  clearTimeout(lobby.timer);
  lobby.timer = null;
  lobby.deadline = null;
}

function schedule(lobby, ms, fn, isDeadline) {
  clearTimeout(lobby.timer);
  lobby.timer = setTimeout(() => { lobby.timer = null; lobby.deadline = null; fn(); }, ms);
  lobby.deadline = isDeadline ? Date.now() + ms : null;
}

/** Decide what happens next in the game after any change. */
function advance(lobby) {
  const g = lobby.game;
  if (!g || lobby.phase !== 'game') return;
  clearTimer(lobby);
  if (g.phase === 'deciding') {
    const away = (p) => p.bot || !(member(lobby, p.id) || {}).connected; // bots stand in for disconnected players
    const botsWaiting = g.players.filter((p) => away(p) && g.pending[p.id] && !g.pending[p.id].target);
    if (botsWaiting.length) {
      schedule(lobby, 1200, () => { for (const p of botsWaiting) Game.autoDecide(g, p.id); advance(lobby); broadcast(lobby); });
    } else {
      schedule(lobby, DECISION_MS, () => {
        for (const id of Object.keys(g.pending)) if (!g.pending[id].target) {
          const p = Game.getPlayer(g, id);
          Game.autoDecide(g, id);
          systemChat(lobby, `${p.name} ran out of time, so a target was picked for them.`);
        }
        advance(lobby); broadcast(lobby);
      }, true);
    }
  } else if (g.phase === 'choosing') {
    const chooser = Game.getPlayer(g, g.chooser);
    const pick = () => { Game.choose(g, chooser.id, Game.randomSquare(g)); advance(lobby); broadcast(lobby); };
    if (chooser.bot || !(member(lobby, chooser.id) || {}).connected) schedule(lobby, 1500, pick);
    else schedule(lobby, CHOOSE_MS, pick, true);
  } else if (g.phase === 'ready') {
    if (lobby.settings.autoCall) {
      schedule(lobby, lobby.settings.callDelay * 1000, () => { Game.callSquare(g, Game.randomSquare(g)); advance(lobby); broadcast(lobby); }, true);
    }
  }
}

function startGame(lobby) {
  lobby.phase = 'game';
  lobby.game = Game.createGame(lobby.members.map((m) => ({ id: m.id, name: m.name, bot: m.bot, grid: m.grid })));
  systemChat(lobby, '⚓ All hands ready — the game begins!');
  advance(lobby);
}

function maybeStart(lobby) {
  if (lobby.phase === 'setup' && lobby.members.every((m) => m.ready && Game.validGrid(m.grid))) startGame(lobby);
}

function leave(lobby, m, reason) {
  if (lobby.phase === 'lobby' || m.bot) {
    lobby.members = lobby.members.filter((x) => x !== m);
    if (m.ws) send(m.ws, { type: 'left', reason });
  } else {
    // Mid-game: keep their pirate in the game, bots take over their choices.
    m.connected = false;
    m.ready = true;
    if (lobby.phase === 'setup' && !Game.validGrid(m.grid)) m.grid = Game.randomGrid();
    if (m.ws) send(m.ws, { type: 'left', reason });
  }
  if (m.ws) { m.ws.lobby = null; m.ws.member = null; }
  m.ws = null;
  systemChat(lobby, `${m.name} ${reason === 'kicked' ? 'was removed from the lobby' : 'left'}.`);
  if (lobby.hostId === m.id) {
    const next = humans(lobby).find((x) => x.connected);
    lobby.hostId = next ? next.id : null;
    if (next) systemChat(lobby, `${next.name} is now the host.`);
  }
  checkEmpty(lobby);
  maybeStart(lobby);
  broadcast(lobby);
}

function checkEmpty(lobby) {
  clearTimeout(lobby.emptyTimer);
  if (!humans(lobby).some((m) => m.connected)) {
    lobby.emptyTimer = setTimeout(() => { clearTimer(lobby); lobbies.delete(lobby.code); }, lobby.members.some((m) => !m.bot) ? EMPTY_LOBBY_MS : 0);
    lobby.emptyTimer.unref();
  }
}

function attach(ws, lobby, m) {
  if (m.ws && m.ws !== ws) { send(m.ws, { type: 'left', reason: 'replaced' }); m.ws.lobby = null; m.ws.member = null; }
  m.ws = ws;
  m.connected = true;
  ws.lobby = lobby;
  ws.member = m;
  if (!lobby.hostId) lobby.hostId = m.id;
  clearTimeout(lobby.emptyTimer);
  send(ws, { type: 'joined', code: lobby.code, token: m.token, id: m.id });
  send(ws, { type: 'chatHistory', messages: lobby.chat });
}

// ---------------------------------------------------------------- messages
const handlers = {
  create(ws, msg) {
    const lobby = createLobby();
    const m = addMember(lobby, { name: cleanName(msg.name, 'Captain') });
    attach(ws, lobby, m);
    systemChat(lobby, `Lobby ${lobby.code} created by ${m.name}. Share the code with your crew!`);
    broadcast(lobby);
  },

  join(ws, msg) {
    const code = String(msg.code || '').toUpperCase().replace(/[^A-Z]/g, '');
    const lobby = lobbies.get(code);
    if (!lobby) return send(ws, { type: 'error', message: `No lobby with code ${code || '(blank)'}. Check the code and try again.` });
    if (lobby.phase !== 'lobby') return send(ws, { type: 'error', message: 'That game has already started.' });
    if (lobby.members.length >= MAX_PLAYERS) return send(ws, { type: 'error', message: 'That lobby is full.' });
    const m = addMember(lobby, { name: cleanName(msg.name, `Sailor ${lobby.members.length + 1}`) });
    attach(ws, lobby, m);
    systemChat(lobby, `${m.name} came aboard.`);
    broadcast(lobby);
  },

  resume(ws, msg) {
    const lobby = lobbies.get(String(msg.code || '').toUpperCase());
    const m = lobby && lobby.members.find((x) => x.token && x.token === msg.token);
    if (!m) return send(ws, { type: 'resumeFailed' });
    const was = m.connected;
    attach(ws, lobby, m);
    if (!was) systemChat(lobby, `${m.name} reconnected.`);
    broadcast(lobby);
  },

  leave(ws) { if (ws.lobby) leave(ws.lobby, ws.member, 'left'); },

  chat(ws, msg, lobby, m) {
    const text = sanitizeMessage(msg.text);
    if (!text) return;
    const now = Date.now();
    m.chatTimes = m.chatTimes.filter((t) => now - t < 8000);
    if (m.chatTimes.length >= 5) return send(ws, { type: 'error', message: 'Slow down, matey! You are sending messages too fast.' });
    m.chatTimes.push(now);
    const { parts, flagged } = moderate(text);
    const out = { id: ++lobby.chatSeq, from: m.id, name: m.name, parts, flagged, ts: now };
    lobby.chat.push(out);
    if (lobby.chat.length > 100) lobby.chat.shift();
    broadcastRaw(lobby, { type: 'chat', msg: out });
  },

  // ---- host controls
  addBot(ws, msg, lobby, m) {
    if (lobby.hostId !== m.id || lobby.phase !== 'lobby') return;
    if (lobby.members.length >= MAX_PLAYERS) return send(ws, { type: 'error', message: 'The lobby is full.' });
    const used = new Set(lobby.members.map((x) => x.name));
    const name = BOT_NAMES.find((n) => !used.has(n)) || 'Parrot';
    addMember(lobby, { name, bot: true });
    systemChat(lobby, `🤖 ${name} (bot) joined the crew.`);
    broadcast(lobby);
  },

  kick(ws, msg, lobby, m) {
    if (lobby.hostId !== m.id || lobby.phase !== 'lobby') return;
    const target = member(lobby, msg.id);
    if (target && target !== m) leave(lobby, target, 'kicked');
  },

  settings(ws, msg, lobby, m) {
    if (lobby.hostId !== m.id) return;
    if (typeof msg.autoCall === 'boolean') lobby.settings.autoCall = msg.autoCall;
    if (Number.isFinite(msg.callDelay)) lobby.settings.callDelay = Math.min(15, Math.max(2, Math.round(msg.callDelay)));
    if (lobby.phase === 'game' && lobby.game.phase === 'ready') advance(lobby);
    broadcast(lobby);
  },

  start(ws, msg, lobby, m) {
    if (lobby.hostId !== m.id || lobby.phase !== 'lobby') return;
    lobby.phase = 'setup';
    for (const x of lobby.members) {
      x.ready = x.bot || !x.connected;
      if (!x.bot) x.grid = x.connected ? null : Game.randomGrid();
    }
    systemChat(lobby, '🗺️ Arrange your treasure map! The game starts when everyone is ready.');
    broadcast(lobby);
  },

  call(ws, msg, lobby, m) {
    const g = lobby.game;
    if (lobby.hostId !== m.id || !g || g.phase !== 'ready') return;
    Game.callSquare(g, Game.randomSquare(g));
    advance(lobby);
    broadcast(lobby);
  },

  playAgain(ws, msg, lobby, m) {
    if (lobby.hostId !== m.id || !lobby.game || lobby.game.phase !== 'over') return;
    clearTimer(lobby);
    lobby.game = null;
    lobby.phase = 'lobby';
    // Players who left during the game are dropped now.
    lobby.members = lobby.members.filter((x) => x.bot || x.connected);
    for (const x of lobby.members) { x.ready = x.bot; x.grid = x.bot ? Game.randomGrid() : null; }
    systemChat(lobby, 'Back to the lobby for another round!');
    broadcast(lobby);
  },

  // ---- setup
  grid(ws, msg, lobby, m) {
    if (lobby.phase !== 'setup') return;
    if (!Game.validGrid(msg.grid)) return send(ws, { type: 'error', message: 'Your map must contain every item exactly once.' });
    m.grid = msg.grid.slice();
    m.ready = !!msg.ready;
    maybeStart(lobby);
    broadcast(lobby);
  },

  // ---- in game
  decide(ws, msg, lobby, m) {
    const g = lobby.game;
    if (!g) return;
    const err = Game.decide(g, m.id, msg.target);
    if (err) return send(ws, { type: 'error', message: err });
    advance(lobby);
    broadcast(lobby);
  },

  choose(ws, msg, lobby, m) {
    const g = lobby.game;
    if (!g) return;
    const err = Game.choose(g, m.id, msg.idx);
    if (err) return send(ws, { type: 'error', message: err });
    advance(lobby);
    broadcast(lobby);
  },
};

const NEEDS_LOBBY = new Set(['chat', 'addBot', 'kick', 'settings', 'start', 'call', 'playAgain', 'grid', 'decide', 'choose']);

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });
wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    const h = msg && Object.prototype.hasOwnProperty.call(handlers, msg.type) && handlers[msg.type];
    if (!h) return;
    if (NEEDS_LOBBY.has(msg.type)) {
      if (!ws.lobby || !ws.member) return send(ws, { type: 'error', message: 'You are not in a lobby.' });
      return h(ws, msg, ws.lobby, ws.member);
    }
    if (ws.lobby && ['create', 'join', 'resume'].includes(msg.type)) leave(ws.lobby, ws.member, 'left');
    h(ws, msg);
  });
  ws.on('close', () => {
    const { lobby, member: m } = ws;
    if (!lobby || !m || m.ws !== ws) return;
    m.ws = null;
    m.connected = false;
    if (lobby.phase === 'lobby') {
      // Give them a moment to come back (e.g. page refresh) before removing them.
      setTimeout(() => { if (!m.connected && lobby.members.includes(m)) leave(lobby, m, 'left'); }, 15000).unref();
    } else {
      systemChat(lobby, `${m.name} lost connection.`);
      if (lobby.hostId === m.id) {
        const next = humans(lobby).find((x) => x.connected);
        if (next) { lobby.hostId = next.id; systemChat(lobby, `${next.name} is now the host.`); }
      }
      if (lobby.phase === 'setup' && !m.ready) { m.grid = Game.completeGrid(m.grid); m.ready = true; maybeStart(lobby); }
    }
    checkEmpty(lobby);
    broadcast(lobby);
  });
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000).unref();

if (require.main === module) {
  server.listen(PORT, () => console.log(`🏴‍☠️  Pirate Game running at http://localhost:${PORT}`));
}

module.exports = { server, wss, lobbies };
