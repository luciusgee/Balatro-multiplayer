// Phone UI: home, lobby, play, reveal, draft, game over.
(function () {
  'use strict';
  const R = window.Rules;
  const $ = (sel, el) => (el || document).querySelector(sel);
  const app = $('#app');
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => (Math.round(n * 100) / 100).toLocaleString();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const store = {
    get name() { return localStorage.getItem('jr-name') || ''; },
    set name(v) { localStorage.setItem('jr-name', v); },
    get token() {
      let t = localStorage.getItem('jr-token');
      if (!t) { t = Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('jr-token', t); }
      return t;
    },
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
    seenPlays: 0, seenRound: 0, shownReveal: 0, pick: null,
  };

  function act(msg) {
    if (S.mode === 'host') hostHandle(S.myId, msg);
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
      S.myId = game.join(name, { token: store.token }).id;
    }
    S.game = game;
    S.code = code;
    showLoading('Opening room ' + code + '...');
    try {
      S.hostHandle = await Net.host(code, onClientConnection, (st) => {
        if (st === 'online') hideBanner();
        else showBanner('Room server: ' + st);
      });
    } catch (e) {
      S.mode = null;
      renderHome(e.message);
      return;
    }
    history.replaceState(null, '', location.pathname + (Net.isLocal ? '?local=1' : ''));
    broadcast();
  }

  function onClientConnection(conn) {
    let pid = null;
    conn.onData((d) => {
      if (!d || typeof d !== 'object') return;
      if (d.t === 'hello') {
        const r = S.game.join(d.name, { token: d.token });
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

  function broadcast() {
    const g = S.game;
    for (const [pid, conn] of S.conns) conn.send({ t: 'view', view: g.viewFor(pid) });
    store.hostSave = { code: S.code, game: g.toJSON(), at: Date.now() };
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
      renderHome(e.message, code);
    }
  }

  async function connectClient(name) {
    const conn = await Net.join(S.code, (st) => showLoading(st));
    S.conn = conn;
    conn.onData((d) => {
      if (d.t === 'view') { hideBanner(); onView(d.view); }
      else if (d.t === 'welcome') { S.myId = d.id; history.replaceState(null, '', location.pathname + '?room=' + S.code + (Net.isLocal ? '&local=1' : '')); }
      else if (d.t === 'error') {
        if (d.fatal) { S.fatal = true; S.mode = null; conn.close(); renderHome(d.msg, S.code); }
        else toast(esc(d.msg));
      }
    });
    conn.onClose(() => {
      if (S.conn !== conn || S.fatal || S.mode !== 'client') return;
      S.conn = null;
      reconnectLoop(name);
    });
    conn.send({ t: 'hello', name, token: store.token });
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
    S.myId = v.you;
    if (v.round !== S.seenRound) { S.seenRound = v.round; S.seenPlays = 0; S.selected = []; S.pick = null; }
    if (v.phase !== 'draft') S.pick = null;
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
    if (v.reveal && v.reveal.round > S.shownReveal) {
      S.shownReveal = v.reveal.round;
      const reveal = v.reveal;
      queueFx(() => animateReveal(reveal, v));
    }
    if (prev && prev.phase === 'lobby' && v.phase === 'play') requestWakeLock();
    render();
  }

  function render() {
    const v = S.view;
    if (!v) return;
    switch (v.phase) {
      case 'lobby': return renderLobby(v);
      case 'play': return renderPlay(v);
      case 'reveal': return renderReveal(v);
      case 'draft': return renderDraft(v);
      case 'over': return renderOver(v);
    }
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
  const icon = (id, cls) => `<img class="${cls || 'ico'}" src="assets/icons/${id}.png" alt="" draggable="false">`;

  function jokerHTML(id, extra, i) {
    const j = R.JOKER_BY_ID[id];
    if (!j) return '';
    return `<div class="joker r${j.rarity} ${extra || ''}" data-joker="${id}" data-i="${i == null ? '' : i}">
      ${icon(id)}<div class="jn">${esc(j.name)}</div></div>`;
  }
  const jokerIcons = (ids) => ids.map((j) => icon(j, 'ico sm')).join('');

  function scoreboardHTML(v) {
    const t = v.settings.target;
    return `<div class="scoreboard">${v.players.map((p) => `
      <div class="pl ${p.id === v.you ? 'me' : ''} ${p.connected ? '' : 'off'}">
        <div class="pn">${esc(p.name)}</div>
        <div class="pips">${Array.from({ length: t }, (_, i) => `<i class="${i < p.points ? 'on' : ''}"></i>`).join('')}</div>
        <div class="ps">${esc(p.status)}</div>
      </div>`).join('')}</div>`;
  }

  function header(v, title) {
    return `<header class="top">
      <div class="title">${title}</div>
      <div class="room">Room <b>${S.code}</b></div>
      <button class="icon" data-act="menu" aria-label="Menu">Menu</button>
    </header>`;
  }

  function bind(map) {
    app.querySelectorAll('[data-act]').forEach((el) => {
      const fn = map[el.dataset.act] || common[el.dataset.act];
      if (fn) el.addEventListener('click', (e) => fn(el, e));
    });
    app.querySelectorAll('[data-joker]').forEach((el) => {
      if (!el.closest('.offer')) el.addEventListener('click', () => {
        const j = R.JOKER_BY_ID[el.dataset.joker];
        toast(`<b>${esc(j.name)}</b><br>${esc(j.text)}`);
      });
    });
  }

  const common = {
    menu() { showMenu(); },
    hands() { showHandsTable(); },
  };

  // ------------------------------------------------------------ home
  function renderHome(error, code) {
    const params = new URLSearchParams(location.search);
    code = code || (params.get('room') || '').toUpperCase();
    const save = store.hostSave;
    const canResume = save && save.game && save.game.phase !== 'lobby' && Date.now() - save.at < 6 * 3600e3;
    app.innerHTML = `
      <div class="home">
        <div class="logo"><div class="fan"><img src="assets/cards/card_spades_A.png" alt=""><img src="assets/cards/card_joker_red.png" alt=""><img src="assets/cards/card_hearts_K.png" alt=""></div><h1>Joker Royale</h1></div>
        <p class="tag">2 to 4 players. Best score each round takes a point.</p>
        ${error ? `<div class="err">${esc(error)}</div>` : ''}
        <label>Your name<input id="name" maxlength="14" value="${esc(store.name)}" placeholder="Name" autocomplete="nickname"></label>
        <div class="box">
          <label>Room code<input id="code" maxlength="4" value="${esc(code)}" placeholder="ABCD" autocapitalize="characters" autocomplete="off"></label>
          <button class="btn blue" data-act="join">Join room</button>
        </div>
        <div class="or">or</div>
        <button class="btn orange" data-act="create">Create a room</button>
        ${canResume ? `<button class="btn ghost" data-act="resume">Resume hosting room ${esc(save.code)} (round ${save.game.round})</button>` : ''}
        <button class="btn ghost small" data-act="rules">How to play</button>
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
    });
  }

  function showLoading(text) {
    app.innerHTML = `<div class="home"><div class="logo"><img class="spin" src="assets/cards/card_back.png" alt=""></div><p class="tag">${esc(text)}</p>
      <button class="btn ghost small" data-act="cancel">Cancel</button></div>`;
    bind({ cancel() { location.href = location.pathname + (Net.isLocal ? '?local=1' : ''); } });
  }

  // ------------------------------------------------------------ lobby
  function renderLobby(v) {
    const isHost = v.you === v.hostId;
    const link = location.origin + location.pathname + '?room=' + S.code + (Net.isLocal ? '&local=1' : '');
    const opt = (key, values, label) => `
      <div class="opt"><span>${label}</span><div class="seg">${values.map((x) =>
        `<button class="${v.settings[key] === x ? 'on' : ''}" data-act="set" data-k="${key}" data-v="${x}" ${isHost ? '' : 'disabled'}>${x}</button>`).join('')}</div></div>`;
    app.innerHTML = `
      ${header(v, 'Lobby')}
      <div class="lobby">
        <div class="code-card">
          <div class="lbl">Room code</div>
          <div class="bigcode">${S.code}</div>
          <button class="btn ghost small" data-act="share">Share invite link</button>
        </div>
        <h3>Players ${v.players.length}/4</h3>
        <ul class="plist">${v.players.map((p) => `<li>${esc(p.name)}${p.id === v.you ? ' <em>you</em>' : ''}${p.id === v.hostId ? ' <em>host</em>' : ''}</li>`).join('')}
          ${Array.from({ length: 4 - v.players.length }, () => '<li class="empty">waiting...</li>').join('')}</ul>
        <h3>Rules ${isHost ? '' : '<small>(host picks)</small>'}</h3>
        ${opt('target', [3, 5, 7, 10], 'First to')}
        ${opt('hands', [1, 2, 3], 'Hands per round')}
        ${opt('discards', [1, 2, 3, 4], 'Discards per round')}
        ${isHost
          ? `<button class="btn orange" data-act="start">${v.players.length < 2 ? 'Start solo practice' : 'Start game'}</button>`
          : '<p class="tag">Waiting for the host to start...</p>'}
        <button class="btn ghost small" data-act="rules">How to play</button>
      </div>`;
    bind({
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
    app.innerHTML = `
      ${header(v, `Round ${v.round} <small>- first to ${v.settings.target}</small>`)}
      ${scoreboardHTML(v)}
      <div class="stats">
        <div class="stat"><span>Round score</span><b>${fmt(me.roundScore)}</b></div>
        <div class="stat"><span>Hands</span><b class="blue-t">${me.handsLeft}</b></div>
        <div class="stat"><span>Discards</span><b class="red-t">${me.discardsLeft}</b></div>
        <button class="stat btnlike" data-act="hands"><span>Hands</span><b>?</b></button>
      </div>
      <div class="jokers">${me.jokers.length ? me.jokers.map((j, i) => jokerHTML(j, '', i)).join('') : '<div class="nojk">No jokers</div>'}
        <div class="jcount">${me.jokers.length}/${Game.MAX_JOKERS}</div></div>
      <div class="preview">${done ? '<div class="pv-name">Waiting for other players</div>' : preview}</div>
      <div class="playedrow">${me.plays.map((p, i) => `<div class="mini">Hand ${i + 1}: <b>${R.HAND_BY_ID[p.result.hand].name}</b> ${fmt(p.result.total)}</div>`).join('')}</div>
      ${done ? '' : `
      <div class="hand">${hand.map((c) => cardHTML(c, S.selected.includes(c.id) ? 'sel' : '')).join('')}</div>
      <div class="deckinfo">${me.deckCount}/52 in deck</div>
      <div class="actions">
        <button class="btn blue" data-act="play" ${sel.length ? '' : 'disabled'}>Play hand</button>
        <div class="sortbox"><span>Sort</span>
          <button class="${S.sort === 'rank' ? 'on' : ''}" data-act="sort" data-s="rank">Rank</button>
          <button class="${S.sort === 'suit' ? 'on' : ''}" data-act="sort" data-s="suit">Suit</button></div>
        <button class="btn red" data-act="discard" ${sel.length && me.discardsLeft > 0 ? '' : 'disabled'}>Discard</button>
      </div>`}`;
    app.querySelectorAll('.hand .card').forEach((el) => el.addEventListener('click', () => {
      const id = Number(el.dataset.id);
      if (S.selected.includes(id)) S.selected = S.selected.filter((x) => x !== id);
      else if (S.selected.length < 5) S.selected.push(id);
      else { toast('You can play up to 5 cards'); return; }
      render();
    }));
    const selIds = () => hand.filter((c) => S.selected.includes(c.id)).map((c) => c.id);
    bind({
      play() { const ids = selIds(); S.selected = []; act({ t: 'play', ids }); },
      discard() { const ids = selIds(); S.selected = []; act({ t: 'discard', ids }); },
      sort(el) { S.sort = el.dataset.s; localStorage.setItem('jr-sort', S.sort); render(); },
    });
  }

  // ------------------------------------------------------------ reveal
  function renderReveal(v) {
    const rv = v.reveal;
    const winners = new Set(rv.winners);
    const names = rv.winners.map((id) => (v.players.find((p) => p.id === id) || {}).name).filter(Boolean);
    app.innerHTML = `
      ${header(v, `Round ${rv.round} results`)}
      ${scoreboardHTML(v)}
      <div class="winline">${winners.has(v.you) ? 'You win the round' : `${esc(names.join(' & '))} win${names.length > 1 ? '' : 's'} the round`}</div>
      <div class="results">${rv.results.map((r, i) => `
        <div class="res ${winners.has(r.id) ? 'win' : ''}">
          <div class="rh"><span class="rank">#${i + 1}</span><b>${esc(r.name)}</b><span class="rs">${fmt(r.score)}</span></div>
          ${r.plays.map((p) => `<div class="rp">
            <div class="rcards">${p.cards.map((c) => cardHTML(c, 'tiny ' + (p.result.scoringIds.includes(c.id) ? '' : 'dim'))).join('')}</div>
            <div class="rinfo">${R.HAND_BY_ID[p.result.hand].name} lvl.${p.result.level}<br>
              <span class="chips sm">${fmt(p.result.chips)}</span>×<span class="mult sm">${fmt(p.result.mult)}</span> = <b>${fmt(p.result.total)}</b></div></div>`).join('')}
          ${r.jokers.length ? `<div class="rj">${jokerIcons(r.jokers)}</div>` : ''}
        </div>`).join('')}</div>
      <div class="actions single">
        ${v.me.ready ? '<div class="tag">Waiting for other players</div>' : `<button class="btn orange" data-act="cont">${v.winners.length ? 'Continue' : 'Next'}</button>`}
        ${hostDropButton(v)}
      </div>`;
    bind({ cont() { act({ t: 'continue' }); }, drop: dropOffline });
  }

  function hostDropButton(v) {
    return v.you === v.hostId && v.players.some((p) => !p.connected)
      ? '<button class="btn ghost small" data-act="drop">Remove offline players</button>' : '';
  }
  function dropOffline() {
    if (confirm('Remove players who are offline? They can no longer rejoin this game.')) act({ t: 'dropOffline' });
  }

  // ------------------------------------------------------------ draft
  function renderDraft(v) {
    const me = v.me;
    const full = me.jokers.length >= Game.MAX_JOKERS;
    const offerHTML = (o, i) => {
      if (o.kind === 'joker') {
        const j = R.JOKER_BY_ID[o.id];
        return `<div class="offer joker-offer r${j.rarity} ${S.pick === i ? 'on' : ''}" data-i="${i}">
          ${icon(o.id, 'oe')}<div class="on">${esc(j.name)}</div>
          <div class="ot">${esc(j.text)}</div><div class="ok">${['', 'Common', 'Uncommon', 'Rare'][j.rarity]} joker</div></div>`;
      }
      const lvl = me.levels[o.id] || 1;
      const now = R.handValues(o.id, lvl), next = R.handValues(o.id, lvl + 1);
      return `<div class="offer level-offer ${S.pick === i ? 'on' : ''}" data-i="${i}">
        ${icon('level_up', 'oe')}<div class="on">${R.HAND_BY_ID[o.id].name}</div>
        <div class="ot">Level up to lvl.${lvl + 1}<br><span class="chips sm">${now.chips}</span>×<span class="mult sm">${now.mult}</span>
        → <span class="chips sm">${next.chips}</span>×<span class="mult sm">${next.mult}</span></div><div class="ok">Hand upgrade</div></div>`;
    };
    const pickedOffer = S.pick != null && me.offers ? me.offers[S.pick] : null;
    const needReplace = pickedOffer && pickedOffer.kind === 'joker' && full;
    app.innerHTML = `
      ${header(v, 'Rewards')}
      ${scoreboardHTML(v)}
      ${me.picked ? `<div class="winline">Waiting for other players</div>
        <div class="jokers">${me.jokers.map((j, i) => jokerHTML(j, '', i)).join('')}</div>` : `
      <p class="tag">Pick one${me.offers.length > 3 ? '. Lost the round: +1 choice' : ''}</p>
      <div class="offers">${me.offers.map(offerHTML).join('')}</div>
      ${needReplace ? `<p class="tag">Joker slots full. Tap one to replace</p>` : '<h3 class="small-h">Your jokers</h3>'}
      <div class="jokers ${needReplace ? 'replace' : ''}">${me.jokers.length ? me.jokers.map((j, i) => jokerHTML(j, '', i)).join('') : '<div class="nojk">None yet</div>'}
        <div class="jcount">${me.jokers.length}/${Game.MAX_JOKERS}</div></div>
      <div class="actions">
        <button class="btn ghost" data-act="skip">Skip</button>
        <button class="btn orange" data-act="take" ${pickedOffer && !needReplace ? '' : 'disabled'}>Take it</button>
      </div>`}
      <div class="actions single">${hostDropButton(v)}</div>`;
    app.querySelectorAll('.offer').forEach((el) => el.addEventListener('click', () => {
      S.pick = Number(el.dataset.i);
      render();
    }));
    if (needReplace) {
      app.querySelectorAll('.jokers.replace [data-joker]').forEach((el) => {
        el.addEventListener('click', (e) => {
          e.stopImmediatePropagation();
          const old = R.JOKER_BY_ID[el.dataset.joker];
          if (confirm(`Swap out ${old.name} for ${R.JOKER_BY_ID[pickedOffer.id].name}?`)) {
            act({ t: 'pick', index: S.pick, replace: Number(el.dataset.i) });
          }
        }, true);
      });
    }
    bind({
      skip() { act({ t: 'pick', index: -1 }); },
      take() { act({ t: 'pick', index: S.pick }); },
      drop: dropOffline,
    });
  }

  // ------------------------------------------------------------ game over
  function renderOver(v) {
    const w = v.players.find((p) => p.id === v.winners[0]);
    const ranked = v.players.slice().sort((a, b) => b.points - a.points);
    app.innerHTML = `
      ${header(v, 'Game over')}
      <div class="over">
        <div class="trophy">${icon('champion', 'big')}</div>
        <h2>${w.id === v.you ? 'You win!' : esc(w.name) + ' wins!'}</h2>
        <ol class="final">${ranked.map((p) => `<li class="${p.id === w.id ? 'win' : ''}"><b>${esc(p.name)}</b><span>${p.points} pts</span>
          <span class="rj">${jokerIcons(p.jokers)}</span></li>`).join('')}</ol>
        ${v.you === v.hostId ? '<button class="btn orange" data-act="again">Back to lobby</button>' : '<p class="tag">Waiting for host</p>'}
        <button class="btn ghost small" data-act="hands">Your hand stats</button>
      </div>`;
    bind({ again() { act({ t: 'again' }); } });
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
      if (st.type === 'base') { pop($('.fxhand', fx), st.label, 'blue'); await delay(500); continue; }
      const target = st.src && st.src.joker ? fx.querySelector(`.fxjokers [data-joker="${st.src.joker}"]`)
        : fx.querySelector(`.fxcards [data-id="${st.cardId}"]`);
      if (st.type === 'card') pop(target, '+' + st.add, 'blue');
      else if (st.type === 'chips') pop(target, '+' + st.add, 'blue');
      else if (st.type === 'mult') pop(target, '+' + st.add + ' Mult', 'red');
      else if (st.type === 'xmult') pop(target, '×' + st.add + ' Mult', 'red');
      (st.type === 'card' || st.type === 'chips' ? cEl : mEl).classList.remove('bump');
      void cEl.offsetWidth;
      (st.type === 'card' || st.type === 'chips' ? cEl : mEl).classList.add('bump');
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
    await delay(900);
    fx.hidden = true;
    fx.innerHTML = '';
  }

  async function animateReveal(rv, v) {
    // build suspense: lowest score first
    const order = rv.results.slice().reverse();
    fxSkip = false;
    fx.hidden = false;
    fx.innerHTML = `<div class="fxbox"><div class="fxhand">Round ${rv.round}</div><div class="fxhint">tap to skip</div></div>`;
    await sleep(1100);
    let skipAll = false;
    for (const r of order) {
      if (skipAll) break;
      for (let i = 0; i < r.plays.length; i++) {
        const name = r.id === v.you ? 'You' : r.name;
        await animatePlay(r.plays[i], r.jokers, `${name}${r.plays.length > 1 ? ` - hand ${i + 1}` : ''}`, 1.6);
        if (fxSkip) { skipAll = true; break; }
      }
      if (skipAll) break;
      fx.hidden = false;
      fx.innerHTML = `<div class="fxbox"><div class="fxwho">${esc(r.id === v.you ? 'You' : r.name)}</div><div class="fxtotal bump">${fmt(r.score)}</div></div>`;
      await sleep(900);
      if (fxSkip) break;
    }
    fx.hidden = true;
    fx.innerHTML = '';
  }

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

  function showHandsTable() {
    const me = S.view && S.view.me;
    const rows = R.HANDS.map((h) => {
      const lvl = (me && me.levels[h.id]) || 1;
      const hv = R.handValues(h.id, lvl);
      return `<tr><td><span class="lvl">lvl.${lvl}</span></td><td class="hn">${h.name}</td>
        <td><span class="chips sm">${hv.chips}</span>×<span class="mult sm">${hv.mult}</span></td>
        <td class="cnt"># ${(me && me.handCounts[h.id]) || 0}</td></tr>`;
    }).join('');
    showModal(`<h2>Poker hands</h2><table class="htable">${rows}</table>
      <p class="tag">Score = (hand chips + card chips) x mult<br>2-10 = face value, J Q K = 10, A = 11</p>`);
  }

  function showRules() {
    showModal(`<h2>How to play</h2><div class="rules"><ol>
        <li>Everyone plays at once, each with their own 52 card deck.</li>
        <li>You hold 8 cards. Select up to 5, then Play or Discard.</li>
        <li>Hand type sets base <span class="chips sm">Chips</span> x <span class="mult sm">Mult</span>. Only cards in the hand add chips.</li>
        <li>Jokers add chips, add mult or multiply mult, left to right.</li>
        <li>Highest round total wins the point. Ties all score.</li>
        <li>Between rounds pick a joker or a hand level up.</li>
        <li>First to the target wins.</li>
      </ol>
      <p>Straights and flushes need 5 cards. Aces can be low in a straight.</p>
      <p>The host's phone runs the game: keep it open. Dropped players rejoin with the same code and name.</p></div>`);
  }

  function showMenu() {
    const v = S.view;
    const btns = [{ label: 'Poker hands', fn: showHandsTable }, { label: 'How to play', fn: showRules }];
    if (v && v.you === v.hostId && v.players.some((p) => !p.connected)) btns.push({ label: 'Remove offline players', fn: dropOffline });
    btns.push({ label: 'Leave game', cls: 'red', fn: () => {
      if (!confirm(S.mode === 'host' ? 'You are the host. Leaving ends the game for everyone. Leave?' : 'Leave this game?')) return;
      if (S.mode === 'host') store.hostSave = null;
      location.href = location.pathname + (Net.isLocal ? '?local=1' : '');
    } });
    const others = v ? v.players.filter((p) => p.id !== v.you) : [];
    const jk = others.filter((p) => p.jokers.length).map((p) => `<p><b>${esc(p.name)}</b>: ${p.jokers.map((j) => esc(R.JOKER_BY_ID[j].name)).join(', ')}</p>`).join('');
    showModal(`<h2>Room ${S.code}</h2>${jk ? '<h3>Other jokers</h3>' + jk : ''}`, btns);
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
  function showBanner(text) { const b = $('#banner'); b.textContent = text; b.hidden = false; }
  function hideBanner() { $('#banner').hidden = true; }

  window.addEventListener('beforeunload', (e) => {
    if (S.mode === 'host' && S.view && S.view.phase !== 'lobby') { e.preventDefault(); e.returnValue = ''; }
  });

  renderHome();
})();
