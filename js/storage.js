// storage.js
// Keeps the current project in the visitor's own browser, so the bench comes back the way
// it was left. Nothing is sent anywhere by this code.
//
// Two places are used, because neither works everywhere:
//
//   cookie          Small: a browser keeps about 4 KB per cookie, and every cookie travels
//                   with each request to the server the page came from. The project is
//                   therefore compressed, split over a few cookies, and skipped when it is
//                   too big. Chrome, Edge and Safari keep no cookies at all for a page
//                   opened straight from a folder.
//   local storage   Roomy and never sent anywhere. Works for pages opened from a folder.
//
// Each save carries the time it was made. On loading, the newer of the two wins.
//
// The same compressed text makes a share link: the page's own address with the project
// after the '#'. A browser keeps that part to itself and sends it to no server, so the
// link is the whole project and nothing is uploaded.

(function (PG) {
'use strict';

const KEY = 'esp32-playground:v1';        // local storage: the project. The old name stays, so saved work is still found
const KEY_TIME = KEY + ':saved';          // local storage: when it was saved
const COOKIE = 'esp32pg';                 // cookies: esp32pg (how many pieces), esp32pg0, esp32pg1, …
const PIECE = 2400;                       // characters per cookie
const MAX_PIECES = 2;                     // keeps the Cookie header far below what servers accept
const YEAR = 365 * 24 * 3600;
const LINK = '#bench=';                   // a share link: page address + '#bench=' + packed project
const MAX_UNPACKED = 4e6;                 // bytes; no real project comes near, a link built to exhaust memory does

// What happened on the last save, for the Share dialog.
const state = { cookie: 'unknown', local: 'unknown', size: 0 };

/* ------------------------------------------------------------------ */
/* Text <-> compressed text                                           */
/* ------------------------------------------------------------------ */

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64(text) {
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes;
}

async function pipe(bytes, stream, limit = Infinity) {
  const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) { reader.cancel().catch(() => {}); throw new Error('too big'); }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

// 'z…' is deflate-compressed, 'p…' is plain; old browsers without CompressionStream write 'p'.
async function pack(text) {
  const bytes = new TextEncoder().encode(text);
  if (typeof CompressionStream === 'function') {
    try { return 'z' + toBase64(await pipe(bytes, new CompressionStream('deflate-raw'))); } catch (_) { /* fall through */ }
  }
  return 'p' + toBase64(bytes);
}

async function unpack(packed) {
  let bytes = fromBase64(packed.slice(1));
  if (packed[0] === 'z') bytes = await pipe(bytes, new DecompressionStream('deflate-raw'), MAX_UNPACKED);
  else if (packed[0] !== 'p') throw new Error('unknown format');
  return new TextDecoder().decode(bytes);
}

/* ------------------------------------------------------------------ */
/* Share links                                                        */
/* ------------------------------------------------------------------ */

// The address that opens this page with the given project on the bench.
async function link(project) {
  return location.href.split('#')[0] + LINK + await pack(JSON.stringify(project));
}

const hasLink = (text) => String(text).includes(LINK);

// The project in a share link, in the text of a project or in a saved file. Rejects when
// the text is neither, or is cut short. What comes out is not checked yet: it may be anything.
async function parse(text) {
  const s = String(text).trim();
  const at = s.indexOf(LINK);
  if (at < 0) return JSON.parse(s);
  return JSON.parse(await unpack(s.slice(at + LINK.length).split(/[^A-Za-z0-9_-]/)[0]));
}

/* ------------------------------------------------------------------ */
/* Cookies                                                            */
/* ------------------------------------------------------------------ */

// Reading or writing document.cookie throws in some embedded pages; that just means "no cookies".
function readCookies() {
  const all = {};
  let raw = '';
  try { raw = document.cookie || ''; } catch (_) { return null; }
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) all[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  }
  return all;
}

function writeCookie(name, value, age) {
  try {
    document.cookie = `${name}=${value}; max-age=${age}; SameSite=Lax`;
    return true;
  } catch (_) {
    return false;
  }
}

function clearCookies() {
  const all = readCookies();
  if (!all) return;
  for (const name of Object.keys(all)) {
    if (name === COOKIE || (name.startsWith(COOKIE) && /^\d+$/.test(name.slice(COOKIE.length)))) writeCookie(name, '', 0);
  }
}

async function loadCookie() {
  const all = readCookies();
  if (!all || !all[COOKIE]) return null;
  const count = Number(all[COOKIE]);
  if (!Number.isInteger(count) || count < 1 || count > 16) return null;
  let packed = '';
  for (let i = 0; i < count; i++) {
    if (typeof all[COOKIE + i] !== 'string') return null;       // a piece is missing: not usable
    packed += all[COOKIE + i];
  }
  try {
    const data = JSON.parse(await unpack(packed));
    return data && data.p ? { time: Number(data.t) || 0, project: data.p } : null;
  } catch (_) {
    return null;
  }
}

async function saveCookie(project, time) {
  if (!readCookies()) { state.cookie = 'blocked'; return; }
  let packed = await pack(JSON.stringify({ t: time, p: project }));
  // the files of an SD card are the first thing a cookie goes without
  if (packed.length > PIECE * MAX_PIECES && project.cards) packed = await pack(JSON.stringify({ t: time, p: { ...project, cards: undefined } }));
  state.size = packed.length;
  const count = Math.ceil(packed.length / PIECE);
  if (count > MAX_PIECES) {
    // too big for cookies: remove the old ones so an outdated bench cannot come back
    clearCookies();
    state.cookie = 'too-big';
    return;
  }
  for (let i = 0; i < count; i++) writeCookie(COOKIE + i, packed.slice(i * PIECE, (i + 1) * PIECE), YEAR);
  writeCookie(COOKIE, String(count), YEAR);
  for (let i = count; i < MAX_PIECES; i++) writeCookie(COOKIE + i, '', 0);
  // browsers that keep no cookies for this page accept the write and then show nothing
  const back = readCookies();
  state.cookie = back && back[COOKIE] === String(count) && back[COOKIE + '0'] ? 'ok' : 'blocked';
}

/* ------------------------------------------------------------------ */
/* Local storage                                                      */
/* ------------------------------------------------------------------ */

function loadLocal() {
  try {
    const project = JSON.parse(localStorage.getItem(KEY) || 'null');
    return project ? { time: Number(localStorage.getItem(KEY_TIME)) || 0, project } : null;
  } catch (_) {
    return null;
  }
}

function saveLocal(project, time) {
  try {
    localStorage.setItem(KEY, JSON.stringify(project));
    localStorage.setItem(KEY_TIME, String(time));
    state.local = 'ok';
  } catch (_) {
    state.local = 'blocked';
  }
}

/* ------------------------------------------------------------------ */
/* The two together                                                   */
/* ------------------------------------------------------------------ */

// The newest saved project, or null. Never throws.
async function load() {
  const local = loadLocal();
  let cookie = null;
  try { cookie = await loadCookie(); } catch (_) { /* no cookies */ }
  if (local && cookie) return cookie.time > local.time ? cookie.project : local.project;
  return (cookie || local || {}).project || null;
}

let queue = Promise.resolve();

// Local storage is written at once (it must also work while the page is closing); the
// cookie follows as soon as the project is compressed. Saves never overtake each other.
function save(project) {
  const time = Date.now();
  saveLocal(project, time);
  queue = queue.then(() => saveCookie(project, time)).catch(() => { state.cookie = 'blocked'; });
  return queue;
}

// One sentence for the Share dialog on where the bench is kept right now.
function describe() {
  const cookie = state.cookie === 'ok';
  const local = state.local === 'ok';
  if (cookie && local) return 'Saved in this browser, as a cookie and in its local storage.';
  if (cookie) return 'Saved in this browser as a cookie.';
  if (local && state.cookie === 'too-big') return 'Saved in this browser’s local storage. This project is too big for a cookie, which holds only about 4 KB.';
  if (local && state.cookie === 'blocked') return 'Saved in this browser’s local storage. The browser keeps no cookies for this page, which is usual for a page opened straight from a folder.';
  if (local) return 'Saved in this browser’s local storage.';
  if (state.local === 'blocked') return 'This browser does not let the page save anything. Save the bench as a file to keep your work.';
  return 'The bench is saved in this browser after every change.';
}

PG.storage = { load, save, describe, state, link, hasLink, parse };
})(globalThis.PG = globalThis.PG || {});
