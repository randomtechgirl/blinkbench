// three.js
// The 3D bench draws with three.js (version 0.170.0, MIT licence). This file fetches the
// library when the 3D view is first needed and hands it out as globalThis.THREE.
//
// A copy next to the site (js/vendor/three.min.js) is used when it is there. That makes the
// 3D view work on a computer with no network at all, also when index.html is opened straight
// from a folder. Where that copy is missing, the same version comes from the cdnjs CDN.

(function (PG) {
'use strict';

const LOCAL = 'js/vendor/three.min.js';
const CDN = 'https://cdnjs.cloudflare.com/ajax/libs/three.js/0.170.0/three.module.min.js';

// Adds a script to the page; settles when it has run, or fails when it did not arrive.
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src;
    el.onload = () => resolve();
    el.onerror = () => { el.remove(); reject(new TypeError('This file did not load: ' + src)); };
    document.head.appendChild(el);
  });
}

let tries = 0;

async function load() {
  if (globalThis.THREE) return globalThis.THREE;
  const attempt = tries++;
  try {
    await loadScript(LOCAL + (attempt ? '?try=' + attempt : ''));
  } catch (_) {
    // no copy next to the page
  }
  // Also covers a server that answers a missing file with some other page instead of an
  // error. The CDN has the library as a module, which import() can read from a plain script.
  if (!globalThis.THREE) globalThis.THREE = await import(attempt ? `${CDN}?try=${attempt}` : CDN);
  if (!globalThis.THREE) throw new Error('The three.js library loaded but did not start.');
  return globalThis.THREE;
}

PG.three = { load, loadScript };
})(globalThis.PG = globalThis.PG || {});
