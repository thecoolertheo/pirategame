/*
 * The Pirate Game — shared rules engine.
 * Used by the Node server (online lobbies) and by the browser (local play).
 *
 * Every player owns a 7x7 grid holding the same 49 items in their own
 * arrangement. Each round one square (e.g. "C4") is called, and every
 * player gets whatever item *they* placed on that square.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PirateGame = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SIZE = 7;
  const CELLS = SIZE * SIZE;
  const COLS = 'ABCDEFG';

  const ITEMS = {
    M5000: { name: '5000 Gold', short: '5000', icon: '💰', count: 1, kind: 'money', value: 5000, desc: 'Add 5000 gold to your cash.' },
    M3000: { name: '3000 Gold', short: '3000', icon: '💰', count: 2, kind: 'money', value: 3000, desc: 'Add 3000 gold to your cash.' },
    M1000: { name: '1000 Gold', short: '1000', icon: '🪙', count: 10, kind: 'money', value: 1000, desc: 'Add 1000 gold to your cash.' },
    M200: { name: '200 Gold', short: '200', icon: '🪙', count: 25, kind: 'money', value: 200, desc: 'Add 200 gold to your cash.' },
    ROB: { name: 'Rob', short: 'Rob', icon: '🗡️', count: 1, kind: 'target', desc: 'Steal all the cash of a player you choose.' },
    KILL: { name: 'Kill', short: 'Kill', icon: '⚔️', count: 1, kind: 'target', desc: "Wipe out a chosen player's cash." },
    GIFT: { name: 'Present', short: 'Gift', icon: '🎁', count: 1, kind: 'target', desc: 'Give a chosen player 1000 gold.' },
    SWAP: { name: 'Swap', short: 'Swap', icon: '🔄', count: 1, kind: 'target', desc: 'Swap your cash with a chosen player.' },
    CHOOSE: { name: 'Choose Next', short: 'Pick', icon: '🧭', count: 1, kind: 'choose', desc: 'You pick the next square to be called.' },
    SHIELD: { name: 'Shield', short: 'Shield', icon: '🛡️', count: 1, kind: 'self', desc: 'Blocks the next Rob, Kill or Swap aimed at you.' },
    MIRROR: { name: 'Mirror', short: 'Mirror', icon: '🪞', count: 1, kind: 'self', desc: 'Reflects the next Rob or Kill back at the attacker (and blocks a Swap).' },
    BOMB: { name: 'Bomb', short: 'Bomb', icon: '💣', count: 1, kind: 'self', desc: 'Kaboom! You lose all your cash (banked gold is safe).' },
    SKULL: { name: 'Skull & Crossbones', short: 'Skull', icon: '💀', count: 1, kind: 'self', desc: 'Cursed! You lose half of your cash.' },
    DOUBLE: { name: 'Double', short: '×2', icon: '✨', count: 1, kind: 'self', desc: 'Double your cash.' },
    BANK: { name: 'Bank', short: 'Bank', icon: '🏦', count: 1, kind: 'self', desc: 'Move all your cash into the bank, where nothing can touch it.' },
  };
  const ITEM_IDS = Object.keys(ITEMS);
  const TARGET_ORDER = ['GIFT', 'SWAP', 'ROB', 'KILL'];
  const VERB = { ROB: 'rob', KILL: 'kill', GIFT: 'give a present to', SWAP: 'swap with' };

  function bag() {
    const out = [];
    for (const id of ITEM_IDS) for (let i = 0; i < ITEMS[id].count; i++) out.push(id);
    return out;
  }
  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
  const randomGrid = () => shuffle(bag());

  function validGrid(grid) {
    if (!Array.isArray(grid) || grid.length !== CELLS) return false;
    const counts = {};
    for (const id of grid) {
      if (!ITEMS[id]) return false;
      counts[id] = (counts[id] || 0) + 1;
    }
    return ITEM_IDS.every((id) => counts[id] === ITEMS[id].count);
  }

  /** Fills the empty (null) cells of a partial grid with the items still missing. */
  function completeGrid(partial) {
    const grid = Array.isArray(partial) && partial.length === CELLS ? partial.slice() : new Array(CELLS).fill(null);
    const remaining = bag();
    for (let i = 0; i < CELLS; i++) {
      const k = grid[i] ? remaining.indexOf(grid[i]) : -1;
      if (k >= 0) remaining.splice(k, 1);
      else grid[i] = null;
    }
    shuffle(remaining);
    for (let i = 0; i < CELLS; i++) if (!grid[i]) grid[i] = remaining.pop();
    return grid;
  }

  const coord = (idx) => COLS[idx % SIZE] + (Math.floor(idx / SIZE) + 1);
  const fmt = (n) => n.toLocaleString('en-US');

  function createGame(players) {
    return {
      players: players.map((p) => ({
        id: p.id, name: p.name, bot: !!p.bot,
        grid: validGrid(p.grid) ? p.grid.slice() : randomGrid(),
        cash: 0, bank: 0, shields: 0, mirrors: 0, lastItem: null,
      })),
      called: [],
      current: null,
      round: 0,
      phase: 'ready', // ready | deciding | choosing | over
      pending: {}, // playerId -> { item, target }
      choosers: [],
      chooser: null,
      log: [],
    };
  }

  const getPlayer = (s, id) => s.players.find((p) => p.id === id);
  const score = (p) => p.cash + p.bank;
  /** `to` = ids of the only players who may see this line (until the game ends). Omit for public. */
  function addLog(s, text, kind, to) {
    s.log.push({ round: s.round, text, kind: kind || 'info', ...(to ? { to } : {}) });
    if (s.log.length > 300) s.log.shift();
  }
  const uncalled = (s) => {
    const out = [];
    for (let i = 0; i < CELLS; i++) if (!s.called.includes(i)) out.push(i);
    return out;
  };

  /** Calls a square. Returns an error string, or null on success. */
  function callSquare(s, idx) {
    if (s.phase !== 'ready') return 'Not ready to call a square';
    if (!(idx >= 0 && idx < CELLS) || s.called.includes(idx)) return 'That square was already called';
    s.called.push(idx);
    s.current = idx;
    s.round++;
    s.pending = {};
    s.choosers = [];
    addLog(s, `Square ${coord(idx)} is called!`, 'call');

    const multi = s.players.length > 1;
    for (const p of s.players) {
      const id = p.grid[idx];
      const it = ITEMS[id];
      p.lastItem = id;
      if (it.kind === 'money') {
        p.cash += it.value;
      } else if (id === 'DOUBLE') {
        addLog(s, `✨ ${p.name} doubles their cash: ${fmt(p.cash)} → ${fmt(p.cash * 2)}.`, 'good', [p.id]);
        p.cash *= 2;
      } else if (id === 'BANK') {
        addLog(s, `🏦 ${p.name} banks ${fmt(p.cash)} gold.`, 'good', [p.id]);
        p.bank += p.cash;
        p.cash = 0;
      } else if (id === 'BOMB') {
        addLog(s, p.cash ? `💣 ${p.name} hits a bomb and loses ${fmt(p.cash)} cash!` : `💣 ${p.name} hits a bomb, but has no cash to lose.`, 'bad', [p.id]);
        p.cash = 0;
      } else if (id === 'SKULL') {
        const loss = Math.ceil(p.cash / 2 / 100) * 100;
        addLog(s, loss ? `💀 ${p.name} is cursed and loses ${fmt(loss)} gold.` : `💀 ${p.name} is cursed, but has no cash to lose.`, 'bad', [p.id]);
        p.cash -= loss;
      } else if (id === 'SHIELD') {
        p.shields++;
        addLog(s, `🛡️ ${p.name} picks up a Shield.`, 'good', [p.id]);
      } else if (id === 'MIRROR') {
        p.mirrors++;
        addLog(s, `🪞 ${p.name} picks up a Mirror.`, 'good', [p.id]);
      } else if (id === 'CHOOSE') {
        s.choosers.push(p.id);
      } else if (it.kind === 'target') {
        if (multi) s.pending[p.id] = { item: id, target: null };
        else addLog(s, `${p.name} found ${it.name}, but there is nobody to use it on.`, 'info', [p.id]);
      }
    }
    const money = s.players.filter((p) => ITEMS[p.lastItem].kind === 'money');
    for (const p of money) addLog(s, `${ITEMS[p.lastItem].icon} ${p.name} finds ${fmt(ITEMS[p.lastItem].value)} gold.`, 'money', [p.id]);

    if (Object.keys(s.pending).length) s.phase = 'deciding';
    else finishRound(s);
    return null;
  }

  function attack(s, from, to, item) {
    const it = ITEMS[item];
    if (to.mirrors > 0) {
      to.mirrors--;
      if (item === 'SWAP') {
        addLog(s, `🪞 ${to.name}'s Mirror blocks ${from.name}'s Swap.`, 'info');
        return;
      }
      addLog(s, `🪞 ${to.name}'s Mirror reflects ${from.name}'s ${it.name} back at them!`, 'info');
      [from, to] = [to, from];
    } else if (to.shields > 0) {
      to.shields--;
      addLog(s, `🛡️ ${to.name}'s Shield blocks ${from.name}'s ${it.name}.`, 'info');
      return;
    }
    if (item === 'ROB') {
      addLog(s, `🗡️ ${from.name} robs ${to.name}!`, 'bad');
      addLog(s, `${from.name} took ${fmt(to.cash)} gold from ${to.name}.`, 'quiet', [from.id, to.id]);
      from.cash += to.cash;
      to.cash = 0;
    } else if (item === 'KILL') {
      addLog(s, `⚔️ ${from.name} kills ${to.name}!`, 'bad');
      addLog(s, `${to.name} lost ${fmt(to.cash)} cash.`, 'quiet', [to.id]);
      to.cash = 0;
    } else if (item === 'SWAP') {
      addLog(s, `🔄 ${from.name} swaps cash with ${to.name}!`, 'info');
      addLog(s, `${from.name} had ${fmt(from.cash)}, ${to.name} had ${fmt(to.cash)}.`, 'quiet', [from.id, to.id]);
      [from.cash, to.cash] = [to.cash, from.cash];
    }
  }

  function finishRound(s) {
    for (const item of TARGET_ORDER) {
      for (const p of s.players) {
        const d = s.pending[p.id];
        if (!d || d.item !== item) continue;
        const t = getPlayer(s, d.target);
        if (!t) continue;
        if (item === 'GIFT') {
          t.cash += 1000;
          addLog(s, `🎁 ${p.name} gives ${t.name} a present of 1000 gold.`, 'good');
        } else attack(s, p, t, item);
      }
    }
    s.pending = {};
    if (s.called.length >= CELLS) {
      s.phase = 'over';
      s.chooser = null;
      const w = rankings(s)[0];
      addLog(s, `🏴‍☠️ The game is over! ${w.name} wins with ${fmt(score(w))} gold.`, 'call');
    } else if (s.choosers.length) {
      s.chooser = s.choosers[Math.floor(Math.random() * s.choosers.length)];
      s.phase = 'choosing';
      addLog(s, `🧭 ${getPlayer(s, s.chooser).name} gets to choose the next square.`, 'info');
    } else {
      s.chooser = null;
      s.phase = 'ready';
    }
  }

  /** A player picks the target of their Rob/Kill/Present/Swap. */
  function decide(s, playerId, targetId) {
    if (s.phase !== 'deciding') return 'Nothing to decide right now';
    const d = s.pending[playerId];
    if (!d) return 'You have nothing to decide';
    if (d.target) return 'You already chose';
    if (targetId === playerId || !getPlayer(s, targetId)) return 'Pick another player';
    d.target = targetId;
    addLog(s, `${getPlayer(s, playerId).name} has chosen who to ${VERB[d.item]}…`, 'quiet');
    if (Object.values(s.pending).every((x) => x.target)) finishRound(s);
    return null;
  }

  /**
   * Picks a target for a bot (or a player who ran out of time).
   * Cash and defences are secret, so bots only use what any player could know:
   * they tend to go after pirates who have been robbing, killing or receiving presents.
   */
  function autoTarget(s, playerId) {
    const d = s.pending[playerId];
    const others = s.players.filter((p) => p.id !== playerId);
    if (!d || !others.length) return null;
    const pick = (list) => list[Math.floor(Math.random() * list.length)].id;
    if (d.item === 'GIFT') return pick(others);
    const suspects = new Set();
    for (const l of s.log) {
      if (l.to) continue;
      for (const p of others) {
        if (l.text.includes(`${p.name} robs`) || l.text.includes(`${p.name} kills`) || l.text.includes(`gives ${p.name} a present`)) suspects.add(p);
      }
    }
    return pick(suspects.size && Math.random() < 0.7 ? [...suspects] : others);
  }

  function autoDecide(s, playerId) {
    const t = autoTarget(s, playerId);
    return t ? decide(s, playerId, t) : 'No target';
  }

  /** The chooser picks the next square; it is called immediately. */
  function choose(s, playerId, idx) {
    if (s.phase !== 'choosing' || s.chooser !== playerId) return 'It is not your choice';
    if (!(idx >= 0 && idx < CELLS) || s.called.includes(idx)) return 'Pick a square that has not been called';
    addLog(s, `${getPlayer(s, playerId).name} chooses ${coord(idx)}.`, 'info');
    s.phase = 'ready';
    s.chooser = null;
    return callSquare(s, idx);
  }

  function randomSquare(s) {
    const left = uncalled(s);
    return left[Math.floor(Math.random() * left.length)];
  }

  function rankings(s) {
    return s.players.slice().sort((a, b) => score(b) - score(a))
      .map((p) => ({ id: p.id, name: p.name, cash: p.cash, bank: p.bank, total: score(p), bot: p.bot }));
  }

  /**
   * What a given player is allowed to see. Other players' maps, cash, bank,
   * shields, mirrors and items stay secret until the game ends. Only attacks
   * (Rob, Kill, Swap, Present) and whether a defence stopped them are announced.
   */
  function publicView(s, viewerId) {
    const over = s.phase === 'over';
    const me = getPlayer(s, viewerId);
    const sees = (p) => over || p.id === viewerId;
    return {
      called: s.called.slice(),
      current: s.current,
      round: s.round,
      phase: s.phase,
      chooserId: s.chooser,
      myPending: s.pending[viewerId] ? { item: s.pending[viewerId].item, chosen: !!s.pending[viewerId].target } : null,
      myGrid: me ? me.grid.slice() : null,
      players: s.players.map((p) => ({
        id: p.id, name: p.name, bot: p.bot,
        secret: !sees(p),
        cash: sees(p) ? p.cash : null,
        bank: sees(p) ? p.bank : null,
        total: sees(p) ? score(p) : null,
        shields: sees(p) ? p.shields : null,
        mirrors: sees(p) ? p.mirrors : null,
        lastItem: sees(p) ? p.lastItem : null,
        waiting: !!(s.pending[p.id] && !s.pending[p.id].target),
      })),
      log: s.log.filter((l) => over || !l.to || l.to.includes(viewerId)).slice(-100)
        .map((l) => ({ round: l.round, text: l.text, kind: l.kind, private: !!l.to })),
      results: over ? rankings(s) : null,
      grids: over ? Object.fromEntries(s.players.map((p) => [p.id, p.grid.slice()])) : null,
    };
  }

  return {
    SIZE, CELLS, COLS, ITEMS, ITEM_IDS, VERB,
    bag, shuffle, randomGrid, validGrid, completeGrid, coord, fmt,
    createGame, callSquare, decide, autoDecide, autoTarget, choose, randomSquare,
    rankings, publicView, uncalled, getPlayer, score,
  };
});
