// SuperGnome web — home-screen install: registers the offline worker and runs
// the footer's "add to home screen" link.

'use strict';
(function () {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js?v=' + window.gnome.version).catch(() => { });
  }

  const link = document.getElementById('installLink');
  const how = document.getElementById('installHow');
  const installed = navigator.standalone === true
    || matchMedia('(display-mode: standalone)').matches;
  if (installed || !window.gnome.usePocket) return;

  let offer = null;                     // Chrome/Android's own install prompt
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); offer = e; });
  window.addEventListener('appinstalled', () => { link.hidden = how.hidden = true; });

  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  how.textContent = ios
    ? 'Tap the Share button (it may be under •••), then “Add to Home Screen”. The app keeps its own '
      + 'storage: to bring a groove along, download it under KEY·MIX first, then load that file in the app.'
    : 'Open your browser’s menu and choose “Add to Home screen” or “Install app”.';
  link.hidden = false;
  link.addEventListener('click', e => {
    e.preventDefault();
    if (offer) { offer.prompt(); offer = null; }   // a prompt can only be used once
    else how.hidden = !how.hidden;
  });
})();
