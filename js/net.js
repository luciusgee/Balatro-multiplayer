// Networking. GitHub Pages only serves static files, so phones talk to each
// other directly over WebRTC. PeerJS's free public broker is used only to
// introduce the phones; the host phone runs the game.
//
// Both transports expose the same shape:
//   Net.host(code, onConnection, onStatus) -> Promise<{ close() }>
//   Net.join(code, onStatus)               -> Promise<conn>
//   conn: { send(obj), onData(fn), onClose(fn), close() }
//
// Add ?local=1 to the URL to use BroadcastChannel instead (several tabs in
// one browser, handy for testing without a network).
(function () {
  'use strict';
  const PREFIX = 'jokerroyale-v1-';
  const local = new URLSearchParams(location.search).has('local');
  // Servers that help two phones find a route to each other. STUN covers most
  // networks; TURN relays the traffic when a network blocks a direct link
  // (some mobile data and hotel Wi-Fi). The relay only carries traffic when a direct link fails.
  const PEER_OPTS = {
    debug: 1,
    config: {
      iceServers: [
        { urls: ['stun:stun.l.google.com:19302', 'stun:stun.relay.metered.ca:80'] },
        // Metered relay (free plan). Only used when phones can't link directly.
        {
          urls: [
            'turn:global.relay.metered.ca:80',
            'turn:global.relay.metered.ca:80?transport=tcp',
            'turn:global.relay.metered.ca:443',
            'turns:global.relay.metered.ca:443?transport=tcp',
          ],
          username: '735b8489116a36e63eec5003',
          credential: 'QvtXC7ZRXn4IDold',
        },
      ],
    },
  };

  function wrapPeerConn(dc) {
    const dataFns = [];
    const closeFns = [];
    let closed = false;
    const fireClose = () => {
      if (closed) return;
      closed = true;
      closeFns.forEach((f) => f());
    };
    dc.on('data', (d) => dataFns.forEach((f) => f(d)));
    dc.on('close', fireClose);
    dc.on('error', fireClose);
    // Detect phones that vanish without closing (screen locked, app switched).
    let lastSeen = Date.now();
    dc.on('data', () => { lastSeen = Date.now(); });
    // Coming back from the background (phone locked, app switched): if the
    // link went quiet, drop it now so the reconnect starts straight away.
    const onVisible = () => {
      if (document.visibilityState === 'visible' && !closed && Date.now() - lastSeen > 6000) {
        try { dc.close(); } catch (e) {}
        fireClose();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    closeFns.push(() => document.removeEventListener('visibilitychange', onVisible));
    const ping = setInterval(() => {
      if (closed) return clearInterval(ping);
      if (Date.now() - lastSeen > 25000) { try { dc.close(); } catch (e) {} fireClose(); return; }
      try { if (dc.open) dc.send({ t: 'ping' }); } catch (e) {}
    }, 4000);
    return {
      send(obj) { if (!closed && dc.open) dc.send(obj); },
      onData(fn) { dataFns.push((d) => { if (!d || d.t !== 'ping') fn(d); }); },
      onClose(fn) { closeFns.push(fn); },
      close() { try { dc.close(); } catch (e) {} fireClose(); },
    };
  }

  const NETWORK_ERRORS = ['network', 'socket-error', 'server-error', 'socket-closed'];

  // ---------------------------------------------------- backup introduction
  // Some Wi-Fi (planes, hotels) cuts the live socket the PeerJS server needs
  // but lets normal web requests through. Then the phones swap connection
  // details through ppng.io instead, which hands a web request sent to an
  // address over to whoever is reading that address and keeps no copy. The
  // game itself still runs phone to phone.
  const PIPE = 'https://ppng.io/';
  // fetch that gives up after ms, and stays limited while the body arrives.
  async function pipe(path, ms, body) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    try {
      const r = await fetch(PIPE + path, { method: body ? 'POST' : 'GET', body, signal: ctl.signal, cache: 'no-store' });
      const text = await r.text();
      if (!r.ok) throw new Error('pipe ' + r.status);
      return text;
    } finally { clearTimeout(t); }
  }
  const post = (topic, obj) => pipe(topic, 25000, JSON.stringify(obj));

  // Keep a request waiting on the address; each message completes one.
  function listen(topic, onMsg, onReady) {
    let stopped = false;
    const nap = (ms) => new Promise((ok) => setTimeout(ok, ms));
    (async () => {
      while (onReady && !stopped) {
        try { await pipe('version', 15000); onReady(); break; } catch (e) { await nap(3000); }
      }
    })();
    (async () => {
      while (!stopped) {
        let m = null;
        const t0 = Date.now();
        try { m = JSON.parse(await pipe(topic, 30000)); } catch (e) { if (Date.now() - t0 < 25000) await nap(1500); }
        if (m && !stopped) onMsg(m);
      }
    })();
    return () => { stopped = true; };
  }

  // Wait for this phone's addresses (4s at most), best routes first.
  async function describe(pc) {
    if (pc.iceGatheringState !== 'complete') {
      await new Promise((ok) => {
        setTimeout(ok, 4000);
        pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') ok(); });
      });
    }
    const lines = pc.localDescription.sdp.split('\r\n');
    const order = (l) => (/typ relay/.test(l) ? 0 : /typ srflx/.test(l) ? 1 : 2);
    const cands = [...new Set(lines.filter((l) => l.startsWith('a=candidate') && !/tcptype/.test(l)))].sort((x, y) => order(x) - order(y));
    const base = lines.filter((l) => l && !l.startsWith('a=candidate') && l !== 'a=end-of-candidates');
    const kept = [];
    let size = base.join('\r\n').length;
    for (const c of cands) { size += c.length + 4; if (size > 12000) break; kept.push(c); }
    return base.concat(kept).join('\r\n') + '\r\n';
  }

  // Makes a plain data channel look like a PeerJS one for wrapPeerConn.
  function wrapRaw(pc, ch) {
    const fns = { data: [], close: [], error: [] };
    let closed = false;
    const shut = () => { if (closed) return; closed = true; fns.close.forEach((f) => f()); setTimeout(() => pc.close(), 100); };
    ch.addEventListener('message', (e) => { let d; try { d = JSON.parse(e.data); } catch (x) { return; } fns.data.forEach((f) => f(d)); });
    ch.addEventListener('close', shut);
    pc.addEventListener('connectionstatechange', () => { if (/failed|closed/.test(pc.connectionState)) shut(); });
    return wrapPeerConn({
      on(e, f) { fns[e] && fns[e].push(f); },
      get open() { return ch.readyState === 'open'; },
      send(o) { ch.send(JSON.stringify(o)); },
      close() { ch.close(); shut(); },
    });
  }

  function backupHost(code, onConnection, onReady) {
    return listen(PREFIX + code, async (m) => {
      if (!m.id || !m.sdp) return;
      const pc = new RTCPeerConnection(PEER_OPTS.config);
      let up = false;
      setTimeout(() => { if (!up) pc.close(); }, 60000);
      pc.ondatachannel = (e) => {
        const go = () => { if (!up) { up = true; onConnection(wrapRaw(pc, e.channel)); } };
        if (e.channel.readyState === 'open') go(); else e.channel.onopen = go;
      };
      try {
        await pc.setRemoteDescription({ type: 'offer', sdp: m.sdp });
        await pc.setLocalDescription(await pc.createAnswer());
        await post(PREFIX + code + '-' + m.id, { sdp: await describe(pc) });
      } catch (e) { pc.close(); }
    }, onReady);
  }

  // Tries until stopped. onOpen gets a ready connection.
  function backupJoin(code, onOpen, onAnswer) {
    let stopped = false, stopListen = null, pc = null, timer = null;
    const attempt = async () => {
      if (stopped) return;
      stopListen && stopListen();
      if (pc) pc.close();
      const id = Math.random().toString(36).slice(2, 12);
      const me = pc = new RTCPeerConnection(PEER_OPTS.config);
      const ch = me.createDataChannel('game');
      timer = setTimeout(attempt, 35000);
      ch.onopen = () => { if (stopped || pc !== me) return; finish(); onOpen(wrapRaw(me, ch)); };
      stopListen = listen(PREFIX + code + '-' + id, (m) => {
        if (stopped || !m.sdp || me.signalingState !== 'have-local-offer') return;
        onAnswer();
        me.setRemoteDescription({ type: 'answer', sdp: m.sdp }).catch(() => {});
      });
      try {
        await me.setLocalDescription(await me.createOffer());
        const sdp = await describe(me);
        for (let i = 0; i < 4 && !stopped && pc === me; i++) {
          try { await post(PREFIX + code, { id, sdp }); break; } catch (e) { await new Promise((ok) => setTimeout(ok, 2000)); }
        }
      } catch (e) {}
    };
    const finish = () => { stopped = true; clearTimeout(timer); stopListen && stopListen(); };
    attempt();
    return () => { if (stopped) return; finish(); pc && pc.close(); };
  }

  const PeerNet = {
    // Opens the room both ways. Ready as soon as either works; the other
    // keeps trying so phones can join by whichever route they have.
    host(code, onConnection, onStatus) {
      return new Promise((resolve, reject) => {
        let peer = null, tries = 0, open = false, backup = false, closed = false, stopBackup = null;
        const ready = () => {
          onStatus && onStatus('online');
          if (open) return;
          open = true;
          resolve({ close: () => { closed = true; stopBackup(); peer && peer.destroy(); } });
        };
        // Give the normal route a few seconds first.
        stopBackup = backupHost(code, onConnection, () => { backup = true; setTimeout(ready, tries ? 0 : 5000); });
        const attempt = () => {
          if (closed) return;
          const me = peer = new Peer(PREFIX + code, PEER_OPTS);
          let opened = false;
          me.on('open', () => { opened = true; ready(); });
          me.on('connection', (dc) => { dc.on('open', () => onConnection(wrapPeerConn(dc))); });
          // Lost the server: games in progress keep working, and new joins
          // can use the backup, so only show a warning if that's down too.
          const retry = () => {
            if (closed || !opened || me.destroyed || !me.disconnected) return;
            if (!backup) onStatus && onStatus('reconnecting');
            try { me.reconnect(); } catch (e) {}
            setTimeout(retry, 4000);
          };
          me.on('disconnected', () => setTimeout(retry, 1000));
          document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') retry(); });
          me.on('error', (err) => {
            if (opened || me !== peer) return;
            const slow = NETWORK_ERRORS.includes(err.type);
            const again = slow || err.type === 'unavailable-id';
            me.destroy();
            tries++;
            if (backup && !open && slow) ready();
            if (again && (open || tries < (slow ? 30 : 12))) {
              if (!open) onStatus && onStatus(slow ? `Slow connection, still trying (${tries})` : 'Reopening room');
              setTimeout(attempt, slow ? Math.min(1000 * tries, 15000) : 3000);
            } else if (!open) { closed = true; stopBackup(); reject(new Error(errText(err))); }
          });
        };
        attempt();
      });
    },

    // Normal route first; the backup starts alongside it on the first sign of
    // trouble or after 6 seconds. First one to link wins. Three minutes in all.
    join(code, onStatus) {
      return new Promise((resolve, reject) => {
        let done = false, tries = 0, peer = null, timer = null, stopBackup = null, answered = false, missing = null;
        let last = 'Could not reach that room. Check the code and that the host has the game open.';
        const say = (text) => { if (!done && onStatus) onStatus(text); };
        const drop = () => { const old = peer; peer = null; clearTimeout(timer); try { old && old.destroy(); } catch (e) {} };
        const end = () => { done = true; clearTimeout(limit); clearTimeout(early); clearTimeout(missing); clearTimeout(timer); };
        const fail = (msg) => { if (done) return; end(); drop(); stopBackup && stopBackup(); reject(new Error(msg)); };
        const startBackup = () => {
          if (done || stopBackup) return;
          say('Trying another way in');
          stopBackup = backupJoin(code, (conn) => {
            if (done) return conn.close();
            end(); drop(); resolve(conn);
          }, () => { answered = true; clearTimeout(missing); say("Found the room. Linking to the host's phone"); });
        };
        const limit = setTimeout(() => fail(answered ? "Found the room but couldn't link to the host's phone. This Wi-Fi may be blocking it." : last), 180000);
        const early = setTimeout(startBackup, 6000);
        const again = () => {
          drop();
          if (done) return;
          tries++;
          startBackup();
          setTimeout(attempt, Math.min(1000 * tries, 10000));
        };
        const attempt = () => {
          if (done) return;
          // Making our own id saves a round trip to the server.
          const me = peer = new Peer('jr-' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36), PEER_OPTS);
          let linking = false;
          if (!tries) say('Connecting');
          timer = setTimeout(() => { if (peer === me) again(); }, 45000);
          const dial = () => {
            const dc = me.connect(PREFIX + code, { reliable: true });
            dc.on('open', () => {
              if (peer !== me || done) return dc.close();
              end();
              stopBackup && stopBackup();
              const conn = wrapPeerConn(dc);
              conn.onClose(() => setTimeout(() => me.destroy(), 100));
              resolve(conn);
            });
          };
          me.on('open', () => {
            if (peer !== me || done) return;
            // Also fires after losing and regaining the server: ask again.
            if (!linking) { clearTimeout(timer); timer = setTimeout(() => { if (peer === me) again(); }, 60000); }
            linking = true;
            dial();
          });
          me.on('disconnected', () => {
            if (peer !== me || done || !linking) return;
            setTimeout(() => { if (peer === me && !done && me.disconnected && !me.destroyed) { try { me.reconnect(); } catch (e) {} } }, 1000);
          });
          me.on('error', (err) => {
            if (peer !== me || done) return;
            if (err.type === 'browser-incompatible') return fail(errText(err));
            if (linking && NETWORK_ERRORS.includes(err.type)) return;
            last = errText(err);
            // The host may only be reachable by the backup, so give that 20s.
            if (err.type === 'peer-unavailable' && !missing && !answered) missing = setTimeout(() => fail(errText(err)), 20000);
            again();
          });
        };
        attempt();
      });
    },
  };

  function errText(err) {
    switch (err && err.type) {
      case 'peer-unavailable': return 'No room with that code. Check it with the host.';
      case 'unavailable-id': return 'That room code is in use. Try creating a new room.';
      case 'network':
      case 'server-error':
      case 'socket-closed':
      case 'socket-error': return 'Could not reach the connection server. Check your internet connection.';
      case 'browser-incompatible': return "This browser can't run the game. Try Chrome or Safari.";
      default: return (err && err.message) || 'Connection failed';
    }
  }

  // ------------------------------------------------ BroadcastChannel (tabs)
  const LocalNet = {
    host(code, onConnection) {
      const ch = new BroadcastChannel(PREFIX + code);
      const conns = new Map();
      ch.onmessage = (e) => {
        const m = e.data;
        if (m.to !== 'host') return;
        if (m.kind === 'open') {
          const dataFns = [], closeFns = [];
          const conn = {
            send(obj) { ch.postMessage({ to: m.from, kind: 'data', data: obj }); },
            onData(fn) { dataFns.push(fn); },
            onClose(fn) { closeFns.push(fn); },
            close() { ch.postMessage({ to: m.from, kind: 'close' }); closeFns.forEach((f) => f()); },
            _data: dataFns, _close: closeFns,
          };
          conns.set(m.from, conn);
          ch.postMessage({ to: m.from, kind: 'accept' });
          onConnection(conn);
        } else if (m.kind === 'data') {
          const c = conns.get(m.from);
          c && c._data.forEach((f) => f(m.data));
        } else if (m.kind === 'close') {
          const c = conns.get(m.from);
          if (c) { conns.delete(m.from); c._close.forEach((f) => f()); }
        }
      };
      addEventListener('pagehide', () => { for (const [id] of conns) ch.postMessage({ to: id, kind: 'close' }); });
      return Promise.resolve({ close: () => ch.close() });
    },
    join(code) {
      return new Promise((resolve, reject) => {
        const ch = new BroadcastChannel(PREFIX + code);
        const me = Math.random().toString(36).slice(2);
        const dataFns = [], closeFns = [];
        const timer = setTimeout(() => reject(new Error('No room with that code (local mode)')), 3000);
        ch.onmessage = (e) => {
          const m = e.data;
          if (m.to !== me) return;
          if (m.kind === 'accept') {
            clearTimeout(timer);
            resolve({
              send(obj) { ch.postMessage({ to: 'host', from: me, kind: 'data', data: obj }); },
              onData(fn) { dataFns.push(fn); },
              onClose(fn) { closeFns.push(fn); },
              close() { ch.postMessage({ to: 'host', from: me, kind: 'close' }); },
            });
          } else if (m.kind === 'data') dataFns.forEach((f) => f(m.data));
          else if (m.kind === 'close') closeFns.forEach((f) => f());
        };
        addEventListener('pagehide', () => ch.postMessage({ to: 'host', from: me, kind: 'close' }));
        ch.postMessage({ to: 'host', from: me, kind: 'open' });
      });
    },
  };

  window.Net = local ? LocalNet : PeerNet;
  window.Net.isLocal = local;
})();
