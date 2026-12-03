'use strict';
/*
 * The single API endpoint (POST /api). Browsers send an action — create, join,
 * chat, decide… or just "poll" about once a second — and get back a list of
 * messages: their personal view of the game plus any new chat lines.
 */
const L = require('./lobby');
const { cleanName } = require('./moderation');
const { createStore } = require('./store');

let store = null;
const getStore = () => (store = store || createStore());
const setStore = (s) => { store = s; };

const RETRIES = 6;

function newChat(lobby, since) {
  const after = Number.isFinite(since) ? since : -1;
  return lobby.chat.filter((c) => c.id > after);
}

async function handle(body, now = Date.now()) {
  const s = getStore();
  const msg = body && typeof body === 'object' ? body : {};

  if (msg.type === 'create') {
    for (let i = 0; i < 10; i++) {
      const code = L.newCode();
      const lobby = L.createLobby(code, now);
      const m = L.addMember(lobby, { name: cleanName(msg.name, 'Captain') }, now);
      L.systemChat(lobby, `Lobby ${code} created by ${m.name}. Share the code with your crew!`, now);
      if (await s.put(code, lobby, 0)) {
        return [{ type: 'joined', code, token: m.token, id: m.id }, { type: 'chatHistory', messages: lobby.chat }, L.viewFor(lobby, m, now)];
      }
    }
    return [{ type: 'error', message: 'Could not create a lobby, please try again.' }];
  }

  const code = L.normalizeCode(msg.code);
  if (code.length !== 6) return [{ type: 'error', message: 'Lobby codes are 6 letters long.' }];

  for (let attempt = 0; attempt < RETRIES; attempt++) {
    const found = await s.get(code);
    if (!found) {
      if (msg.type === 'join') return [{ type: 'error', message: `No lobby with code ${code}. Check the code and try again.` }];
      return [{ type: 'resumeFailed' }];
    }
    const { lobby, rev } = found;
    const before = JSON.stringify(lobby);
    const out = [];
    let m;

    L.tick(lobby, now);
    if (msg.type === 'join') {
      const r = L.join(lobby, msg.name, now);
      if (r.error) return [{ type: 'error', message: r.error }];
      m = r.member;
      out.push({ type: 'joined', code, token: m.token, id: m.id });
    } else {
      m = lobby.members.find((x) => x.token && x.token === msg.token);
      if (!m) {
        return [lobby.kicked.includes(msg.token) ? { type: 'left', reason: 'kicked' } : { type: 'resumeFailed' }];
      }
      if (m.left && msg.type !== 'leave') return [{ type: 'left', reason: 'left' }];
      L.touch(lobby, m, now);
      const err = L.act(lobby, m, msg, now);
      if (err) out.push({ type: 'error', message: err });
      if (msg.type === 'leave') out.push({ type: 'left', reason: 'left' });
    }
    L.tick(lobby, now);

    if (JSON.stringify(lobby) !== before && !(await s.put(code, lobby, rev))) continue; // someone else wrote first: retry

    if (msg.type === 'join' || !Number.isFinite(msg.chatSince)) out.push({ type: 'chatHistory', messages: lobby.chat });
    else for (const c of newChat(lobby, msg.chatSince)) out.push({ type: 'chat', msg: c });
    if (msg.type !== 'leave') out.push(L.viewFor(lobby, m, now));
    return out;
  }
  return [{ type: 'error', message: 'The ship is busy, please try again.' }];
}

module.exports = { handle, setStore, getStore };
