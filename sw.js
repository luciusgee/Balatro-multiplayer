// Network first so updates show up straight away. Everything is also saved
// on install, so the game opens with no signal.
const CACHE = 'joker-royale-v2';
const FILES = [
  './', 'index.html', 'css/style.css', 'manifest.webmanifest',
  'js/peerjs.min.js', 'js/logic.js', 'js/game.js', 'js/net.js', 'js/app.js',
  "assets/cards/card_back.png",
  "assets/cards/card_clubs_02.png",
  "assets/cards/card_clubs_03.png",
  "assets/cards/card_clubs_04.png",
  "assets/cards/card_clubs_05.png",
  "assets/cards/card_clubs_06.png",
  "assets/cards/card_clubs_07.png",
  "assets/cards/card_clubs_08.png",
  "assets/cards/card_clubs_09.png",
  "assets/cards/card_clubs_10.png",
  "assets/cards/card_clubs_A.png",
  "assets/cards/card_clubs_J.png",
  "assets/cards/card_clubs_K.png",
  "assets/cards/card_clubs_Q.png",
  "assets/cards/card_diamonds_02.png",
  "assets/cards/card_diamonds_03.png",
  "assets/cards/card_diamonds_04.png",
  "assets/cards/card_diamonds_05.png",
  "assets/cards/card_diamonds_06.png",
  "assets/cards/card_diamonds_07.png",
  "assets/cards/card_diamonds_08.png",
  "assets/cards/card_diamonds_09.png",
  "assets/cards/card_diamonds_10.png",
  "assets/cards/card_diamonds_A.png",
  "assets/cards/card_diamonds_J.png",
  "assets/cards/card_diamonds_K.png",
  "assets/cards/card_diamonds_Q.png",
  "assets/cards/card_empty.png",
  "assets/cards/card_hearts_02.png",
  "assets/cards/card_hearts_03.png",
  "assets/cards/card_hearts_04.png",
  "assets/cards/card_hearts_05.png",
  "assets/cards/card_hearts_06.png",
  "assets/cards/card_hearts_07.png",
  "assets/cards/card_hearts_08.png",
  "assets/cards/card_hearts_09.png",
  "assets/cards/card_hearts_10.png",
  "assets/cards/card_hearts_A.png",
  "assets/cards/card_hearts_J.png",
  "assets/cards/card_hearts_K.png",
  "assets/cards/card_hearts_Q.png",
  "assets/cards/card_joker_black.png",
  "assets/cards/card_joker_red.png",
  "assets/cards/card_spades_02.png",
  "assets/cards/card_spades_03.png",
  "assets/cards/card_spades_04.png",
  "assets/cards/card_spades_05.png",
  "assets/cards/card_spades_06.png",
  "assets/cards/card_spades_07.png",
  "assets/cards/card_spades_08.png",
  "assets/cards/card_spades_09.png",
  "assets/cards/card_spades_10.png",
  "assets/cards/card_spades_A.png",
  "assets/cards/card_spades_J.png",
  "assets/cards/card_spades_K.png",
  "assets/cards/card_spades_Q.png",
  "assets/icon-180.png",
  "assets/icon-192.png",
  "assets/icon-512.png",
  "assets/icons/cannonball.png",
  "assets/icons/champion.png",
  "assets/icons/chip_stack.png",
  "assets/icons/clover.png",
  "assets/icons/crystal_trio.png",
  "assets/icons/even_keel.png",
  "assets/icons/fireworks.png",
  "assets/icons/gem_cutter.png",
  "assets/icons/glass_cannon.png",
  "assets/icons/gravedigger.png",
  "assets/icons/inkwell.png",
  "assets/icons/level_up.png",
  "assets/icons/lucky_star.png",
  "assets/icons/master_key.png",
  "assets/icons/odd_eye.png",
  "assets/icons/patience.png",
  "assets/icons/pebble.png",
  "assets/icons/road_map.png",
  "assets/icons/royal_guard.png",
  "assets/icons/ruby.png",
  "assets/icons/small_fry.png",
  "assets/icons/sweetheart.png",
  "assets/icons/tip_jar.png",
  "assets/icons/twin_flame.png",
  "assets/icons/wildfire.png",
  "fonts/pixelify-sans-latin-400-normal.woff2",
  "fonts/pixelify-sans-latin-700-normal.woff2",
];
self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).catch(() => {}));
});
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim())
));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
