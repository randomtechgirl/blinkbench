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
const KEY_NAMED = KEY + ':bench';         // local storage: the id of the saved bench that the project is, if it is one
const KEY_LIST = KEY + ':benches';        // local storage: the saved benches, [{ id, name, time }]
const KEY_BENCH = KEY + ':bench:';        // local storage: + id, one saved bench: a project like the one above
const MAX_NAME = 60;                      // characters in the name of a saved bench
const COOKIE = 'esp32pg';                 // cookies: esp32pg (how many pieces), esp32pg0, esp32pg1, …
const PIECE = 2400;                       // characters per cookie
const MAX_PIECES = 2;                     // keeps the Cookie header far below what servers accept
const YEAR = 365 * 24 * 3600;
const LINK = '#bench=';                   // a share link: page address + '#bench=' + packed project
const MAX_UNPACKED = 4e6;                 // bytes; no real project comes near, a link built to exhaust memory does

// What happened on the last save, for the Share dialog. bench: what became of the copy in
// the saved bench that the project is: ok, full (the browser took no more), gone (it was
// deleted meanwhile) or none (the project is no saved bench).
const state = { cookie: 'unknown', local: 'unknown', bench: 'none', size: 0 };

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
  // the files of an SD card are the first thing a cookie goes without, then what the boards keep in their flash
  if (packed.length > PIECE * MAX_PIECES && project.cards) packed = await pack(JSON.stringify({ t: time, p: { ...project, cards: undefined } }));
  if (packed.length > PIECE * MAX_PIECES && project.flash) packed = await pack(JSON.stringify({ t: time, p: { ...project, cards: undefined, flash: undefined } }));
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

// bench: the id of the saved bench that this project is, which gets the same text; or null
function saveLocal(project, time, bench) {
  const text = JSON.stringify(project);
  try {
    localStorage.setItem(KEY, text);
    localStorage.setItem(KEY_TIME, String(time));
    if (bench) localStorage.setItem(KEY_NAMED, bench); else localStorage.removeItem(KEY_NAMED);
    state.local = 'ok';
  } catch (_) {
    state.local = 'blocked';
  }
  state.bench = bench ? keepBench(bench, text, time) : 'none';
  // a saved bench that was deleted meanwhile is no longer what the project is
  if (state.bench === 'gone') { try { localStorage.removeItem(KEY_NAMED); } catch (_) { /* it stays until the next save */ } }
}

/* ------------------------------------------------------------------ */
/* Saved benches                                                      */
/* ------------------------------------------------------------------ */

// Besides the project that is on the bench, local storage holds the benches that were
// saved under a name: a list of them, and one entry for each with its project. A cookie
// is far too small for that, so a browser that keeps no local storage has no saved benches.

// The saved benches, newest first: [{ id, name, time }]. Never throws.
function benches() {
  let list = null;
  try { list = JSON.parse(localStorage.getItem(KEY_LIST) || '[]'); } catch (_) { list = null; }
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  return list
    .filter((b) => b && typeof b.id === 'string' && /^[a-z0-9]{1,24}$/.test(b.id) && typeof b.name === 'string' && !seen.has(b.id) && seen.add(b.id))
    .map((b) => ({ id: b.id, name: cleanName(b.name) || 'Bench', time: Number(b.time) || 0 }))
    .sort((a, b) => b.time - a.time);
}

const cleanName = (name) => String(name).replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);

// A name no other saved bench has: "Robot", then "Robot (2)", "Robot (3)" …
function freeName(name, list, but) {
  const taken = new Set(list.filter((b) => b.id !== but).map((b) => b.name.toLowerCase()));
  const base = cleanName(name) || 'Bench';
  let out = base;
  for (let n = 2; taken.has(out.toLowerCase()); n++) out = `${base.slice(0, MAX_NAME - 6)} (${n})`;
  return out;
}

// Writes the text of a project into a saved bench that exists. Returns ok, full or gone.
function keepBench(id, text, time) {
  const list = benches();
  const entry = list.find((b) => b.id === id);
  if (!entry) return 'gone';
  try {
    // its date is the date of its last change: saving the same again is none
    if (localStorage.getItem(KEY_BENCH + id) === text) return 'ok';
    localStorage.setItem(KEY_BENCH + id, text);
    entry.time = time;
    localStorage.setItem(KEY_LIST, JSON.stringify(list));
    return 'ok';
  } catch (_) {
    return 'full';
  }
}

// Saves a project as a new bench under a name. Returns its entry, or null when the
// browser took no more: nothing is left behind then.
function benchAdd(name, project) {
  const list = benches();
  const entry = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: freeName(name, list), time: Date.now() };
  try {
    localStorage.setItem(KEY_BENCH + entry.id, JSON.stringify(project));
    localStorage.setItem(KEY_LIST, JSON.stringify([entry, ...list]));
    return entry;
  } catch (_) {
    try { localStorage.removeItem(KEY_BENCH + entry.id); } catch (e) { /* nothing was written */ }
    return null;
  }
}

// The project of a saved bench, or null. What comes out is not checked yet.
function benchGet(id) {
  if (!benches().some((b) => b.id === id)) return null;
  try { return JSON.parse(localStorage.getItem(KEY_BENCH + id) || 'null'); } catch (_) { return null; }
}

// Returns the name the bench has now, or null when there is no such bench or the browser refused.
function benchRename(id, name) {
  const list = benches();
  const entry = list.find((b) => b.id === id);
  if (!entry) return null;
  entry.name = freeName(name, list, id);
  try { localStorage.setItem(KEY_LIST, JSON.stringify(list)); } catch (_) { return null; }
  return entry.name;
}

function benchRemove(id) {
  try {
    localStorage.setItem(KEY_LIST, JSON.stringify(benches().filter((b) => b.id !== id)));
    localStorage.removeItem(KEY_BENCH + id);
    return true;
  } catch (_) {
    return false;
  }
}

// The saved bench that the project found by load() is, or null.
function benchCurrent() {
  let id = null;
  try { id = localStorage.getItem(KEY_NAMED); } catch (_) { return null; }
  return id && benches().some((b) => b.id === id) ? id : null;
}

// The fingerprints of the firmware files that the saved benches name (see firmware.js: store).
function benchFirmware() {
  const out = new Set();
  for (const b of benches()) {
    const p = benchGet(b.id);
    const fw = p && p.firmware && typeof p.firmware === 'object' ? p.firmware : {};
    for (const f of Object.values(fw)) if (f && typeof f.hash === 'string') out.add(f.hash);
  }
  return out;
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
// bench: the id of the saved bench that this project is, or nothing. state.bench says
// how that went as soon as this returns.
function save(project, bench) {
  const time = Date.now();
  saveLocal(project, time, bench || null);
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

PG.storage = { load, save, describe, state, link, hasLink, parse, benches, benchAdd, benchGet, benchRename, benchRemove, benchCurrent, benchFirmware, MAX_NAME };
})(globalThis.PG = globalThis.PG || {});
