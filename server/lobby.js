'use strict';
/*
 * Online lobby rules. A lobby is a plain JSON object, so it can be saved in
 * Redis between requests (serverless hosting such as Vercel keeps no memory).
 *
 * There are no timers: anything that should happen "later" (calling the next
 * square, a bot choosing, a player running out of time) is worked out from
 * timestamps by tick() whenever any player's browser checks in.
 */
const crypto = require('crypto');
const Game = require('../public/game');
const { moderate, cleanName, sanitizeMessage } = require('./moderation');

const MAX_PLAYERS = 12;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O (look like 1 and 0)
const DECISION_MS = 25000;
const CHOOSE_MS = 20000;
const BOT_MS = 1200;
const AWAY_MS = 12000; // no check-in for this long = disconnected
const DROP_MS = 30000; // in the lobby, away this long = removed
const PRESENCE_WRITE_MS = 4000;
const BOT_NAMES = ['Calico Cat', 'One-Eyed Ola', 'Barnacle Bea', 'Salty Sam', 'Peg-Leg Pip', 'Captain Kelp', 'Mad Maggie', 'Bilge Bob', 'Long Jen', 'Squawk'];

const newId = () => crypto.randomBytes(6).toString('hex');
const newToken = () => crypto.randomBytes(16).toString('hex');

function newCode() {
  let c = '';
  for (let i = 0; i < 6; i++) c += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return c;
}
const normalizeCode = (code) => String(code || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 6);

function createLobby(code, now) {
  return {
    code, hostId: null, members: [], chat: [], chatSeq: 0, phase: 'lobby', game: null,
    settings: { autoCall: true, callDelay: 4 },
    phaseKey: null, phaseAt: now, kicked: [], created: now,
  };
}

const humans = (L) => L.members.filter((m) => !m.bot);
const member = (L, id) => L.members.find((m) => m.id === id);
const isAway = (m, now) => !m.bot && (m.left || now - m.lastSeen > AWAY_MS);

