// SuperGnome web — service worker, so the home-screen app opens offline.
// Registered as sw.js?v=APP_V: bumping the version installs a fresh, complete
// set of files and drops the old one. The network always wins when it answers;
// the cache is only the fallback, so a deploy is never hidden by a stale copy.

'use strict';

const V = new URL(self.location.href).searchParams.get('v') || '0';
const PREFIX = 'supergnome-';           // mima.chat shares one cache store
const CACHE = PREFIX + V;
const FONTS = PREFIX + 'fonts';
const NET_WAIT = 3000;                  // ms before a cached copy steps in

const FILES = ['./', 'manifest.webmanifest', 'icons/icon-192.png',
  '../supergnome/dr55_bd.wav', '../supergnome/dr55_sn.wav', '../supergnome/dr55_rim.wav',
  ...['gnome.js', 'gnome-score.js', 'gnome-ui.js', 'gnome-mobile.js', 'gnome-install.js', 'gnome-worklet.js']
    .map(f => f + '?v=' + V)];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks
      .filter(k => k.startsWith(PREFIX) && k !== CACHE && k !== FONTS)
      .map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function netFirst(req, key) {
  const net = fetch(req);
  const hit = await (await caches.open(CACHE)).match(key);
  if (!hit) return net;
  return Promise.race([
    net.then(r => r.ok ? r : hit, () => hit),
    new Promise(ok => setTimeout(ok, NET_WAIT, hit)),
  ]);
}

async function fontFirst(req) {
  const c = await caches.open(FONTS);
  const hit = await c.match(req);
  if (hit) return hit;
  const r = await fetch(req);
  // the stylesheet is a no-cors request, so its response is opaque
  if (r.ok || r.type === 'opaque') c.put(req, r.clone()).catch(() => { });
  return r;
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const host = new URL(req.url).hostname;
  if (host === 'fonts.googleapis.com' || host === 'fonts.gstatic.com') e.respondWith(fontFirst(req));
  else if (new URL(req.url).origin === self.location.origin) {
    e.respondWith(netFirst(req, req.mode === 'navigate' ? './' : req));
  }
  // anything else (sample digging on Commons / archive.org) goes straight out
});
