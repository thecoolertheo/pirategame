/* The Pirate Game — browser client (online lobbies + local pass-and-play). */
(() => {
  'use strict';
  const G = window.PirateGame;
  const { ITEMS, ITEM_IDS, COLS, SIZE, CELLS } = G;
  const $ = (s, el = document) => el.querySelector(s);
  const NAME_KEY = 'pirate-name';
  const SESSION_KEY = 'pirate-session';

  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else if (k === 'style') el.style.cssText = v;
        else if (['value', 'checked', 'disabled', 'maxLength'].includes(k)) el[k] = v;
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
    return el;
  }

  let ctrl = null; // OnlineCtrl | LocalCtrl
  let view = null; // latest view state from the controller
  const ui = { setup: null, setupSel: null, setupKey: null, deadlineAt: null, resultsTab: null, chatUnread: 0, chatOpen: false, setupGen: 0, lastPhase: null };

  const fmt = G.fmt;
  const savedName = () => localStorage.getItem(NAME_KEY) || '';
  const itemLabel = (id) => `${ITEMS[id].icon} ${ITEMS[id].name}`;

  // ------------------------------------------------------------------ toast & modal
  let toastTimer;
  function toast(text) {
    const t = $('#toast');
    t.textContent = text;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 3500);
  }
  function openModal(content) {
    $('#modalBody').replaceChildren(content);
    $('#modal').classList.remove('hidden');
  }
  const closeModal = () => $('#modal').classList.add('hidden');
  $('#modalClose').onclick = closeModal;
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

  function rulesContent() {
    return h('div', null,
      h('h2', null, '📜 How to play'),
      h('p', null, 'Every pirate secretly arranges the same 49 items on their own 7×7 treasure map. Each round a square like ', h('b', null, 'C4'),
        ' is called, and every player gets whatever ', h('i', null, 'they'), ' placed there. Plan your map carefully — your neighbour\'s C4 is not your C4!'),
      h('p', null, 'When all 49 squares have been called, the pirate with the most gold (cash + bank) wins.'),
      h('h3', null, 'The items'),
      h('div', { class: 'rules-items' }, ITEM_IDS.map((id) => h('div', null,
        h('span', { class: 'ic' }, ITEMS[id].icon),
        h('span', null, h('b', null, `${ITEMS[id].name} ×${ITEMS[id].count}`), h('br'), ITEMS[id].desc)))),
      h('h3', null, 'Good to know'),
      h('ul', null,
        h('li', null, '🔒 Secret chests: nobody can see anyone else\'s cash, bank, Shields or Mirrors, or what they found, until the game ends. Only Robs, Kills, Swaps and Presents (and any Shield or Mirror that stops them) are announced.'),
        h('li', null, 'Shields and Mirrors are kept until someone attacks you, then used automatically (Mirror first).'),
        h('li', null, 'Attacks happen in this order each round: Presents, Swaps, Robs, then Kills.'),
        h('li', null, 'Only cash can be stolen, swapped or lost. Banked gold is safe forever.'),
        h('li', null, 'Online, each lobby has a 6-letter code. Share it with your crew so they can join. The chat is moderated: offensive words are blurred out automatically.'),
        h('li', null, 'Local play runs on one device: pass it around when it is someone else\'s turn.')));
  }
  $('#rulesBtn').onclick = () => openModal(rulesContent());

  // ------------------------------------------------------------------ chat
  const chatLog = $('#chatLog');
  const narrow = window.matchMedia('(max-width: 860px)');
  function blurText(n) {
    const letters = 'abcdefghijklmnopqrstuvwxyz';
    let s = '';
    for (let i = 0; i < Math.min(n, 40); i++) s += letters[Math.floor(Math.random() * 26)];
    return s;
  }
  function chatMsgEl(msg) {
    if (msg.system) return h('div', { class: 'sys' }, msg.parts.map((p) => p.text || '').join(''));
    const mine = view && msg.from === view.youId;
    return h('div', null,
      h('span', { class: 'who' + (mine ? ' me' : '') }, msg.name), ': ',
      msg.parts.map((p) => (p.blur !== undefined
        ? h('span', { class: 'blurred', title: 'Hidden by the chat filter', 'aria-label': 'hidden word' }, blurText(p.blur))
        : p.text)));
  }
  function addChat(msg) {
    const atBottom = chatLog.scrollHeight - chatLog.scrollTop - chatLog.clientHeight < 40;
    chatLog.append(chatMsgEl(msg));
    while (chatLog.children.length > 150) chatLog.firstChild.remove();
    if (atBottom || (view && msg.from === view.youId)) chatLog.scrollTop = chatLog.scrollHeight;
    if (narrow.matches && !ui.chatOpen && !msg.system) { ui.chatUnread++; updateChatChrome(); }
  }
  function setChatHistory(msgs) {
    chatLog.replaceChildren(...msgs.map(chatMsgEl));
    chatLog.scrollTop = chatLog.scrollHeight;
  }
  function updateChatChrome() {
    const online = ctrl && ctrl.mode === 'online';
    const chat = $('#chat');
    chat.classList.toggle('hidden', !online);
    chat.classList.toggle('collapsed', narrow.matches && !ui.chatOpen);
    $('#chatFab').classList.toggle('hidden', !online || !narrow.matches || ui.chatOpen);
    $('#chatBadge').textContent = ui.chatUnread;
    $('#chatBadge').classList.toggle('hidden', !ui.chatUnread);
  }
  narrow.addEventListener('change', updateChatChrome);
  $('#chatFab').onclick = () => { ui.chatOpen = true; ui.chatUnread = 0; updateChatChrome(); $('#chatInput').focus(); };
  $('#chatToggle').onclick = () => { ui.chatOpen = false; updateChatChrome(); };
  $('#chatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('#chatInput');
    const text = input.value.trim();
    if (!text || !ctrl || ctrl.mode !== 'online') return;
    ctrl.send({ type: 'chat', text });
    input.value = '';
  });

  // ------------------------------------------------------------------ online controller
  // Talks to POST /api. Actions are sent straight away; in between, the
  // browser checks in about once a second to pick up what others did.
  const POLL_MS = 1000;
  class OnlineCtrl {
    constructor() {
      this.mode = 'online';
      this.session = null;
      this.closed = false;
      this.chatSince = null;
      this.seq = 0;
      this.applied = 0;
      this.fails = 0;
      this.polling = false;
      this.timer = setInterval(() => this.poll(), POLL_MS);
    }
    async request(obj) {
      const body = { ...obj };
      if (this.session) {
        if (!body.code) body.code = this.session.code;
        body.token = this.session.token;
      }
      if (this.chatSince != null) body.chatSince = this.chatSince;
      const seq = ++this.seq;
      let msgs;
      try {
        const r = await fetch('/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        msgs = await r.json();
      } catch {
        if (++this.fails >= 3) setConn('Reconnecting…');
        if (obj.type !== 'poll') toast('Could not reach the ship. Check your connection.');
        return;
      }
      this.fails = 0;
      setConn(null);
      if (ctrl !== this || this.closed) return;
      for (const m of msgs) {
        if (m.type === 'state' && seq < this.applied) continue; // an older reply arrived late
        if (m.type === 'state') this.applied = seq;
        this.onMessage(m);
      }
    }
    send(obj) { return this.request(obj); }
    poll() {
      if (!this.session || this.closed || this.polling) return;
      this.polling = true;
      this.request({ type: 'poll' }).finally(() => { this.polling = false; });
    }
    onMessage(msg) {
      switch (msg.type) {
        case 'joined':
          this.session = { code: msg.code, token: msg.token };
          sessionStorage.setItem(SESSION_KEY, JSON.stringify(this.session));
          history.replaceState(null, '', `/?code=${msg.code}`);
          break;
        case 'state': onView(msg); break;
        case 'chat':
          if (this.chatSince != null && msg.msg.id <= this.chatSince) break;
          this.chatSince = msg.msg.id;
          addChat(msg.msg);
          break;
        case 'chatHistory':
          setChatHistory(msg.messages);
          this.chatSince = msg.messages.length ? msg.messages[msg.messages.length - 1].id : 0;
          break;
        case 'error': toast(msg.message); if (!this.session) goHome(); break;
        case 'resumeFailed':
          toast('That game is no longer available.');
          goHome();
          break;
        case 'left':
          if (msg.reason === 'kicked') toast('The host removed you from the lobby.');
          goHome();
          break;
        default:
      }
    }
    leave() { if (this.session) this.request({ type: 'leave' }); this.close(); }
    close() {
      this.closed = true;
      clearInterval(this.timer);
      sessionStorage.removeItem(SESSION_KEY);
    }
    decide(target) { this.send({ type: 'decide', target }); }
    choose(idx) { this.send({ type: 'choose', idx }); }
    call() { this.send({ type: 'call' }); }
    setSettings(st) { this.send({ type: 'settings', ...st }); }
    submitGrid(grid, ready) { this.send({ type: 'grid', grid, ready }); }
    playAgain() { this.send({ type: 'playAgain' }); }
  }

  function setConn(text) {
    const c = $('#conn');
    c.textContent = text || '';
    c.classList.toggle('hidden', !text);
    c.classList.toggle('bad', !!text);
  }

  // ------------------------------------------------------------------ local controller
  class LocalCtrl {
    constructor() {
      this.mode = 'local';
      this.players = [
        { id: 'p1', name: savedName() || 'Player 1', bot: false },
        { id: 'p2', name: 'Player 2', bot: false },
      ];
      this.seq = 3;
      this.phase = 'localSetup';
      this.settings = { autoCall: false, callDelay: 3 };
      this.grids = {};
      this.setupIdx = 0;
      this.game = null;
      this.unlocked = null;
      this.tab = null;
      this.timer = null;
      this.deadline = null;
    }
    humans() { return this.players.filter((p) => !p.bot); }
    addPlayer(bot) {
      if (this.players.length >= 8) return toast('Up to 8 pirates can play on one device.');
      const id = 'p' + this.seq++;
      const n = this.players.length + 1;
      const botNames = ['Calico Cat', 'Barnacle Bea', 'Salty Sam', 'Peg-Leg Pip', 'Captain Kelp', 'Bilge Bob', 'Long Jen', 'Squawk'];
      const name = bot ? botNames.find((b) => !this.players.some((p) => p.name === b)) : `Player ${n}`;
      this.players.push({ id, name, bot });
      this.emit();
    }
    removePlayer(id) { this.players = this.players.filter((p) => p.id !== id); this.emit(); }
    beginSetup() {
      this.players.forEach((p, i) => { p.name = p.name.trim().slice(0, 20) || (p.bot ? 'Bot' : `Player ${i + 1}`); });
      if (this.players.length < 2) return toast('You need at least 2 pirates.');
      if (!this.humans().length) return toast('Add at least one human player.');
      this.phase = 'setup';
      this.setupIdx = 0;
      this.grids = {};
      this.emit();
    }
    submitGrid(grid) {
      const p = this.humans()[this.setupIdx];
      this.grids[p.id] = grid.slice();
      this.setupIdx++;
      if (this.setupIdx >= this.humans().length) {
        this.game = G.createGame(this.players.map((x) => ({ ...x, grid: this.grids[x.id] || G.randomGrid() })));
        this.phase = 'game';
        this.tab = this.humans()[0].id;
      }
      this.emit();
    }
    wanted() {
      const hs = this.humans();
      if (this.phase === 'setup') return { id: hs[this.setupIdx].id, why: 'arrange your treasure map' };
      const g = this.game;
      if (g.phase === 'deciding') {
        const p = hs.find((x) => g.pending[x.id] && !g.pending[x.id].target);
        if (p) return { id: p.id, why: `choose who to ${G.VERB[g.pending[p.id].item]}` };
      }
      if (g.phase === 'choosing' && hs.some((x) => x.id === g.chooser)) return { id: g.chooser, why: 'pick the next square' };
      return { id: this.tab || hs[0].id, why: 'see your map' };
    }
    unlock(id) { this.unlocked = id; this.tab = id; this.emit(); }
    showTab(id) { this.tab = id; this.emit(); }
    emit() { this.tick(); onView(this.buildView()); }
    buildView() {
      const base = { mode: 'local', isHost: true, settings: this.settings, code: null };
      if (this.phase === 'localSetup') return { ...base, phase: 'localSetup' };
      const w = this.wanted();
      const over = this.game && this.game.phase === 'over';
      if (this.humans().length > 1 && !over && w.id !== this.unlocked) {
        return { ...base, phase: this.phase, gate: { id: w.id, name: this.players.find((p) => p.id === w.id).name, why: w.why } };
      }
      const members = this.players.map((p) => ({ id: p.id, name: p.name, bot: p.bot, connected: true, ready: p.bot || !!this.grids[p.id] }));
      if (this.phase === 'setup') {
        return { ...base, phase: 'setup', youId: w.id, members, myGrid: null, setupKey: 'local-' + this.setupIdx };
      }
      return {
        ...base, phase: 'game', youId: w.id, members, game: G.publicView(this.game, w.id),
        deadlineIn: this.deadline ? Math.max(0, this.deadline - Date.now()) : null,
      };
    }
    after(ms, fn, showDeadline) {
      this.timer = setTimeout(() => { this.timer = null; this.deadline = null; fn(); this.emit(); }, ms);
      this.deadline = showDeadline ? Date.now() + ms : null;
    }
    tick() {
      clearTimeout(this.timer);
      this.timer = null;
      this.deadline = null;
      const g = this.game;
      if (this.phase !== 'game' || !g) return;
      if (g.phase === 'deciding') {
        const bots = g.players.filter((p) => p.bot && g.pending[p.id] && !g.pending[p.id].target);
        if (bots.length) this.after(700, () => bots.forEach((p) => G.autoDecide(g, p.id)));
      } else if (g.phase === 'choosing') {
        if (G.getPlayer(g, g.chooser).bot) this.after(1000, () => G.choose(g, g.chooser, G.randomSquare(g)));
      } else if (g.phase === 'ready' && this.settings.autoCall) {
        this.after(this.settings.callDelay * 1000, () => G.callSquare(g, G.randomSquare(g)), true);
      }
    }
    decide(target) { G.decide(this.game, view.youId, target); this.emit(); }
    choose(idx) { const err = G.choose(this.game, view.youId, idx); if (err) toast(err); this.emit(); }
    call() { if (this.game.phase === 'ready') G.callSquare(this.game, G.randomSquare(this.game)); this.emit(); }
    setSettings(s) { Object.assign(this.settings, s); this.emit(); }
    playAgain() { this.phase = 'setup'; this.setupIdx = 0; this.grids = {}; this.game = null; this.unlocked = null; this.emit(); }
    leave() { this.close(); }
    close() { clearTimeout(this.timer); this.timer = null; }
  }

  // ------------------------------------------------------------------ view plumbing
  function onView(v) {
    if (v.phase === 'setup' && ui.lastPhase !== 'setup') ui.setupGen++;
    ui.lastPhase = v.phase;
    view = v;
    const key = v.setupKey || (v.phase === 'setup' ? `${v.code}:${ui.setupGen}` : null);
    if (v.phase === 'setup' && key !== ui.setupKey) {
      ui.setupKey = key;
      ui.setup = v.myGrid ? v.myGrid.slice() : new Array(CELLS).fill(null);
      ui.setupSel = null;
    }
    if (v.phase !== 'game') ui.resultsTab = null;
    ui.deadlineAt = v.deadlineIn != null ? Date.now() + v.deadlineIn : null;
    // The browser checks in every second. Only rebuild the screen when something
    // actually changed, so buttons, focus, scrolling and open menus aren't reset.
    // (The countdown text is updated separately by the timer below.)
    const { deadlineIn, ...rest } = v;
    const sig = JSON.stringify(rest) + (deadlineIn != null ? '|timer' : '');
    if (sig === ui.viewSig) return;
    ui.viewSig = sig;
    render();
  }

  function goHome() {
    if (ctrl) ctrl.close();
    ctrl = null;
    view = null;
    ui.lastPhase = null;
    ui.viewSig = null;
    ui.setupKey = null;
    chatLog.replaceChildren();
    setConn(null);
    history.replaceState(null, '', '/');
    render();
  }

  $('#leaveBtn').onclick = () => {
    if (!ctrl) return;
    const inGame = view && (view.phase === 'game' || view.phase === 'setup') && !(view.game && view.game.phase === 'over');
    if (inGame && !confirm('Leave this game?')) return;
    ctrl.leave();
    goHome();
  };
  $('#brand').addEventListener('click', (e) => { if (ctrl) { e.preventDefault(); $('#leaveBtn').click(); } });

  setInterval(() => {
    if (!ui.deadlineAt) return;
    const s = Math.max(0, Math.ceil((ui.deadlineAt - Date.now()) / 1000));
    document.querySelectorAll('.timer-text').forEach((el) => { el.textContent = `${s}s`; });
  }, 250);

  function timerEl() {
    if (!ui.deadlineAt) return null;
    return h('span', { class: 'timer' }, '⏳ ', h('span', { class: 'timer-text' }, `${Math.max(0, Math.ceil((ui.deadlineAt - Date.now()) / 1000))}s`));
  }

  // ------------------------------------------------------------------ rendering
  function render() {
    const main = $('#main');
    main.replaceChildren();
    $('#leaveBtn').classList.toggle('hidden', !ctrl);
    updateChatChrome();
    if (!ctrl) return main.append(renderHome());
    if (!view) return main.append(h('div', { class: 'card center' }, h('h2', null, '⚓ Connecting…')));
    if (view.gate) return main.append(renderGate());
    if (view.phase === 'localSetup') return main.append(renderLocalLobby());
    if (view.phase === 'lobby') return main.append(renderLobby());
    if (view.phase === 'setup') return main.append(renderSetup());
    if (view.phase === 'game') return main.append(view.game.phase === 'over' ? renderResults() : renderGame());
    return null;
  }

  // ---- home
  function renderHome() {
    const params = new URLSearchParams(location.search);
    const nameInput = h('input', { id: 'nameInput', maxLength: 20, placeholder: 'e.g. Captain Calamity', value: savedName(), 'aria-label': 'Your pirate name' });
    nameInput.addEventListener('input', () => localStorage.setItem(NAME_KEY, nameInput.value.trim()));
    const codeInput = h('input', { class: 'code-input', maxLength: 6, placeholder: 'ABCDEF', value: (params.get('code') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 6), 'aria-label': 'Lobby code' });
    codeInput.addEventListener('input', () => { codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z]/g, ''); });
    const getName = () => {
      const n = nameInput.value.trim();
      if (!n) { nameInput.focus(); toast('Choose a pirate name first!'); return null; }
      localStorage.setItem(NAME_KEY, n);
      return n;
    };
    const join = () => {
      const name = getName();
      if (!name) return;
      if (codeInput.value.length !== 6) { codeInput.focus(); return toast('Lobby codes are 6 letters long.'); }
      ctrl = new OnlineCtrl();
      ctrl.send({ type: 'join', code: codeInput.value, name });
      render();
    };
    codeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') join(); });
    if (codeInput.value.length === 6) setTimeout(() => (nameInput.value ? codeInput : nameInput).focus(), 0);

    return h('div', null,
      h('section', { class: 'hero' },
        h('h1', null, '🏴‍☠️ The Pirate Game'),
        h('p', null, 'The classic classroom game of greed, gold and treachery. Hide 49 treasures on a 7×7 map, then rob, swap and bank your way to the richest chest.')),
      h('div', { class: 'card name-card' }, h('label', { for: 'nameInput' }, '🦜 Your pirate name'), nameInput),
      h('div', { class: 'home-grid' },
        h('div', { class: 'card' },
          h('h2', null, '⚓ Host online'),
          h('p', null, 'Create a lobby and get a 6-letter code to share with your crew. Add bots if you are short-handed.'),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn big', type: 'button', onclick: () => { const name = getName(); if (!name) return; ctrl = new OnlineCtrl(); ctrl.send({ type: 'create', name }); render(); } }, 'Create lobby')),
        h('div', { class: 'card' },
          h('h2', null, '🗝️ Join a crew'),
          h('p', null, 'Got a code from a friend? Enter it here.'),
          h('div', { class: 'row' }, codeInput),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn big', type: 'button', onclick: join }, 'Join lobby')),
        h('div', { class: 'card' },
          h('h2', null, '🏝️ Local game'),
          h('p', null, 'Play on this device: pass it around the table, or take on computer pirates.'),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn big secondary', type: 'button', onclick: () => { ctrl = new LocalCtrl(); ctrl.emit(); } }, 'Play locally'))),
      h('p', { class: 'center', style: 'color: var(--parch); opacity: .8' }, 'New to the game? ', h('a', { href: '#', style: 'color: var(--gold)', onclick: (e) => { e.preventDefault(); openModal(rulesContent()); } }, 'Read the rules')));
  }

  // ---- online lobby
  function renderLobby() {
    const link = `${location.origin}/?code=${view.code}`;
    const copy = (text, what) => {
      (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject())
        .then(() => toast(`${what} copied!`), () => toast(text));
    };
    const host = view.isHost;
    return h('div', null,
      h('div', { class: 'card' },
        h('h2', null, 'Lobby code'),
        h('div', { class: 'code-box' },
          h('span', { class: 'code', 'aria-label': `Lobby code ${view.code.split('').join(' ')}` }, view.code),
          h('button', { class: 'btn secondary small', type: 'button', onclick: () => copy(view.code, 'Code') }, '📋 Copy code'),
          h('button', { class: 'btn secondary small', type: 'button', onclick: () => copy(link, 'Invite link') }, '🔗 Copy invite link')),
        h('p', { class: 'muted' }, 'Friends can join by entering this code on the home page.')),
      h('div', { class: 'card' },
        h('div', { class: 'row' },
          h('h2', null, `Crew (${view.members.length}/12)`),
          h('span', { class: 'spacer' }),
          host && h('button', { class: 'btn secondary small', type: 'button', onclick: () => ctrl.send({ type: 'addBot' }) }, '🤖 Add bot')),
        h('ul', { class: 'members' }, view.members.map((m) => h('li', null,
          h('span', null, m.bot ? '🤖' : m.host ? '👑' : '🏴‍☠️'),
          h('span', { class: 'name', title: m.name }, m.name),
          m.id === view.youId && h('span', { class: 'tag you' }, 'you'),
          !m.connected && h('span', { class: 'tag off' }, 'away'),
          host && m.id !== view.youId && h('button', { class: 'btn ghost small', type: 'button', title: `Remove ${m.name}`, onclick: () => ctrl.send({ type: 'kick', id: m.id }) }, '✕'))))),
      h('div', { class: 'card' },
        host ? h('div', null,
          settingsRow(),
          h('div', { class: 'row', style: 'margin-top: .8rem' },
            h('button', { class: 'btn big', type: 'button', disabled: view.members.length < 2, onclick: () => ctrl.send({ type: 'start' }) }, '⛵ Set sail!'),
            view.members.length < 2 && h('span', { class: 'muted' }, 'Waiting for at least one more pirate (or add a bot).')))
          : h('p', null, `⏳ Waiting for ${(view.members.find((m) => m.host) || {}).name || 'the host'} to start the game…`),
));
  }

  function settingsRow() {
    const s = view.settings;
    return h('div', { class: 'row' },
      h('label', { class: 'row' },
        h('input', { type: 'checkbox', checked: s.autoCall, onchange: (e) => ctrl.setSettings({ autoCall: e.target.checked }) }),
        'Call squares automatically'),
      s.autoCall && h('label', { class: 'row' }, 'every',
        h('select', { onchange: (e) => ctrl.setSettings({ callDelay: Number(e.target.value) }) },
          [2, 3, 4, 6, 8, 10, 15].map((n) => h('option', { value: n, selected: n === s.callDelay ? true : null }, `${n}s`)))));
  }

  // ---- local lobby
  function renderLocalLobby() {
    const c = ctrl;
    return h('div', null,
      h('div', { class: 'card' },
        h('h2', null, '🏝️ Local game'),
        h('p', { class: 'muted' }, 'Everyone plays on this device. When it is someone\'s turn, the game will ask you to pass the device so nobody peeks at another pirate\'s map.'),
        h('ul', { class: 'members' }, c.players.map((p) => {
          const inp = h('input', { value: p.name, maxLength: 20, 'aria-label': 'Player name', style: 'flex:1; min-width:0; padding:.3rem .5rem' });
          inp.addEventListener('input', () => { p.name = inp.value; });
          return h('li', null, h('span', null, p.bot ? '🤖' : '🏴‍☠️'), inp,
            c.players.length > 2 && h('button', { class: 'btn ghost small', type: 'button', title: 'Remove', onclick: () => c.removePlayer(p.id) }, '✕'));
        })),
        h('div', { class: 'row', style: 'margin-top: .8rem' },
          h('button', { class: 'btn secondary small', type: 'button', onclick: () => c.addPlayer(false) }, '➕ Add player'),
          h('button', { class: 'btn secondary small', type: 'button', onclick: () => c.addPlayer(true) }, '🤖 Add bot'))),
      h('div', { class: 'card' },
        settingsRow(),
        h('div', { class: 'row', style: 'margin-top: .8rem' },
          h('button', { class: 'btn big', type: 'button', onclick: () => c.beginSetup() }, '⛵ Set sail!'))));
  }

  // ---- pass-the-device gate (local)
  function renderGate() {
    const g = view.gate;
    return h('div', { class: 'card gate' },
      h('div', { class: 'big-emoji' }, '🙈'),
      h('h2', null, `Pass the device to ${g.name}`),
      h('p', null, `${g.name}, it's time to ${g.why}. Everyone else, no peeking!`),
      h('button', { class: 'btn big', type: 'button', onclick: () => ctrl.unlock(g.id) }, `I'm ${g.name} — show me`));
  }

  // ---- board
  function cellContent(id) {
    if (!id) return [];
    const it = ITEMS[id];
    return [h('span', { class: 'ic' }, it.icon), h('span', null, it.short)];
  }
  function renderBoard(grid, opts = {}) {
    const called = new Set(opts.called || []);
    const b = h('div', { class: 'board', role: 'grid', 'aria-label': opts.label || 'Treasure map' });
    b.append(h('div'));
    for (const c of COLS) b.append(h('div', { class: 'hdr' }, c));
    for (let r = 0; r < SIZE; r++) {
      b.append(h('div', { class: 'hdr' }, r + 1));
      for (let c = 0; c < SIZE; c++) {
        const i = r * SIZE + c;
        const id = grid ? grid[i] : null;
        const cls = ['cell'];
        if (id) cls.push('k-' + ITEMS[id].kind); else cls.push('empty');
        if (called.has(i)) cls.push('called');
        if (opts.current === i) cls.push('current');
        const pickable = opts.pickable && !called.has(i);
        if (pickable) cls.push('pickable');
        const clickable = opts.onCell && (opts.pickable ? pickable : true);
        if (clickable) cls.push('clickable');
        const title = `${G.coord(i)}${id ? ` — ${ITEMS[id].name}: ${ITEMS[id].desc}` : ''}`;
        b.append(h('div', {
          class: cls.join(' '), title, role: 'gridcell', tabindex: clickable ? 0 : null,
          onclick: clickable ? () => opts.onCell(i) : null,
          onkeydown: clickable ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); opts.onCell(i); } } : null,
        }, id ? cellContent(id) : h('span', null, G.coord(i))));
      }
    }
    return b;
  }

  // ---- setup
  function remaining(id) { return ITEMS[id].count - ui.setup.filter((x) => x === id).length; }
  function nextAvailable(pref) {
    if (pref && remaining(pref) > 0) return pref;
    return ITEM_IDS.slice().reverse().find((id) => remaining(id) > 0) || null;
  }
  function renderSetup() {
    const local = view.mode === 'local';
    const me = view.members.find((m) => m.id === view.youId);
    const ready = !local && me && me.ready;
    const placed = ui.setup.filter(Boolean).length;
    const full = placed === CELLS;
    if (!ui.setupSel || remaining(ui.setupSel) <= 0) ui.setupSel = nextAvailable();

    const clickCell = (i) => {
      if (ready) return;
      const cur = ui.setup[i];
      const sel = ui.setupSel;
      if (cur && sel && sel !== cur && remaining(sel) > 0) ui.setup[i] = sel;
      else if (cur) { ui.setup[i] = null; ui.setupSel = cur; }
      else if (sel && remaining(sel) > 0) ui.setup[i] = sel;
      if (!ui.setupSel || remaining(ui.setupSel) <= 0) ui.setupSel = nextAvailable();
      render();
    };
    const submit = () => {
      if (!G.validGrid(ui.setup)) return toast('Place all 49 items first (or use Randomise).');
      if (local) ctrl.submitGrid(ui.setup);
      else ctrl.submitGrid(ui.setup, true);
    };
    const title = local ? `${me.name}'s treasure map` : 'Your treasure map';

    return h('div', { class: 'setup' },
      h('div', { class: 'card' },
        h('h2', null, `🗺️ ${title}`),
        renderBoard(ui.setup, { onCell: ready ? null : clickCell, label: title })),
      h('div', null,
        h('div', { class: 'card' },
          h('h3', null, ready ? '✅ You are ready!' : 'Hide your treasure'),
          ready
            ? h('p', null, 'Waiting for the rest of the crew to finish their maps…')
            : h('p', { class: 'muted' }, 'Pick an item below, then click squares on your map to place it. Click a placed item to pick it back up. Or just roll the dice!'),
          h('div', { class: 'progress', title: `${placed}/49 placed` }, h('div', { style: `width:${(placed / CELLS) * 100}%` })),
          h('p', { class: 'muted', style: 'margin:.3rem 0 .8rem' }, `${placed} / 49 placed`),
          !ready && h('div', { class: 'palette' }, ITEM_IDS.map((id) => {
            const n = remaining(id);
            return h('button', {
              type: 'button', class: `pal${ui.setupSel === id ? ' sel' : ''}${n === 0 ? ' done' : ''}`, title: ITEMS[id].desc,
              disabled: n === 0, onclick: () => { ui.setupSel = id; render(); },
            }, h('span', { class: 'ic' }, ITEMS[id].icon), h('span', null, ITEMS[id].short), h('span', { class: 'n' }, n));
          })),
          h('div', { class: 'row', style: 'margin-top: 1rem' },
            !ready && h('button', { class: 'btn secondary small', type: 'button', onclick: () => { ui.setup = G.randomGrid(); render(); } }, '🎲 Randomise'),
            !ready && placed > 0 && !full && h('button', { class: 'btn secondary small', type: 'button', onclick: () => { ui.setup = G.completeGrid(ui.setup); render(); } }, '✨ Fill the rest'),
            !ready && placed > 0 && h('button', { class: 'btn ghost small', type: 'button', onclick: () => { ui.setup = new Array(CELLS).fill(null); ui.setupSel = null; render(); } }, '🧹 Clear')),
          h('div', { class: 'row', style: 'margin-top: 1rem' },
            ready
              ? h('button', { class: 'btn secondary', type: 'button', onclick: () => ctrl.submitGrid(ui.setup, false) }, '✏️ Edit my map')
              : h('button', { class: 'btn big', type: 'button', disabled: !full, onclick: submit }, local ? '✅ Done — next pirate' : '✅ Ready!'))),
        h('div', { class: 'card' },
          h('h3', null, 'Crew'),
          h('ul', { class: 'members' }, view.members.map((m) => h('li', null,
            h('span', null, m.bot ? '🤖' : '🏴‍☠️'),
            h('span', { class: 'name' }, m.name),
            m.ready ? h('span', { class: 'tag ok' }, 'ready') : h('span', { class: 'tag off' }, 'placing…')))))));
  }

  // ---- game
  function renderGame() {
    const gv = view.game;
    const me = gv.players.find((p) => p.id === view.youId);
    const local = view.mode === 'local';
    const choosing = gv.phase === 'choosing' && gv.chooserId === view.youId;
    const name = (id) => (gv.players.find((p) => p.id === id) || {}).name || '?';

    // Banner: called square and what you got.
    const banner = h('div', { class: 'card' },
      h('div', { class: 'banner' },
        h('div', { class: 'called-sq', 'aria-label': 'Called square' }, gv.current == null ? '—' : G.coord(gv.current)),
        gv.current == null
          ? h('div', null, h('h3', null, 'Hoist the sails!'), h('div', { class: 'muted' }, 'The first square will be called soon.'))
          : h('div', { class: 'got' },
            h('span', { class: 'ic' }, ITEMS[me.lastItem].icon),
            h('div', null,
              h('div', { class: 'muted' }, local ? `${me.name} got` : 'You got'),
              h('h3', { style: 'margin:0' }, ITEMS[me.lastItem].name),
              h('div', null, ITEMS[me.lastItem].desc))),
        h('span', { class: 'spacer' }),
        h('div', { class: 'center' }, h('div', { class: 'muted' }, 'Round'), h('h3', { style: 'margin:0' }, `${gv.round} / 49`))));

    // What needs doing.
    let action;
    if (gv.myPending && !gv.myPending.chosen) {
      const item = gv.myPending.item;
      action = h('div', { class: 'card action' },
        h('div', { class: 'row' }, h('h3', null, `${ITEMS[item].icon} Choose who to ${G.VERB[item]}`), h('span', { class: 'spacer' }), timerEl()),
        h('div', { class: 'targets' }, gv.players.filter((p) => p.id !== view.youId).map((p) => h('button', {
          class: 'btn secondary target', type: 'button', onclick: () => ctrl.decide(p.id),
        }, h('span', null, `${p.bot ? '🤖 ' : ''}${p.name}`), h('small', null, '💰 ??? · 🛡️ ?'))),
        h('p', { class: 'muted', style: 'margin:.6rem 0 0' }, 'Nobody knows how much gold the others have, or who is hiding a Shield or Mirror. Choose wisely!')));
    } else if (choosing) {
      action = h('div', { class: 'card action' },
        h('div', { class: 'row' }, h('h3', null, '🧭 Pick the next square!'), h('span', { class: 'spacer' }), timerEl()),
        h('p', { style: 'margin:0' }, 'Click any square on your map that has not been called yet.'));
    } else {
      let text;
      const waiting = gv.players.filter((p) => p.waiting);
      if (gv.myPending) text = '🎯 Target locked in. Waiting for the others…';
      else if (gv.phase === 'deciding') text = `⏳ Waiting for ${waiting.map((p) => p.name).join(', ')} to choose…`;
      else if (gv.phase === 'choosing') text = `🧭 ${name(gv.chooserId)} is choosing the next square…`;
      else if (view.settings.autoCall) text = gv.current == null ? '⚓ The first square is coming up…' : '⚓ Next square coming up…';
      else text = view.isHost ? 'Call the next square when everyone is ready.' : '⚓ Waiting for the host to call the next square…';
      action = h('div', { class: 'card' },
        h('div', { class: 'row' },
          h('span', null, text),
          h('span', { class: 'spacer' }),
          gv.phase === 'ready' && view.settings.autoCall && timerEl(),
          gv.phase === 'ready' && view.isHost && h('button', { class: 'btn', type: 'button', onclick: () => ctrl.call() }, '📣 Call next square')));
    }

    const tabs = local && ctrl.humans().length > 1 && gv.phase === 'ready'
      ? h('div', { class: 'tabs' }, h('span', { class: 'muted', style: 'align-self:center' }, 'Map: '), ctrl.humans().map((p) => h('button', {
        type: 'button', class: `btn small ${p.id === view.youId ? 'active' : 'secondary'}`, onclick: () => ctrl.showTab(p.id),
      }, p.name)))
      : null;

    const board = h('div', { class: 'card' },
      tabs,
      h('h3', null, local ? `🗺️ ${me.name}'s map` : '🗺️ Your map'),
      renderBoard(gv.myGrid, { called: gv.called, current: gv.current, pickable: choosing, onCell: choosing ? (i) => ctrl.choose(i) : null }));

    return h('div', { class: 'game' },
      h('div', null, banner, action, board),
      h('div', null, scoreboard(gv), hostBox(), logBox(gv)));
  }

  function scoreboard(gv, final) {
    const rows = gv.players.slice().sort((a, b) => (b.total ?? -1) - (a.total ?? -1));
    const secret = h('span', { class: 'secret', title: 'Secret until the end of the game' }, '???');
    const num = (p, v) => (p.secret ? secret.cloneNode(true) : fmt(v));
    return h('div', { class: 'card' },
      h('h3', null, final ? '🏆 Final scores' : '💰 Treasure chests'),
      h('table', { class: 'scores' },
        h('thead', null, h('tr', null, final && h('th', null, '#'), h('th', null, 'Pirate'), !final && h('th', { title: 'Last item' }, 'Last'), h('th', { class: 'num' }, 'Cash'), h('th', { class: 'num' }, 'Bank'), h('th', { class: 'num' }, 'Total'))),
        h('tbody', null, rows.map((p, i) => h('tr', { class: p.id === view.youId ? 'me' : null },
          final && h('td', null, i + 1),
          h('td', null, `${p.bot ? '🤖 ' : ''}${p.name}`, ' ', p.secret ? '' : '🛡️'.repeat(p.shields) + '🪞'.repeat(p.mirrors), p.waiting ? ' ⏳' : ''),
          !final && h('td', { class: 'last', title: p.lastItem ? ITEMS[p.lastItem].name : 'Secret' }, p.lastItem ? ITEMS[p.lastItem].icon : (p.secret ? '❔' : '')),
          h('td', { class: 'num' }, num(p, p.cash)),
          h('td', { class: 'num' }, num(p, p.bank)),
          h('td', { class: 'num' }, p.secret ? secret.cloneNode(true) : h('b', null, fmt(p.total))))))),
      !final && h('p', { class: 'muted', style: 'margin:.6rem 0 0; font-size:.85rem' }, '🔒 Everyone\'s gold, bank, Shields and Mirrors are secret until the game ends. Only Robs, Kills, Swaps and Presents are announced.'));
  }

  function hostBox() {
    if (!view.isHost) return null;
    return h('div', { class: 'card' }, h('h3', null, view.mode === 'local' ? '⚙️ Game settings' : '👑 Host controls'), settingsRow());
  }

  function logBox(gv) {
    return h('div', { class: 'card' },
      h('h3', null, '📖 Captain\'s log'),
      h('div', { class: 'log' }, groupLog(gv.log).map((l) => h('div', { class: l.kind + (l.private ? ' private' : ''), title: l.private ? (gv.phase === 'over' ? 'Was secret during the game' : 'Only you can see this') : null }, l.private ? '🔒 ' : '', l.text))));
  }

  // Newest round first, but each round's lines in the order they happened.
  function groupLog(log) {
    const rounds = [];
    for (const l of log) {
      if (!rounds.length || rounds[rounds.length - 1].round !== l.round || l.kind === 'call') rounds.push({ round: l.round, lines: [] });
      rounds[rounds.length - 1].lines.push(l);
    }
    return rounds.reverse().flatMap((r) => r.lines);
  }

  // ---- results
  function renderResults() {
    const gv = view.game;
    const res = gv.results;
    const medals = ['🥇', '🥈', '🥉'];
    if (!ui.resultsTab || !gv.grids[ui.resultsTab]) ui.resultsTab = gv.grids[view.youId] ? view.youId : res[0].id;
    const winnerIsMe = res[0].id === view.youId && view.mode === 'online';
    return h('div', null,
      h('div', { class: 'card center' },
        h('h1', null, winnerIsMe ? '🏆 You win!' : `🏆 ${res[0].name} wins!`),
        h('div', { class: 'podium' }, res.slice(0, 3).map((p, i) => h('div', { class: `place${i === 0 ? ' first' : ''}` },
          h('div', { class: 'medal' }, medals[i]),
          h('h3', { style: 'margin:.2rem 0' }, p.name),
          h('div', null, h('b', null, fmt(p.total)), ' gold'),
          h('small', { class: 'muted' }, `${fmt(p.cash)} cash + ${fmt(p.bank)} bank`)))),
        h('div', { class: 'row', style: 'justify-content:center' },
          view.isHost && h('button', { class: 'btn big', type: 'button', onclick: () => ctrl.playAgain() }, '🔁 Play again'),
          !view.isHost && h('span', { class: 'muted' }, 'Waiting for the host to start another round…'),
          h('button', { class: 'btn secondary big', type: 'button', onclick: () => { ctrl.leave(); goHome(); } }, '🏠 Home'))),
      h('div', { class: 'game' },
        h('div', { class: 'card' },
          h('h3', null, '🗺️ Everyone\'s maps'),
          h('div', { class: 'tabs' }, res.map((p) => h('button', {
            type: 'button', class: `btn small ${p.id === ui.resultsTab ? 'active' : 'secondary'}`, onclick: () => { ui.resultsTab = p.id; render(); },
          }, p.name))),
          renderBoard(gv.grids[ui.resultsTab], { label: 'Map' })),
        h('div', null, scoreboard(gv, true), logBox(gv))));
  }

  // ------------------------------------------------------------------ boot
  try {
    const sess = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
    if (sess && sess.code && sess.token) {
      ctrl = new OnlineCtrl();
      ctrl.session = sess;
      ctrl.poll();
    }
  } catch { /* ignore */ }
  render();
})();