function uniqueName(L, name) {
  const taken = new Set(L.members.map((m) => m.name.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  for (let i = 2; ; i++) if (!taken.has(`${name} ${i}`.toLowerCase())) return `${name} ${i}`;
}

function addMember(L, { name, bot }, now) {
  const m = {
    id: newId(), token: bot ? null : newToken(), name: uniqueName(L, name), bot: !!bot,
    lastSeen: now, left: false, ready: !!bot, grid: bot ? Game.randomGrid() : null, chatTimes: [],
  };
  L.members.push(m);
  if (!L.hostId && !bot) L.hostId = m.id;
  return m;
}

function systemChat(L, text, now) {
  L.chat.push({ id: ++L.chatSeq, system: true, parts: [{ text }], ts: now });
  if (L.chat.length > 80) L.chat.shift();
}

function startGame(L, now) {
  L.phase = 'game';
  L.game = Game.createGame(L.members.map((m) => ({ id: m.id, name: m.name, bot: m.bot, grid: m.grid })));
  systemChat(L, '⚓ All hands ready — the game begins!', now);
}

function maybeStart(L, now) {
  if (L.phase === 'setup' && L.members.every((m) => m.ready && Game.validGrid(m.grid))) startGame(L, now);
}

function removeMember(L, m, reason, now) {
  if (m.token && reason === 'kicked') L.kicked = [...L.kicked.slice(-20), m.token];
  if (L.phase === 'lobby' || m.bot) {
    L.members = L.members.filter((x) => x !== m);
  } else {
    // Mid-game their pirate stays in the game and plays on autopilot.
    m.left = true;
    if (L.phase === 'setup' && !m.ready) { m.grid = Game.completeGrid(m.grid); m.ready = true; }
  }
  systemChat(L, `${m.name} ${reason === 'kicked' ? 'was removed from the lobby' : 'left'}.`, now);
  if (L.hostId === m.id) pickNewHost(L, now);
  maybeStart(L, now);
}

function pickNewHost(L, now) {
  const next = humans(L).find((x) => !isAway(x, now) && x.id !== L.hostId);
  if (next) {
    L.hostId = next.id;
    systemChat(L, `${next.name} is now the host.`, now);
  }
}

// ------------------------------------------------------------ time-based steps

/** The next thing that will happen on its own, or null. */
function nextStep(L, now) {
  const g = L.game;
  if (L.phase !== 'game' || !g) return null;
  const at = L.phaseAt;
  if (g.phase === 'deciding') {
    let best = null;
    for (const id of Object.keys(g.pending)) {
      if (g.pending[id].target) continue;
      const m = member(L, id);
      let t;
      let timeout = false;
      if (!m || m.bot) t = at + BOT_MS;
      else if (isAway(m, now)) t = Math.max(at + BOT_MS, m.left ? 0 : m.lastSeen + AWAY_MS);
      else { t = at + DECISION_MS; timeout = true; }
      if (!best || t < best.at) best = { at: t, kind: 'decide', id, timeout, show: timeout };
    }
    return best;
  }
  if (g.phase === 'choosing') {
    const m = member(L, g.chooser);
    if (!m || m.bot) return { at: at + BOT_MS, kind: 'choose' };
    if (isAway(m, now)) return { at: Math.max(at + BOT_MS, m.left ? 0 : m.lastSeen + AWAY_MS), kind: 'choose' };
    return { at: at + CHOOSE_MS, kind: 'choose', timeout: true, show: true };
  }
  if (g.phase === 'ready' && L.settings.autoCall) return { at: at + L.settings.callDelay * 1000, kind: 'call', show: true };
  return null;
}

function markPhase(L, now) {
  const g = L.game;
  const key = g ? `${g.round}:${g.phase}` : L.phase;
  if (key !== L.phaseKey) { L.phaseKey = key; L.phaseAt = now; }
}

/** Applies everything that is due. */
function tick(L, now) {
  // Presence-based housekeeping.
  if (L.phase === 'lobby') {
    for (const m of humans(L)) if (now - m.lastSeen > DROP_MS) removeMember(L, m, 'left', now);
  }
  if (L.phase === 'setup') {
    for (const m of humans(L)) {
      if (!m.ready && isAway(m, now)) { m.grid = Game.completeGrid(m.grid); m.ready = true; }
    }
    maybeStart(L, now);
  }
  const host = member(L, L.hostId);
  if (!host || isAway(host, now)) pickNewHost(L, now);

  markPhase(L, now);
  for (let i = 0; i < 20; i++) {
    const step = nextStep(L, now);
    if (!step || step.at > now) break;
    const g = L.game;
    if (step.kind === 'decide') {
      Game.autoDecide(g, step.id);
      if (step.timeout) systemChat(L, `${member(L, step.id).name} ran out of time, so a target was picked for them.`, now);
    } else if (step.kind === 'choose') {
      if (step.timeout) systemChat(L, `${member(L, g.chooser).name} ran out of time, so a square was picked for them.`, now);
      Game.choose(g, g.chooser, Game.randomSquare(g));
    } else if (step.kind === 'call') {
      Game.callSquare(g, Game.randomSquare(g));
    }
    markPhase(L, now);
  }
}

// ------------------------------------------------------------ player actions

const actions = {
  chat(L, m, msg, now) {
    const text = sanitizeMessage(msg.text);
    if (!text) return null;
    m.chatTimes = (m.chatTimes || []).filter((t) => now - t < 8000);
    if (m.chatTimes.length >= 5) return 'Slow down, matey! You are sending messages too fast.';
    m.chatTimes.push(now);
    const { parts, flagged } = moderate(text);
    L.chat.push({ id: ++L.chatSeq, from: m.id, name: m.name, parts, flagged, ts: now });
    if (L.chat.length > 80) L.chat.shift();
    return null;
  },

  leave(L, m, msg, now) { removeMember(L, m, 'left', now); return null; },

  addBot(L, m, msg, now) {
    if (L.hostId !== m.id || L.phase !== 'lobby') return null;
    if (L.members.length >= MAX_PLAYERS) return 'The lobby is full.';
    const used = new Set(L.members.map((x) => x.name));
    const name = BOT_NAMES.find((n) => !used.has(n)) || 'Parrot';
    addMember(L, { name, bot: true }, now);
    systemChat(L, `🤖 ${name} (bot) joined the crew.`, now);
    return null;
  },

  kick(L, m, msg, now) {
    if (L.hostId !== m.id || L.phase !== 'lobby') return null;
    const target = member(L, msg.id);
    if (target && target !== m) removeMember(L, target, 'kicked', now);
    return null;
  },

  settings(L, m, msg) {
    if (L.hostId !== m.id) return null;
    if (typeof msg.autoCall === 'boolean') L.settings.autoCall = msg.autoCall;
    if (Number.isFinite(msg.callDelay)) L.settings.callDelay = Math.min(15, Math.max(2, Math.round(msg.callDelay)));
    return null;
  },

  start(L, m, msg, now) {
    if (L.hostId !== m.id || L.phase !== 'lobby') return null;
    if (L.members.length < 2) return 'You need at least 2 pirates (add a bot!).';
    L.phase = 'setup';
    for (const x of L.members) {
      x.ready = x.bot;
      if (!x.bot) x.grid = null;
    }
    systemChat(L, '🗺️ Arrange your treasure map! The game starts when everyone is ready.', now);
    return null;
  },

  call(L, m) {
    const g = L.game;
    if (L.hostId !== m.id || !g || g.phase !== 'ready') return null;
    Game.callSquare(g, Game.randomSquare(g));
    return null;
  },

  playAgain(L, m, msg, now) {
    if (L.hostId !== m.id || !L.game || L.game.phase !== 'over') return null;
    L.game = null;
    L.phase = 'lobby';
    L.members = L.members.filter((x) => x.bot || !isAway(x, now));
    for (const x of L.members) { x.ready = x.bot; x.grid = x.bot ? Game.randomGrid() : null; }
    systemChat(L, 'Back to the lobby for another round!', now);
    return null;
  },

  grid(L, m, msg, now) {
    if (L.phase !== 'setup') return null;
    if (!Game.validGrid(msg.grid)) return 'Your map must contain every item exactly once.';
    m.grid = msg.grid.slice();
    m.ready = !!msg.ready;
    maybeStart(L, now);
    return null;
  },

  decide(L, m, msg) {
    if (!L.game) return null;
    return Game.decide(L.game, m.id, msg.target);
  },

  choose(L, m, msg) {
    if (!L.game) return null;
    return Game.choose(L.game, m.id, msg.idx);
  },

  poll() { return null; },
};

/** Applies a player's action. Returns an error message or null. */
function act(L, m, msg, now) {
  const fn = Object.prototype.hasOwnProperty.call(actions, msg.type) && actions[msg.type];
  if (!fn) return 'Unknown action';
  const err = fn(L, m, msg, now);
  markPhase(L, now);
  return err;
}

/** Records that a member checked in. Only touches the lobby every few seconds to save writes. */
function touch(L, m, now) {
  const wasAway = isAway(m, now);
  if (m.left) return;
  if (now - m.lastSeen > PRESENCE_WRITE_MS) m.lastSeen = now;
  if (wasAway && L.phase !== 'lobby') systemChat(L, `${m.name} reconnected.`, now);
}

function join(L, name, now) {
  if (L.phase !== 'lobby') return { error: 'That game has already started.' };
  if (L.members.length >= MAX_PLAYERS) return { error: 'That lobby is full.' };
  const m = addMember(L, { name: cleanName(name, `Sailor ${L.members.length + 1}`) }, now);
  systemChat(L, `${m.name} came aboard.`, now);
  return { member: m };
}

/** Everything one player's browser needs to draw the screen. */
function viewFor(L, m, now) {
  const step = nextStep(L, now);
  const game = L.game ? Game.publicView(L.game, m.id) : null;
  return {
    type: 'state',
    code: L.code,
    youId: m.id,
    hostId: L.hostId,
    isHost: L.hostId === m.id,
    phase: L.phase,
    settings: L.settings,
    members: L.members.map((x) => ({ id: x.id, name: x.name, bot: x.bot, connected: !isAway(x, now), ready: x.ready, host: x.id === L.hostId })),
    myGrid: L.phase === 'setup' ? m.grid : game ? game.myGrid : null,
    game,
    deadlineIn: step && step.show ? Math.max(0, step.at - now) : null,
  };
}

module.exports = {
  createLobby, newCode, normalizeCode, addMember, systemChat, join, act, tick, touch, viewFor, nextStep,
  MAX_PLAYERS, AWAY_MS, DECISION_MS,
};
