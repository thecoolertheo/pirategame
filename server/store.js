'use strict';
/*
 * Where lobbies live between requests.
 *
 * - Redis (Upstash REST API) when KV_REST_API_URL / KV_REST_API_TOKEN (Vercel's
 *   Upstash integration) or UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN are set.
 * - Otherwise process memory, which is fine for `npm start` on one machine.
 *
 * Writes are compare-and-set on a revision number, so two players acting at
 * the same moment can't overwrite each other: the loser simply retries.
 */
const TTL_SECONDS = 3 * 60 * 60;
const PREFIX = 'pirate:lobby:';

function memoryStore() {
  const map = new Map();
  const live = (key) => {
    const e = map.get(key);
    if (e && e.expires < Date.now()) { map.delete(key); return null; }
    return e;
  };
  return {
    kind: 'memory',
    async get(code) {
      const e = live(PREFIX + code);
      return e ? { rev: e.rev, lobby: JSON.parse(e.data) } : null;
    },
    async put(code, lobby, rev) {
      const key = PREFIX + code;
      const e = live(key);
      if ((e ? e.rev : 0) !== rev) return false;
      map.set(key, { rev: rev + 1, data: JSON.stringify(lobby), expires: Date.now() + TTL_SECONDS * 1000 });
      return true;
    },
  };
}

const CAS_SCRIPT = `
local cur = redis.call('HGET', KEYS[1], 'rev')
if (not cur and ARGV[1] == '0') or cur == ARGV[1] then
  redis.call('HSET', KEYS[1], 'rev', ARGV[2], 'data', ARGV[3])
  redis.call('EXPIRE', KEYS[1], ARGV[4])
  return 1
end
return 0`;

function redisStore(url, token) {
  async function command(args) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(args),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.error) throw new Error(`Redis error: ${body.error || res.status}`);
    return body.result;
  }
  return {
    kind: 'redis',
    async get(code) {
      const [rev, data] = await command(['HMGET', PREFIX + code, 'rev', 'data']);
      return rev && data ? { rev: Number(rev), lobby: JSON.parse(data) } : null;
    },
    async put(code, lobby, rev) {
      const ok = await command(['EVAL', CAS_SCRIPT, '1', PREFIX + code, String(rev), String(rev + 1), JSON.stringify(lobby), String(TTL_SECONDS)]);
      return Number(ok) === 1;
    },
  };
}

function createStore(env = process.env) {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) return redisStore(url.replace(/\/$/, ''), token);
  if (env.VERCEL) console.warn('No Redis configured: lobbies are kept in memory and may vanish between requests.');
  return memoryStore();
}

module.exports = { createStore, memoryStore };
