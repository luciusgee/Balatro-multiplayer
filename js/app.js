// Phone UI: home, lobby, play, reveal, draft, game over.
(function () {
  'use strict';
  const BUILD = 'joker-royale-v25'; // keep in step with sw.js
  const R = window.Rules;
  const $ = (sel, el) => (el || document).querySelector(sel);
  const app = $('#app');
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => (Math.round(n * 100) / 100).toLocaleString();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const store = {
    get name() { return localStorage.getItem('jr-name') || ''; },
    set name(v) { localStorage.setItem('jr-name', v); },
    // Per tab, so two tabs on one device never fight over a seat. It
    // survives reloads, which is when it's needed.
    get token() {
      let t = sessionStorage.getItem('jr-token');
      if (!t) { t = Math.random().toString(36).slice(2) + Date.now().toString(36); sessionStorage.setItem('jr-token', t); }
      return t;
    },
    get gloat() { return localStorage.getItem('jr-gloat') || ''; },
    set gloat(v) { localStorage.setItem('jr-gloat', v); },
    get avatar() { return localStorage.getItem('jr-avatar') || ''; },
    set avatar(v) { localStorage.setItem('jr-avatar', v); },
    get hostSave() { try { return JSON.parse(localStorage.getItem('jr-host') || 'null'); } catch (e) { return null; } },
    set hostSave(v) { if (v) localStorage.setItem('jr-host', JSON.stringify(v)); else localStorage.removeItem('jr-host'); },
  };

  // ------------------------------------------------------------ session
  const S = {
    mode: null, // 'host' | 'client'
    code: null,
    view: null,
    myId: null,
    // host only
    game: null, conns: new Map(), hostHandle: null,
    // client only
    conn: null, fatal: false,
    // local UI state
    selected: [], sort: localStorage.getItem('jr-sort') || 'rank',
    seenPlays: 0, seenHand: 0, shownReveal: 0, pick: null, crushed: {}, stage: {},
  };

  if (Net.isLocal) { window.__S = S; window.__act = (pid, msg) => hostHandle(pid, msg); } // test hook, local test mode only

  // Haptics. Android: the vibration API. iPhone (iOS 18+): Safari ticks when
  // a switch checkbox is toggled, so click a hidden one. iPhone only allows
  // this straight from a tap; buzzes from animations work on Android only.
  const haptic = (() => {
    const canVibrate = typeof navigator.vibrate === 'function';
    const PATTERNS = { tap: 8, tick: 12, deal: [10, 40, 10], bump: 25, heavy: [40, 30, 60],
      win: [30, 60, 30, 60, 80], champ: [40, 60, 40, 60, 40, 60, 150] };
    // One switch kept on the page (rendered but out of sight) and flipped
    // each time. Safari gives a tick for each flip.
    let sw = null;
    const iosTick = () => {
      try {
        if (!sw) {
          sw = document.createElement('label');
          sw.setAttribute('aria-hidden', 'true');
          sw.style.cssText = 'position:fixed;left:-100px;top:0;width:1px;height:1px;opacity:0.01;overflow:hidden;pointer-events:none';
          const input = document.createElement('input');
          input.type = 'checkbox';
          input.setAttribute('switch', '');
          input.tabIndex = -1;
          sw.appendChild(input);
          document.body.appendChild(sw);
        }
        sw.click();
      } catch (e) { /* no haptics here */ }
    };
    return (kind) => {
      if (localStorage.getItem('jr-haptics') === 'off') return;
      if (canVibrate) {
        // Chrome refuses (and logs) vibration before the first tap.
        if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
        try { navigator.vibrate(PATTERNS[kind] || 10); } catch (e) { /* ignore */ }
        return;
      }
      iosTick();
      const extra = { deal: 1, heavy: 1, win: 2, champ: 4 }[kind] || 0;
      for (let i = 1; i <= extra; i++) setTimeout(iosTick, 90 * i);
    };
  })();

  // Short low thumps for the countdown, made on the fly (no sound files).
  // Phones only allow sound after a tap, so the first tap unlocks it.
  let actx = null;
  const unlockAudio = () => {
    if (actx || localStorage.getItem('jr-sound') === 'off') return;
    try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { actx = null; }
  };
  document.addEventListener('pointerdown', unlockAudio, { capture: true });
  function thump(freq, vol, len) {
    if (!actx || localStorage.getItem('jr-sound') === 'off') return;
    if (actx.state === 'suspended') actx.resume();
    const t = actx.currentTime;
    const o = actx.createOscillator();
    const g = actx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(freq * 0.5, t + len);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    o.connect(g).connect(actx.destination);
    o.start(t);
    o.stop(t + len + 0.02);
  }
  function cue(kind) {
    if (kind === 'warn') { thump(220, 0.15, 0.25); haptic('bump'); }
    else if (kind === 'hot') { thump(180, 0.22, 0.3); setTimeout(() => thump(180, 0.22, 0.3), 180); haptic('heavy'); }
    else if (kind === 'boom') { thump(110, 0.35, 0.45); haptic('heavy'); }
  }

  function act(msg) {
    if (S.mode === 'host' || S.mode === 'local') hostHandle(S.myId, msg);
    else if (S.conn) S.conn.send({ t: 'act', msg });
  }

  // ------------------------------------------------------------ hosting
  function newCode() {
    const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    let c = '';
    for (let i = 0; i < 4; i++) c += A[Math.floor(Math.random() * A.length)];
    return c;
  }

  async function startHosting(name, resume) {
    S.mode = 'host';
    let game, code;
    if (resume) {
      code = resume.code;
      game = Game.restore(resume.game);
      const me = game.player(game.hostId);
      me.connected = true;
      S.myId = me.id;
    } else {
      code = newCode();
      game = new Game();
      S.myId = game.join(name, { token: store.token, avatar: store.avatar, gloat: store.gloat }).id;
    }
    S.game = game;
    S.code = code;
    S.fresh = !!resume;
    showLoading('Opening room ' + code + '...');
    try {
      S.hostHandle = await Net.host(code, onClientConnection, (st) => {
        if (st === 'online') hideBanner();
        else showBanner(st === 'reconnecting' ? 'Reconnecting to server' : st);
      });
    } catch (e) {
      S.mode = null;
      sessionStorage.removeItem('jr-hosting');
      renderHome(e.message);
      return;
    }
    history.replaceState(null, '', location.pathname + (Net.isLocal ? '?local=1' : ''));
    sessionStorage.setItem('jr-hosting', code);
    broadcast();
  }

  function onClientConnection(conn) {
    let pid = null;
    conn.onData((d) => {
      if (!d || typeof d !== 'object') return;
      if (d.t === 'hello') {
        const r = S.game.join(d.name, { token: d.token, avatar: d.avatar, gloat: d.gloat });
        if (r.error) { conn.send({ t: 'error', msg: r.error, fatal: true }); setTimeout(() => conn.close(), 500); return; }
        pid = r.id;
        const old = S.conns.get(pid);
        S.conns.set(pid, conn);
        if (old && old !== conn) old.close();
        conn.send({ t: 'welcome', id: pid, code: S.code });
        toast(`${esc(S.game.player(pid).name)} ${r.rejoined ? 'reconnected' : 'joined'}`);
        broadcast();
      } else if (d.t === 'act' && pid) {
        hostHandle(pid, d.msg || {});
      }
    });
    conn.onClose(() => {
      if (pid && S.conns.get(pid) === conn) {
        S.conns.delete(pid);
        const p = S.game.player(pid);
        if (p) toast(`${esc(p.name)} disconnected`);
        S.game.setConnected(pid, false);
        broadcast();
      }
    });
  }

  function hostHandle(pid, msg) {
    const err = S.game.act(pid, msg);
    if (err) {
      if (pid === S.myId) toast(esc(err));
      else { const c = S.conns.get(pid); c && c.send({ t: 'error', msg: err }); }
    }
    broadcast();
  }

  // The host's phone checks the clocks and moves the game on.
  setInterval(() => {
    if ((S.mode === 'host' || S.mode === 'local') && S.game && S.game.tick()) {
      broadcast();
    }
  }, 500);

  function broadcast() {
    const g = S.game;
    if (S.mode === 'local') {
      localStorage.setItem('jr-local', JSON.stringify({ game: g.toJSON(), at: Date.now() }));
      onView(g.viewFor(S.myId));
      localNext();
      return;
    }
    for (const [pid, conn] of S.conns) conn.send({ t: 'view', view: g.viewFor(pid) });
    store.hostSave = { code: S.code, game: g.toJSON(), at: Date.now(), name: (g.player(S.myId) || {}).name };
    onView(g.viewFor(S.myId));
  }

  // ------------------------------------------------------------ joining
  async function joinRoom(code, name) {
    S.mode = 'client';
    S.code = code;
    S.fatal = false;
    showLoading('Joining room ' + code + '...');
    try {
      await connectClient(name);
    } catch (e) {
      S.mode = null;
      sessionStorage.removeItem('jr-joined');
      renderHome(e.message, code);
    }
  }

  async function connectClient(name) {
    const conn = await Net.join(S.code, (st) => showLoading(st));
    S.conn = conn;
    S.fresh = true;
    conn.onData((d) => {
      if (d.t === 'view') { hideBanner(); onView(d.view); }
      else if (d.t === 'welcome') { S.myId = d.id; sessionStorage.setItem('jr-joined', JSON.stringify({ code: S.code, name })); history.replaceState(null, '', location.pathname + '?room=' + S.code + (Net.isLocal ? '&local=1' : '')); }
      else if (d.t === 'error') {
        if (d.fatal) { sessionStorage.removeItem('jr-joined'); S.fatal = true; S.mode = null; conn.close(); renderHome(d.msg, S.code); }
        else toast(esc(d.msg));
      }
    });
    conn.onClose(() => {
      if (S.conn !== conn || S.fatal || S.mode !== 'client') return;
      S.conn = null;
      reconnectLoop(name);
    });
    conn.send({ t: 'hello', name, token: store.token, avatar: store.avatar, gloat: store.gloat });
  }

  async function reconnectLoop(name) {
    for (let i = 1; S.mode === 'client' && !S.conn; i++) {
      showBanner('Connection lost. Reconnecting... (' + i + ')');
      try { await connectClient(name); return; } catch (e) { await sleep(2500); }
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') requestWakeLock();
  });

  let wakeLock = null;
  async function requestWakeLock() {
    try { if ('wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch (e) {}
  }

  // ------------------------------------------------------------ views
  function onView(v) {
    const prev = S.view;
    S.view = v;
    timerFromView(v);
    chatOnView(prev, v);
    S.myId = v.you;
    if (v.phase === 'lobby') { S.seenPlays = 0; }
    if (v.handSeq !== S.seenHand) {
      if (S.seenHand && v.phase === 'play') haptic('deal');
      S.seenHand = v.handSeq; S.seenPlays = 0; S.selected = [];
    }
    if (S.fresh) {
      S.fresh = false;
      S.seenPlays = v.me ? v.me.plays.length : 0;
      if (v.reveal) S.shownReveal = v.reveal.seq;
    }
    if (v.phase !== 'draft') { S.pick = null; S.gambling = false; S.shopOpen = false; S.shopPick = null; }
    if (v.me) {
      const ids = new Set(v.me.hand.map((c) => c.id));
      S.selected = S.selected.filter((id) => ids.has(id));
    }
    // queue animations
    if (v.me && v.me.plays.length > S.seenPlays && v.phase !== 'lobby') {
      const fresh = v.me.plays.slice(S.seenPlays);
      S.seenPlays = v.me.plays.length;
      for (const play of fresh) queueFx(() => animatePlay(play, v.me.jokers, 'You', 1));
    }
    if (v.reveal && v.reveal.seq > S.shownReveal) {
      S.shownReveal = v.reveal.seq;
      const reveal = v.reveal;
      S.revealing = reveal.seq; // hide the results until the hands have played out
      queueFx(async () => {
        try { await animateReveal(reveal, v); } finally {
          if (S.revealing === reveal.seq) { S.revealing = 0; render(); }
        }
        await slowReveal(reveal);
      });
    }
    if (prev && prev.phase === 'lobby' && v.phase === 'play') requestWakeLock();
    render();
  }

  function render() {
    const v = S.view;
    if (!v) return;
    // A new screen slides in; redraws of the same screen don't.
    const screen = v.phase + (v.phase === 'draft' && S.shopOpen ? '-shop' : '') + (S.mode === 'local' ? '-' + v.you : '');
    if (screen !== S.screen) {
      S.screen = screen;
      app.classList.remove('enter'); void app.offsetWidth; app.classList.add('enter');
      clearTimeout(S.enterTimer);
      S.enterTimer = setTimeout(() => app.classList.remove('enter'), 900);
    }
    switch (v.phase) {
      case 'lobby': renderLobby(v); break;
      case 'play': renderPlay(v); break;
      case 'reveal': renderReveal(v); break;
      case 'draft': renderDraft(v); break;
      case 'over': renderOver(v); break;
    }
    countUps();
  }

  // Numbers marked data-count roll up (or down) to their new value.
  S.counts = {};
  S.seenPoints = {};
  S.gainAt = {};
  // True for a moment after a player's points go up while the scoreboard shows.
  function gained(p) {
    const seen = S.seenPoints[p.id];
    S.seenPoints[p.id] = p.points;
    if (seen != null && p.points > seen) S.gainAt[p.id] = performance.now();
    return performance.now() - (S.gainAt[p.id] || -1e9) < 1500;
  }
  function countUps() {
    for (const el of app.querySelectorAll('[data-count]')) {
      const key = el.dataset.count;
      const to = Number(el.textContent.replace(/,/g, ''));
      const from = S.counts[key];
      S.counts[key] = to;
      if (from == null || from === to || !Number.isFinite(to)) continue;
      const t0 = performance.now(), len = 500;
      el.classList.add('counting');
      const step = (t) => {
        const k = Math.min(1, (t - t0) / len);
        if (!el.isConnected) return;
        el.textContent = fmt(Math.round(from + (to - from) * (1 - Math.pow(1 - k, 3))));
        if (k < 1) requestAnimationFrame(step); else el.classList.remove('counting');
      };
      requestAnimationFrame(step);
    }
  }

  // Played cards shoot up off the table; discards slide off to the side.
  function flyCards(ids, way) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    ids.forEach((id, k) => {
      const el = app.querySelector(`.hand .card[data-id="${id}"]`);
      if (!el) return;
      const r = el.getBoundingClientRect();
      const ghost = el.cloneNode(true);
      ghost.classList.add('flying');
      Object.assign(ghost.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px' });
      document.body.appendChild(ghost);
      const end = way === 'up' ? `translate(${(k - ids.length / 2) * 14}px, -${r.top + 140}px) rotate(${(k - 2) * 8}deg)`
        : `translate(${window.innerWidth - r.left + 60}px, -30px) rotate(40deg)`;
      ghost.animate([{ transform: 'none', opacity: 1 }, { transform: end, opacity: way === 'up' ? 1 : 0.6 }],
        { duration: way === 'up' ? 420 : 380, delay: k * 40, easing: 'cubic-bezier(.5,-0.3,.7,.4)', fill: 'forwards' })
        .finished.then(() => ghost.remove(), () => ghost.remove());
    });
  }

  // ------------------------------------------------------------ pieces
  const SUIT_FILE = { S: 'spades', H: 'hearts', C: 'clubs', D: 'diamonds' };
  function cardSrc(c) {
    const r = c.r <= 10 ? String(c.r).padStart(2, '0') : R.rankLabel(c.r);
    return `assets/cards/card_${SUIT_FILE[c.s]}_${r}.png`;
  }
  function cardHTML(c, extra) {
    return `<div class="card ${extra || ''}" data-id="${c.id}"><img src="${cardSrc(c)}" alt="${R.rankLabel(c.r)} of ${R.SUIT_NAME[c.s]}" draggable="false"></div>`;
  }
  const avatar = (id, cls) => `<div class="av ${cls || ''}"><img src="assets/avatars/${id || 'helm'}.png" alt="" draggable="false"></div>`;
  const avatarOf = (v, pid) => (v.players.find((p) => p.id === pid) || {}).avatar;
  // The player out in front on game points (no glow while tied or at 0).
  const leaderOf = (v) => {
    const top = Math.max(0, ...v.players.map((p) => p.points));
    const lead = v.players.filter((p) => p.points === top);
    return top > 0 && lead.length === 1 ? lead[0].id : null;
  };
  const icon = (id, cls) => `<img class="${cls || 'ico'}" src="assets/icons/${id}.png" alt="" draggable="false">`;

  function jokerHTML(id, extra, i) {
    const j = R.JOKER_BY_ID[id];
    if (!j) return '';
    return `<div class="joker r${j.rarity} ${extra || ''}" data-id="j-${id}" data-joker="${id}" data-i="${i == null ? '' : i}">
      ${icon(id)}<div class="jn">${esc(j.name)}</div></div>`;
  }
  const jokerIcons = (ids) => ids.map((j) => icon(j, 'ico sm')).join('');

  function scoreboardHTML(v) {
    const t = v.settings.target;
    const gain = Object.fromEntries(v.players.map((p) => [p.id, gained(p)]));
    return `<div class="scoreboard">${v.players.map((p) => `
      <div class="pl ${p.id === v.you ? 'me' : ''} ${p.connected ? '' : 'off'}">
        <div class="pn">${avatar(p.avatar, 'xs' + (p.id === leaderOf(v) ? ' glow' : ''))}${esc(p.name)}</div>
        <div class="pips">${Array.from({ length: t }, (_, i) => `<i class="${i < p.points ? 'on' : ''} ${i === p.points - 1 && gain[p.id] ? 'gain' : ''}"></i>`).join('')}</div>
        ${v.phase === 'lobby' || v.phase === 'over' || p.out || v.sudden ? '' : `<div class="hwt">Total ${p.roundScore == null ? '?' : fmt(p.roundScore)}</div>`}
        <div class="ps">${esc(p.status)}</div>
      </div>`).join('')}</div>`;
  }

  // ------------------------------------------------------------ chat
  // A message board for the room. New messages only bump a counter and show
  // a small preview; nothing stops play. It lives outside #app so redraws
  // never wipe what you're typing.
  S.chatSeen = 0;
  const lastChatN = (v) => (v && v.chat && v.chat.length ? v.chat[v.chat.length - 1].n : 0);
  const chatUnread = (v) => (v && v.chat ? v.chat.filter((m) => m.n > S.chatSeen && m.id !== v.you).length : 0);
  const chatBox = document.createElement('div');
  chatBox.id = 'chat';
  chatBox.hidden = true;
  chatBox.innerHTML = `<div class="chatpanel"><div class="chathead"><b>Chat</b><button class="icon" data-chat="close">Close</button></div>
    <div class="chatlist"></div>
    <form class="chatform"><input maxlength="140" placeholder="Say something" autocomplete="off" enterkeyhint="send"><button class="btn orange small">Send</button></form></div>`;
  document.body.appendChild(chatBox);
  const chatList = chatBox.querySelector('.chatlist');
  const chatInput = chatBox.querySelector('input');
  function drawChat() {
    const v = S.view;
    const msgs = (v && v.chat) || [];
    const atBottom = chatList.scrollTop + chatList.clientHeight >= chatList.scrollHeight - 30;
    chatList.innerHTML = msgs.length ? msgs.map((m) => `<div class="cmsg ${m.id === v.you ? 'mine' : ''}">${avatar(m.avatar, 'xs')}<b>${esc(m.name)}</b> <span>${esc(m.text)}</span></div>`).join('')
      : '<p class="tag">No messages yet.</p>';
    if (atBottom || !chatBox.dataset.drawn) chatList.scrollTop = chatList.scrollHeight;
    chatBox.dataset.drawn = '1';
    S.chatSeen = lastChatN(v);
  }
  function openChat() { chatBox.hidden = false; chatBox.dataset.drawn = ''; drawChat(); render(); }
  function closeChat() { chatBox.hidden = true; chatInput.blur(); render(); }
  chatBox.querySelector('[data-chat=close]').onclick = closeChat;
  chatBox.addEventListener('click', (e) => { if (e.target === chatBox) closeChat(); });
  chatBox.querySelector('form').onsubmit = (e) => {
    e.preventDefault();
    const text = chatInput.value.trim();
    if (!text) return;
    act({ t: 'chat', text });
    chatInput.value = '';
  };
  // Called on every new view: refresh the open board, or preview new messages.
  function chatOnView(prev, v) {
    if (!v.chat) return;
    if (!prev) { S.chatSeen = lastChatN(v); return; }
    if (!chatBox.hidden) { drawChat(); return; }
    const before = lastChatN(prev);
    const fresh = v.chat.filter((m) => m.n > before && m.id !== v.you);
    if (prev && fresh.length) {
      const m = fresh[fresh.length - 1];
      chatPeek(`<b>${esc(m.name)}</b> ${esc(m.text)}`);
    }
  }
  const peek = document.createElement('div');
  peek.id = 'chatpeek';
  peek.hidden = true;
  document.body.appendChild(peek);
  let peekTimer = null;
  function chatPeek(html) {
    peek.innerHTML = html;
    peek.hidden = false;
    peek.onclick = () => { peek.hidden = true; openChat(); };
    clearTimeout(peekTimer);
    peekTimer = setTimeout(() => { peek.hidden = true; }, 3500);
  }

  function header(v, title) {
    return `<header class="top">
      <div class="title">${title}</div>
      <div class="room">${S.mode === 'local' ? 'Pass and play' : `Room <b>${S.code}</b>`}</div>
      ${S.mode === 'local' ? '' : `<button class="icon chatbtn" data-act="chat">Chat${chatUnread(v) ? `<i>${chatUnread(v)}</i>` : ''}</button>`}
      <button class="icon" data-act="menu" aria-label="Menu">Menu</button>
    </header>`;
  }

  // One click listener for the whole screen. Each render sets the handlers,
  // so screens can be updated in place without piling up listeners.
  let handlers = {};
  function bind(map) { handlers = map || {}; }
  app.addEventListener('click', (e) => {
    const t = e.target;
    const swap = handlers.replaceJoker && t.closest('.jokers.replace [data-joker]');
    if (swap) { handlers.replaceJoker(swap, e); return; }
    const a = t.closest('[data-act]');
    if (a) {
      if (a.disabled) return;
      const fn = handlers[a.dataset.act] || common[a.dataset.act];
      if (fn) { haptic('tap'); fn(a, e); }
      return;
    }
    const card = t.closest('.hand .card');
    if (card) { if (handlers.card) { haptic('tap'); handlers.card(card, e); } return; }
    const offer = t.closest('.offer:not(.owned)');
    if (offer) { if (handlers.offer) handlers.offer(offer, e); return; }
    const jk = t.closest('[data-joker]');
    if (jk) {
      const j = R.JOKER_BY_ID[jk.dataset.joker];
      if (j) toast(`<b>${esc(j.name)}</b><br>${esc(j.text)}`);
    }
  });

  // Updates the screen to match new HTML, touching only what changed. Card
  // images that are already showing stay put, so nothing blinks when someone
  // else plays.
  function patch(html) {
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    morphChildren(app, tpl.content);
  }
  const keyOf = (n) => (n.nodeType === 1 && n.dataset.id != null ? n.nodeName + n.dataset.id : null);
  function morphChildren(oldP, newP) {
    const olds = [...oldP.childNodes];
    const byKey = new Map();
    for (const n of olds) { const k = keyOf(n); if (k) byKey.set(k, n); }
    const used = new Set();
    const result = [];
    for (const nn of [...newP.childNodes]) {
      const k = keyOf(nn);
      let m = null;
      if (k) m = byKey.get(k) || null;
      else m = olds.find((o) => !used.has(o) && !keyOf(o) && o.nodeName === nn.nodeName && (o.nodeType !== 1 || o.className === nn.className)) || null;
      if (m && used.has(m)) m = null;
      if (m) { used.add(m); morphNode(m, nn); result.push(m); } else result.push(nn);
    }
    result.forEach((n, i) => { if (oldP.childNodes[i] !== n) oldP.insertBefore(n, oldP.childNodes[i] || null); });
    while (oldP.childNodes.length > result.length) oldP.removeChild(oldP.lastChild);
  }
  function morphNode(o, n) {
    if (o.nodeType !== 1) { if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue; return; }
    for (const a of [...o.attributes]) if (!n.hasAttribute(a.name)) o.removeAttribute(a.name);
    for (const a of [...n.attributes]) if (o.getAttribute(a.name) !== a.value) o.setAttribute(a.name, a.value);
    if ('disabled' in o) o.disabled = n.hasAttribute('disabled');
    morphChildren(o, n);
  }

  const common = {
    menu() { showMenu(); },
    hands() { showHandsTable(); },
    chat() { openChat(); },
  };

  // ------------------------------------------------------------ home
  function renderHome(error, code) {
    const params = new URLSearchParams(location.search);
    code = code || (params.get('room') || '').toUpperCase();
    const save = store.hostSave;
    const canResume = save && save.game && save.game.phase !== 'lobby' && Date.now() - save.at < 6 * 3600e3;
    app.innerHTML = `
      <div class="home">
        <div class="logo"><div class="fan"><img src="assets/cards/card_spades_A.png" alt=""><img src="assets/cards/card_joker_red.png" alt=""><img src="assets/cards/card_hearts_K.png" alt=""></div><h1>${[...'Joker Royale'].map((ch, i) => (ch === ' ' ? ' ' : `<span style="--i:${i}">${ch}</span>`)).join('')}</h1></div>
        <p class="tag">2 to 4 players</p>
        ${error ? `<div class="err">${esc(error)}</div>` : ''}
        <label>Your name<input id="name" maxlength="14" value="${esc(store.name)}" placeholder="Name" autocomplete="nickname"></label>
        <div class="box">
          <label>Room code<input id="code" maxlength="4" value="${esc(code)}" placeholder="ABCD" autocapitalize="characters" autocomplete="off"></label>
          <button class="btn blue" data-act="join">Join room</button>
        </div>
        <div class="or">or</div>
        <button class="btn orange" data-act="create">Create a room</button>
        <button class="btn ghost" data-act="local">Pass and play</button>
        ${localSave() ? `<button class="btn ghost" data-act="localresume">Resume pass and play (round ${localSave().game.round})</button>` : ''}
        ${canResume ? `<button class="btn ghost" data-act="resume">Resume hosting room ${esc(save.code)} (round ${save.game.round})</button>` : ''}
        <button class="btn howto" data-act="rules">How to play</button>
        <p class="tag">Version ${BUILD.split('-v')[1]}</p>
        ${Net.isLocal ? '<p class="tag">Local test mode: rooms work between tabs of this browser.</p>' : ''}
      </div>`;
    const nameOf = () => {
      const n = $('#name').value.trim();
      if (!n) { $('#name').focus(); toast('Enter your name first'); return null; }
      store.name = n;
      return n;
    };
    $('#code').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, ''); });
    bind({
      create() { const n = nameOf(); if (n) startHosting(n); },
      join() {
        const n = nameOf();
        const c = $('#code').value.trim().toUpperCase();
        if (!n) return;
        if (c.length !== 4) { toast('Room codes are 4 letters'); $('#code').focus(); return; }
        joinRoom(c, n);
      },
      resume() { startHosting(store.name, save); },
      rules() { showRules(); },
      local() { renderLocalSetup(); },
      localresume() { startLocal(null, localSave().game); },
    });
  }

  function showLoading(text) {
    app.innerHTML = `<div class="home"><div class="logo"><img class="spin" src="assets/cards/card_back.png" alt=""></div><p class="tag">${esc(text)}</p>
      <button class="btn ghost small" data-act="cancel">Cancel</button></div>`;
    bind({ cancel() { sessionStorage.removeItem('jr-hosting'); sessionStorage.removeItem('jr-joined'); location.href = location.pathname + (Net.isLocal ? '?local=1' : ''); } });
  }

  // ------------------------------------------------------------ lobby
  function renderLobby(v) {
    const isHost = v.you === v.hostId;
    const myGloat = (v.players.find((p) => p.id === v.you) || {}).gloat || '';
    const link = location.origin + location.pathname + '?room=' + S.code + (Net.isLocal ? '&local=1' : '');
    const opt = (key, values, label) => `
      <div class="opt"><span>${label}</span><div class="seg">${values.map((x) =>
        `<button class="${v.settings[key] === x ? 'on' : ''}" data-act="set" data-k="${key}" data-v="${x}" ${isHost ? '' : 'disabled'}>${optLabel(key, x)}</button>`).join('')}</div></div>`;
    patch(`
      ${header(v, 'Lobby')}
      <div class="lobby">
        <div class="code-card">
          <div class="lbl">Room code</div>
          <div class="bigcode">${S.code}</div>
          <button class="btn ghost small" data-act="share">Share invite link</button>
        </div>
        <h3>Players ${v.players.length}/4</h3>
        <ul class="plist">${v.players.map((p) => `<li ${p.id === v.you ? 'data-act="pickav"' : ''}>${avatar(p.avatar, 'sm')}${esc(p.name)}${p.id === v.you ? ' <em>you</em>' : ''}${p.id === v.hostId ? ' <em>host</em>' : ''}${p.id === v.you ? '<span class="change">Change</span>' : ''}</li>`).join('')}
          ${Array.from({ length: 4 - v.players.length }, () => '<li class="empty">waiting...</li>').join('')}</ul>
        <button class="btn ghost small gloatbtn" data-act="gloat">${myGloat ? `Your gloat: "${esc(myGloat)}"` : 'Set your gloat (what you say when you win)'}</button>
        <h3>Rules ${isHost ? '' : '<small>(host picks)</small>'}</h3>
        ${opt('target', [3, 5, 7, 10], 'Rounds to win')}
        ${opt('hands', [1, 2, 3, 5], 'Hands per round')}
        ${opt('discards', [1, 2, 3, 4], 'Discards per round')}
        ${opt('timer', [0, 30, 45, 60], 'Time per hand')}
        <button class="btn howto" data-act="rules">How to play</button>
        ${isHost
          ? `<button class="btn orange" data-act="start">${v.players.length < 2 ? 'Start solo practice' : 'Start game'}</button>`
          : '<p class="tag">Waiting for the host to start</p>' + tickerHTML(v)}
      </div>`);
    bind({
      gloat() {
        const t = prompt('Your gloat. Shown to everyone when you win a round or the game.', myGloat);
        if (t === null) return;
        store.gloat = t.trim().slice(0, 60);
        act({ t: 'gloat', text: store.gloat });
      },
      pickav() {
        const taken = v.players.filter((p) => p.id !== v.you).map((p) => p.avatar);
        showAvatarPicker(taken, (id) => { store.avatar = id; act({ t: 'avatar', id }); });
      },
      set(el) { act({ t: 'settings', settings: { ...v.settings, [el.dataset.k]: Number(el.dataset.v) } }); },
      start() { act({ t: 'start' }); },
      rules() { showRules(); },
      async share() {
        if (navigator.share) { try { await navigator.share({ title: 'Joker Royale', text: 'Join my Joker Royale room ' + S.code, url: link }); return; } catch (e) { return; } }
        try { await navigator.clipboard.writeText(link); toast('Invite link copied'); } catch (e) { toast(esc(link)); }
      },
    });
  }

  // ------------------------------------------------------------ play
  function sortedHand(hand) {
    const suitOrder = { S: 0, H: 1, C: 2, D: 3 };
    return hand.slice().sort((a, b) => S.sort === 'suit'
      ? suitOrder[a.s] - suitOrder[b.s] || b.r - a.r
      : b.r - a.r || suitOrder[a.s] - suitOrder[b.s]);
  }

  const optLabel = (key, x) => (key === 'timer' ? (x ? x + 's' : 'Off') : x);

  // ------------------------------------------------------------ hand timer
  // The host's clock decides. Each view carries the time left; the screen
  // counts down from there. Loud bits (30, 15, last 5) only for your own clock.
  const T = { left: null, at: 0, mine: false, last: null };
  function timerFromView(v) {
    const live = v.phase === 'play' || v.phase === 'draft';
    const mine = live && v.me && v.me.timeLeft != null;
    const others = live ? v.players.filter((p) => p.timeLeft != null).map((p) => p.timeLeft) : [];
    T.left = mine ? v.me.timeLeft : others.length ? Math.max(...others) : null;
    T.mine = mine;
    T.at = performance.now();
    if (T.left == null) T.last = null;
  }
  const secsLeft = () => (T.left == null ? null : Math.max(0, Math.ceil((T.left - (performance.now() - T.at)) / 1000)));
  function timerHTML() {
    const total = (S.view && S.view.settings.timer) || 45;
    const raw = secsLeft();
    if (raw == null) return '';
    const n = Math.min(raw, total); // the deal animation's few seconds aren't shown
    const cls = n <= 5 ? 'boom' : n <= 15 ? 'hot' : n <= 30 ? 'warn' : '';
    return `<div class="timer ${cls} ${T.mine ? '' : 'theirs'}" data-id="timer">
      <span class="tlabel">${T.mine ? 'Time left' : 'Waiting, max'}</span><b class="tnum">${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}</b>
      <i class="tbar" style="width:${Math.min(100, (n / total) * 100)}%"></i></div>`;
  }
  setInterval(() => {
    const el = app.querySelector('.timer');
    const n = secsLeft();
    if (!el || n == null) return;
    const tmp = document.createElement('div');
    tmp.innerHTML = timerHTML();
    const fresh = tmp.firstElementChild;
    if (!fresh) return;
    el.className = fresh.className;
    el.querySelector('.tnum').textContent = fresh.querySelector('.tnum').textContent;
    el.querySelector('.tbar').style.width = fresh.querySelector('.tbar').style.width;
    if (!T.mine || n === T.last) return;
    const prev = T.last;
    T.last = n;
    if (prev == null) return;
    // Cues as the clock crosses each mark.
    const crossed = (m) => prev > m && n <= m;
    if (crossed(30)) { cue('warn'); el.animate([{ transform: 'scale(1.06)' }, { transform: 'scale(1)' }], { duration: 300 }); }
    else if (crossed(15)) { cue('hot'); el.animate([{ transform: 'scale(1.1)' }, { transform: 'scale(1)' }], { duration: 350 }); }
    else if (n <= 5 && n > 0) {
      cue('boom');
      el.querySelector('.tnum').animate([{ transform: 'scale(1.6)' }, { transform: 'scale(1)' }], { duration: 450, easing: 'ease-out' });
    }
  }, 200);

  function renderPlay(v) {
    const me = v.me;
    const hand = sortedHand(me.hand);
    const sel = hand.filter((c) => S.selected.includes(c.id));
    let preview = '<div class="pv-name dim">Select up to 5 cards</div>';
    if (sel.length) {
      const ev = R.evaluate(sel);
      const lvl = me.levels[ev.id] || 1;
      const hv = R.handValues(ev.id, lvl);
      preview = `<div class="pv-name">${R.HAND_BY_ID[ev.id].name} <small>lvl.${lvl}</small></div>
        <div class="cm"><span class="chips">${hv.chips}</span><b>×</b><span class="mult">${hv.mult}</span></div>`;
    }
    const done = me.handsLeft <= 0;
    const last = me.plays[me.plays.length - 1];
    const names = (ids) => ids.map((id) => esc((v.players.find((p) => p.id === id) || {}).name || '')).join(' vs ');
    const title = v.sudden ? 'Sudden death' : `Round ${v.round}`;
    patch(`
      ${header(v, title)}
      ${scoreboardHTML(v)}
      ${v.sudden ? `<div class="sudden">${me.out ? `${names(v.sudden).replace(/ vs /g, ' and ')} are tied. You're watching this round.` : 'Tied on points. Best hand wins the game.'}</div>` : ''}
      <div class="stats">
        <div class="stat"><span>Hand</span><b>${v.handNo}/${v.need}</b></div>
        <div class="stat"><span>Round score</span><b class="blue-t" data-count="round">${fmt(me.roundScore)}</b></div>
        <button class="stat btnlike" data-act="hands"><span>Info</span><b>?</b></button>
      </div>
      ${timerHTML()}
      <div class="jokers">${me.jokers.length ? me.jokers.map((j, i) => jokerHTML(j, '', i)).join('') : '<div class="nojk">No jokers</div>'}
        <div class="jcount">${me.jokers.length}/${Game.MAX_JOKERS}</div></div>
      <div class="preview">${me.out ? '<div class="pv-name">Watching</div><div class="dim">Results show when they finish</div>'
        : done ? `<div class="pv-name">${last ? `${R.HAND_BY_ID[last.result.hand].name}: ${fmt(me.handScore)}` : me.timedOut ? 'Out of time' : 'Skipped'}</div><div class="dim">Round total ${fmt(me.roundScore)}. Waiting for other players</div>` : preview}</div>
      ${done || me.out ? tickerHTML(v) : ''}
      ${hostDropButton(v)}
      ${done ? '' : `
      <div class="bottom">
      <div class="hand" style="--n:${hand.length}">${hand.map((c) => cardHTML(c, S.selected.includes(c.id) ? 'sel' : '')).join('')}</div>
      <div class="deckinfo">${me.deckCount} cards left in deck</div>
      <div class="actions">
        <button class="btn blue" data-act="play" ${sel.length ? '' : 'disabled'}>Play</button>
        <div class="sortbox"><span>Sort</span>
          <button class="${S.sort === 'rank' ? 'on' : ''}" data-act="sort" data-s="rank">Rank</button>
          <button class="${S.sort === 'suit' ? 'on' : ''}" data-act="sort" data-s="suit">Suit</button></div>
        <button class="btn red disc" data-act="discard" ${sel.length && me.discardsLeft > 0 ? '' : 'disabled'}>Discard<small>${me.discardsLeft} left</small></button>
      </div></div>`}`);
    const selIds = () => hand.filter((c) => S.selected.includes(c.id)).map((c) => c.id);
    bind({
      skipoff: skipOffline,
      drop: dropOffline,
      card(el) {
        const id = Number(el.dataset.id);
        if (S.selected.includes(id)) S.selected = S.selected.filter((x) => x !== id);
        else if (S.selected.length < 5) S.selected.push(id);
        else { toast('You can play up to 5 cards'); return; }
        render();
      },
      play() { const ids = selIds(); flyCards(ids, 'up'); S.selected = []; act({ t: 'play', ids }); },
      discard() {
        if (me.discardsLeft <= 0) { toast('No discards left this round'); return; }
        const ids = selIds(); flyCards(ids, 'side'); S.selected = []; act({ t: 'discard', ids });
      },
      sort(el) { S.sort = el.dataset.s; localStorage.setItem('jr-sort', S.sort); render(); },
    });
  }

  // ------------------------------------------------------------ reveal
  function renderReveal(v) {
    const rv = v.reveal;
    if (S.revealing === rv.seq) {
      patch(`${header(v, rv.sudden ? 'Sudden death' : `Round ${rv.round}`)}<div class="revealing">Revealing hands...</div>`);
      bind({});
      return;
    }
    const winners = new Set(rv.roundOver && rv.roundWinners ? rv.roundWinners : rv.winners);
    const nameOf = (id) => (v.players.find((p) => p.id === id) || {}).name || '';
    // "You win", "Ana wins", "Ana & Ben win"
    const who = (ids) => (ids.length === 1 && ids[0] === v.you && S.mode !== 'local' ? 'You win'
      : `${esc(ids.map(nameOf).join(' & '))} win${ids.length > 1 ? '' : 's'}`);
    const leadIds = rv.results.filter((r) => r.total === rv.results[0].total).map((r) => r.id);
    const leadLine = leadIds.length > 1 ? `${esc(leadIds.map(nameOf).join(' & '))} are level`
      : leadIds[0] === v.you && S.mode !== 'local' ? 'You lead' : `${esc(nameOf(leadIds[0]))} leads`;
    const totals = `Best total after ${rv.need} hand${rv.need > 1 ? 's' : ''} takes the round.`;
    const st = S.stage[rv.seq];
    const done = !st || st.done;
    const hiddenRow = (i) => !done && i < rv.results.length - st.shown;
    let head, sub = '';
    if (v.winners.length) { head = `${who(v.winners)} the game`; sub = ''; }
    else if (rv.suddenNext) {
      head = rv.sudden ? 'Still tied. Sudden death again' : 'Tied on points. Sudden death';
      sub = `${rv.suddenNext.map((id) => esc(nameOf(id))).join(' vs ')}. One hand, best score wins the game. Everyone else watches.`;
    } else if (rv.roundOver) { head = `${who(rv.roundWinners)} round ${rv.round}`; sub = `Totals after ${rv.need} hand${rv.need > 1 ? 's' : ''}.`; }
    else { head = `${leadLine} after hand ${rv.hand} of ${rv.need}`; sub = totals; }
    patch(`
      ${header(v, rv.sudden ? 'Sudden death' : `Round ${rv.round}`)}
      ${done ? scoreboardHTML(v) : ''}
      <div class="winline" data-id="wl-${rv.seq}-${done ? 1 : 0}">${done ? head : rv.roundOver ? `Round ${rv.round} results` : `Hand ${rv.hand} results`}</div>
      ${done && sub ? `<p class="tag">${sub}</p>` : ''}
      ${done ? gloatHTML(v, v.winners.length ? v.winners : rv.roundOver && !rv.suddenNext ? rv.roundWinners : []) : ''}
      <div class="results">${rv.results.map((r, i) => `
        <div class="res ${done && winners.has(r.id) ? 'win' : ''} ${hiddenRow(i) ? 'unseen' : ''}">
          <div class="rh">${avatar(r.avatar || avatarOf(v, r.id), (i > 0 && S.crushed[rv.seq] >= i ? 'smashed' : '') + (done && r.id === leaderOf(v) ? ' glow' : ''))}<span class="rank">#${i + 1}</span><b>${esc(r.name)}</b>${rv.need > 1 ? `<span class="rw">+${fmt(r.score)}</span>` : ''}<span class="rs">${fmt(r.total)}</span></div>
          ${r.plays.length ? '' : `<div class="dim">${r.timedOut ? 'Out of time. Scored 0' : 'Missed this hand'}</div>`}
          ${done && r.coins ? `<div class="rcoins coins">+${r.coins} coins</div>` : ''}
          ${r.plays.map((p) => `<div class="rp">
            <div class="rcards">${p.cards.map((c) => cardHTML(c, 'tiny ' + (p.result.scoringIds.includes(c.id) ? '' : 'dim'))).join('')}</div>
            <div class="rinfo">${R.HAND_BY_ID[p.result.hand].name} lvl.${p.result.level}<br>
              <span class="chips sm">${fmt(p.result.chips)}</span>×<span class="mult sm">${fmt(p.result.mult)}</span> = <b>${fmt(p.result.total)}</b></div></div>`).join('')}
          ${r.jokers.length ? `<div class="rj">${jokerIcons(r.jokers)}</div>` : ''}
        </div>`).join('')}</div>
      ${done ? '' : '<p class="tag">Tap to skip</p>'}
      <div class="actions single ${done ? '' : 'wait'}">
        ${v.me.ready ? '<div class="tag">Waiting for other players</div>' + tickerHTML(v) : `<button class="btn orange" data-act="cont">${v.winners.length ? 'Continue' : rv.suddenNext ? 'Start sudden death' : rv.roundOver ? 'Rewards' : 'Next hand'}</button>`}
        ${hostDropButton(v)}
      </div>`);
    bind({
      skipoff: skipOffline,
      cont() {
        if (S.mode === 'local') { for (const p of S.game.players) S.game.act(p.id, { t: 'continue' }); broadcast(); }
        else act({ t: 'continue' });
      },
      drop: dropOffline,
    });
  }

  // Someone dropping out just shows a toast and OFFLINE on their tile. The
  // host only gets a kick button once everyone else is stuck waiting on
  // them for a while.
  const KICK_AFTER = 30000;
  S.offSince = {};
  function hostDropButton(v) {
    if (S.mode !== 'host') return '';
    for (const p of v.players) {
      if (p.connected) delete S.offSince[p.id];
      else if (!S.offSince[p.id]) S.offSince[p.id] = Date.now();
    }
    const others = v.players.filter((p) => p.connected);
    if (others.some((p) => p.waitingOn)) return '';
    const stuck = v.players.filter((p) => !p.connected && p.waitingOn && Date.now() - S.offSince[p.id] > KICK_AFTER);
    if (!stuck.length) return '';
    const names = stuck.map((p) => esc(p.name)).join(' and ');
    return `<div class="kickbar box"><span>Waiting on ${names}. They're offline.</span>
      <button class="btn ghost small" data-act="skipoff">Skip them</button>
      <button class="btn red small" data-act="drop">Kick</button></div>`;
  }
  setInterval(() => {
    if (S.mode === 'host' && S.view && S.view.players.some((p) => !p.connected)) render();
  }, 5000);
  function skipOffline() {
    if (confirm('Skip them this turn? They stay in the game and can come back.')) act({ t: 'skipOffline' });
  }
  function dropOffline() {
    if (confirm('Kick players who are offline? They can no longer rejoin this game.')) act({ t: 'dropOffline' });
  }

  // ------------------------------------------------------------ draft
  function renderDraft(v) {
    const me = v.me;
    const full = me.jokers.length >= Game.MAX_JOKERS;
    const owns = (o) => o.kind === 'joker' && me.jokers.includes(o.id);
    const offerHTML = (o, i) => {
      if (o.kind === 'joker') {
        const j = R.JOKER_BY_ID[o.id];
        return `<div class="offer joker-offer r${j.rarity} ${S.pick === i ? 'on' : ''} ${owns(o) ? 'owned' : ''}" data-id="o-${o.id}-${i}" data-i="${i}">
          ${icon(o.id, 'oe')}<div class="on">${esc(j.name)}</div>
          <div class="ot">${esc(j.text)}</div><div class="ok">${owns(o) ? 'Already yours' : ['', 'Common', 'Uncommon', 'Rare'][j.rarity] + ' joker'}</div></div>`;
      }
      const lvl = me.levels[o.id] || 1;
      const now = R.handValues(o.id, lvl), next = R.handValues(o.id, lvl + 1);
      return `<div class="offer level-offer ${S.pick === i ? 'on' : ''}" data-id="o-${o.id}-${i}" data-i="${i}">
        ${icon('level_up', 'oe')}<div class="on">${R.HAND_BY_ID[o.id].name}</div>
        <div class="ot">Level up to lvl.${lvl + 1}<br><span class="chips sm">${now.chips}</span>×<span class="mult sm">${now.mult}</span>
        → <span class="chips sm">${next.chips}</span>×<span class="mult sm">${next.mult}</span></div><div class="ok">Hand upgrade</div></div>`;
    };
    if (me.picked || !me.shop) S.shopOpen = false;
    if (S.shopOpen) return renderShop(v);
    if (me.gambled || !me.jokers.length) S.gambling = false;
    let pickedOffer = S.pick != null && me.offers ? me.offers[S.pick] : null;
    if (pickedOffer && owns(pickedOffer)) { S.pick = null; pickedOffer = null; }
    const jokerPicked = pickedOffer && pickedOffer.kind === 'joker';
    const needReplace = jokerPicked && full;
    // Tapping one of your jokers: gamble it, or swap it for the chosen joker.
    const tapMode = S.gambling ? 'gamble' : jokerPicked && me.jokers.length ? 'swap' : null;
    const lg = me.lastGamble;
    const hint = S.gambling ? 'Tap the joker you want to gamble'
      : needReplace ? 'Joker slots full. Tap one of yours to swap it out'
      : tapMode === 'swap' ? 'Take it, or tap one of yours to swap it out' : '';
    patch(`
      ${header(v, 'Rewards')}
      ${scoreboardHTML(v)}
      ${timerHTML()}
      ${me.picked ? `<div class="winline">Waiting for other players</div>${tickerHTML(v)}
        <div class="jokers">${me.jokers.map((j, i) => jokerHTML(j, '', i)).join('')}</div>` : `
      <p class="tag">${me.took ? 'Reward done. Shop, or carry on.' : (S.mode === 'local' ? esc((v.players.find((p) => p.id === v.you) || {}).name) + ', pick one' : 'Pick one')}${me.lastCoins ? ` <span class="coins">+${me.lastCoins} coins this round</span>` : ''}</p>
      <div class="offers">${me.took ? '' : me.offers.map(offerHTML).join('')}
        ${me.shop ? `<div class="offer shop-tile ${!me.bought && me.coins >= Math.min(...me.shop.map((it) => it.price)) ? 'afford' : ''}" data-act="shop">${icon('tip_jar', 'oe')}<div class="on">Shop</div>
          <div class="ot">${me.bought ? 'Bought this round' : 'Buy 1 extra joker or level up'}</div><div class="ok coins"><span data-count="coins">${me.coins}</span> coins</div></div>` : ''}</div>
      ${lg ? `<p class="tag gambled">Gambled ${esc(R.JOKER_BY_ID[lg.from].name)}, got <b>${esc(R.JOKER_BY_ID[lg.to].name)}</b></p>` : ''}
      ${hint ? `<p class="tag hint">${hint}</p>` : '<h3 class="small-h">Your jokers</h3>'}
      <div class="jokers ${tapMode ? 'replace' : ''}">${me.jokers.length ? me.jokers.map((j, i) => jokerHTML(j, '', i)).join('') : '<div class="nojk">None yet</div>'}
        <div class="jcount">${me.jokers.length}/${Game.MAX_JOKERS}</div></div>
      <div class="actions two">
        <button class="btn ghost small" data-act="reroll" ${me.took || me.rerolled || me.coins < me.rerollCost ? 'disabled' : ''}>${me.rerolled ? 'Rerolled' : `Reroll (${me.rerollCost} coins)`}</button>
        <button class="btn ghost small ${S.gambling ? 'on' : ''}" data-act="gamble" ${me.gambled || !me.jokers.length ? 'disabled' : ''}>${me.gambled ? 'Gambled' : S.gambling ? 'Cancel gamble' : 'Gamble a joker'}</button>
      </div>
      ${me.took ? `<div class="actions single"><button class="btn orange" data-act="done">Continue</button></div>` : `<div class="actions">
        <button class="btn ghost" data-act="skip">Skip</button>
        <button class="btn orange" data-act="take" ${pickedOffer && !needReplace ? '' : 'disabled'}>Take it</button>
      </div>`}`}
      <div class="actions single">${hostDropButton(v)}</div>`);
    bind({
      offer(el) { S.gambling = false; S.pick = Number(el.dataset.i); render(); },
      replaceJoker: tapMode ? (el) => {
        const old = R.JOKER_BY_ID[el.dataset.joker];
        const i = Number(el.dataset.i);
        if (tapMode === 'gamble') {
          if (confirm(`Gamble ${old.name}? It turns into a random joker. Could be better, could be worse.`)) { S.gambling = false; act({ t: 'gamble', index: i }); }
        } else if (confirm(`Swap out ${old.name} for ${R.JOKER_BY_ID[pickedOffer.id].name}?`)) {
          act({ t: 'pick', index: S.pick, replace: i, stay: true }); S.pick = null;
        }
      } : null,
      reroll() { S.pick = null; S.gambling = false; act({ t: 'reroll' }); },
      shop() { S.shopOpen = true; S.shopPick = null; S.pick = null; S.gambling = false; render(); },
      gamble() { S.gambling = !S.gambling; if (S.gambling) S.pick = null; render(); },
      skipoff: skipOffline,
      skip() { act({ t: 'pick', index: -1, stay: true }); S.pick = null; },
      take() { act({ t: 'pick', index: S.pick, stay: true }); S.pick = null; },
      done() { act({ t: 'done' }); },
      drop: dropOffline,
    });
  }

  function renderShop(v) {
    const me = v.me;
    const full = me.jokers.length >= Game.MAX_JOKERS;
    const sel = S.shopPick != null ? me.shop[S.shopPick] : null;
    const owns = (it) => it.kind === 'joker' && me.jokers.includes(it.id);
    const canBuy = (it) => !me.bought && !it.sold && !owns(it) && me.coins >= it.price;
    const itemHTML = (it, i) => {
      const cls = `offer ${S.shopPick === i ? 'on' : ''} ${canBuy(it) ? '' : 'owned'}`;
      const price = `<div class="ok coins">${it.sold ? 'Bought' : owns(it) ? 'Already yours' : me.coins < it.price ? `${it.price} coins. Need ${it.price - me.coins} more` : it.price + ' coins'}</div>`;
      if (it.kind === 'joker') {
        const j = R.JOKER_BY_ID[it.id];
        return `<div class="${cls} r${j.rarity}" data-id="s-${it.id}-${i}" data-i="${i}">${icon(it.id, 'oe')}<div class="on">${esc(j.name)}</div><div class="ot">${esc(j.text)}</div>${price}</div>`;
      }
      const lvl = me.levels[it.id] || 1;
      const now = R.handValues(it.id, lvl), next = R.handValues(it.id, lvl + 1);
      return `<div class="${cls}" data-id="s-${it.id}-${i}" data-i="${i}">${icon('level_up', 'oe')}<div class="on">${R.HAND_BY_ID[it.id].name}</div>
        <div class="ot">Level up to lvl.${lvl + 1}<br><span class="chips sm">${now.chips}</span>×<span class="mult sm">${now.mult}</span>
        → <span class="chips sm">${next.chips}</span>×<span class="mult sm">${next.mult}</span></div>${price}</div>`;
    };
    const selJoker = sel && sel.kind === 'joker';
    const needReplace = selJoker && full;
    const hint = needReplace ? 'Joker slots full. Tap one of yours to swap it out'
      : selJoker && me.jokers.length ? 'Buy it, or tap one of yours to swap it out' : '';
    patch(`
      ${header(v, 'Shop')}
      ${timerHTML()}
      <div class="winline coins"><span data-count="coins">${me.coins}</span> coins</div>
      <p class="tag">${me.bought ? 'You have bought your extra item this round.' : 'Buy one extra item this round.'}</p>
      <div class="offers">${me.shop.map(itemHTML).join('')}</div>
      ${hint ? `<p class="tag hint">${hint}</p>` : '<h3 class="small-h">Your jokers</h3>'}
      <div class="jokers ${selJoker && me.jokers.length ? 'replace' : ''}">${me.jokers.length ? me.jokers.map((j, i) => jokerHTML(j, '', i)).join('') : '<div class="nojk">None yet</div>'}
        <div class="jcount">${me.jokers.length}/${Game.MAX_JOKERS}</div></div>
      <button class="btn ghost small" data-act="shopReroll" ${me.bought || me.coins < me.shopRerollCost ? 'disabled' : ''}>Reroll shop (${me.shopRerollCost} coins)</button>
      <div class="actions">
        <button class="btn ghost" data-act="back">Back</button>
        <button class="btn orange" data-act="buy" ${sel && canBuy(sel) && !needReplace ? '' : 'disabled'}>Buy</button>
      </div>`);
    bind({
      offer(el) { const i = Number(el.dataset.i); if (canBuy(me.shop[i])) { S.shopPick = i; render(); } },
      replaceJoker: selJoker && me.jokers.length && canBuy(sel) ? (el) => {
        const old = R.JOKER_BY_ID[el.dataset.joker];
        if (confirm(`Buy ${R.JOKER_BY_ID[sel.id].name} for ${sel.price} coins and swap out ${old.name}?`)) {
          act({ t: 'buy', index: S.shopPick, replace: Number(el.dataset.i) }); S.shopPick = null; S.shopOpen = false;
        }
      } : null,
      back() { S.shopOpen = false; S.shopPick = null; render(); },
      shopReroll() { S.shopPick = null; act({ t: 'shopReroll' }); },
      buy() { act({ t: 'buy', index: S.shopPick }); S.shopPick = null; S.shopOpen = false; },
    });
  }

  // ------------------------------------------------------------ pass and play
  // One phone, passed round. The game runs here exactly as it does for a
  // host; a cover screen hides each player's cards until they take the phone.
  function localSave() {
    try {
      const s = JSON.parse(localStorage.getItem('jr-local') || 'null');
      return s && s.game && s.game.phase !== 'over' && s.game.phase !== 'lobby' && Date.now() - s.at < 3 * 24 * 3600e3 ? s : null;
    } catch (e) { return null; }
  }

  function renderLocalSetup() {
    const saved = JSON.parse(localStorage.getItem('jr-local-names') || '[]');
    // Avatar and gloat per seat. Defaults to four different avatars.
    const avs = JSON.parse(localStorage.getItem('jr-local-avs') || '[]');
    const gloats = JSON.parse(localStorage.getItem('jr-local-gloats') || '[]');
    for (let i = 0; i < 4; i++) {
      if (!Game.AVATARS.includes(avs[i]) || avs.indexOf(avs[i]) !== i) avs[i] = Game.AVATARS.find((a) => !avs.slice(0, i).includes(a));
      gloats[i] = gloats[i] || '';
    }
    const saveSeats = () => {
      localStorage.setItem('jr-local-avs', JSON.stringify(avs));
      localStorage.setItem('jr-local-gloats', JSON.stringify(gloats));
    };
    const set = Object.assign({ target: 3, hands: 3, discards: 3, timer: 45 }, JSON.parse(localStorage.getItem('jr-local-set2') || '{}'));
    const opt = (key, values, label) => `
      <div class="opt"><span>${label}</span><div class="seg">${values.map((x) =>
        `<button class="${set[key] === x ? 'on' : ''}" data-k="${key}" data-v="${x}">${optLabel(key, x)}</button>`).join('')}</div></div>`;
    app.innerHTML = `
      <header class="top"><div class="title">Pass and play</div><button class="icon" data-act="back">Back</button></header>
      <div class="lobby">
        <p class="tag">One phone, passed round. Cards stay hidden until it's your go. Works with no signal.</p>
        <h3>Players</h3>
        <p class="tag">2 to 4 players. Tap an avatar to change it.</p>
        ${[0, 1, 2, 3].map((i) => `<div class="seat">
          <button class="avbtn" data-seat="${i}">${avatar(avs[i], 'sm')}</button>
          <input class="pname" maxlength="14" placeholder="Player ${i + 1}" value="${esc(saved[i] || '')}">
          <button class="btn ghost small gl ${gloats[i] ? 'on' : ''}" data-gl="${i}">Gloat</button></div>`).join('')}
        <h3>Rules</h3>
        ${opt('target', [3, 5, 7, 10], 'Rounds to win')}
        ${opt('hands', [1, 2, 3, 5], 'Hands per round')}
        ${opt('discards', [1, 2, 3, 4], 'Discards per round')}
        ${opt('timer', [0, 30, 45, 60], 'Time per hand')}
        <button class="btn howto" data-act="rules">How to play</button>
        <button class="btn orange" data-act="go">Start</button>
      </div>`;
    app.querySelectorAll('[data-seat]').forEach((el) => el.addEventListener('click', () => {
      const i = Number(el.dataset.seat);
      showAvatarPicker(avs.filter((a, k) => k !== i), (id) => {
        avs[i] = id; saveSeats();
        el.innerHTML = avatar(id, 'sm');
      });
    }));
    app.querySelectorAll('[data-gl]').forEach((el) => el.addEventListener('click', () => {
      const i = Number(el.dataset.gl);
      const who = app.querySelectorAll('.pname')[i].value.trim() || `Player ${i + 1}`;
      const t = prompt(`${who}'s gloat. Shown when they win a round or the game.`, gloats[i]);
      if (t === null) return;
      gloats[i] = t.trim().slice(0, 60); saveSeats();
      el.classList.toggle('on', !!gloats[i]);
    }));
    app.querySelectorAll('.seg button').forEach((el) => el.addEventListener('click', () => {
      set[el.dataset.k] = Number(el.dataset.v);
      localStorage.setItem('jr-local-set2', JSON.stringify(set));
      el.parentNode.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === el));
    }));
    bind({
      back() { renderHome(); },
      rules() { showRules(); },
      go() {
        const seats = [...app.querySelectorAll('.pname')].map((el, i) => ({ name: el.value.trim(), avatar: avs[i], gloat: gloats[i] })).filter((x) => x.name);
        const names = seats.map((x) => x.name);
        const lower = names.map((n) => n.toLowerCase());
        if (names.length < 2) { toast('Add at least 2 players'); return; }
        if (new Set(lower).size !== names.length) { toast('Give everyone a different name'); return; }
        localStorage.setItem('jr-local-names', JSON.stringify(names));
        startLocal(seats, null, set);
      },
    });
  }

  function startLocal(names, saved, set) {
    S.mode = 'local';
    S.code = null;
    S.coverRound = 0;
    S.coverDraft = 0;
    S.passing = false;
    if (saved) {
      S.game = Game.restore(saved);
      S.game.players.forEach((p) => { p.connected = true; });
      S.fresh = true;
      if (S.game.phase === 'play') S.coverRound = 0;
    } else {
      S.game = new Game();
      S.game.passAndPlay = true;
      names.forEach((n) => (typeof n === 'string' ? S.game.join(n) : S.game.join(n.name, { avatar: n.avatar, gloat: n.gloat })));
      S.game.act(S.game.hostId, { t: 'settings', settings: set });
      S.game.act(S.game.hostId, { t: 'start' });
    }
    S.myId = S.game.hostId;
    requestWakeLock();
    broadcast();
  }

  // Who has the phone next, if anyone.
  function localNext() {
    const g = S.game;
    if (S.passing) return;
    let next = null;
    if (g.phase === 'play') {
      const waiting = g.players.filter((p) => !p.out && p.handsLeft > 0);
      const me = g.player(S.myId);
      const newHand = g.handSeq !== S.coverRound;
      if (newHand) { S.coverRound = g.handSeq; next = waiting[0]; }
      else if (!me || me.out || me.handsLeft <= 0) next = waiting[0];
    } else if (g.phase === 'draft') {
      const me = g.player(S.myId);
      const newDraft = g.round !== S.coverDraft;
      if (newDraft) { S.coverDraft = g.round; next = g.players.find((p) => !p.picked); }
      else if (!me || me.picked) next = g.players.find((p) => !p.picked);
    }
    if (!next) return;
    S.passing = true;
    queueFx(() => passTo(next));
  }

  function passTo(p) {
    const g = S.game;
    const what = g.phase === 'draft' ? 'pick a reward' : g.sudden ? 'play sudden death' : `play round ${g.round}, hand ${g.handNo}`;
    return new Promise((resolve) => {
      const cover = document.createElement('div');
      cover.id = 'cover';
      cover.innerHTML = `<div class="fxbox">
        <img class="spin-slow" src="assets/cards/card_back.png" alt="">
        <div class="fxwho">Pass the phone to</div>
        ${avatar(p.avatar, 'big')}
        <div class="fxhand">${esc(p.name)}</div>
        <p class="tag">Time to ${what}.</p>
        <button class="btn orange">I'm ${esc(p.name)}, show my cards</button></div>`;
      document.body.appendChild(cover);
      cover.querySelector('button').onclick = () => {
        cover.remove();
        S.passing = false;
        S.myId = p.id;
        S.fresh = true;
        S.pick = null;
        S.gambling = false;
        S.shopOpen = false;
        S.selected = [];
        if (g.phase === 'play' || g.phase === 'draft') g.act(p.id, { t: 'turn' });
        onView(g.viewFor(p.id));
        resolve();
      };
    });
  }

  // ------------------------------------------------------------ game over
  function renderOver(v) {
    const w = v.players.find((p) => p.id === v.winners[0]) || { id: null, name: 'Nobody' };
    if (S.overBuzz !== v.handSeq) { S.overBuzz = v.handSeq; haptic(w.id === v.you || S.mode === 'local' ? 'champ' : 'heavy'); }
    const ranked = v.players.slice().sort((a, b) => b.points - a.points);
    patch(`
      ${header(v, 'Game over')}
      <div class="over">
        <div class="trophy">${icon('champion', 'big')}</div>
        <h2>${w.id === v.you && S.mode !== 'local' ? 'You win!' : esc(w.name) + ' wins!'}</h2>
        ${gloatHTML(v, [w.id])}
        <ol class="final">${ranked.map((p) => `<li class="${p.id === w.id ? 'win' : ''}">${avatar(p.avatar, 'sm' + (p.id === w.id ? ' glow' : ''))}<b>${esc(p.name)}</b><span>${p.points} ${p.points === 1 ? 'pt' : 'pts'}</span>
          <span class="rj">${jokerIcons(p.jokers)}</span><span class="fcoins coins">${fmt(p.earned || 0)} coins won</span></li>`).join('')}</ol>
        ${S.mode === 'local' ? '<button class="btn orange" data-act="again">Play again</button><button class="btn ghost" data-act="home">Change players</button>'
          : v.you === v.hostId ? '<button class="btn orange" data-act="again">Back to lobby</button>' : '<p class="tag">Waiting for host</p>'}
        ${S.mode === 'local' ? '' : '<button class="btn ghost small" data-act="hands">Your hand stats</button>'}
      </div>`);
    bind({
      again() {
        if (S.mode === 'local') {
          const host = S.game.hostId;
          S.game.act(host, { t: 'again' });
          S.myId = host;
          S.game.act(host, { t: 'start' });
          S.coverRound = 0;
          broadcast();
        } else act({ t: 'again' });
      },
      home() { localStorage.removeItem('jr-local'); location.href = location.pathname + (Net.isLocal ? '?local=1' : ''); },
    });
    confetti();
  }

  // ------------------------------------------------------------ scoring fx
  let fxChain = Promise.resolve();
  let fxSkip = false;
  function queueFx(fn) {
    fxChain = fxChain.then(fn).catch((e) => console.error(e));
  }

  const fx = $('#fx');
  fx.addEventListener('click', () => { fxSkip = true; });

  async function animatePlay(play, jokers, who, speed) {
    fxSkip = false;
    const r = play.result;
    const delay = (ms) => (fxSkip ? Promise.resolve() : sleep(ms / speed));
    fx.hidden = false;
    fx.innerHTML = `
      <div class="fxbox">
        <div class="fxwho">${esc(who)}</div>
        <div class="fxhand">${R.HAND_BY_ID[r.hand].name} <small>lvl.${r.level}</small></div>
        <div class="fxcards">${play.cards.map((c) => cardHTML(c, r.scoringIds.includes(c.id) ? 'scoring' : 'dim')).join('')}</div>
        <div class="cm big"><span class="chips" id="fxc">0</span><b>×</b><span class="mult" id="fxm">0</span></div>
        <div class="fxjokers">${jokers.map((j) => jokerHTML(j)).join('')}</div>
        <div class="fxtotal" id="fxt">&nbsp;</div>
        <div class="fxhint">tap to skip</div>
      </div>`;
    const cEl = $('#fxc'), mEl = $('#fxm'), tEl = $('#fxt');
    const set = (st) => { cEl.textContent = fmt(st.chips); mEl.textContent = fmt(st.mult); };
    const pop = (el, text, cls) => {
      if (!el || fxSkip) return;
      el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump');
      const f = document.createElement('div');
      f.className = 'floater ' + cls;
      f.textContent = text;
      el.appendChild(f);
    };
    await delay(450);
    for (const st of r.steps) {
      if (fxSkip) break;
      set(st);
      if (st.type === 'base') { await delay(400); continue; }
      const target = st.src && st.src.joker ? fx.querySelector(`.fxjokers [data-joker="${st.src.joker}"]`)
        : fx.querySelector(`.fxcards [data-id="${st.cardId}"]`);
      if (st.type === 'card') pop(target, '+' + st.add, 'blue');
      else if (st.type === 'chips') pop(target, '+' + st.add, 'blue');
      else if (st.type === 'mult') pop(target, '+' + st.add + ' Mult', 'red');
      else if (st.type === 'xmult') pop(target, '×' + st.add + ' Mult', 'red');
      (st.type === 'card' || st.type === 'chips' ? cEl : mEl).classList.remove('bump');
      void cEl.offsetWidth;
      (st.type === 'card' || st.type === 'chips' ? cEl : mEl).classList.add('bump');
      haptic(st.type === 'xmult' ? 'bump' : 'tick');
      await delay(st.type === 'card' ? 380 : 480);
    }
    set({ chips: r.chips, mult: r.mult });
    // count the total up
    const t0 = performance.now(), dur = fxSkip ? 0 : 650 / speed;
    await new Promise((res) => {
      const tick = () => {
        const k = dur ? Math.min(1, (performance.now() - t0) / dur) : 1;
        tEl.textContent = fmt(Math.floor(r.total * (1 - Math.pow(1 - k, 3))));
        if (k < 1) requestAnimationFrame(tick); else res();
      };
      tick();
    });
    tEl.classList.add('bump');
    haptic('bump');
    await delay(900);
    fx.hidden = true;
    fx.innerHTML = '';
  }

  async function animateReveal(rv, v) {
    // build suspense: lowest score first
    const order = rv.results.slice().reverse();
    fxSkip = false;
    fx.hidden = false;
    fx.innerHTML = `<div class="fxbox"><div class="fxhand">${rv.sudden ? 'Sudden death' : `Round ${rv.round}<br>Hand ${rv.hand} of ${rv.need}`}</div><div class="fxhint">tap to skip</div></div>`;
    await sleep(1100);
    let skipAll = fxSkip;
    for (const r of order) {
      if (skipAll) break;
      for (let i = 0; i < r.plays.length; i++) {
        const name = r.id === v.you && S.mode !== 'local' ? 'You' : r.name;
        await animatePlay(r.plays[i], r.jokers, `${name}${r.plays.length > 1 ? ` - hand ${i + 1}` : ''}`, 1.6);
        if (fxSkip) { skipAll = true; break; }
      }
      if (skipAll) break;
      fx.hidden = false;
      fx.innerHTML = `<div class="fxbox"><div class="fxwho">${esc(r.id === v.you && S.mode !== 'local' ? 'You' : r.name)}</div><div class="fxtotal bump">${fmt(r.score)}</div></div>`;
      await sleep(900);
      if (fxSkip) break;
    }
    fx.hidden = true;
    fx.innerHTML = '';
  }

  // Results come in from last place up: 4th, 3rd, 2nd, then 1st crashes down.
  let skipStage = false;
  app.addEventListener('click', () => { if (Object.values(S.stage).some((x) => x && !x.done)) skipStage = true; });
  async function slowReveal(rv) {
    const n = rv.results.length;
    const onScreen = () => S.view && S.view.phase === 'reveal' && S.view.reveal && S.view.reveal.seq === rv.seq;
    if (!onScreen() || n < 2) { S.stage[rv.seq] = { shown: n, done: true }; render(); return; }
    skipStage = false;
    const st = S.stage[rv.seq] = { shown: 0, done: false };
    for (let k = 1; k <= n; k++) {
      st.shown = k;
      render();
      haptic(k === n ? 'bump' : 'tick');
      if (!onScreen()) break;
      if (!skipStage) await sleep(k === n - 1 ? 1100 : 750); // a longer pause before 1st
    }
    if (onScreen() && !skipStage) await crush(rv);
    if (rv.roundOver && (rv.roundWinners || []).includes(S.view && S.view.you) && S.mode !== 'local') haptic('win');
    else S.crushed[rv.seq] = rv.roundOver ? n - 1 : 1;
    st.done = true;
    render();
  }

  // The top spot's avatar drops onto the one below it. At the end of a round
  // it smashes through all of them.
  async function crush(rv) {
    const n = rv.roundOver ? rv.results.length - 1 : 1;
    if (S.view.phase !== 'reveal' || !S.view.reveal || S.view.reveal.seq !== rv.seq || n < 1) { S.crushed[rv.seq] = n; return; }
    const avs = [...app.querySelectorAll('.results .res .av')];
    if (avs.length < 2) return;
    const top = avs[0];
    const r0 = top.getBoundingClientRect();
    const ghost = top.cloneNode(true);
    ghost.classList.add('ghost');
    Object.assign(ghost.style, { left: r0.left + 'px', top: r0.top + 'px', width: r0.width + 'px', height: r0.height + 'px' });
    document.body.appendChild(ghost);
    top.style.visibility = 'hidden';
    let y = 0;
    try {
      for (let i = 1; i <= n && i < avs.length; i++) {
        const t = avs[i].getBoundingClientRect();
        const to = t.top - r0.top - t.height * 0.35;
        await ghost.animate([
          { transform: `translateY(${y}px)` },
          { transform: `translateY(${y - 40}px)`, offset: 0.35 },
          { transform: `translateY(${to}px)` },
        ], { duration: 420, easing: 'ease-in', fill: 'forwards' }).finished;
        avs[i].classList.add('smashed');
        haptic('heavy');
        const row = avs[i].closest('.res');
        if (row) row.animate([{ transform: 'translate(0,0)' }, { transform: 'translate(-6px,3px)' }, { transform: 'translate(5px,-2px)' }, { transform: 'translate(0,0)' }], { duration: 180 });
        y = to;
        await sleep(120);
      }
      await ghost.animate([{ transform: `translateY(${y}px)` }, { transform: 'translateY(0)' }], { duration: 350, easing: 'ease-out', fill: 'forwards' }).finished;
    } catch (e) { /* screen changed mid animation */ }
    ghost.remove();
    top.style.visibility = '';
    S.crushed[rv.seq] = n;
  }

  // The winner's line, in a speech bubble under their name.
  function gloatHTML(v, ids) {
    return ids.map((id) => v.players.find((p) => p.id === id)).filter((p) => p && p.gloat)
      .map((p) => `<div class="gloat">${avatar(p.avatar, 'sm')}<div class="bubble">"${esc(p.gloat)}"<small>${esc(p.name)}</small></div></div>`).join('');
  }

  // Things to read while waiting on other players. Picked by the clock, so
  // every redraw shows the same line and it moves on every few seconds.
  const TIPS = [
    'Discards last the whole round.',
    'Cards you don\'t play stay in your hand for the next hand.',
    'You can reroll your 3 rewards once a round for 150 coins.',
    'You can reroll the shop as often as you like. It starts at 150 coins and goes up by 50 each time.',
    'You can gamble one joker once a round.',
    'Coins carry over from round to round.',
    'Tap a joker to see what it does.',
    'Tap a hand in Info to see an example.',
    'Most points after all the hands wins the round.',
    'x Mult is added last.',
    'Max 5 jokers.',
  ];
  function tickerItems(v) {
    const items = TIPS.map((t) => ['Tip', t]);
    (v.big || []).forEach((b, i) => items.push([i === 0 ? 'Biggest hand' : 'Big hand',
      `${b.name}: ${R.HAND_BY_ID[b.hand] ? R.HAND_BY_ID[b.hand].name : ''} for ${fmt(b.score)} in round ${b.round}`]));
    v.players.filter((p) => p.id !== v.you && p.jokers && p.jokers.length).forEach((p) => items.push(['Build',
      `${p.name} has ${p.jokers.map((j) => R.JOKER_BY_ID[j] ? R.JOKER_BY_ID[j].name : j).join(', ')}`]));
    const lead = leaderOf(v);
    const need = v.settings && v.settings.target;
    v.players.forEach((p) => {
      if (need && p.points === need - 1) items.push(['Watch out', `${p.name} needs one more point to win`]);
      else if (p.id === lead) items.push(['Leader', `${p.name} is top on ${p.points} point${p.points === 1 ? '' : 's'}`]);
    });
    return items;
  }
  function tickerHTML(v) {
    const items = tickerItems(v);
    if (!items.length) return '';
    // mix tips in with game news: news first when there is any
    const news = items.filter((x) => x[0] !== 'Tip');
    const tips = items.filter((x) => x[0] === 'Tip');
    const order = [];
    for (let i = 0; i < Math.max(news.length, tips.length); i++) { if (news[i]) order.push(news[i]); if (tips[i]) order.push(tips[i]); }
    const [k, t] = order[Math.floor(Date.now() / 5000) % order.length];
    return `<div class="ticker box" data-id="ticker"><b>${esc(k)}</b><span>${esc(t)}</span></div>`;
  }
  setInterval(() => {
    const el = app.querySelector('.ticker');
    if (!el || !S.view) return;
    const tmp = document.createElement('div');
    tmp.innerHTML = tickerHTML(S.view);
    const n = tmp.firstElementChild;
    if (n && n.innerHTML !== el.innerHTML) {
      el.innerHTML = n.innerHTML;
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 250 });
    }
  }, 1000);

  function confetti() {
    if (document.querySelector('.confetti')) return;
    const box = document.createElement('div');
    box.className = 'confetti';
    const colors = ['#ff4d6d', '#2a8cff', '#ffb000', '#3ddc84', '#b06bff'];
    for (let i = 0; i < 80; i++) {
      const p = document.createElement('i');
      p.style.left = Math.random() * 100 + '%';
      p.style.background = colors[i % colors.length];
      p.style.animationDelay = Math.random() * 2 + 's';
      p.style.animationDuration = 2.5 + Math.random() * 2 + 's';
      box.appendChild(p);
    }
    document.body.appendChild(box);
    setTimeout(() => box.remove(), 7000);
  }

  // ------------------------------------------------------------ overlays
  const modal = $('#modal');
  function showModal(html, buttons) {
    modal.hidden = false;
    modal.innerHTML = `<div class="mbox">${html}<div class="mbtns">${(buttons || []).map((b, i) =>
      `<button class="btn ${b.cls || 'ghost'}" data-i="${i}">${b.label}</button>`).join('')}
      <button class="btn orange" data-close>Back</button></div></div>`;
    modal.querySelector('[data-close]').onclick = () => { modal.hidden = true; };
    modal.querySelectorAll('.mbtns [data-i]').forEach((el) => {
      el.onclick = () => { modal.hidden = true; buttons[el.dataset.i].fn(); };
    });
  }
  modal.addEventListener('click', (e) => { if (e.target === modal) modal.hidden = true; });

  // What each poker hand looks like. Shown when you tap a hand in the list.
  const HAND_EXAMPLES = {
    straight_flush: [[[5, 'H'], [6, 'H'], [7, 'H'], [8, 'H'], [9, 'H']], '5 cards in a row, all the same suit.'],
    four: [[[13, 'S'], [13, 'H'], [13, 'C'], [13, 'D']], '4 cards of the same rank.'],
    full_house: [[[12, 'S'], [12, 'H'], [12, 'D'], [7, 'C'], [7, 'S']], 'Three of a Kind plus a Pair.'],
    flush: [[[14, 'C'], [11, 'C'], [8, 'C'], [5, 'C'], [2, 'C']], '5 cards of the same suit, in any order.'],
    straight: [[[4, 'S'], [5, 'H'], [6, 'C'], [7, 'D'], [8, 'S']], '5 ranks in a row, any suits. A can go high (10 J Q K A) or low (A 2 3 4 5).'],
    three: [[[9, 'S'], [9, 'H'], [9, 'D']], '3 cards of the same rank.'],
    two_pair: [[[11, 'S'], [11, 'D'], [4, 'H'], [4, 'C']], '2 different Pairs.'],
    pair: [[[14, 'S'], [14, 'H']], '2 cards of the same rank.'],
    high: [[[13, 'D']], 'None of the above. Only your highest card scores.'],
  };
  function handRows(rowFn, cols) {
    return R.HANDS.map((h) => {
      const [ex, text] = HAND_EXAMPLES[h.id];
      return `<tr data-h="${h.id}">${rowFn(h)}</tr>
        <tr class="hex" hidden><td colspan="${cols}"><div class="tcards">${ex.map(([r, su]) => cardHTML({ r, s: su, id: -1 }, 'tiny')).join('')}</div>${text}</td></tr>`;
    }).join('');
  }
  // Tap a hand to show or hide its example.
  document.getElementById('modal').addEventListener('click', (e) => {
    const row = e.target.closest('tr[data-h]');
    if (!row) return;
    const ex = row.nextElementSibling;
    if (ex && ex.classList.contains('hex')) ex.hidden = !ex.hidden;
  });

  function showAvatarPicker(taken, onPick) {
    modal.hidden = false;
    modal.innerHTML = `<div class="mbox avbox"><h2>Pick your avatar</h2><p class="tag">${Game.AVATARS.length} to choose from. Scroll for more</p><div class="avscroll"><div class="avgrid">${Game.AVATARS.map((a) =>
      `<button class="avpick ${taken.includes(a) ? 'taken' : ''}" data-av="${a}" ${taken.includes(a) ? 'disabled' : ''}>${avatar(a)}</button>`).join('')}</div></div>
      <div class="mbtns"><button class="btn orange" data-close>Back</button></div></div>`;
    modal.querySelector('[data-close]').onclick = () => { modal.hidden = true; };
    modal.querySelectorAll('[data-av]').forEach((el) => { el.onclick = () => { modal.hidden = true; onPick(el.dataset.av); }; });
  }

  function showHandsTable() {
    const me = S.view && S.view.me;
    const rows = handRows((h) => {
      const lvl = (me && me.levels[h.id]) || 1;
      const hv = R.handValues(h.id, lvl);
      return `<td><span class="lvl">lvl.${lvl}</span></td><td class="hn">${h.name}</td>
        <td><span class="chips sm">${hv.chips}</span>×<span class="mult sm">${hv.mult}</span></td>
        <td class="cnt"># ${(me && me.handCounts[h.id]) || 0}</td>`;
    }, 4);
    showModal(`<h2>Poker hands</h2><p class="tag">Tap a hand to see what it looks like</p><table class="htable">${rows}</table>
      <p class="tag">Score = (hand chips + card chips) x mult<br>2-10 = face value, J Q K = 10, A = 11</p>`);
  }

  // Step by step guide. Opens over any screen, so players can read it in
  // the lobby and close it when they're ready.
  function showRules(start) {
    const cards = (list) => `<div class="tcards">${list.map(([r, su]) => cardHTML({ r, s: su, id: -1 }, 'tiny')).join('')}</div>`;
    const set = Object.assign({ target: 3, hands: 3, discards: 3, timer: 45 }, S.view ? S.view.settings : {});
    const pages = [
      ['Your hand', `<p>You hold 8 cards.</p>${cards([[13, 'S'], [13, 'H'], [9, 'D'], [6, 'C'], [2, 'S']])}
        <p>Tap a card to select it. Tap it again to deselect. You can pick up to 5.</p>`],
      ['Play or discard', `<p><b>Play</b> scores the selected cards. You play one hand, then wait for the others.</p>
        <p><b>Discard</b> throws them away and you draw new ones. The number under the button is how many you have left.</p>
        <p>You get <b>${set.discards}</b> discard${set.discards > 1 ? 's' : ''} per round. They last the whole round, across every hand, and reset when a new round starts.</p>`],
      ['Scoring', `<p>Your poker hand gives starting <span class="chips sm">Chips</span> and <span class="mult sm">Mult</span>.</p>
        <p>The cards that make the hand add their value to Chips. 2 to 10 = face value, J Q K = 10, A = 11.</p>
        ${cards([[13, 'S'], [13, 'H']])}
        <p>Pair of Kings: <span class="chips sm">25 + 10 + 10</span> x <span class="mult sm">4</span> = <b>180</b></p>
        <p>Cards that aren't part of the hand don't score.</p>`],
      ['Poker hands', `<p>Tap a hand to see what it looks like.</p><table class="htable">${handRows((h) => `<td class="hn">${h.name}</td>
        <td><span class="chips sm">${h.chips}</span>x<span class="mult sm">${h.mult}</span></td>`, 2)}</table>
        <p>Straights and flushes need all 5 cards. Tap <b>Info</b> in game to see this list.</p>`],
      ['Jokers', `<div class="tjokers">${jokerHTML('tip_jar')}${jokerHTML('wildfire')}</div>
        <p>Jokers boost every hand you play. You can hold 5.</p>
        <p><span class="mult sm">+4 Mult</span> adds to Mult. <span class="mult sm">x2 Mult</span> multiplies it.</p>
        <p>Pair of Kings with Gold Coin: <span class="chips sm">45</span> x <span class="mult sm">4 + 4</span> = <b>360</b></p>
        <p>x Mult always counts last, so it multiplies everything else.</p>`],
      ['Winning', `${set.timer ? `<p>You get <b>${set.timer} seconds</b> to play each hand, and ${set.timer} seconds on the rewards screen. Run out on a hand and you score 0 for it. Run out on rewards and you lose your pick.</p>` : ''}
        <p>Everyone plays a hand at the same time, each with their own shuffled deck. Then all the hands are shown.</p>
        <p>A round is <b>${set.hands}</b> hand${set.hands > 1 ? 's' : ''}. Your scores add up over the round. Highest total takes the round and gets a point. A tie gives everyone tied a point.</p>
        <p>Your cards carry over between hands. A new round gives everyone a fresh deck and resets the totals.</p>
        <p>First to <b>${set.target}</b> round${set.target > 1 ? 's' : ''} wins the game.</p>
        <p>If two or more players get there together, they play sudden death: one hand between just them, repeated until one wins.</p>`],
      ['Rewards', `<p>After each round you get 3 rewards and pick one: a joker, or a level up that makes one poker hand score more.</p>
        <p>You can swap one of your jokers for the joker on offer, even with free slots.</p>
        <p>Reroll: swap your 3 rewards for 3 new ones. Once a round, 150 coins.</p>
        <p>Gamble: turn one of your jokers into a random one. Once a round, free.</p>
        <p>After your pick you can still use the shop. Press Continue when you're done.</p>`],
      ['Coins and shop', `<p>Every round you earn coins: 600 for 1st, 500 for 2nd, 400 for 3rd, 350 for 4th. They add up all game.</p>
        <p>The Shop is the 4th tile on the rewards screen. Buy one extra joker or level up each round, on top of your free pick.</p>
        <p>Prices: level up 500, common joker 800, uncommon 1,200, rare 1,800.</p>
        <p>Rerolling the shop costs 150, then 50 more each time that round.</p>`],
      ['You', `<p>In the lobby, tap your name to pick an avatar.</p>
        <p>Set a gloat: a line everyone sees when you win a round or the game.</p>
        <p>Whoever leads the game has a glowing avatar.</p>
        <p>Haptics and sound can be turned off in the menu.</p>`],
      ['Staying connected', `<p>The host's phone runs the game. Host: keep the game open and the screen on.</p>
        <p>If your phone drops out, open the game again. It reconnects to your seat on its own. If not, join with the same code and name.</p>`],
    ];
    let i = start || 0;
    const draw = () => {
      const [title, body] = pages[i];
      modal.hidden = false;
      modal.innerHTML = `<div class="mbox tut">
        <div class="tstep">${i + 1} / ${pages.length}</div>
        <h2>${title}</h2><div class="tbody">${body}</div>
        <div class="tnav">
          <button class="btn ghost" data-t="back" ${i === 0 ? 'disabled' : ''}>Back</button>
          ${i < pages.length - 1 ? '<button class="btn blue" data-t="next">Next</button>' : '<button class="btn orange" data-t="done">Got it</button>'}
        </div>
        ${i < pages.length - 1 ? '<button class="btn ghost small" data-t="done">Close</button>' : ''}</div>`;
      modal.querySelectorAll('[data-t]').forEach((el) => {
        el.onclick = () => {
          const t = el.dataset.t;
          if (t === 'next') i++;
          else if (t === 'back') i--;
          else { modal.hidden = true; return; }
          draw();
        };
      });
    };
    draw();
  }

  function showMenu() {
    const v = S.view;
    const hOff = localStorage.getItem('jr-haptics') === 'off';
    const sOff = localStorage.getItem('jr-sound') === 'off';
    const btns = [{ label: 'How to play', fn: () => showRules() }, { label: 'Poker hands', fn: showHandsTable },
      { label: hOff ? 'Haptics: off' : 'Haptics: on', fn: () => { localStorage.setItem('jr-haptics', hOff ? 'on' : 'off'); if (hOff) haptic('bump'); showMenu(); } },
      { label: 'Test haptics', fn: () => { haptic('win'); setTimeout(showMenu, 50); } },
      { label: 'Change your gloat', fn: () => {
        const meP = v && v.players.find((p) => p.id === v.you);
        const t = prompt(`${meP && S.mode === 'local' ? meP.name + "'s gloat" : 'Your gloat'}. Shown when you win a round or the game.`, (meP && meP.gloat) || '');
        if (t === null) return;
        const text = t.trim().slice(0, 60);
        if (S.mode !== 'local') store.gloat = text;
        act({ t: 'gloat', text });
        toast(text ? 'Gloat saved' : 'Gloat cleared');
      } },
      { label: sOff ? 'Sound: off' : 'Sound: on', fn: () => { localStorage.setItem('jr-sound', sOff ? 'on' : 'off'); if (sOff) { unlockAudio(); thump(220, 0.15, 0.25); } showMenu(); } }];
    if (S.mode === 'host' && v.players.some((p) => !p.connected)) {
      btns.push({ label: 'Carry on without dropped players', fn: skipOffline });
      btns.push({ label: 'Remove dropped players', fn: dropOffline });
    }
    btns.push({ label: 'Leave game', cls: 'red', fn: () => {
      if (!confirm(S.mode === 'host' ? 'You are the host. Leaving ends the game for everyone. Leave?' : S.mode === 'local' ? 'End this game?' : 'Leave this game?')) return;
      if (S.mode === 'host') store.hostSave = null;
      if (S.mode === 'local') localStorage.removeItem('jr-local');
      sessionStorage.removeItem('jr-hosting');
      sessionStorage.removeItem('jr-joined');
      location.href = location.pathname + (Net.isLocal ? '?local=1' : '');
    } });
    const others = v ? v.players.filter((p) => p.id !== v.you) : [];
    const jk = others.filter((p) => p.jokers.length).map((p) => `<p><b>${esc(p.name)}</b>: ${p.jokers.map((j) => esc(R.JOKER_BY_ID[j].name)).join(', ')}</p>`).join('');
    showModal(`<h2>${S.mode === 'local' ? 'Pass and play' : 'Room ' + S.code}</h2>${jk ? '<h3>Other jokers</h3>' + jk : ''}`, btns);
  }

  let toastTimer;
  function toast(html) {
    const t = $('#toast');
    t.innerHTML = html;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
  }
  $('#toast').addEventListener('click', () => { $('#toast').hidden = true; });
  // Launch splash: plays once per app open, tap to skip. Skipped after an
  // update reload and for automated browsers.
  (() => {
    const sp = document.getElementById('splash');
    if (!sp) return;
    const skip = sessionStorage.getItem('jr-nosplash') || (navigator.webdriver && !/splash=1/.test(location.search));
    sessionStorage.removeItem('jr-nosplash');
    if (skip) { sp.remove(); return; }
    let gone = false;
    const hide = () => {
      if (gone) return;
      gone = true;
      sp.classList.add('out');
      setTimeout(() => sp.remove(), 450);
    };
    sp.addEventListener('pointerdown', hide);
    setTimeout(hide, matchMedia('(prefers-reduced-motion: reduce)').matches ? 600 : 2100);
  })();

  // New build check. The cache name in sw.js changes with every release, so
  // compare it with the one built into this file. Checked every minute and
  // whenever the app comes back to the front.
  async function liveBuild() {
    try {
      const r = await fetch('sw.js?check=' + Date.now(), { cache: 'no-store' });
      const m = /joker-royale-v\d+/.exec(await r.text());
      return m ? m[0] : null;
    } catch (e) { return null; } // offline: nothing to do
  }
  async function checkBuild() {
    const now = await liveBuild();
    if (!now) return;
    if (now !== BUILD && !document.querySelector('#update')) showUpdate();
  }
  function showUpdate() {
    const bar = document.createElement('div');
    bar.id = 'update';
    bar.innerHTML = `<span>New version of the game</span><button class="btn orange small">Reload</button><button class="icon" aria-label="Later">Later</button>`;
    bar.querySelector('.btn').onclick = async () => {
      bar.querySelector('.btn').textContent = 'Loading...';
      try {
        const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
        if (reg) await reg.update();
      } catch (e) { /* reload anyway */ }
      sessionStorage.setItem('jr-nosplash', '1');
      location.reload();
    };
    bar.querySelector('.icon').onclick = () => bar.remove();
    document.body.appendChild(bar);
  }
  checkBuild();
  setInterval(checkBuild, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkBuild(); });

  function showBanner(text) { const b = $('#banner'); b.textContent = text; b.hidden = false; }
  function hideBanner() { $('#banner').hidden = true; }

  window.addEventListener('beforeunload', (e) => {
    if (S.mode === 'host' && S.view && S.view.phase !== 'lobby') { e.preventDefault(); e.returnValue = ''; }
  });

  // A reload mid-game drops straight back into the room.
  function joined() { try { return JSON.parse(sessionStorage.getItem('jr-joined') || 'null'); } catch (e) { return null; } }
  (function boot() {
    const params = new URLSearchParams(location.search);
    const room = (params.get('room') || '').toUpperCase();
    const save = store.hostSave;
    if (sessionStorage.getItem('jr-hosting') && save && save.code === sessionStorage.getItem('jr-hosting')) {
      startHosting(save.name || store.name, save);
    } else if (room && joined() && joined().code === room) {
      joinRoom(room, joined().name);
    } else {
      renderHome();
    }
  })();
})();
