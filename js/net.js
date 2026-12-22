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

  const PeerNet = {
    host(code, onConnection, onStatus) {
      return new Promise((resolve, reject) => {
        let tries = 0;
        const attempt = () => {
          const peer = new Peer(PREFIX + code, PEER_OPTS);
          let opened = false;
          peer.on('open', () => {
            opened = true;
            onStatus && onStatus('online');
            resolve({ close: () => peer.destroy() });
          });
          peer.on('connection', (dc) => {
            dc.on('open', () => onConnection(wrapPeerConn(dc)));
          });
          // Lost the broker: games in progress keep working, but joins and
          // rejoins need it, so keep trying to get back.
          const retry = () => {
            if (peer.destroyed || !peer.disconnected) return;
            onStatus && onStatus('reconnecting');
            try { peer.reconnect(); } catch (e) {}
            setTimeout(retry, 4000);
          };
          peer.on('disconnected', () => setTimeout(retry, 1000));
          peer.on('open', () => onStatus && onStatus('online'));
          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') retry();
          });
          peer.on('error', (err) => {
            if (!opened && err.type === 'unavailable-id' && tries++ < 6) {
              // Room id still held from a refresh: wait for the broker to free it.
              peer.destroy();
              onStatus && onStatus('Reopening room');
              setTimeout(attempt, 3000);
            } else if (!opened && ['network', 'socket-error', 'server-error', 'socket-closed'].includes(err.type) && tries++ < 12) {
              // Slow network: try the broker again.
              peer.destroy();
              onStatus && onStatus(`Slow connection, still trying (${tries})`);
              setTimeout(attempt, Math.min(1000 * tries, 5000));
            } else if (!opened) {
              peer.destroy();
              reject(new Error(errText(err)));
            }
          });
        };
        attempt();
      });
    },

    // Slow networks (plane and hotel Wi-Fi) often fail the first try at
    // the broker, so keep retrying for up to a minute before giving up.
    join(code, onStatus) {
      return new Promise((resolve, reject) => {
        const deadline = Date.now() + 60000;
        let done = false, reached = false, tries = 0, peer = null, linkTimer = null;
        const finish = (fn) => { if (done) return; done = true; clearTimeout(linkTimer); fn(); };
        const fail = (msg) => finish(() => { try { peer && peer.destroy(); } catch (e) {} reject(new Error(msg)); });
        const again = (msg) => {
          try { peer && peer.destroy(); } catch (e) {}
          if (done) return;
          if (Date.now() > deadline) return fail(msg);
          tries++;
          onStatus && onStatus(`Slow connection, still trying (${tries})`);
          setTimeout(attempt, Math.min(1000 * tries, 5000));
        };
        const attempt = () => {
          if (done) return;
          const me = peer = new Peer(PEER_OPTS);
          clearTimeout(linkTimer);
          // If this try stalls (no broker, or no link to the host yet), start another.
          linkTimer = setTimeout(() => {
            if (peer !== me) return;
            again(reached
              ? "Found the room but couldn't link to the host's phone. This network may block it. Try the same Wi-Fi as the host, or the host's hotspot."
              : 'Could not reach the connection server. Check your internet connection.');
          }, 25000);
          me.on('open', () => {
            if (peer !== me) return;
            reached = true;
            onStatus && onStatus('Connecting');
            const dc = me.connect(PREFIX + code, { reliable: true });
            dc.on('open', () => {
              if (peer !== me) return;
              finish(() => {
                const conn = wrapPeerConn(dc);
                conn.onClose(() => setTimeout(() => me.destroy(), 100));
                resolve(conn);
              });
            });
          });
          me.on('error', (err) => {
            if (peer !== me) return;
            // A wrong code is a real answer: stop. Anything network-ish: retry.
            if (err.type === 'peer-unavailable' || err.type === 'browser-incompatible') return fail(errText(err));
            again(errText(err));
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
