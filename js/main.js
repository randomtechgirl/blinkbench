// main.js
// Wires the pieces together: the simulator, the bench, the editor and the panels.

(function (PG) {
'use strict';

const { load: loadThree, loadScript } = PG.three;
const storage = PG.storage;
const { Simulator } = PG.sim;
const { Workbench, WIRE_COLORS } = PG.workbench;
const { Editor } = PG.editor;
const { DEFS, CATEGORIES, defaultProps, formatAmps, formatVolts, isBoardPart } = PG.parts;
const { thumbnail } = PG.art;
const { buildExample, exampleById } = PG.examples;
const { PART_DOCS } = PG.partdocs;
const BRD = PG.board;
const { BOARDS } = BRD;
const { BenchAudio } = PG.audio;
const { Scope, Plotter } = PG.scope;
const { NetPanel } = PG.net;
const { esc, renderExamples, renderExampleItems, renderCard, fileSize, renderReference, bindReference, pinoutTable, renderInspectEmpty, renderInspectPart, renderInspectLive, renderInspectPin, renderPinLive, renderInspectWire, renderWireLive, pinInfo } = PG.panels;

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const STORE_KEY = 'esp32-playground:v1';
const DEFAULT_EXAMPLE = 'led';
const SAFE_ID = /^[A-Za-z0-9_-]{1,40}$/;   // ids of parts and wires
const LONG_LINK = 6000;                    // characters; beyond this, chat and mail programs may cut a link
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

// A sketch is a list of files, [{ name, code }], with the sketch itself first. The other
// files are headers, .cpp and .c files and more .ino tabs, as in the Arduino IDE.
const MAIN_FILE = PG.compiler.MAIN_FILE;
const FILE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,39}\.(ino|h|hpp|cpp|c)$/;
const MAX_FILES = 24;
const oneFile = (code) => [{ name: MAIN_FILE, code }];
const copyFiles = (files) => files.map((f) => ({ name: f.name, code: f.code }));
const sameFiles = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((f, i) => f.name === b[i].name && f.code === b[i].code);
// The sketch stays in front; the rest is in the order of the alphabet, as the Arduino IDE shows its tabs.
// The small picture in front of a file's name: a chip for a part of the sketch, an H for a
// header, C++ and C for the files that are compiled on their own.
const FILE_ICONS = {
  ino: '<rect x="4.5" y="4.5" width="7" height="7" rx="1.2"/><path d="M6.5 2v2.5M9.5 2v2.5M6.5 11.5V14M9.5 11.5V14M2 6.5h2.5M2 9.5h2.5M11.5 6.5H14M11.5 9.5H14"/>',
  header: '<path d="M4.5 3v10M11.5 3v10M4.5 8h7"/>',
  cpp: '<path d="M9.6 5.2a4.6 4.6 0 1 0 0 5.6"/><path class="thin" d="M11 8h3.4M12.7 6.3v3.4M16 8h3.4M17.7 6.3v3.4"/>',
  c: '<path d="M11.6 5.2a4.6 4.6 0 1 0 0 5.6"/>',
};
function fileIcon(name) {
  const kind = PG.compiler.fileKind(name);
  const icon = kind === 'source' ? (/\.c$/.test(name) ? 'c' : 'cpp') : kind || 'ino';
  return `<span class="file-ico ${icon}"><svg viewBox="0 0 ${icon === 'cpp' ? 21 : 16} 16" aria-hidden="true">${FILE_ICONS[icon]}</svg></span>`;
}
const sortFiles = (files) => [files[0], ...files.slice(1).sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))];

// Clipboard access can be missing or refused inside an embedded page.
const copyText = (text) => (navigator.clipboard && navigator.clipboard.writeText
  ? navigator.clipboard.writeText(text)
  : Promise.reject(new Error('no clipboard')));

// `stored` is the project found in the browser's own storage (see storage.js), or null.
// `kept` holds the firmware files of that project that the browser still had: fingerprint -> image.
function start(hot, stored, kept) {
  /* ---------------------------------------------------------------- */
  /* State                                                            */
  /* ---------------------------------------------------------------- */

  const project = { parts: [], wires: [] };      // shared with the workbench
  let exampleId = DEFAULT_EXAMPLE;                // the example the bench was loaded from, or null
  let sideTab = 'code';
  let consoleTab = 'serial';
  let compileErrors = new Map();                 // board id -> { message, line } from the last Compile
  let liveCheck = null;
  let history = [];
  let hIndex = -1;
  let saveTimer = 0;

  // Every board has a sketch of its own, made of one file or several. One file of the
  // current board is in the editor; `sketches` holds all the others, and that one too
  // after flush().
  const sketches = new Map();                    // board id -> the files of its sketch, [{ name, code }]
  const shownFile = new Map();                   // board id -> the name of its file that the editor shows
  const breakSets = new Map();                   // board id -> Map(file name -> Set of lines with a breakpoint)
  const fileScroll = new Map();                  // board id + '/' + file name -> how far the editor was scrolled
  let curId = 'esp';                             // the board whose sketch is in the editor

  // A board runs its sketch, or a firmware file in place of it (firmware.js).
  const fwInfo = new Map();                      // board id -> { on, name, size, hash }: its file, and whether it runs in place of the sketch
  const fwImages = kept || new Map();            // fingerprint -> the loaded file
  const fwErrors = new Map();                    // board id -> why the file that was chosen last could not be used

  /* ---------------------------------------------------------------- */
  /* Simulator, bench, editor                                         */
  /* ---------------------------------------------------------------- */

  const serialOut = $('#serial-out');
  let serialPending = [];
  let serialChars = 0;
  const serialLogs = new Map();                  // board id -> { chunks: [[text, kind]], chars }
  let monitorBaud = 115200;                      // the speed the serial monitor listens at
  const rubbish = new Map();                     // board id, or board id + '/in' -> where in the rubbish that line is: { acc, h }

  const sim = new Simulator({
    serial(text, kind, chip) {
      text = heard(text, kind, chip);
      if (text) serialPending.push([text, kind, chip ? chip.id : curId]);
    },
    state() { stateChanged = true; },
  });
  let stateChanged = true;

  const audio = new BenchAudio();

  // The editor follows the bench: selecting one board shows its sketch, and with it the
  // serial output and the pins of that board.
  let followLater = false;                       // the selected board is too new for the simulator to know it
  function followSelection() {
    const sel = wb.selection();
    const part = sel.parts.length === 1 && isBoardPart(sel.parts[0]) ? sel.parts[0] : null;
    followLater = !!part && !sim.chip(part.id);
    if (part) setCurrent(part.id);
  }

  const wb = new Workbench($('#bench'), {
    sim,
    onCommit: () => commit(),
    onSelect: () => { if (!wb.selParts.size) wb.turnMode = false; followSelection(); renderCtxBar(); renderInspect(); updateHint(); if (wb.selParts.size || wb.selWire) hideTip(); },
    onHover: (info, e) => showTip(info, e),
    onProps: (part) => syncCtxValues(part),
    onWiring: () => updateHint(),
    // a new board starts with a sketch of its own; a copy of a board takes the sketch along
    onAdd: (part, from) => {
      if (!isBoardPart(part)) return;
      sketches.set(part.id, from && isBoardPart(from) ? copyFiles(filesOf(from.id)) : oneFile(freshSketch('ESP' + boards().length)));
      shownFile.delete(part.id);
      fwErrors.delete(part.id);
      if (from && fwInfo.has(from.id)) fwInfo.set(part.id, { ...fwInfo.get(from.id) }); else fwInfo.delete(part.id);
      breakSets.delete(part.id);
      serialLogs.delete(part.id);
    },
    onNote: (text) => toast(text),
    on3DError: (err) => fail3D('error', err),
    on3DLost: () => fail3D('lost'),
    on3DRestored: () => { if (view3dFault && view3dFault.reason === 'lost') clear3DFault(); },
  });

  /* ---------------------------------------------------------------- */
  /* 3D bench                                                         */
  /* ---------------------------------------------------------------- */

  // The 3D view needs WebGL. Until it has started, or if it cannot start at all, the flat
  // drawing does the whole job, and the 3D button says why.
  const benchWrap = $('#bench-wrap');
  const viewBtn = $('#view-mode'), viewReset = $('#view-reset'), viewNote = $('#view-note');
  let viewMode = '3d';
  try { const v = localStorage.getItem(STORE_KEY + ':view'); if (v === '2d' || v === '3d') viewMode = v; } catch (_) { /* optional */ }

  // Why there is no 3D view right now: null while it works, otherwise { reason, detail }.
  let view3dFault = null;
  let view3dLoading = false;
  let view3dAttempt = 0;

  const VIEW_FAULTS = {
    webgl: 'This browser is not offering WebGL 2, which the 3D view draws with. Most often graphics acceleration is switched off. In Chrome or Edge: Settings, then System, then “Use graphics acceleration when available”. In Firefox: check that webgl.disabled is false on the about:config page. Reload the page afterwards. Everything works in the flat view in the meantime.',
    load: 'The code for the 3D view did not arrive. The drawing library is looked for next to the page (js/vendor/three.min.js) and then on the cdnjs CDN, and neither answered. If you copied the playground, make sure the whole js folder came along; otherwise check the connection and try again. Everything works in the flat view in the meantime.',
    error: 'The 3D view ran into an error and was switched off. The flat view is not affected. The message below says what went wrong.',
    lost: 'The graphics driver took the 3D drawing surface away. That happens after the computer slept or when the graphics card is very busy. It usually comes back by itself; the flat view works in the meantime.',
  };

  function renderViewState() {
    const state = view3dLoading ? 'loading' : view3dFault ? 'unavailable' : wb.is3d ? 'on' : 'off';
    viewBtn.dataset.state = state;
    viewBtn.setAttribute('aria-pressed', String(wb.is3d));
    viewBtn.title = state === 'loading' ? 'The 3D view is loading'
      : state === 'unavailable' ? 'The 3D view could not start. Click to see why.'
        : 'Switch between the 3D bench and the flat drawing (V)';
    viewReset.hidden = !wb.is3d;
  }

  function applyViewMode() {
    wb.setMode(view3dFault ? '2d' : viewMode);
    renderViewState();
    updateHint();
  }

  function showViewNote(show) {
    if (show && view3dFault) {
      $('#view-note-text').textContent = VIEW_FAULTS[view3dFault.reason];
      const detail = $('#view-note-detail');
      detail.textContent = view3dFault.detail || '';
      detail.hidden = !view3dFault.detail;
    }
    viewNote.hidden = !(show && view3dFault);
    if (!viewNote.hidden) hideToast();
  }

  function fail3D(reason, err, quiet) {
    console.warn('The 3D bench is not available (' + reason + '), staying with the flat view.', err || '');
    view3dFault = { reason, detail: err ? String(err.message || err) : '' };
    applyViewMode();
    if (!viewNote.hidden) showViewNote(true);
    else if (reason === 'lost') toast('The graphics driver dropped the 3D view. Showing the flat drawing until it comes back.');
    else if (!quiet) toast(`The 3D view ${reason === 'error' && wb.v3 ? 'was switched off' : 'could not start'}. Click the 3D button at the bottom right to see why.`);
  }

  function clear3DFault() {
    if (view3dFault) hideToast();
    view3dFault = null;
    showViewNote(false);
    applyViewMode();
  }

  async function load3D() {
    if (view3dLoading) return;
    const attempt = view3dAttempt++;
    view3dLoading = true;
    view3dFault = null;
    renderViewState();
    if (viewMode === '3d') benchWrap.classList.add('loading3d');
    // never leave the bench blank for long: after a while show the flat drawing while waiting
    const giveUp = setTimeout(() => benchWrap.classList.remove('loading3d'), 9000);
    let fault = null;
    try {
      try {
        // the library first, then the two files that build on it
        await loadThree();
        const again = attempt ? '?try=' + attempt : '';
        if (!PG.models3d) await loadScript('js/models3d.js' + again);
        if (!PG.bench3d) await loadScript('js/bench3d.js' + again);
        if (!PG.bench3d) throw new Error('The 3D code loaded but did not start.');
      } catch (err) {
        // a file that did not arrive is reported as a TypeError; anything else is a fault in the code
        fault = [err instanceof TypeError ? 'load' : 'error', err];
      }
      if (!fault) {
        try {
          wb.attach3D(new PG.bench3d.Bench3D($('#bench3d'), $('#bench-labels'), wb));
        } catch (err) {
          fault = [/webgl/i.test(String(err && err.message)) ? 'webgl' : 'error', err];
        }
      }
    } finally {
      clearTimeout(giveUp);
      benchWrap.classList.remove('loading3d');
      view3dLoading = false;
    }
    if (fault) fail3D(fault[0], fault[1], viewMode !== '3d');
    else clear3DFault();
  }

  function retry3D() {
    if (!wb.v3) { load3D(); return; }
    // the view exists and was switched off after a fault: look whether it can draw again
    if (wb.v3.contextLost()) { toast('The graphics driver has not given the 3D surface back yet.'); return; }
    viewMode = '3d';
    clear3DFault();
  }

  function toggleViewMode() {
    if (view3dLoading) return;
    if (view3dFault) { showViewNote(viewNote.hidden); return; }
    if (!wb.v3) return;
    viewMode = wb.is3d ? '2d' : '3d';
    try { localStorage.setItem(STORE_KEY + ':view', viewMode); } catch (_) { /* optional */ }
    applyViewMode();
  }

  viewBtn.addEventListener('click', toggleViewMode);
  viewReset.addEventListener('click', () => { if (wb.is3d) wb.v3.fit(true); });
  $('#view-note-retry').addEventListener('click', retry3D);
  $('#view-note-close').addEventListener('click', () => showViewNote(false));
  load3D();

  const editor = new Editor($('#editor'), {
    onChange: () => {
      clearTimeout(liveCheck);
      liveCheck = setTimeout(checkCode, 350);
      updateCodeStatus();
      scheduleSave();
    },
    onGutter: (line) => toggleBreak(line),
    getBoard: () => { const chip = cur(); return chip ? chip.board : undefined; },
    // the other files of the sketch: their names are offered too, and the headers after #include "
    getFiles: () => (sketches.get(curId) || []).filter((f) => f.name !== shownFile.get(curId)),
  });

  /* ---------------------------------------------------------------- */
  /* Persistence and history                                          */
  /* ---------------------------------------------------------------- */

  const snapshot = () => JSON.stringify({ parts: project.parts, wires: project.wires });

  const freshSketch = (name) => `// A fresh sketch.\n\nvoid setup() {\n  Serial.begin(115200);\n  Serial.println("Hello from ${name}");\n}\n\nvoid loop() {\n\n}\n`;

  const boards = () => project.parts.filter(isBoardPart);
  // The board whose sketch, serial output and pins the page shows.
  const cur = () => sim.chip(curId) || sim.chipList[0] || null;
  const curState = () => { const c = cur(); return c ? c.state : 'stopped'; };
  // The file of the current board that is in the editor.
  const curFile = () => { const files = sketches.get(curId); return files.find((f) => f.name === shownFile.get(curId)) || files[0]; };
  const flush = () => { if (sketches.has(curId)) curFile().code = editor.value; };
  // The files of a board's sketch, with what is being typed.
  const filesOf = (id) => { if (id === curId) flush(); return sketches.get(id) || oneFile(''); };
  // The breakpoints of one file of a board: a Set of lines.
  function breaksOf(id, name) {
    if (!breakSets.has(id)) breakSets.set(id, new Map());
    const byFile = breakSets.get(id);
    if (!byFile.has(name)) byFile.set(name, new Set());
    return byFile.get(name);
  }
  // All breakpoints of a board, the way the simulator takes them: [[file name, line]]
  const breakList = (id) => [...(breakSets.get(id) || [])].flatMap(([name, lines]) => [...lines].map((line) => [name, line]));
  // The sketches of the boards on the bench: { board id: files }, as a copy
  function allCodes() {
    flush();
    const out = {};
    for (const b of boards()) out[b.id] = copyFiles(sketches.get(b.id) || oneFile(''));
    return out;
  }

  // The sketches of a project that was saved or pasted: the first board's is `code`, the
  // others are in `sketches`, and what a sketch has besides its .ino file is in `files`.
  function codesOf(data) {
    const out = {};
    data.parts.filter(isBoardPart).forEach((b, i) => {
      const own = data.sketches && typeof data.sketches[b.id] === 'string' ? data.sketches[b.id] : null;
      const more = data.files && Array.isArray(data.files[b.id]) ? data.files[b.id] : [];
      out[b.id] = sortFiles([...oneFile(own !== null ? own : i === 0 ? data.code : freshSketch('ESP' + (i + 1))), ...copyFiles(more)]);
    });
    return out;
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => storage.save(exportProject()), 500);
  }

  function exportProject() {
    const codes = allCodes();
    const [first, ...rest] = boards().map((b) => b.id);
    const sketch = (id) => (codes[id] ? codes[id][0].code : '');
    const out = { v: 1, example: exampleId, parts: project.parts, wires: project.wires, code: sketch(first) };
    if (rest.length) out.sketches = Object.fromEntries(rest.map((id) => [id, sketch(id)]));
    // headers, .cpp files and further tabs, for the boards whose sketch has any
    const more = Object.entries(codes).filter(([, files]) => files.length > 1).map(([id, files]) => [id, files.slice(1)]);
    if (more.length) out.files = Object.fromEntries(more);
    // the firmware files themselves are kept apart (firmware.js: store); the bench names them
    const fw = boards().filter((b) => fwInfo.has(b.id)).map((b) => [b.id, fwInfo.get(b.id)]);
    if (fw.length) out.firmware = Object.fromEntries(fw);
    if (sim.radioScale !== 100) out.scale = sim.radioScale;      // what a centimetre of the bench is for the radios
    const cards = cardsOut();
    if (cards) out.cards = cards;
    const tags = tagsOut();
    if (tags) out.tags = tags;
    return out;
  }

  /* ---- what is on the SD cards ---- */

  const CARD_KEEP = 256 * 1024;         // bytes of files, all cards together, that are saved with the bench
  const toB64 = (bytes) => {
    let t = '';
    for (let i = 0; i < bytes.length; i += 0x8000) t += String.fromCharCode.apply(null, bytes.slice(i, i + 0x8000));
    return btoa(t);
  };
  const fromB64 = (text) => Array.from(atob(text), (c) => c.charCodeAt(0));
  const cardParts = () => project.parts.filter((p) => p.type === 'sdcard');
  const cardFs = (part, make) => {
    const st = sim.simOf(part);
    if (!st.fs && make) st.fs = new PG.runtime.CardFs();
    return st.fs || null;
  };
  // whether the cards are small enough to be saved with the bench
  const cardsKept = () => cardParts().reduce((n, p) => n + (cardFs(p) ? cardFs(p).bytes : 0), 0) <= CARD_KEEP;
  // { part id: [[path, base64 or null for a folder], ...] } or null. A card is packed again only after it changed.
  const cardCache = new Map();
  function cardsOut() {
    if (!cardsKept()) return null;
    const out = {};
    for (const part of cardParts()) {
      const fs = cardFs(part);
      if (!fs || fs.files.size < 2) continue;
      let c = cardCache.get(part.id);
      if (!c || c.fs !== fs || c.seq !== fs.seq) {
        c = { fs, seq: fs.seq, list: fs.entries().map(([path, bytes]) => [path, bytes === null ? null : toB64(bytes)]) };
        cardCache.set(part.id, c);
      }
      out[part.id] = c.list;
    }
    return Object.keys(out).length ? out : null;
  }
  // Puts the cards of a project into the modules on the bench; a module without one gets an empty card.
  function setCards(cards) {
    cardCache.clear();
    for (const part of cardParts()) {
      const list = cards && cards[part.id];
      let fs = null;
      try { if (list) fs = PG.runtime.CardFs.from(list.map(([path, data]) => [path, data === null ? null : fromB64(data)])); } catch (_) { fs = null; }
      sim.simOf(part).fs = fs;
    }
    cardStamp = cardStampNow();
  }
  /* ---- what is on the RFID tags ---- */

  const TAG_KINDS = ['card', 'fob'];
  const TAG_B64 = 1368;                 // the 1024 bytes of a tag as base64
  const tagParts = () => project.parts.filter((p) => p.type === 'rc522');
  // { part id: { card: base64, fob: base64 } } or null: the tags a sketch has written to.
  // A tag nobody wrote to is made anew from the id of its reader.
  function tagsOut() {
    const out = {};
    for (const part of tagParts()) {
      const tags = sim.simOf(part).tags || {};
      for (const kind of TAG_KINDS) if (tags[kind] && tags[kind].writes) (out[part.id] = out[part.id] || {})[kind] = toB64(tags[kind].mem);
    }
    return Object.keys(out).length ? out : null;
  }
  function setTags(tags) {
    for (const part of tagParts()) {
      const st = sim.simOf(part);
      st.tags = {};
      for (const kind of TAG_KINDS) {
        const data = tags && tags[part.id] && tags[part.id][kind];
        try { if (data) st.tags[kind] = PG.sensors.MifareTag.from(part.id, kind, Uint8Array.from(fromB64(data))); } catch (_) { /* a blank tag then */ }
      }
    }
    cardStamp = cardStampNow();
  }
  // Back to a blank tag with the same number.
  function tagReset() {
    const part = wb.selection().parts.length === 1 ? wb.selection().parts[0] : null;
    if (!part || part.type !== 'rc522') return;
    if (!window.confirm('Put a blank tag in its place? Everything a sketch has written to this one is gone then.')) return;
    const st = sim.simOf(part);
    delete st.tags[part.props.tag === 'fob' ? 'fob' : 'card'];
    st.stamp = (st.stamp || 0) + 1;
    sim.touch();
    renderInspectLiveNow();
    scheduleSave();
  }

  // A sketch that writes to a card or a tag changes the bench without anyone touching it: save now and then.
  const cardStampNow = () => cardParts().map((p) => `${p.id}:${cardFs(p) ? cardFs(p).seq : '-'}`).join(' ')
    + '|' + tagParts().map((p) => TAG_KINDS.map((k) => { const t = (sim.simOf(p).tags || {})[k]; return t ? t.writes : '-'; }).join('/')).join(' ');
  let cardStamp = '';
  let cardTimer = null;
  function watchCards() {
    const stamp = cardStampNow();
    if (stamp === cardStamp) return;
    cardStamp = stamp;
    if (!cardTimer) cardTimer = setTimeout(() => { cardTimer = null; scheduleSave(); }, 3000);
  }

  // The settings of a part, as its definition allows them: anything else becomes the default.
  function cleanProps(type, given) {
    const out = defaultProps(type);
    if (!given || typeof given !== 'object') return out;
    for (const [k, spec] of Object.entries(DEFS[type].props)) {
      const v = given[k];
      if (spec.kind === 'select') { if (has(spec.options, String(v))) out[k] = spec.number ? Number(v) : String(v); }
      else if (spec.kind === 'range') { if (Number.isFinite(v)) out[k] = Math.min(spec.max, Math.max(spec.min, v)); }
      else if (spec.kind === 'toggle') { if (typeof v === 'boolean') out[k] = v; }
      else if (spec.kind === 'text') { if (typeof v === 'string') out[k] = v.replace(/[^\x20-\x7e]/g, '').slice(0, spec.max); }
    }
    return out;
  }

  // Checks project data that came from storage, from pasted text, from a file or from a
  // share link, which anybody can have written. Returns what is wrong with it, or null.
  // Parts and wires are rebuilt from the fields this playground knows; ids and settings end
  // up in the page's markup, so nothing else gets through.
  function validProject(p) {
    if (!p || !Array.isArray(p.parts) || !Array.isArray(p.wires) || typeof p.code !== 'string') return 'This is not a bench from this playground.';
    if (p.parts.length > 400 || p.wires.length > 2000) return 'This bench is too big.';
    if (!PG.sim.SCALES.includes(p.scale)) delete p.scale;
    const types = new Map();
    for (let i = 0; i < p.parts.length; i++) {
      const part = p.parts[i];
      if (!part || typeof part.type !== 'string' || !has(DEFS, part.type) || typeof part.id !== 'string' || !SAFE_ID.test(part.id) || types.has(part.id)) return 'The bench contains a part this playground does not know.';
      if (!Number.isFinite(part.x) || !Number.isFinite(part.y)) return 'A part on the bench has no valid position.';
      types.set(part.id, part.type);
      p.parts[i] = { id: part.id, type: part.type, x: part.x, y: part.y, rot: [0, 90, 180, 270].includes(part.rot) ? part.rot : 0, props: cleanProps(part.type, part.props) };
    }
    if (!p.parts.some((x) => BOARDS[x.type])) return 'The bench has no ESP32 board.';
    if (p.sketches !== undefined && (!p.sketches || typeof p.sketches !== 'object' || Array.isArray(p.sketches))) return 'The sketches of this bench cannot be read.';
    // the other files of the sketches: only for boards, only names this page gives a file, only text
    const files = {};
    if (p.files && typeof p.files === 'object' && !Array.isArray(p.files)) {
      for (const [id, list] of Object.entries(p.files)) {
        if (!BOARDS[types.get(id)] || !Array.isArray(list)) continue;
        const taken = new Set([MAIN_FILE.toLowerCase()]);
        const keep = [];
        for (const f of list) {
          if (keep.length >= MAX_FILES - 1 || !f || typeof f.name !== 'string' || typeof f.code !== 'string' || !FILE_NAME.test(f.name) || taken.has(f.name.toLowerCase())) continue;
          taken.add(f.name.toLowerCase());
          keep.push({ name: f.name, code: f.code });
        }
        if (keep.length) files[id] = keep;
      }
    }
    if (Object.keys(files).length) p.files = files; else delete p.files;
    // which board runs a firmware file: only the fields this page writes, and only for boards
    const fw = {};
    if (p.firmware && typeof p.firmware === 'object' && !Array.isArray(p.firmware)) {
      for (const [id, f] of Object.entries(p.firmware)) {
        if (!f || typeof f !== 'object' || !BOARDS[types.get(id)]) continue;
        const file = typeof f.hash === 'string' && /^[0-9a-f]{1,8}-[0-9a-f]{32}$/.test(f.hash) && typeof f.name === 'string';
        fw[id] = file ? { on: f.on === true, name: f.name.replace(/[^\x20-\x7e]/g, '?').slice(0, 120), size: Number.isFinite(f.size) ? Math.max(0, Math.trunc(f.size)) : 0, hash: f.hash } : { on: f.on === true };
      }
    }
    if (Object.keys(fw).length) p.firmware = fw; else delete p.firmware;
    // the files of the SD cards: [path, base64 or null for a folder], for card modules only
    const cards = {};
    if (p.cards && typeof p.cards === 'object' && !Array.isArray(p.cards)) {
      let size = 0;
      const entry = (e) => Array.isArray(e) && e.length === 2 && typeof e[0] === 'string' && /^\/[\x20-\x7e]{1,200}$/.test(e[0]) && !e[0].includes('//')
        && (e[1] === null || (typeof e[1] === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(e[1]) && e[1].length % 4 === 0));
      for (const [id, list] of Object.entries(p.cards)) {
        if (types.get(id) !== 'sdcard' || !Array.isArray(list) || list.length > 2000 || !list.every(entry)) continue;
        size += list.reduce((n, e) => n + (e[1] ? e[1].length : 0), 0);
        cards[id] = list.map(([path, data]) => [path, data]);
      }
      if (size > CARD_KEEP * 1.4) for (const id of Object.keys(cards)) delete cards[id];
    }
    if (Object.keys(cards).length) p.cards = cards; else delete p.cards;
    // the RFID tags that were written to: 1024 bytes each as base64, for readers only
    const tags = {};
    if (p.tags && typeof p.tags === 'object' && !Array.isArray(p.tags)) {
      for (const [id, set] of Object.entries(p.tags)) {
        if (types.get(id) !== 'rc522' || !set || typeof set !== 'object') continue;
        const keep = {};
        for (const kind of TAG_KINDS) if (typeof set[kind] === 'string' && set[kind].length === TAG_B64 && /^[A-Za-z0-9+/]*={0,2}$/.test(set[kind])) keep[kind] = set[kind];
        if (Object.keys(keep).length) tags[id] = keep;
      }
    }
    if (Object.keys(tags).length) p.tags = tags; else delete p.tags;
    const wireIds = new Set();
    for (let i = 0; i < p.wires.length; i++) {
      const w = p.wires[i];
      const end = (e) => e && typeof e.part === 'string' && types.has(e.part) && typeof e.pin === 'string' && has(DEFS[types.get(e.part)].pinMap, e.pin);
      if (!w || typeof w.id !== 'string' || !SAFE_ID.test(w.id) || wireIds.has(w.id) || !end(w.from) || !end(w.to)) return 'A wire on the bench points at a pin that does not exist.';
      wireIds.add(w.id);
      p.wires[i] = {
        id: w.id,
        from: { part: w.from.part, pin: w.from.pin },
        to: { part: w.to.part, pin: w.to.pin },
        color: WIRE_COLORS.some((c) => c.id === w.color) ? w.color : 'green',
        points: Array.isArray(w.points) ? w.points.slice(0, 200).filter((pt) => pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)).map((pt) => ({ x: pt.x, y: pt.y })) : [],
      };
    }
    return null;
  }

  function applyBench(json) {
    const data = JSON.parse(json);
    const wasRunning = sim.state !== 'stopped';
    project.parts = data.parts;
    project.wires = data.wires;
    wb.setModel(project);
    sim.setModel(project.parts, project.wires);
    syncBoards();
    wb.select({});
    // undo or redo across a change of board cut the power: the caller starts the sketches again
    return wasRunning && sim.state === 'stopped';
  }

  // What the boards run belongs to a step of the history as much as the bench does: the
  // sketches, and which board runs a firmware file in place of its sketch.
  const fwSnapshot = () => [...fwInfo].map(([id, f]) => [id, { ...f }]);
  function setFw(list) {
    fwInfo.clear();
    fwErrors.clear();
    for (const [id, f] of list || []) fwInfo.set(id, { ...f });
    renderMode();
  }
  function keepCodes() {
    history[hIndex].codes = allCodes();
    history[hIndex].fw = fwSnapshot();
  }

  // Records the bench after a change so it can be undone.
  function commit({ load = false } = {}) {
    sim.setModel(project.parts, project.wires);
    syncBoards();
    if (followLater) followSelection();          // a board that has just been added
    const json = snapshot();
    if (!load && hIndex >= 0 && history[hIndex].json === json) return;
    history = history.slice(0, hIndex + 1);
    history.push({ json, codes: allCodes(), fw: fwSnapshot(), load });
    if (history.length > 120) history.shift();
    hIndex = history.length - 1;
    updateUndoButtons();
    renderCtxBar();
    refreshProblems(true);
    scheduleSave();
  }

  function undo() {
    if (hIndex <= 0) return;
    const leaving = history[hIndex];
    hIndex--;
    const again = applyBench(history[hIndex].json);
    if (leaving.load) { setCodes(history[hIndex].codes); setFw(history[hIndex].fw); }
    afterHistoryMove();
    if (again) { wb.fit(); run(); }
  }

  function redo() {
    if (hIndex >= history.length - 1) return;
    hIndex++;
    const again = applyBench(history[hIndex].json);
    if (history[hIndex].load) { setCodes(history[hIndex].codes); setFw(history[hIndex].fw); }
    afterHistoryMove();
    if (again) { wb.fit(); run(); }
  }

  function afterHistoryMove() {
    updateUndoButtons();
    renderCtxBar();
    renderInspect();
    refreshProblems(true);
    scheduleSave();
  }

  function updateUndoButtons() {
    $('#btn-undo').disabled = hIndex <= 0;
    $('#btn-redo').disabled = hIndex >= history.length - 1;
  }

  // Replaces the sketch of the current board, all its files, by the files given.
  function setCode(files) {
    breakSets.delete(curId);
    sketches.set(curId, copyFiles(files));
    shownFile.delete(curId);
    showSketch();
  }

  // Replaces the sketches of all boards: { board id: files }
  function setCodes(codes) {
    for (const [id, files] of Object.entries(codes)) { sketches.set(id, copyFiles(files)); breakSets.delete(id); }
    if (!sketches.has(curId) || !sim.chip(curId)) curId = (sim.chipList[0] || { id: curId }).id;
    showSketch();
    for (const chip of sim.chipList) sim.setBreakpoints(chip, breakList(chip.id));
  }

  /* ---------------------------------------------------------------- */
  /* The boards and their sketches                                    */
  /* ---------------------------------------------------------------- */

  const boardPick = $('#board-select'), consolePick = $('#console-board');

  // What the two lists offer: every board on the bench, by the name it carries there.
  function renderBoardPick() {
    const list = boards();
    const key = curId + '|' + list.map((b) => b.id + ':' + b.type + ':' + (wb.labels[b.id] || '')).join(',');
    if (key === boardPick._key) return;
    boardPick._key = key;
    const options = (long) => list.map((b) => `<option value="${esc(b.id)}"${b.id === curId ? ' selected' : ''}>${esc(wb.labels[b.id] || 'ESP')}${long ? ' · ' + esc(BOARDS[b.type].name) : ''}</option>`).join('');
    boardPick.innerHTML = options(true);
    consolePick.innerHTML = options(false);
    consolePick.parentElement.hidden = list.length < 2;
  }

  // Makes another board the one the editor, the serial monitor and the pin views show.
  function setCurrent(id) {
    if (id === curId || !sim.chip(id)) return;
    leaveFile();
    curId = id;
    showSketch();
  }

  /* ---------------------------------------------------------------- */
  /* The files of a sketch                                            */
  /* ---------------------------------------------------------------- */

  const fileTabs = $('#file-tabs');
  let fileEdit = null;                           // the name being typed: { rename: the file's old name, or null for a new file }

  // What is in the editor goes back into its file, and the place it was scrolled to is kept.
  function leaveFile() {
    flush();
    if (sketches.has(curId)) fileScroll.set(curId + '/' + shownFile.get(curId), editor.scrollTop);
  }

  // The row of file names above the editor. The file with the compile error is marked.
  function renderFiles() {
    const files = sketches.get(curId) || [];
    const shown = shownFile.get(curId);
    const bad = !codeCheck.ok ? codeCheck.error.file : null;
    const warned = new Set(codeCheck.ok ? codeCheck.warnings.map((w) => w.file) : []);
    const field = (value) => `<input class="file-name" type="text" value="${esc(value)}" spellcheck="false" autocomplete="off" maxlength="44" placeholder="name.h" aria-label="${fileEdit.rename ? 'New name of the file' : 'Name of the new file'}" title="A header (.h), a source file (.cpp or .c) or one more tab of the sketch (.ino)">`;
    let html = '';
    for (const f of files) {
      if (fileEdit && fileEdit.rename === f.name) { html += field(f.name); continue; }
      const on = f.name === shown;
      const main = f === files[0];
      const mark = f.name === bad ? ' err' : warned.has(f.name) ? ' warn' : '';
      const what = main ? 'The sketch itself' : PG.compiler.fileKind(f.name) === 'header' ? 'A header: it is compiled wherever a file includes it' : PG.compiler.fileKind(f.name) === 'ino' ? 'One more part of the sketch: all .ino files are joined into one' : 'A source file: it is compiled on its own';
      html += `<span class="file-tab${mark}${on ? ' on' : ''}"><button role="tab" aria-selected="${on}" data-file="${esc(f.name)}" title="${what}${f.name === bad ? '. The compile error is in this file' : ''}${on && !main ? '. Double-click to rename it' : ''}">${fileIcon(f.name)}${esc(f.name)}</button>${on && !main
        ? `<button class="file-x" data-remove="${esc(f.name)}" title="Remove ${esc(f.name)} from the sketch" aria-label="Remove ${esc(f.name)}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 4.5 7 7m0-7-7 7"/></svg></button>` : ''}</span>`;
    }
    if (fileEdit && !fileEdit.rename) html += field('');
    html += `<button class="file-add" id="file-add" title="Add a file to this sketch: a header (.h), a source file (.cpp) or one more tab (.ino)" aria-label="Add a file to this sketch"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9"/></svg></button>`;
    if (fileTabs._html === html) return;
    fileTabs._html = html;
    fileTabs.innerHTML = html;
    const input = $('.file-name', fileTabs);
    if (input) {
      input.focus();
      const dot = input.value.lastIndexOf('.');
      input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
    } else {
      const tab = $('.file-tab.on', fileTabs);
      if (tab && tab.scrollIntoView) tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  // Shows another file of the current board's sketch. Returns false when it has no such file.
  function showFile(name) {
    const files = sketches.get(curId) || [];
    if (!files.some((f) => f.name === name)) return false;
    if (name === shownFile.get(curId)) return true;
    leaveFile();
    shownFile.set(curId, name);
    editor.value = curFile().code;
    editor.scrollTop = fileScroll.get(curId + '/' + name) || 0;
    editor.setBreaks(breaksOf(curId, name));
    editor.setStopLine(null);
    editor.setExecLine(null);
    markCheck();
    return true;
  }

  // Opens a file of the current board at a line: where an error, a warning or a problem is.
  function jumpTo(file, line) {
    if (file && !showFile(file)) return;
    editor.goToLine(line);
  }

  // What is wrong with a name for a file, or null. `old` is the file that is being renamed.
  function fileNameProblem(name, old) {
    const files = sketches.get(curId) || [];
    if (!name) return 'A file needs a name, for example motor.h or motor.cpp.';
    if (!/\.(ino|h|hpp|cpp|c)$/i.test(name)) return `A sketch holds .ino, .h, .hpp, .cpp and .c files, so "${name}" needs one of those endings.`;
    if (!FILE_NAME.test(name)) return 'A file name is made of letters, digits, "_" and "-", is at most 40 characters long, and ends in .ino, .h, .hpp, .cpp or .c in small letters.';
    if (files.some((f) => f.name !== old && f.name.toLowerCase() === name.toLowerCase())) return `This sketch already has a file called ${files.find((f) => f.name.toLowerCase() === name.toLowerCase()).name}.`;
    if (PG.compiler.isLibraryHeader(name)) return `${name} is the name of a built-in library. Give your own file another name.`;
    if (!old && files.length >= MAX_FILES) return `A sketch can have up to ${MAX_FILES} files here.`;
    return null;
  }

  // What a new file starts with: the line that keeps a header from being read twice, and
  // the include that a .cpp file needs and an .ino file gets by itself.
  function fileStart(name, files) {
    const kind = PG.compiler.fileKind(name);
    if (kind === 'header') return '#pragma once\n\n';
    if (kind !== 'source') return '';
    const stem = name.replace(/\.\w+$/, '');
    const own = files.find((f) => PG.compiler.fileKind(f.name) === 'header' && f.name.replace(/\.\w+$/, '') === stem);
    return (/\.c$/.test(name) ? '' : '#include <Arduino.h>\n') + (own ? `#include "${own.name}"\n` : '') + '\n';
  }

  // Takes the name that was typed for a new file or for a file that is being renamed.
  function commitFileName(typed) {
    const edit = fileEdit;
    if (!edit) return;
    let name = typed.trim();
    // as in the Arduino IDE, a name without an ending is one more tab of the sketch
    if (name && !name.includes('.')) name += '.ino';
    if (!name || name === edit.rename) { fileEdit = null; renderFiles(); return; }
    const problem = fileNameProblem(name, edit.rename);
    if (problem) { toast(problem); const input = $('.file-name', fileTabs); if (input) input.focus(); return; }
    fileEdit = null;
    const files = sketches.get(curId);
    if (edit.rename) {
      flush();
      const file = files.find((f) => f.name === edit.rename);
      const byFile = breakSets.get(curId);
      if (byFile && byFile.has(file.name)) { byFile.set(name, byFile.get(file.name)); byFile.delete(file.name); }
      const users = files.filter((f) => f !== file && new RegExp(`#[ \\t]*include[ \\t]*"${file.name.replace(/[.]/g, '\\.')}"`).test(f.code));
      if (shownFile.get(curId) === file.name) shownFile.set(curId, name);
      fileScroll.delete(curId + '/' + file.name);
      file.name = name;
      sketches.set(curId, sortFiles(files));
      if (users.length) toast(`Renamed. ${users.map((f) => f.name).join(', ')} still ${users.length === 1 ? 'includes' : 'include'} it under its old name.`);
    } else {
      leaveFile();
      files.push({ name, code: fileStart(name, files) });
      sketches.set(curId, sortFiles(files));
      shownFile.set(curId, name);
      editor.value = curFile().code;
      editor.setBreaks([]);
      editor.setStopLine(null);
      editor.setExecLine(null);
      editor.focusEnd();
    }
    applyBreaks();
    checkCode();
    scheduleSave();
  }

  // Takes a file out of the current board's sketch. Undo brings it back.
  function removeFile(name) {
    const files = sketches.get(curId);
    const at = files.findIndex((f) => f.name === name);
    if (at < 1) return;
    if (hIndex >= 0) keepCodes();
    files.splice(at, 1);
    if (breakSets.has(curId)) breakSets.get(curId).delete(name);
    fileScroll.delete(curId + '/' + name);
    if (shownFile.get(curId) === name) {
      // the editor still holds the text of the file that is gone: nothing of it is kept
      shownFile.set(curId, files[Math.max(0, at - 1)].name);
      showSketch();
    } else { renderFiles(); checkCode(); }
    applyBreaks();
    commit({ load: true });
    toast(`Removed ${name} from the sketch. Undo brings it back.`);
  }

  fileTabs.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.remove) removeFile(t.dataset.remove);
    else if (t.dataset.file) { if (fileEdit) { fileEdit = null; renderFiles(); } showFile(t.dataset.file); }
    else if (t.id === 'file-add') { fileEdit = { rename: null }; renderFiles(); }
  });
  fileTabs.addEventListener('dblclick', (e) => {
    const t = e.target.closest('button[data-file]');
    if (!t || t.dataset.file === MAIN_FILE) return;
    fileEdit = { rename: t.dataset.file };
    renderFiles();
  });
  fileTabs.addEventListener('keydown', (e) => {
    if (e.target.classList.contains('file-name')) {
      if (e.key === 'Enter') { e.preventDefault(); commitFileName(e.target.value); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); fileEdit = null; renderFiles(); }
    } else if (e.key === 'F2' && e.target.dataset.file && e.target.dataset.file !== MAIN_FILE) {
      e.preventDefault();
      fileEdit = { rename: e.target.dataset.file };
      renderFiles();
    }
  });
  // leaving the field for the editor takes a name that is fine, and gives up on any other
  fileTabs.addEventListener('focusout', (e) => {
    if (!fileEdit || !e.target.classList.contains('file-name')) return;
    const typed = e.target.value.trim();
    setTimeout(() => {
      if (!fileEdit || fileTabs.contains(document.activeElement)) return;
      const name = typed && !typed.includes('.') ? typed + '.ino' : typed;
      if (fileNameProblem(name, fileEdit.rename)) { fileEdit = null; renderFiles(); } else commitFileName(typed);
    }, 0);
  });

  // Puts the sketch of the current board into the editor, with everything that goes with it:
  // the file of it that was shown last, or the sketch itself.
  function showSketch() {
    if (!sketches.has(curId)) sketches.set(curId, oneFile(freshSketch(wb.labels[curId] || 'the board')));
    const file = curFile();
    shownFile.set(curId, file.name);
    editor.value = file.code;
    editor.scrollTop = fileScroll.get(curId + '/' + file.name) || 0;
    editor.setBreaks(breaksOf(curId, file.name));
    editor.setStopLine(null);
    editor.setExecLine(null);
    renderFiles();
    renderMode();
    checkCode();
    renderSerial();
    varsKey = null;
    showBoard();
    renderBoardPick();
    wb.setFocus(curId);
    net.update(consoleTab === 'network');
    stateChanged = true;
  }

  boardPick.addEventListener('change', () => setCurrent(boardPick.value));
  consolePick.addEventListener('change', () => setCurrent(consolePick.value));

  /* ---------------------------------------------------------------- */
  /* Firmware in place of a sketch                                    */
  /* ---------------------------------------------------------------- */

  const usesFirmware = (id) => { const f = fwInfo.get(id); return !!f && f.on; };
  // the loaded file a board is set to run, or null
  const fwImage = (id) => { const f = fwInfo.get(id); return (f && f.on && f.hash && fwImages.get(f.hash)) || null; };
  const sizeText = (n) => (n >= 1048576 ? (n / 1048576).toFixed(2) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

  // For sim.start(): every board that runs firmware, with its file or with what is wrong.
  function allImages() {
    const out = {};
    for (const b of boards()) {
      if (!usesFirmware(b.id)) continue;
      const f = fwInfo.get(b.id), name = wb.labels[b.id] || 'The board';
      out[b.id] = fwImage(b.id) || (f.hash
        ? `${name} is set to run the firmware file ${f.name}, but that file is not stored in this browser. Firmware files are kept apart from the bench and do not travel with a shared one. Choose the file again in the Code tab, or switch the board back to Sketch.`
        : `${name} is set to run firmware, but no file has been chosen for it. Choose a .wasm file in the Code tab, or switch the board back to Sketch.`);
    }
    return out;
  }

  // The Code tab shows the editor for a board that runs its sketch, and the firmware
  // file for one that runs firmware.
  function renderMode() {
    const on = usesFirmware(curId);
    $('#mode-sketch').setAttribute('aria-pressed', String(!on));
    $('#mode-firmware').setAttribute('aria-pressed', String(on));
    $('#editor').hidden = on;
    fileTabs.hidden = on;
    $('#fw-pane').hidden = !on;
    if (!on) return;
    const info = fwInfo.get(curId), image = fwImage(curId), failed = fwErrors.get(curId);
    const name = wb.labels[curId] || 'This board';
    const chip = cur();
    $('#fw-title').textContent = image ? image.name : info.hash ? `${info.name} is missing` : 'No firmware file yet';
    $('#fw-text').textContent = image
      ? `${name} runs this file in place of its sketch. Build the firmware again and choose or drop the new file to replace it.`
      : info.hash ? 'This bench names the file, but the file itself is not stored in this browser: it was cleared, or the bench came from somebody else. Choose it again.'
        : `Choose the .wasm file that the SDK build wrote, or drop it anywhere on the page. ${name} then runs it in place of its sketch.`;
    const facts = [];
    if (image) {
      const made = image.board ? BOARDS[image.board] : null;
      facts.push(['Size', sizeText(image.size)]);
      facts.push(['Built for', made ? made.name + (chip && chip.board !== made ? `, not for the ${chip.board.short} it is on` : '') : 'no board named']);
      if (image.sdk) facts.push(['SDK', image.sdk]);
      facts.push(['Processor time', image.cpuTime ? 'counted (built with --cpu-time)' : 'only library calls take simulated time']);
      if (image.missing.length) facts.push(['Not available', image.missing.slice(0, 8).join(', ') + (image.missing.length > 8 ? ` and ${image.missing.length - 8} more` : '')]);
      facts.push(['Kept', PG.firmware.store.state === 'blocked' ? 'for this visit only: the browser does not let this page store files' : 'in this browser (IndexedDB), until another file replaces it']);
    }
    $('#fw-facts').innerHTML = facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
    $('#fw-error').textContent = failed || '';
    $('#fw-error').hidden = !failed;
    $('#fw-pick').textContent = image || info.hash ? 'Choose another file…' : 'Choose .wasm file…';
    $('#fw-remove').hidden = !info.hash;
  }

  // Switches the current board between its sketch and its firmware file.
  function setMode(firmware) {
    if (usesFirmware(curId) === firmware) return;
    const f = fwInfo.get(curId) || {};
    fwInfo.set(curId, { ...f, on: firmware });
    if (!firmware) fwErrors.delete(curId);
    renderMode();
    checkCode();
    varsKey = null;
    stateChanged = true;
    refreshProblems(true);
    scheduleSave();
  }

  // Takes a file as the firmware of a board. Whatever is wrong with it ends up in the
  // Problems tab; a file that is fine is kept in the browser and started.
  function loadFirmware(file, id) {
    if (!sim.chip(id)) return Promise.resolve();
    const name = wb.labels[id] || 'the board';
    const done = (problem) => {
      if (problem) fwErrors.set(id, problem); else fwErrors.delete(id);
      if (id === curId) { renderMode(); checkCode(); }
      varsKey = null;
      stateChanged = true;
      refreshProblems(true);
    };
    if (file.size > PG.firmware.MAX_BYTES * 4) { done(`${file.name} is ${sizeText(file.size)}: far too big to be firmware for this page.`); setConsole('problems'); return Promise.resolve(); }
    return file.arrayBuffer().then((buffer) => {
      const bytes = new Uint8Array(buffer);
      return PG.firmware.load(bytes, file.name).then((r) => {
        if (!sim.chip(id)) return null;
        if (!r.ok) {
          // the file that was there before stays
          done(r.error);
          setConsole('problems');
          toast(`${file.name} cannot run on ${name}. The Problems tab says why.`);
          return null;
        }
        const image = r.image;
        fwImages.set(image.hash, image);
        fwInfo.set(id, { on: true, name: image.name, size: image.size, hash: image.hash });
        done(null);
        scheduleSave();
        // start again what was running, and what did not start because this file was missing
        const failed = compileErrors.get(id);
        const wasRunning = sim.state !== 'stopped' || !!(failed && failed.firmware);
        if (wasRunning) run();
        toast(`${image.name} is the firmware of ${name} now.${wasRunning ? ' All boards were started again.' : ' Press Compile to start it.'}`);
        return PG.firmware.store.put(image, bytes).then((ok) => {
          if (!ok) toast(`${image.name} runs, but this browser does not let the page store files: it has to be chosen again after a reload.`);
          if (id === curId) renderMode();
        });
      });
    }, () => { done(`${file.name} could not be read.`); setConsole('problems'); });
  }

  $('#mode-sketch').addEventListener('click', () => setMode(false));
  $('#mode-firmware').addEventListener('click', () => setMode(true));
  $('#fw-pick').addEventListener('click', () => $('#fw-file').click());
  $('#fw-file').addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';                  // the same file can be chosen again after a new build
    if (file) loadFirmware(file, curId);
  });
  $('#fw-remove').addEventListener('click', () => {
    fwInfo.set(curId, { on: true });
    fwErrors.delete(curId);
    renderMode();
    checkCode();
    stateChanged = true;
    refreshProblems(true);
    scheduleSave();
    toast(`${wb.labels[curId] || 'The board'} has no firmware file any more.${curState() !== 'stopped' ? ' What is running goes on until the next Compile.' : ''}`);
  });

  // Files of a sketch that were dropped on the page (.ino, .h, .hpp, .cpp, .c) join the
  // sketch of the board that is picked. A file whose name is there already is replaced, and
  // a single .ino file with a setup() in it becomes the sketch itself. Undo takes it all back.
  function addSketchFiles(list) {
    const id = curId;
    const picked = list.slice(0, MAX_FILES);
    return Promise.all(picked.map((f) => (f.size > 400000 ? null : f.text().catch(() => null)))).then((texts) => {
      if (id !== curId || !sketches.has(id)) return;
      if (hIndex >= 0) keepCodes();
      const files = sketches.get(id);
      const inos = picked.filter((f) => /\.ino$/i.test(f.name));
      const done = [], skipped = [];
      picked.forEach((f, i) => {
        if (texts[i] === null) { skipped.push(f.name); return; }
        const code = texts[i].replace(/\r\n?/g, '\n');
        // the names a computer allows are more than a sketch takes: keep what fits
        let name = f.name.replace(/\.(\w+)$/, (m) => m.toLowerCase()).replace(/[^A-Za-z0-9_.-]/g, '_').replace(/^[.-]+/, '_');
        if (inos.length === 1 && f === inos[0] && /\bvoid\s+setup\s*\(/.test(code)) name = MAIN_FILE;
        const old = files.find((x) => x.name.toLowerCase() === name.toLowerCase());
        if (old) { old.code = code; done.push(old.name); return; }
        if (!FILE_NAME.test(name) || PG.compiler.isLibraryHeader(name) || files.length >= MAX_FILES) { skipped.push(f.name); return; }
        files.push({ name, code });
        done.push(name);
      });
      if (done.length) {
        sketches.set(id, sortFiles(files));
        shownFile.set(id, done.find((n) => n !== MAIN_FILE) || done[0]);
        for (const n of done) { if (breakSets.has(id)) breakSets.get(id).delete(n); fileScroll.delete(id + '/' + n); }
        fileEdit = null;
        if (usesFirmware(id)) setMode(false);
        showSketch();
        applyBreaks();
        commit({ load: true });
      }
      const names = (l) => (l.length > 3 ? `${l.slice(0, 3).join(', ')} and ${l.length - 3} more` : l.join(', '));
      toast((done.length ? `${names(done)} ${done.length === 1 ? 'is' : 'are'} in the sketch of ${wb.labels[id] || 'the board'} now. Undo brings back the sketch as it was.` : '')
        + (skipped.length ? `${done.length ? ' ' : ''}Left out: ${names(skipped)} (${list.length > MAX_FILES ? 'too many files, ' : ''}a name the sketch cannot take, or a file that is not text).` : ''));
    });
  }

  // Anything else that is dropped becomes the firmware of the board that is picked.
  // Without this the browser would leave the page and show the file instead.
  let dragDepth = 0;
  const dragsFile = (e) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  const dropHint = (on) => { document.body.classList.toggle('fw-dropping', on); };
  window.addEventListener('dragenter', (e) => { if (dragsFile(e)) { e.preventDefault(); dragDepth++; dropHint(true); } });
  window.addEventListener('dragleave', (e) => { if (dragsFile(e)) { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) dropHint(false); } });
  window.addEventListener('dragover', (e) => { if (dragsFile(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  window.addEventListener('drop', (e) => {
    if (!dragsFile(e)) return;
    e.preventDefault();
    dragDepth = 0;
    dropHint(false);
    const file = e.dataTransfer.files[0];
    if (!file) return;
    if (dialogOpen()) closeDialog();
    setSide('code');
    const sources = [...e.dataTransfer.files].filter((f) => PG.compiler.fileKind(f.name));
    if (sources.length) addSketchFiles(sources); else loadFirmware(file, curId);
  });

  /* ---------------------------------------------------------------- */
  /* Running the sketch                                               */
  /* ---------------------------------------------------------------- */

  // Compiles the sketch of every board and starts them all together.
  function run() {
    clearSerial(true);
    // a file that was refused for a board that runs its sketch anyway is old news by now
    for (const id of [...fwErrors.keys()]) if (!usesFirmware(id)) fwErrors.delete(id);
    const r = sim.start(allCodes(), allImages());
    compileErrors = new Map(r.errors.map((e) => [e.chip, e]));
    if (!r.ok) {
      // show a sketch that did not compile: the one in the editor if it is among them
      const e = compileErrors.get(curId) || r.errors[0];
      setCurrent(e.chip);
      setSide('code');
      setConsole('problems');
      if (!e.firmware) { codeCheck = { ok: false, error: e }; jumpTo(e.file, e.line); markCheck(); }
    } else {
      editor.setError(null);
      if (consoleTab === 'problems' && !sim.problems().some((p) => p.level !== 'info')) setConsole('serial');
    }
    stateChanged = true;
    refreshProblems(true);
    updateCodeStatus();
  }

  function stop() {
    sim.stop();
    audio.silence();
    stateChanged = true;
    refreshProblems(true);
    updateCodeStatus();
  }

  // Checks the sketch in the editor against the board it is for.
  function checkCode() {
    const chip = cur();
    if (usesFirmware(curId)) {
      // the sketch in the editor is not what this board runs: nothing in it can be wrong
      codeCheck = { ok: true, warnings: [] };
      markCheck();
      updateCodeStatus();
      return;
    }
    const r = sim.check(filesOf(curId), chip ? chip.board : undefined);
    if (r.ok) {
      if (compileErrors.delete(curId)) refreshProblems(true);
      codeCheck = { ok: true, warnings: r.warnings, lines: r.res.lines, files: r.res.files };
      // a breakpoint only makes sense on a line that still holds a statement
      let dropped = false;
      for (const [name, lines] of breakSets.get(curId) || []) {
        const real = stopLines(name);
        for (const l of [...lines]) if (!real.includes(l)) { lines.delete(l); dropped = true; }
      }
      if (dropped) applyBreaks();
    } else {
      codeCheck = { ok: false, error: r.error };
    }
    markCheck();
    updateCodeStatus();
  }
  let codeCheck = { ok: true, warnings: [] };

  // The lines of one file of the current sketch that hold a statement. The compiler gives
  // them as places: the position of the file among the files, and the line (compiler.js).
  function stopLines(name) {
    const at = codeCheck.ok && codeCheck.files ? codeCheck.files.indexOf(name) : -1;
    if (at < 0) return [];
    return codeCheck.lines.map((pos) => PG.compiler.locate(pos)).filter((w) => w.file === at).map((w) => w.line);
  }

  // Marks what the last check found, as far as it is in the file the editor shows.
  function markCheck() {
    const name = shownFile.get(curId);
    editor.setError(!codeCheck.ok && codeCheck.error.file === name ? codeCheck.error.line : null);
    editor.setWarnings(codeCheck.ok ? codeCheck.warnings.filter((w) => w.file === name).map((w) => w.line) : []);
    renderFiles();
  }

  /* ---------------------------------------------------------------- */
  /* Debugger: breakpoints, stepping, variables                       */
  /* ---------------------------------------------------------------- */

  function applyBreaks() {
    editor.setBreaks(breaksOf(curId, shownFile.get(curId)));
    if (cur()) sim.setBreakpoints(cur(), breakList(curId));
  }

  // A click on a line number. The breakpoint lands on the next line that holds a statement.
  function toggleBreak(line) {
    const name = shownFile.get(curId);
    let target = line;
    if (codeCheck.ok && codeCheck.lines) {
      target = stopLines(name).find((l) => l >= line);
      if (target === undefined) {
        toast(codeCheck.files.includes(name) && !stopLines(name).length && name !== MAIN_FILE
          ? `No statement of ${name} is part of the program, so there is nothing to stop at.`
          : 'There is no statement on or below this line to stop at.');
        return;
      }
    }
    const breaks = breaksOf(curId, name);
    if (breaks.has(target)) breaks.delete(target); else breaks.add(target);
    applyBreaks();
    if (breaks.has(target) && curState() === 'stopped') toast(`The sketch will stop at line ${target}. Press Compile.`);
  }

  function step(kind) {
    if (sim.state !== 'paused') return;
    if (curState() !== 'paused') { toast('This board is not running a sketch, so there is no line to step to.'); return; }
    if (cur().image) { toast('Stepping goes by the lines of a sketch. A board that runs firmware can be paused and continued (F8), but not stepped.'); return; }
    sim.step(cur(), kind);
    stateChanged = true;
  }

  function togglePause() {
    if (sim.state === 'running') { sim.pause(); audio.silence(); } else sim.resume();
    stateChanged = true;
  }

  const varsBox = $('#vars'), varsBody = $('#vars-body'), varsNote = $('#vars-note');
  let varsKey = null;
  let varCells = new Map();
  const calm = matchMedia('(prefers-reduced-motion: reduce)');

  function renderVars() {
    let note = 'Press Compile to watch them change.';
    const groups = [];
    const chip = cur();
    const firmware = chip && chip.rt && chip.state !== 'stopped' ? !!chip.image : usesFirmware(curId);
    if (firmware) {
      // a .wasm file has no names of variables in it: say so, and show nothing that could be taken for values
      const text = 'Not available for firmware.';
      if (varsNote.textContent !== text) varsNote.textContent = text;
      if (varsKey !== 'firmware') {
        varsKey = 'firmware';
        varCells = new Map();
        varsBody.textContent = '';
        const p = document.createElement('p');
        p.textContent = 'The Variables list and breakpoints work from the source of a sketch. A firmware file is compiled code without the names and places of its variables, so there is nothing to show here. Print the values you want to watch with Serial; the Plotter tab draws them.';
        varsBody.append(p);
      }
      return;
    }
    if (chip && chip.rt && chip.state !== 'stopped') {
      const v = sim.variables(chip);
      if (v.locals) groups.push([`In ${v.fn}()`, v.locals, 'l:']);
      groups.push(['Global', v.globals, 'g:']);
      if (chip.stopped) note = `Stopped at ${chip.lineText(chip.stopped.line)}. F10 steps to the next line.`;
      else if (chip.state === 'paused') note = 'Paused. F10 steps to the next line.';
      else note = 'Click a line number to stop there and see the local variables too.';
    }
    if (varsNote.textContent !== note) varsNote.textContent = note;
    if (!varsBox.open) return;
    const key = curId + '|' + groups.map(([title, rows]) => title + ':' + rows.map((r) => r.name + '/' + r.type).join(',')).join('|');
    if (key !== varsKey) {
      varsKey = key;
      varCells = new Map();
      varsBody.textContent = '';
      const total = groups.reduce((n, g) => n + g[1].length, 0);
      if (!total) {
        const p = document.createElement('p');
        p.textContent = groups.length ? 'This sketch has no global variables.' : 'The variables of the running sketch appear here.';
        varsBody.append(p);
      } else {
        const table = document.createElement('table');
        for (const [title, rows, prefix] of groups) {
          if (!rows.length) continue;
          const head = table.insertRow();
          const th = document.createElement('th');
          th.colSpan = 3;
          th.textContent = title;
          head.append(th);
          for (const r of rows) {
            const tr = table.insertRow();
            const n = tr.insertCell(); n.className = 'n'; n.textContent = r.name;
            const t = tr.insertCell(); t.className = 't'; t.textContent = r.type;
            const val = tr.insertCell(); val.className = 'v'; val.textContent = r.value;
            varCells.set(prefix + r.name, { el: val, last: r.value, until: 0 });
          }
        }
        varsBody.append(table);
      }
      return;
    }
    const now = performance.now();
    for (const [, rows, prefix] of groups) {
      for (const r of rows) {
        const c = varCells.get(prefix + r.name);
        if (!c) continue;
        if (c.last !== r.value) {
          c.last = r.value;
          c.el.textContent = r.value;
          if (!calm.matches) { c.el.classList.add('chg'); c.until = now + 450; }
        } else if (c.until && now > c.until) { c.el.classList.remove('chg'); c.until = 0; }
      }
    }
  }
  varsBox.addEventListener('toggle', () => { varsKey = null; renderVars(); });

  function updateCodeStatus() {
    const box = $('#code-status');
    const text = $('span', box);
    const chip = cur();
    const state = curState();
    // a board that came onto the bench while the others run has not been started yet
    const waiting = state === 'stopped' && sim.state !== 'stopped';
    if (usesFirmware(curId)) {
      const info = fwInfo.get(curId), image = fwImage(curId);
      const stale = state !== 'stopped' && chip.image !== image;
      const failed = fwErrors.get(curId);
      if (failed) { box.dataset.level = 'error'; text.textContent = failed; }
      else if (!image) {
        box.dataset.level = 'warn';
        text.textContent = info.hash ? `${info.name} is not stored in this browser. Choose the file again.` : 'No firmware file yet. Choose a .wasm file, or drop one on the page.';
      } else if (stale) {
        box.dataset.level = 'edit';
        text.textContent = `The board is still running ${chip.image ? 'the file that was loaded before' : 'its sketch'}. Press Compile to start ${image.name}.`;
      } else {
        box.dataset.level = 'ok';
        text.textContent = waiting ? `${image.name} is ready. This board is not running yet: press Compile to start all boards together.`
          : state === 'stopped' ? `${image.name} is ready. Press Compile to start it on the board.` : `${image.name} is running on the board.`;
      }
      $('#code-reset').hidden = true;
      $('#btn-run').classList.toggle('attn', !!image && (stale || waiting));
      return;
    }
    const edited = state !== 'stopped' && (!sameFiles(filesOf(curId), chip.code) || !!chip.image);
    // where an error or a warning is: the line, and the file when it is not the one in the editor
    const spot = (at) => `<button class="link" data-line="${at.line}" data-file="${esc(at.file || '')}">${at.file && at.file !== shownFile.get(curId) ? esc(at.file) + ', line' : 'Line'} ${at.line}</button>`;
    if (!codeCheck.ok) {
      box.dataset.level = 'error';
      text.innerHTML = `${spot(codeCheck.error)} ${esc(codeCheck.error.message)}`;
    } else if (edited) {
      box.dataset.level = 'edit';
      text.textContent = chip.image ? `The board is still running the firmware ${chip.image.name}. Press Compile to run this sketch instead.` : 'The board is still running the previous version. Press Compile to upload your changes.';
    } else if (codeCheck.warnings.length) {
      const w = codeCheck.warnings[0];
      box.dataset.level = 'warn';
      text.innerHTML = `${spot(w)} ${esc(w.message)}`;
    } else {
      box.dataset.level = 'ok';
      text.textContent = waiting ? 'No errors. This board is not running yet: press Compile to start all boards together.'
        : state === 'stopped' ? 'No errors. Press Compile to start it on the board.' : 'No errors. This version is running on the board.';
    }
    const original = exampleFiles(exampleId, curId);
    $('#code-reset').hidden = original === null || sameFiles(original, filesOf(curId));
    $('#btn-run').classList.toggle('attn', (edited || waiting) && codeCheck.ok);
  }

  /* ---------------------------------------------------------------- */
  /* Serial monitor                                                   */
  /* ---------------------------------------------------------------- */

  // Empties the serial monitor: of the current board, or of every board.
  function clearSerial(all) {
    if (all) { serialLogs.clear(); serialPending = []; rubbish.clear(); } else {
      serialLogs.delete(curId);
      serialPending = serialPending.filter((p) => p[2] !== curId);
    }
    serialOut.textContent = '';
    serialChars = 0;
  }

  // Each board keeps what it printed, so its monitor is there again when it is picked.
  function keepSerial(id, text, kind) {
    let log = serialLogs.get(id);
    if (!log) { log = { chunks: [], chars: 0 }; serialLogs.set(id, log); }
    const last = log.chunks[log.chunks.length - 1];
    if (last && last[1] === kind && last[0].length < 4000) last[0] += text; else log.chunks.push([text, kind]);
    log.chars += text.length;
    while (log.chars > 120000 && log.chunks.length > 1) log.chars -= log.chunks.shift()[0].length;
  }

  // Shows the monitor of the current board from what was kept.
  function renderSerial() {
    serialOut.textContent = '';
    serialChars = 0;
    const log = serialLogs.get(curId);
    if (log) {
      for (const [text, kind] of log.chunks) {
        if (kind === 'out') serialOut.appendChild(document.createTextNode(text));
        else { const s = document.createElement('span'); s.className = kind; s.textContent = text; serialOut.appendChild(s); }
        serialChars += text.length;
      }
    }
    serialOut.scrollTop = serialOut.scrollHeight;
  }

  function flushSerial() {
    if (!serialPending.length) return;
    const stick = serialOut.scrollHeight - serialOut.scrollTop - serialOut.clientHeight < 30;
    let run = '', runKind = null;
    const emit = () => {
      if (!run) return;
      if (runKind === 'out') serialOut.appendChild(document.createTextNode(run));
      else { const s = document.createElement('span'); s.className = runKind; s.textContent = run; serialOut.appendChild(s); }
      serialChars += run.length;
      run = '';
    };
    for (const [text, kind, id] of serialPending) {
      keepSerial(id, text, kind);
      if (id !== curId) continue;
      if (kind !== runKind) { emit(); runKind = kind; }
      run += text;
    }
    emit();
    serialPending = [];
    // keep the log bounded: drop the oldest nodes first
    while (serialChars > 120000 && serialOut.firstChild) {
      const n = serialOut.firstChild;
      const len = n.textContent.length;
      if (len > 20000 && n.nodeType === 3) { n.textContent = n.textContent.slice(len - 10000); serialChars -= len - 10000; break; }
      serialChars -= len;
      n.remove();
    }
    if (stick) serialOut.scrollTop = serialOut.scrollHeight;
  }

  // The monitor listens at a speed of its own, as a real one does. Text that was sent at
  // another speed has its bits cut up differently, and rubbish comes out: more characters
  // than were sent when the monitor is the faster one, fewer when it is the slower one.
  // The same text gives the same rubbish. The Plotter reads what the sketch really printed.
  const baudOf = (chip) => (chip && chip.rt && Number(chip.rt.serial.baud)) || 115200;

  // The bytes that arrive when `text` is sent at one speed and read at another.
  function mangle(key, text, from, to) {
    let st = rubbish.get(key);
    if (!st) { st = { acc: 0, h: 0x2a5 }; rubbish.set(key, st); }
    const each = Math.min(3, to / from);
    const out = [];
    for (let i = 0; i < text.length; i++) {
      st.h = (st.h * 33 + text.charCodeAt(i) * 73 + 151) & 0xffff;
      for (st.acc += each; st.acc >= 1; st.acc -= 1) {
        st.h = (st.h * 33 + 7) & 0xffff;
        // a line that rests HIGH leaves the upper bits set more often than not
        out.push(((st.h ^ (st.h >> 7)) & 255) | (st.h & 0x3000 ? 0x80 : 0));
      }
    }
    return out;
  }

  // What the monitor shows for such a byte.
  function glyph(b) {
    if (b === 10) return '\n';
    if (b > 0x20 && b < 0x7f) return String.fromCharCode(b);
    return b > 0xa0 && b & 1 && b !== 0xad ? String.fromCharCode(b) : '\ufffd';
  }

  // What the monitor makes of text a board sent. The message of the chip's ROM after a
  // reset always comes at 115200 baud, whatever the sketch asks for later.
  function heard(text, kind, chip) {
    if (!chip || (kind !== 'out' && kind !== 'sys' && kind !== 'err')) return text;
    const from = kind === 'sys' ? 115200 : baudOf(chip);
    if (from === monitorBaud) return text;
    if (kind !== 'sys') baudHint(chip);
    return mangle(chip.id, text, from, monitorBaud).map(glyph).join('');
  }

  // Says once after a start why the monitor shows rubbish.
  function baudHint(chip) {
    const key = chip.id + '/monitor-baud';
    if (sim.sticky.has(key)) return;
    const baud = baudOf(chip);
    sim.addSticky(key, 'info', `The serial monitor listens at ${monitorBaud} baud, but ${sim.chipList.length > 1 ? chip.label : chip.image ? 'the firmware' : 'the sketch'} sends at ${baud}. At different speeds only rubbish arrives: set the monitor to ${baud} baud${chip.image ? '' : `, or write Serial.begin(${monitorBaud})`}.`, null, undefined, chip.id);
  }

  function setMonitorBaud(baud, keep) {
    monitorBaud = baud;
    $('#serial-baud').value = String(baud);
    if (keep) { try { localStorage.setItem(STORE_KEY + ':baud', String(baud)); } catch (_) { /* optional */ } }
    // what was said about the old speed no longer holds; rubbish at the new one says it again
    for (const chip of sim.chipList) sim.dropSticky(chip.id + '/monitor-baud');
    stateChanged = true;
  }

  $('#serial-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('#serial-input');
    if (curState() === 'stopped') { toast('Press Compile first. A stopped board cannot receive anything.'); return; }
    const chip = cur(), to = baudOf(chip);
    let text = input.value + '\n';
    // sent at the wrong speed, the sketch gets rubbish too
    if (chip && chip.rt && to !== monitorBaud) { baudHint(chip); text = String.fromCharCode(...mangle(chip.id + '/in', text, monitorBaud, to)); }
    sim.serialInput(chip, text);
    input.value = '';
  });
  $('#serial-clear').addEventListener('click', () => clearSerial(false));
  $('#serial-baud').addEventListener('change', (e) => setMonitorBaud(Number(e.target.value) || 115200, true));

  /* ---------------------------------------------------------------- */
  /* Problems                                                         */
  /* ---------------------------------------------------------------- */

  const LEVEL_NAME = { error: 'Error', warn: 'Warning', info: 'Note' };
  let problemKey = '';

  function refreshProblems(force) {
    if (!force && !sim.problemsChanged) return;
    sim.problemsChanged = false;
    const list = [];
    for (const [id, e] of compileErrors) list.push({ level: 'error', message: e.message, line: e.line, file: e.file, compile: true, firmware: !!e.firmware, chip: id });
    for (const [id, message] of fwErrors) if (sim.chip(id)) list.push({ level: 'error', message, line: 0, compile: true, firmware: true, chip: id });
    // the simulator names a place in a sketch by one number: the board knows the file and the line
    for (const p of sim.problems()) {
      const chip = p.line ? sim.chip(p.chip) : null;
      list.push(chip ? { ...p, ...chip.where(p.line) } : p.line ? { ...p, line: PG.compiler.locate(p.line).line } : p);
    }
    // with several boards a line number says which sketch it is in, and with several files which file
    const several = sim.chipList.length > 1;
    const manyFiles = (p) => p.file && (sketches.get(p.chip) || []).length > 1;
    const what = [...fwInfo.values()].some((f) => f.on) ? 'firmware' : 'sketch';
    const key = (sim.state === 'stopped') + what + JSON.stringify(list.map((p) => [p.level, p.message, p.line, manyFiles(p) && p.file, p.partId, several && wb.labels[p.chip]]));
    if (key === problemKey) return;
    problemKey = key;

    const ul = $('#problems');
    if (!list.length) {
      ul.innerHTML = `<li class="none">${sim.state === 'stopped' ? `No problems. The circuit is checked while the ${what} runs.` : `No problems found. The wiring and the ${what} look fine.`}</li>`;
    } else {
      ul.innerHTML = list.map((p, i) => {
        const where = p.line ? `<span class="where">${several && wb.labels[p.chip] ? esc(wb.labels[p.chip]) + ' · ' : ''}${manyFiles(p) ? esc(p.file) + ' · ' : ''}line ${p.line}</span>`
          : p.partId && wb.labels[p.partId] ? `<span class="where">${esc(wb.labels[p.partId])}</span>`
            : p.firmware && several && wb.labels[p.chip] ? `<span class="where">${esc(wb.labels[p.chip])}</span>` : '';
        const jump = p.line || p.partId || p.firmware;
        return `<li class="${p.level}"><${jump ? `button data-i="${i}"` : 'div'} class="problem">
          <span class="lvl">${p.firmware ? 'Firmware' : p.compile ? 'Compile error' : LEVEL_NAME[p.level]}</span>${where}
          <span class="msg">${esc(p.message)}</span></${jump ? 'button' : 'div'}></li>`;
      }).join('');
      ul._list = list;
    }
    const serious = list.filter((p) => p.level !== 'info');
    const badge = $('#problem-count');
    badge.hidden = !list.length;
    badge.textContent = serious.length || list.length;
    badge.dataset.level = list.some((p) => p.level === 'error') ? 'error' : serious.length ? 'warn' : 'info';
  }

  $('#problems').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-i]');
    if (!b) return;
    const p = $('#problems')._list[Number(b.dataset.i)];
    if (p.line) { if (p.chip) setCurrent(p.chip); setSide('code'); jumpTo(p.file, p.line); }
    else if (p.firmware) { setCurrent(p.chip); setSide('code'); }
    else if (p.partId && wb.part(p.partId)) { wb.select({ parts: [p.partId] }); setSide('inspect'); }
  });

  /* ---------------------------------------------------------------- */
  /* Pins table                                                       */
  /* ---------------------------------------------------------------- */

  // the GPIOs of the current board, in the order of their numbers
  let GPIOS = BOARDS[BRD.DEFAULT].gpios;
  // what the board prints next to a pin, where that is more than the bare number
  const pinLabel = (h) => (/^(IO)?\d+$/.test(h.label) ? '' : h.label);

  // The Scope and the Plotter draw the history each board keeps in its trace.
  const scope = new Scope($('#pane-scope'), { pinName: (n) => { const h = GPIOS.find((x) => x.gpio === n); return h ? pinLabel(h) : ''; }, gpios: GPIOS.map((h) => h.gpio) });
  const plotter = new Plotter($('#pane-plotter'));
  const net = new NetPanel($('#pane-network'), sim, cur);
  net.onScale = () => scheduleSave();
  // what the Scope and the Plotter draw while the bench holds no board at all
  const NO_CHIP = { trace: new PG.trace.Recorder(), rt: null, state: 'stopped' };
  const onScope = (n) => !!cur() && cur().trace.pins.has(n) && !scope.hidden.has(n);

  function toggleScopePin(n) {
    const chip = cur();
    if (!chip) return;
    if (onScope(n)) scope.hidden.add(n);
    else {
      scope.hidden.delete(n);
      if (!chip.trace.pins.has(n)) {
        chip.trace.extra.add(n);
        sim.sampleTrace();
        if (chip.state === 'stopped') toast(`GPIO${n} joins the Scope as soon as the sketch runs.`);
      }
    }
    scope.menuKey = '';
    if (consoleTab === 'pins') renderPins();
  }
  scope.onToggle = toggleScopePin;

  function renderPins() {
    const chip = cur();
    const running = chip && chip.state !== 'stopped' && chip.rt;
    let html = '';
    for (const h of GPIOS) {
      const g = running ? sim.gpioState(chip, h.gpio) : null;
      const v = g && g.v !== null && g.v !== undefined ? g.v : null;
      const used = g && g.mode !== 'unused';
      const pct = v === null ? 0 : Math.max(0, Math.min(100, (v / 3.3) * 100));
      html += `<div class="pin-row${used ? ' used' : ''}${onScope(h.gpio) ? ' watch' : ''}" data-gpio="${h.gpio}" title="${onScope(h.gpio) ? 'Shown on the Scope. Click to hide it there.' : 'Click to show this pin on the Scope'}">
        <i class="eye"></i><b>${h.gpio}</b><span class="lab">${esc(pinLabel(h))}</span>
        <span class="mode">${g ? esc(g.mode) : 'off'}${g && g.isr ? ' · interrupt' : ''}</span>
        <span class="bar"><i style="width:${pct.toFixed(0)}%"></i></span>
        <span class="volt">${v === null ? '' : formatVolts(v)}${g && g.floating && g.mode.startsWith('INPUT') ? ' ~' : ''}</span>
      </div>`;
    }
    $('#pins').innerHTML = html;
  }

  // the table is redrawn several times a second, so a click is taken on the way down
  $('#pins').addEventListener('pointerdown', (e) => {
    const row = e.target.closest('[data-gpio]');
    if (row && e.button === 0) toggleScopePin(Number(row.dataset.gpio));
  });

  /* ---------------------------------------------------------------- */
  /* Tabs                                                             */
  /* ---------------------------------------------------------------- */

  function setSide(tab) {
    sideTab = tab;
    for (const b of $$('[data-side]')) b.setAttribute('aria-selected', String(b.dataset.side === tab));
    for (const p of $$('.side-pane')) p.hidden = p.dataset.pane !== tab;
    if (tab === 'code') { editor.paint(); renderVars(); }
    if (tab === 'inspect') renderInspectLiveNow();
  }

  function setConsole(tab) {
    consoleTab = tab;
    for (const b of $$('[data-console]')) b.setAttribute('aria-selected', String(b.dataset.console === tab));
    for (const p of $$('.console-pane')) p.hidden = p.dataset.pane !== tab;
    $('#serial-clear').hidden = tab !== 'serial';
    $('.serial-baud').hidden = tab !== 'serial';
    if (tab === 'pins') renderPins();
    if (tab === 'serial') serialOut.scrollTop = serialOut.scrollHeight;
  }

  for (const b of $$('[data-side]')) b.addEventListener('click', () => setSide(b.dataset.side));
  for (const b of $$('[data-console]')) b.addEventListener('click', () => setConsole(b.dataset.console));

  /* ---------------------------------------------------------------- */
  /* Examples                                                         */
  /* ---------------------------------------------------------------- */

  const paneExamples = $('#pane-examples');

  let exQuery = '';             // what is typed into the search field
  let exOpen = null;            // the group that is unfolded; null: the one of the example on the bench
  function renderExampleList() {
    if (!paneExamples.querySelector('#ex-list')) paneExamples.innerHTML = renderExamples();
    const cur = exampleId && exampleById(exampleId);
    paneExamples.querySelector('#ex-list').innerHTML = renderExampleItems(exampleId, exQuery, exOpen === null ? (cur ? cur.group : '') : exOpen);
  }

  // The example a saved project started from. Older saves call it "lesson".
  function exampleOf(data) {
    const id = data.example || data.lesson;
    return id && exampleById(id) ? id : null;
  }

  // The sketch an example brings for a board, as its files, or null when it has none for it.
  function exampleFiles(id, boardId) {
    const example = exampleById(id);
    if (!example) return null;
    const code = example.sketches && boardId in example.sketches ? example.sketches[boardId] : boardId === 'esp' ? example.code : null;
    if (code === null) return null;
    return sortFiles([...oneFile(code), ...copyFiles((example.files && example.files[boardId]) || [])]);
  }

  // Puts a project on the bench: parts, wires and the sketches of its boards.
  // firmware: which of the boards run a firmware file (see exportProject)
  // cards: what is on the SD cards of the bench (see cardsOut); tags: the RFID tags (see tagsOut)
  function place(parts, wires, codes, scale, firmware, cards, tags) {
    fwInfo.clear();
    fwErrors.clear();
    for (const [bid, f] of Object.entries(firmware || {})) fwInfo.set(bid, { ...f });
    project.parts = parts;
    project.wires = wires;
    sim.setRadioScale(scale || 100);
    net.reset();
    wb.setModel(project);
    wb.select({});
    sim.setModel(project.parts, project.wires);
    sim.clearFlash();              // other boards: their flash memory starts empty
    setCards(cards);
    setTags(tags);
    sim.forgetProblems();
    compileErrors = new Map();
    flush();
    for (const [bid, files] of Object.entries(codes)) sketches.set(bid, copyFiles(files));
    breakSets.clear();
    shownFile.clear();
    fileScroll.clear();
    fileEdit = null;
    curId = (boards()[0] || { id: 'esp' }).id;
    showSketch();
    commit({ load: true });
  }

  function loadExample(id, { quiet = false } = {}) {
    const example = exampleById(id);
    if (!example) return;
    if (hIndex >= 0) keepCodes();    // so undo can bring the old sketches back
    const built = buildExample(example);
    exampleId = id;
    exOpen = example.group;
    place(built.parts, built.wires, Object.fromEntries(built.parts.filter(isBoardPart).map((b) => [b.id, exampleFiles(id, b.id)]).filter(([, files]) => files)), example.scale);
    wb.fit();
    renderExampleList();
    renderInspect();
    run();
    if (!quiet) toast(`Loaded “${example.title}”. Undo brings back the previous bench.`);
  }

  // Opens the list of examples with one of them in view.
  function showExample(id) {
    setSide('examples');
    const example = exampleById(id);
    if (example) {
      // out of a search, and into the group it is in
      exQuery = ''; exOpen = example.group;
      const find = paneExamples.querySelector('#ex-find');
      if (find) find.value = '';
      renderExampleList();
    }
    const card = paneExamples.querySelector(`[data-example="${id}"]`);
    if (card) { card.scrollIntoView({ block: 'center' }); card.focus(); }
  }

  paneExamples.addEventListener('click', (e) => {
    const t = e.target.closest('[data-example]');
    if (t) loadExample(t.dataset.example);
    else if (e.target.closest('[data-empty]')) emptyBench();
  });
  paneExamples.addEventListener('input', (e) => {
    if (e.target.id !== 'ex-find') return;
    exQuery = e.target.value;
    renderExampleList();
  });
  // which group is unfolded outlasts a new list. "toggle" does not bubble, hence the capture.
  paneExamples.addEventListener('toggle', (e) => {
    const g = e.target.dataset && e.target.dataset.group;
    if (!g) return;
    if (e.target.open) exOpen = g;
    else if (exOpen === g || (exOpen === null && e.target.classList.contains('has-current'))) exOpen = '';
  }, true);

  /* ---------------------------------------------------------------- */
  /* Inspect                                                          */
  /* ---------------------------------------------------------------- */

  const paneInspect = $('#pane-inspect');
  let inspectKey = '';

  const endName = (ref) => {
    const p = wb.part(ref.part);
    if (!p) return '?';
    if (BOARDS[p.type]) {
      const h = BOARDS[p.type].PIN_BY_ID[ref.pin];
      const name = !h ? ref.pin : h.kind !== 'gpio' ? h.label : /^(IO)?\d+$/.test(h.label) ? 'GPIO' + h.gpio : h.label;
      return wb.boardCount > 1 ? `${wb.labels[p.id]} ${name}` : name;
    }
    if (p.type === 'breadboard') return 'hole ' + ref.pin.replace(/^t([pn])/, 'top $1 ').replace(/^b([pn])/, 'bottom $1 ').replace('p ', '+ ').replace('n ', '− ');
    return `${wb.labels[p.id]} ${ref.pin}`;
  };

  function renderInspect() {
    const sel = wb.selection();
    let key = 'none', html;
    if (sel.wire) {
      key = 'w:' + sel.wire.id + JSON.stringify([sel.wire.from, sel.wire.to]);
      html = () => renderInspectWire(sel.wire, endName(sel.wire.from), endName(sel.wire.to));
    } else if (sel.pin && wb.part(sel.pin.part)) {
      key = 'p:' + sel.pin.part + ':' + sel.pin.pin;
      html = () => renderInspectPin(wb.part(sel.pin.part), sel.pin.pin, wb.labels[sel.pin.part]);
    } else if (sel.parts.length === 1) {
      key = 'part:' + sel.parts[0].id + ':' + sel.parts[0].type;
      html = () => renderInspectPart(sel.parts[0], wb.labels[sel.parts[0].id]);
    } else if (sel.parts.length > 1) {
      key = 'multi:' + sel.parts.length;
      html = () => `<div class="pane-head"><h2>${sel.parts.length} parts selected</h2><p>Drag to move them together. <kbd>R</kbd> rotates each one, <kbd>Ctrl</kbd>+<kbd>D</kbd> duplicates them with the wires between them, <kbd>Delete</kbd> removes them.</p></div>`;
    } else html = renderInspectEmpty;
    if (key !== inspectKey) {
      inspectKey = key;
      paneInspect.innerHTML = html();
      paneInspect.scrollTop = 0;
    }
    renderInspectLiveNow();
  }

  function renderInspectLiveNow() {
    if (sideTab !== 'inspect') return;
    const box = $('#inspect-live', paneInspect);
    if (!box) return;
    const sel = wb.selection();
    let html = '';
    if (sel.wire) html = renderWireLive(sel.wire, sim, wb.part(sel.wire.from.part) ? sim.pinVoltage(wb.part(sel.wire.from.part), sel.wire.from.pin) : null);
    else if (sel.pin && wb.part(sel.pin.part)) html = renderPinLive(wb.part(sel.pin.part), sel.pin.pin, sim);
    else if (sel.parts.length === 1) html = renderInspectLive(sel.parts[0], sim);
    if (box._html !== html) { box._html = html; box.innerHTML = html; }
    const card = $('#inspect-card', paneInspect);
    if (card && sel.parts.length === 1 && sel.parts[0].type === 'sdcard') {
      const fs = cardFs(sel.parts[0]);
      const key = `${sel.parts[0].id}:${fs ? fs.seq : '-'}:${cardsKept()}`;
      if (card._key !== key) { card._key = key; card.innerHTML = renderCard(sel.parts[0], fs, cardsKept()); }
    }
  }

  paneInspect.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.example) showExample(t.dataset.example);
    else if (t.dataset.copyDoc) {
      const code = PART_DOCS[t.dataset.copyDoc].code;
      copyText(code).then(() => toast('Copied.'), () => toast('Copying was blocked by the browser. Select the code and copy it by hand.'));
    } else if (t.dataset.useDoc) {
      if (hIndex >= 0) keepCodes();
      setCode(oneFile(PART_DOCS[t.dataset.useDoc].code + '\n'));
      commit({ load: true });
      setSide('code');
      toast('The example is in the editor. Undo brings back your previous sketch.');
    } else if (t.dataset.tagReset !== undefined) tagReset();
    else cardAction(t);
  });

  /* ---- the files of an SD card: look at them, save them, add some ---- */

  const fileDialog = $('#file-dialog');
  const cardInput = $('#card-file');
  let shownCardFile = null;              // { name, bytes } of the file in the dialog
  const selectedCard = () => { const sel = wb.selection(); return sel.parts.length === 1 && sel.parts[0].type === 'sdcard' ? sel.parts[0] : null; };
  const baseName = (path) => path.slice(path.lastIndexOf('/') + 1) || 'file';
  function saveBytes(name, bytes, type = 'application/octet-stream') {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }
  // Text when the bytes are text, otherwise the bytes in rows of sixteen.
  function fileAsText(bytes) {
    const TEXT_MAX = 400000, HEX_MAX = 16384;
    const plain = bytes.every((c) => c === 9 || c === 10 || c === 13 || c >= 32);
    if (plain) {
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes.slice(0, TEXT_MAX)));
        return { text, note: bytes.length > TEXT_MAX ? `Only the first ${fileSize(TEXT_MAX)} are shown. Save as file has all of it.` : '' };
      } catch (_) { /* not text after all */ }
    }
    const rows = [];
    for (let i = 0; i < Math.min(bytes.length, HEX_MAX); i += 16) {
      const row = bytes.slice(i, i + 16);
      rows.push(`${i.toString(16).padStart(6, '0')}  ${row.map((c) => c.toString(16).padStart(2, '0')).join(' ').padEnd(47)}  ${row.map((c) => (c >= 32 && c < 127 ? String.fromCharCode(c) : '.')).join('')}`);
    }
    return { text: rows.join('\n'), note: `This is not text, so its bytes are shown${bytes.length > HEX_MAX ? `, the first ${fileSize(HEX_MAX)} of them` : ''}.` };
  }
  function cardAction(t) {
    const part = selectedCard();
    if (!part) return;
    const d = t.dataset, fs = cardFs(part);
    const changed = () => { sim.touch(); renderInspectLiveNow(); scheduleSave(); };
    if (d.cardAdd !== undefined) { cardInput.value = ''; cardInput.click(); return; }
    if (!fs) return;
    const file = (path) => { const e = fs.files.get(path); return e && !e.dir ? e : null; };
    if (d.cardView !== undefined && file(d.cardView)) {
      const bytes = file(d.cardView).data.slice();
      const shown = fileAsText(bytes);
      shownCardFile = { name: baseName(d.cardView), bytes };
      $('#file-title').textContent = d.cardView;
      $('#file-meta').textContent = `${fileSize(bytes.length)} on the card of ${wb.labels[part.id] || 'the module'}, as it is now.`;
      $('#file-text').textContent = shown.text;
      $('#file-note').textContent = shown.note;
      showDialog(fileDialog, t.isConnected ? t : null);
      $('#file-close').focus();
    } else if (d.cardSave !== undefined && file(d.cardSave)) {
      saveBytes(baseName(d.cardSave), file(d.cardSave).data);
      toast(`Saved ${baseName(d.cardSave)}, where your browser keeps its downloads.`);
    } else if (d.cardDel !== undefined) {
      fs.drop(d.cardDel);
      changed();
    } else if (d.cardZip !== undefined) {
      const files = fs.entries().filter(([, bytes]) => bytes !== null).map(([path, bytes]) => ({ name: path.slice(1), bytes }));
      const name = `sd-card-${wb.labels[part.id] || part.id}.zip`;
      saveBytes(name, PG.zip.pack(files), 'application/zip');
      toast(`Saved as ${name}, where your browser keeps its downloads.`);
    } else if (d.cardClear !== undefined) {
      if (!window.confirm('Remove every file and folder from the card? This cannot be undone.')) return;
      for (const [path] of fs.entries()) fs.drop(path);
      changed();
    }
  }
  cardInput.addEventListener('change', () => {
    const part = selectedCard();
    const picked = [...cardInput.files];
    if (!part || !picked.length) return;
    const fs = cardFs(part, true);
    Promise.all(picked.map((f) => f.arrayBuffer().then((buf) => [f.name, new Uint8Array(buf)]))).then((list) => {
      let added = 0;
      const left = [];
      for (const [name, bytes] of list) {
        // a name the card and the page can both live with
        const clean = name.replace(/[^\x21-\x7e]|[\/\\]/g, '_').slice(0, 120) || 'file';
        if (fs.bytes + bytes.length > PG.runtime.CARD_MAX || !fs.add('/' + clean, bytes)) left.push(name);
        else added++;
      }
      sim.touch();
      renderInspectLiveNow();
      scheduleSave();
      toast(left.length
        ? `${added ? `${added} file${added === 1 ? '' : 's'} added. ` : ''}Left out: ${left.join(', ')}. The simulated card takes 16 MB, and a file cannot have the name of a folder.`
        : `${added} file${added === 1 ? ' is' : 's are'} on the card.`);
    }, () => toast('The browser could not read the file.'));
  });
  $('#file-close').addEventListener('click', closeDialog);
  $('#file-save').addEventListener('click', () => {
    if (!shownCardFile) return;
    saveBytes(shownCardFile.name, shownCardFile.bytes);
    $('#file-note').textContent = `Saved as ${shownCardFile.name}, where your browser keeps its downloads.`;
  });

  /* ---------------------------------------------------------------- */
  /* Context bar above the selection                                  */
  /* ---------------------------------------------------------------- */

  const ctxBar = $('#ctx-bar');
  const ICON = {
    rotate: '<svg viewBox="0 0 16 16" class="stroke" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.5v3h-3"/></svg>',
    copy: '<svg viewBox="0 0 16 16" class="stroke" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5v-1h-8v8h1"/></svg>',
    trash: '<svg viewBox="0 0 16 16" class="stroke" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5v-2h3v2M4.5 4.5l.6 9h5.8l.6-9M6.8 7v4M9.2 7v4"/></svg>',
    info: '<svg viewBox="0 0 16 16" class="stroke" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M8 7.2v4M8 4.8v.4"/></svg>',
    turn: '<svg viewBox="0 0 16 16" class="stroke" aria-hidden="true"><path d="M2.6 9.6a5.4 5.4 0 0 1 10.8 0M1 7.9l1.6 1.9 1.9-1.5M15 7.9l-1.6 1.9-1.9-1.5"/><circle cx="8" cy="9.6" r="1.1"/></svg>',
    code: '<svg viewBox="0 0 16 16" class="stroke" aria-hidden="true"><path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5"/></svg>',
  };

  function propControl(part, key, spec) {
    const v = part.props[key];
    const id = `prop-${key}`;
    if (spec.kind === 'select') {
      return `<label class="prop"><span>${esc(spec.label)}</span><select id="${id}" data-prop="${key}">${Object.entries(spec.options).map(([k, n]) => `<option value="${esc(k)}"${String(v) === String(k) ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>`;
    }
    if (spec.kind === 'range') {
      return `<label class="prop range"><span>${esc(spec.label)}</span><input id="${id}" data-prop="${key}" type="range" min="${spec.min}" max="${spec.max}" step="${spec.step}" value="${v}"><output>${v}${spec.unit ? ' ' + esc(spec.unit) : ''}</output></label>`;
    }
    if (spec.kind === 'text') {
      return `<label class="prop text"${spec.hint ? ` title="${esc(spec.hint)}"` : ''}><span>${esc(spec.label)}</span><input id="${id}" data-prop="${key}" type="text" maxlength="${spec.max}" size="${spec.size || 12}" value="${esc(v).replace(/"/g, '&quot;')}" spellcheck="false" autocomplete="off"></label>`;
    }
    return `<label class="prop check"><input id="${id}" data-prop="${key}" type="checkbox"${v ? ' checked' : ''}><span>${esc(spec.label)}</span></label>`;
  }

  function renderCtxBar() {
    const sel = wb.selection();
    let html = '';
    if (sel.wire) {
      html = `<span class="ctx-title">Wire</span>
        <span class="swatches" role="group" aria-label="Wire colour">${WIRE_COLORS.map((c) => `<button class="swatch${sel.wire.color === c.id ? ' on' : ''}" data-color="${c.id}" style="--c:${c.hex}" title="${c.name}" aria-label="${c.name}"></button>`).join('')}</span>
        <span class="ctx-read" id="ctx-read"></span>
        ${(sel.wire.points || []).length ? '<button class="btn small" data-do="straight">Straighten</button>' : ''}
        <button class="btn icon small" data-do="delete" title="Delete (Del)" aria-label="Delete">${ICON.trash}</button>`;
    } else if (sel.parts.length === 1) {
      const part = sel.parts[0], def = DEFS[part.type];
      // a board: which kind it is, and a way to its sketch
      const board = !isBoardPart(part) ? '' : `<label class="prop"><span>Model</span><select data-board-of="${esc(part.id)}">${BRD.LIST.map((b) => `<option value="${b.type}"${b.type === part.type ? ' selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
        ${part.id === curId ? '' : `<button class="btn small" data-do="sketch" title="Show this board's sketch in the editor, and its serial output and pins below">${ICON.code}<span>Sketch</span></button>`}`;
      html = `<span class="ctx-title"><b>${esc(wb.labels[part.id] || '')}</b> ${isBoardPart(part) ? '' : esc(def.name)}</span>
        ${board}${Object.entries(def.props).map(([k, spec]) => propControl(part, k, spec)).join('')}
        <span class="ctx-read" id="ctx-read"></span>
        ${def.fixed ? '' : `<button class="btn icon small toggle" data-do="turn" aria-pressed="${wb.turnMode ? 'true' : 'false'}" title="Turn by dragging: while this is on, dragging the part turns it on the bench instead of moving it (same as dragging with the mouse wheel held down)" aria-label="Turn by dragging">${ICON.turn}</button>
        <button class="btn icon small" data-do="rotate" title="Rotate (R)" aria-label="Rotate">${ICON.rotate}</button>
        <button class="btn icon small" data-do="duplicate" title="Duplicate (Ctrl+D)" aria-label="Duplicate">${ICON.copy}</button>
        <button class="btn icon small" data-do="delete" title="Delete (Del)" aria-label="Delete">${ICON.trash}</button>`}
        <button class="btn icon small" data-do="docs" title="What is this part?" aria-label="About this part">${ICON.info}</button>`;
    } else if (sel.parts.length > 1) {
      html = `<span class="ctx-title"><b>${sel.parts.length}</b> parts</span>
        <button class="btn icon small" data-do="rotate" title="Rotate (R)" aria-label="Rotate">${ICON.rotate}</button>
        <button class="btn icon small" data-do="duplicate" title="Duplicate (Ctrl+D)" aria-label="Duplicate">${ICON.copy}</button>
        <button class="btn icon small" data-do="delete" title="Delete (Del)" aria-label="Delete">${ICON.trash}</button>`;
    }
    ctxBar.hidden = !html;
    ctxBar.innerHTML = html;
    updateCtxRead();
  }

  // Keeps the bar's inputs in step when a value changes on the bench (knob, switch).
  function syncCtxValues(part) {
    const sel = wb.selection();
    if (sel.parts.length !== 1 || sel.parts[0] !== part) return;
    for (const input of $$('[data-prop]', ctxBar)) {
      const key = input.dataset.prop, spec = DEFS[part.type].props[key];
      if (document.activeElement === input && input.type === 'range') continue;
      if (input.type === 'checkbox') input.checked = !!part.props[key];
      else input.value = part.props[key];
      const out = input.parentElement.querySelector('output');
      if (out) out.textContent = part.props[key] + (spec.unit ? ' ' + spec.unit : '');
    }
  }

  function updateCtxRead() {
    const box = $('#ctx-read');
    if (!box) return;
    const sel = wb.selection();
    let text = '';
    if (sim.state !== 'stopped') {
      if (sel.wire) {
        const c = sim.wireCurrent.get(sel.wire.id);
        text = c ? formatAmps(Math.abs(c.avg)) : '';
      } else if (sel.parts.length === 1) {
        const p = sel.parts[0], s = sim.simOf(p);
        if (p.type === 'led' || p.type === 'irled') text = s.burned ? 'burned out' : formatAmps(s.i || 0);
        else if (p.type === 'resistor') text = formatAmps(Math.abs(s.i || 0));
        else if (DEFS[p.type].cap) text = s.burst ? 'burst' : formatVolts(s.vc || 0);
        else if (p.type === 'servo') text = Math.round(s.angle || 0) + '°';
        else if (p.type === 'buzzer' && s.freq > 0 && s.vol > 0.02) text = Math.round(s.freq) + ' Hz';
        else if (p.type === 'npn' || p.type === 'pnp') text = s.burned ? 'burned out' : formatAmps(s.ic || 0);
        else if (p.type === 'nmos') text = s.burned ? 'burned out' : formatAmps(s.id || 0);
        else if (p.type === 'diode') text = s.burned ? 'burned out' : formatAmps(s.i || 0);
        else if (p.type === 'motor') text = Math.round(Math.abs(s.rpm || 0) / 10) * 10 + ' rpm';
        else if (p.type === 'relay') text = s.on ? 'on' : 'off';
        else if (p.type === 'battery') text = formatAmps(Math.abs(s.i || 0));
      }
    }
    if (box.textContent !== text) box.textContent = text;
  }

  ctxBar.addEventListener('input', (e) => {
    const input = e.target.closest('[data-prop]');
    if (!input) return;
    const part = wb.selection().parts[0];
    if (!part) return;
    const spec = DEFS[part.type].props[input.dataset.prop];
    if (spec.kind === 'text') return;                 // a text counts when it is finished: see 'change'
    let v = input.type === 'checkbox' ? input.checked : input.value;
    if (spec.kind === 'range' || spec.number) v = Number(v);
    wb.setProp(part, input.dataset.prop, v, { commit: input.type !== 'range' });
    const out = input.parentElement.querySelector('output');
    if (out) out.textContent = v + (spec.unit ? ' ' + spec.unit : '');
  });
  ctxBar.addEventListener('change', (e) => {
    if (e.target.matches('input[type="range"]')) commit();
    else if (e.target.matches('input[type="text"][data-prop]')) {
      const part = wb.selection().parts[0];
      if (!part) return;
      const spec = DEFS[part.type].props[e.target.dataset.prop];
      e.target.value = e.target.value.replace(/[^\x20-\x7e]/g, '').slice(0, spec.max);
      wb.setProp(part, e.target.dataset.prop, e.target.value);
    } else if (e.target.dataset.boardOf) changeBoard(e.target.dataset.boardOf, e.target.value);
  });
  ctxBar.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.color) { wb.setWireColor(b.dataset.color); renderCtxBar(); return; }
    switch (b.dataset.do) {
      case 'rotate': wb.rotateSelection(); break;
      case 'turn': wb.turnMode = !wb.turnMode; renderCtxBar(); updateHint(); break;
      case 'duplicate': wb.duplicateSelection(); break;
      case 'delete': wb.deleteSelection(); break;
      case 'straight': wb.straightenWire(); renderCtxBar(); break;
      case 'docs': setSide('inspect'); break;
      case 'sketch': { const part = wb.selection().parts[0]; if (part) { setCurrent(part.id); setSide('code'); renderCtxBar(); } break; }
      default:
    }
  });

  /* ---------------------------------------------------------------- */
  /* Hint line, tooltip, toast                                        */
  /* ---------------------------------------------------------------- */

  function updateHint() {
    const hint = $('#hint');
    const sel = wb.selection();
    let text;
    if (wb.wiring) text = 'Click a pin to finish the wire · click the bench to add a bend (up to 3) · Esc cancels';
    else if (sel.wire) text = 'Drag an end to re-plug it · drag the wire to shape it · drag a + for another bend · double-click a bend to remove it';
    else if (sel.parts.length && wb.turnMode) text = 'Drag around the part to turn it · let go and it keeps the nearest quarter turn · press the turn button again to move parts normally';
    else if (sel.parts.length) text = 'Drag to move · hold the mouse wheel down and drag around the part to turn it · R rotates by 90° · Del removes';
    else if (wb.is3d) text = 'Drag from pin to pin to connect a wire · drag a plug to move it to another pin · wheel button on a part: turn it · right-drag: look around · scroll: zoom';
    else text = 'Drag from pin to pin to connect a wire · wheel button on a part: turn it · drag the bench to pan · scroll to zoom';
    hint.textContent = text;
  }

  const tip = $('#tip');
  function hideTip() { tip.hidden = true; }

  function showTip(info, e) {
    if (!info || !e) { hideTip(); return; }
    let html = '';
    if (info.kind === 'pin') {
      const part = wb.part(info.part);
      if (!part) { hideTip(); return; }
      const d = pinInfo(part, info.pin);
      const pv = sim.pinVoltage(part, info.pin);
      html = `<b>${esc(d.title)}</b>`;
      if (pv && pv.v !== null) html += `<span class="v">${formatVolts(pv.v)}${pv.floating ? ' · floating' : ''}</span>`;
      if (d.caps && d.caps.length) html += `<span class="caps">${d.caps.map((c) => esc(c.t)).join(' · ')}</span>`;
      else if (d.text && part.type !== 'breadboard') html += `<span class="caps">${esc(d.text.split('. ')[0].replace(/\.$/, ''))}</span>`;
    } else if (info.kind === 'wire') {
      const w = wb.wire(info.id);
      if (!w) { hideTip(); return; }
      html = `<b>${esc(endName(w.from))} to ${esc(endName(w.to))}</b>`;
      const c = sim.state !== 'stopped' ? sim.wireCurrent.get(w.id) : null;
      if (c) html += `<span class="v">${formatAmps(Math.abs(c.avg))}</span>`;
    }
    tip.innerHTML = html;
    tip.hidden = false;
    const wrap = $('#bench-wrap').getBoundingClientRect();
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let x = e.clientX - wrap.left + 14, y = e.clientY - wrap.top + 16;
    if (x + tw > wrap.width - 6) x = e.clientX - wrap.left - tw - 12;
    if (y + th > wrap.height - 6) y = e.clientY - wrap.top - th - 12;
    tip.style.transform = `translate(${Math.max(4, x)}px, ${Math.max(4, y)}px)`;
  }

  let toastTimer = 0;
  function hideToast() {
    clearTimeout(toastTimer);
    $('#toast').hidden = true;
  }

  function toast(text) {
    const t = $('#toast');
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 4200);
  }

  /* ---------------------------------------------------------------- */
  /* Parts palette                                                    */
  /* ---------------------------------------------------------------- */

  function renderPalette() {
    // a board is added like any other part: each one brings a sketch of its own
    let html = '<h2>Parts</h2><h3>Boards</h3><div class="pal-group">';
    for (const b of BRD.LIST) {
      html += `<button class="pal-item" data-type="${b.type}" title="${esc(`${b.name}. ${b.blurb} Click or drag to put one more board on the bench.`)}"><span class="pal-thumb">${thumbnail(b.type)}</span><span class="pal-name">${esc(b.short)}${b.is5G ? ' <small>2.4 + 5 GHz</small>' : ''}</span></button>`;
    }
    html += '</div>';
    for (const cat of CATEGORIES) {
      const types = Object.keys(DEFS).filter((t) => DEFS[t].cat === cat.id);
      if (!types.length) continue;
      html += `<h3>${esc(cat.name)}</h3><div class="pal-group">`;
      for (const t of types) {
        html += `<button class="pal-item" data-type="${t}" title="${esc(DEFS[t].blurb)}"><span class="pal-thumb">${thumbnail(t)}</span><span class="pal-name">${esc(DEFS[t].name)}</span></button>`;
      }
      html += '</div>';
    }
    $('#palette').innerHTML = html;
  }

  // Click adds a part in the middle of the bench; dragging carries it to a spot.
  $('#palette').addEventListener('pointerdown', (e) => {
    const item = e.target.closest('.pal-item');
    if (!item || !item.dataset.type || e.button !== 0 || e.pointerType === 'touch') return;
    const type = item.dataset.type;
    const sx = e.clientX, sy = e.clientY;
    let ghost = null;
    const bench = $('#bench-wrap');
    const move = (ev) => {
      if (!ghost && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
      if (!ghost) {
        ghost = document.createElement('div');
        ghost.className = 'drag-ghost';
        ghost.innerHTML = thumbnail(type);
        document.body.appendChild(ghost);
        item.dataset.dragged = '1';
      }
      ghost.style.transform = `translate(${ev.clientX - 28}px, ${ev.clientY - 28}px)`;
      const r = bench.getBoundingClientRect();
      if (ev.clientX > r.left && ev.clientX < r.right && ev.clientY > r.top && ev.clientY < r.bottom) {
        done();
        wb.beginExternalDrag(type, ev);
      }
    };
    const done = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', done);
      window.removeEventListener('pointercancel', done);
      if (ghost) ghost.remove();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', done);
    window.addEventListener('pointercancel', done);
  });
  $('#palette').addEventListener('click', (e) => {
    const item = e.target.closest('.pal-item');
    if (!item) return;
    if (!item.dataset.type) return;
    if (item.dataset.dragged) { delete item.dataset.dragged; return; }
    const part = wb.addPart(item.dataset.type);
    commit();
    if (isBoardPart(part)) { wb.fit(); boardAdded(part); }
  });

  /* ---------------------------------------------------------------- */
  /* The board on the bench                                           */
  /* ---------------------------------------------------------------- */

  // Where a wire on a pin of the old board goes on the new one: the same GPIO, or the
  // same supply. null when the new board has nothing like it.
  function samePin(from, to, pinId) {
    const h = from.PIN_BY_ID[pinId];
    if (!h || h.kind === 'nc') return null;
    if (h.kind === 'gpio') {
      const id = to.PIN_ID_BY_GPIO[h.gpio];
      return id && to.PIN_BY_ID[id] ? id : null;
    }
    const same = to.HEADER.filter((x) => x.kind === h.kind);
    const pick = same.find((x) => x.side === h.side) || same[0];
    return pick ? pick.id : null;
  }

  // Says what a board that has just come onto the bench needs.
  function boardAdded(part) {
    const name = wb.labels[part.id] || 'The new board';
    toast(`${name} is on the bench, and its own sketch is in the editor${sim.state === 'stopped' ? '' : '. Press Compile to start all boards together'}.`);
  }

  // Swaps one board for another kind. Wires follow to the pin with the same GPIO number.
  function changeBoard(id, type) {
    const esp = project.parts.find((p) => p.id === id && isBoardPart(p));
    const to = BOARDS[type];
    if (!esp || !to || esp.type === type) return;
    const from = BOARDS[esp.type];
    const wasRunning = sim.state !== 'stopped';
    if (hIndex >= 0) keepCodes();
    let moved = 0, lost = 0;
    project.wires = project.wires.filter((w) => {
      const ends = [w.from, w.to].filter((e) => e.part === id);
      if (!ends.length) return true;
      const pins = ends.map((e) => samePin(from, to, e.pin));
      if (pins.includes(null)) { lost++; return false; }
      ends.forEach((e, i) => { e.pin = pins[i]; });
      moved++;
      return true;
    });
    esp.type = type;
    esp.props = {};
    wb.setModel(project);
    wb.select({ parts: [id] });
    commit();
    if (wb.boardCount < 2) wb.fit();
    renderInspect();
    if (wasRunning) run();
    const wires = !moved && !lost ? '' : ` ${moved ? `${moved === 1 ? 'One wire' : moved + ' wires'} moved to the same pin on the new board` : 'No wire could be kept'}${lost ? `${moved ? ', ' : '; '}${lost === 1 ? 'one was' : lost + ' were'} removed because the ${to.short} has no such pin` : ''}.`;
    toast(`${wb.boardCount > 1 ? wb.labels[id] : 'The board'} is now the ${to.name}.${wires} The GPIO numbers are different: check the ones in ${wb.boardCount > 1 ? 'its' : 'your'} sketch. Undo brings the old board back.`);
  }

  // The current board, or its kind, has changed: everything that lists its pins follows.
  let shownBoard = null, shownChip = null;
  function showBoard() {
    const chip = cur();
    if (!chip) return;
    if (chip !== shownChip) {
      // another board: its pins are other pins, even where the numbers are the same
      shownChip = chip;
      scope.hidden.clear();
      scope.menuKey = '';
      if (consoleTab === 'pins') renderPins();
    }
    const b = chip.board;
    if (b === shownBoard) return;
    shownBoard = b;
    GPIOS = b.gpios;
    scope.gpios = GPIOS.map((h) => h.gpio);
    const ref = $('#ref-pinout');
    if (ref) { ref.innerHTML = pinoutTable(b); $('#ref-board').textContent = b.name; }
    if (consoleTab === 'pins') renderPins();
  }

  // The bench has changed: boards may have come, gone or become another kind.
  function syncBoards() {
    const list = boards();
    for (const [i, b] of list.entries()) if (!sketches.has(b.id)) sketches.set(b.id, oneFile(freshSketch('ESP' + (i + 1))));
    for (const chip of sim.chipList) sim.setBreakpoints(chip, breakList(chip.id));
    for (const id of [...compileErrors.keys()]) if (!sim.chip(id)) compileErrors.delete(id);
    for (const id of [...fwErrors.keys()]) if (!sim.chip(id)) fwErrors.delete(id);
    if (!sim.chip(curId) && list.length) {
      // the board whose sketch was in the editor is gone: its text is kept in case Undo brings it back
      leaveFile();
      curId = list[0].id;
      showSketch();
    } else {
      const was = shownBoard;
      showBoard();
      if (shownBoard !== was) checkCode();
      renderBoardPick();
    }
    inspectKey = '';
    stateChanged = true;
  }

  /* ---------------------------------------------------------------- */
  /* Compile, Stop and the toolbar                                    */
  /* ---------------------------------------------------------------- */

  $('#btn-run').addEventListener('click', run);
  $('#btn-stop').addEventListener('click', stop);
  $('#btn-resume').addEventListener('click', togglePause);
  $('#btn-step').addEventListener('click', () => step('over'));
  $('#btn-into').addEventListener('click', () => step('into'));
  $('#btn-out').addEventListener('click', () => step('out'));
  $('#speed').addEventListener('change', (e) => { sim.speed = Number(e.target.value) || 1; });
  $('#btn-undo').addEventListener('click', undo);
  $('#btn-redo').addEventListener('click', redo);
  $('#zoom-in').addEventListener('click', () => wb.zoomBy(1.25));
  $('#zoom-out').addEventListener('click', () => wb.zoomBy(0.8));
  $('#zoom-fit').addEventListener('click', () => wb.fit());
  $('#btn-flow').addEventListener('click', (e) => {
    wb.showFlow = !wb.showFlow;
    e.currentTarget.setAttribute('aria-pressed', String(wb.showFlow));
  });
  $('#btn-sound').addEventListener('click', (e) => {
    const on = !audio.enabled;
    if (on && !audio.enable()) { toast('This browser does not offer audio output.'); return; }
    if (!on) audio.disable();
    e.currentTarget.setAttribute('aria-pressed', String(on));
  });
  $('#btn-theme').addEventListener('click', () => {
    const root = document.documentElement;
    const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    root.dataset.theme = dark ? 'light' : 'dark';
    try { localStorage.setItem(STORE_KEY + ':theme', root.dataset.theme); } catch (_) { /* optional */ }
  });
  $('#code-reset').addEventListener('click', () => {
    const original = exampleFiles(exampleId, curId);
    if (original === null) return;
    if (hIndex >= 0) keepCodes();
    setCode(original);
    commit({ load: true });
    toast('Sketch reset. Undo brings back your version.');
  });
  $('#code-status').addEventListener('click', (e) => {
    const b = e.target.closest('[data-line]');
    if (b) jumpTo(b.dataset.file, Number(b.dataset.line));
  });

  function updateStatus() {
    const chip = cur();
    const state = curState();
    const st = compileErrors.size && sim.state === 'stopped' ? 'error' : state;
    const box = $('#status');
    box.dataset.state = st;
    $('b', box).textContent = { stopped: 'Stopped', running: 'Running', paused: 'Paused', crashed: 'Crashed', sleeping: 'Deep sleep', error: [...compileErrors.values()].every((e) => e.firmware) ? 'No firmware' : 'Compile error' }[st];
    let detail = '';
    if (state === 'sleeping' && chip.sleep) {
      const sl = chip.sleep;
      const parts = [];
      if (sl.leftUs !== null) parts.push(`wakes in ${Math.max(0, sl.leftUs / 1e6).toFixed(1)} s`);
      if (sl.ext0) parts.push(`${sl.leftUs !== null ? 'or ' : 'wakes '}when GPIO${sl.ext0.pin} goes ${sl.ext0.level ? 'HIGH' : 'LOW'}`);
      detail = parts.join(' ') || 'nothing set to wake it';
    } else if (chip && chip.rt && state !== 'stopped') {
      const t = chip.rt.t / 1e6;
      detail = t < 100 ? t.toFixed(1) + ' s' : Math.round(t) + ' s';
      if (chip.stopped && state === 'paused') detail = `${chip.lineText(chip.stopped.line)} · ${detail}`;
      if (state === 'running' && sim.realSpeed < sim.speed * 0.8) detail += ` · ${sim.realSpeed.toFixed(2)}× real time`;
    }
    $('span', box).textContent = detail;
    $('#debug').hidden = sim.state !== 'paused';      // the debugger buttons, next to Compile
    // stepping goes by the lines of a sketch: a board that runs firmware can only be continued
    const noStep = !!(chip && chip.image);
    for (const id of ['btn-step', 'btn-into', 'btn-out']) {
      const b = $('#' + id);
      if (b.disabled !== noStep) { b.disabled = noStep; b.title = noStep ? 'Not available for firmware: stepping goes by the lines of a sketch' : b.dataset.title; }
    }
    $('#btn-stop').disabled = sim.state === 'stopped';
    $('#bench').classList.toggle('live', sim.state !== 'stopped');
  }

  /* ---------------------------------------------------------------- */
  /* Resizable panels                                                 */
  /* ---------------------------------------------------------------- */

  const app = $('#app');
  function splitter(handle, cssVar, measure, limits) {
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      handle.classList.add('dragging');
      const move = (ev) => {
        const [lo, hi] = limits();
        app.style.setProperty(cssVar, Math.round(Math.max(lo, Math.min(hi, measure(ev)))) + 'px');
      };
      const up = () => {
        handle.classList.remove('dragging');
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
        try { localStorage.setItem(STORE_KEY + ':layout', JSON.stringify({ side: app.style.getPropertyValue('--side-w'), con: app.style.getPropertyValue('--con-h') })); } catch (_) { /* optional */ }
        editor.paint();
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });
    handle.addEventListener('dblclick', () => { app.style.removeProperty(cssVar); });
  }
  splitter($('#split-side'), '--side-w', (e) => window.innerWidth - e.clientX, () => [300, Math.max(300, window.innerWidth - 420)]);
  splitter($('#split-console'), '--con-h', (e) => window.innerHeight - e.clientY, () => [90, Math.max(90, window.innerHeight - 260)]);
  try {
    const layout = JSON.parse(localStorage.getItem(STORE_KEY + ':layout') || 'null');
    if (layout && /^\d+px$/.test(layout.side) && parseInt(layout.side, 10) < window.innerWidth - 380) app.style.setProperty('--side-w', layout.side);
    if (layout && /^\d+px$/.test(layout.con) && parseInt(layout.con, 10) < window.innerHeight - 240) app.style.setProperty('--con-h', layout.con);
  } catch (_) { /* optional */ }

  /* ---------------------------------------------------------------- */
  /* Share and Import                                                 */
  /* ---------------------------------------------------------------- */

  const shareDialog = $('#share-dialog');
  const importDialog = $('#import-dialog');
  const downloadDialog = $('#download-dialog');
  const dialogs = [shareDialog, importDialog, downloadDialog, $('#file-dialog')];
  const dialogOpen = () => dialogs.some((d) => !d.hidden);
  let dialogFrom = null;                 // the button that opened the dialog gets the focus back
  function showDialog(dialog, from) {
    for (const d of dialogs) d.hidden = true;
    dialogFrom = from;
    dialog.hidden = false;
  }
  function closeDialog() {
    for (const d of dialogs) d.hidden = true;
    if (dialogFrom) dialogFrom.focus();
    dialogFrom = null;
  }
  for (const d of dialogs) d.addEventListener('pointerdown', (e) => { if (e.target === d) closeDialog(); });

  // Share: the bench as a link, as text and as a file. All three hold the same thing.
  let shareLink = '';
  $('#btn-share').addEventListener('click', () => {
    const data = exportProject();
    shareLink = '';
    $('#share-text').value = JSON.stringify(data);
    $('#share-link').value = '';
    $('#share-copy-link').disabled = true;
    $('#share-note').textContent = '';
    $('#share-msg').textContent = '';
    $('#share-where').textContent = storage.describe();
    const withFw = boards().filter((b) => usesFirmware(b.id) && fwInfo.get(b.id).hash);
    $('#share-firmware').textContent = withFw.length
      ? `${withFw.map((b) => `${wb.labels[b.id] || 'The board'} runs the firmware file ${fwInfo.get(b.id).name}`).join(', ')}. Firmware files are not part of what is shared here: send ${withFw.length > 1 ? 'them' : 'the file'} along, to be loaded in the Code tab on the other side.`
      : '';
    if (cardParts().some((p) => cardFs(p) && cardFs(p).files.size > 1)) {
      $('#share-firmware').textContent += (withFw.length ? ' ' : '') + (data.cards
        ? 'The files on the SD card are part of it.'
        : 'The SD card holds more than 256 KB of files, so they are not part of what is shared: send the ones that matter along.');
    }
    showDialog(shareDialog, $('#btn-share'));
    $('#share-copy-link').focus();
    storage.link(data).then((link) => {
      shareLink = link;
      $('#share-link').value = link;
      $('#share-copy-link').disabled = false;
      $('#share-copy-link').focus();
      $('#share-note').textContent = location.protocol === 'file:'
        ? 'This page was opened from a folder, so the link only works on this computer. For somebody else, send the file or the text, or paste the link into Import on their side.'
        : link.length > LONG_LINK ? 'This is a long link, and some chat and mail programs cut long links short. The file always arrives whole.' : '';
    }, () => { $('#share-note').textContent = 'The link could not be made. The text and the file hold the same bench.'; });
  });
  $('#share-close').addEventListener('click', closeDialog);
  $('#share-link').addEventListener('focus', (e) => e.target.select());
  const copyFrom = (field, text, done) => copyText(text).then(
    () => { $('#share-msg').textContent = done; },
    () => { field.focus(); field.select(); $('#share-msg').textContent = 'The browser blocked copying. It is selected: press Ctrl+C.'; },
  );
  $('#share-copy-link').addEventListener('click', () => { if (shareLink) copyFrom($('#share-link'), shareLink, 'Link copied to the clipboard.'); });
  $('#share-copy-text').addEventListener('click', () => copyFrom($('#share-text'), $('#share-text').value, 'Text copied to the clipboard.'));
  $('#share-file').addEventListener('click', () => {
    const name = 'blinkbench-' + (exampleId || 'bench') + '.json';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([$('#share-text').value], { type: 'application/json' }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    $('#share-msg').textContent = `Saved as ${name}, where your browser keeps its downloads.`;
  });

  // Download: the sketch files of the boards as one .zip archive, a folder for each board.
  // A board that is unticked stays unticked until the page is reloaded.
  const downloadSkip = new Set();        // ids of the boards whose files are left out
  let downloadSets = [];                 // what the list offers: [{ id, label, folder, files: [{ name, text }] }]

  // The folders the archive would hold. As the Arduino IDE wants it, the sketch itself is
  // named after its folder: ESP1/ESP1.ino. Its other files keep their names.
  function downloadFolders() {
    const codes = allCodes();
    const taken = new Set();
    return boards().map((b) => {
      const label = wb.labels[b.id] || 'ESP';
      const files = codes[b.id];
      const others = new Set(files.slice(1).map((f) => f.name.toLowerCase()));
      const base = label.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^[_-]+/, '') || 'board';
      let folder = base;
      for (let n = 2; taken.has(folder.toLowerCase()) || others.has(folder.toLowerCase() + '.ino'); n++) folder = base + '_' + n;
      taken.add(folder.toLowerCase());
      return {
        id: b.id, label, folder, type: BOARDS[b.type].name,
        files: files.map((f, i) => ({ name: folder + '/' + (i ? f.name : folder + '.ino'), text: f.code })),
      };
    });
  }

  function renderDownload() {
    const picked = downloadSets.filter((s) => !downloadSkip.has(s.id));
    const count = picked.reduce((n, s) => n + s.files.length, 0);
    $('#download-list').innerHTML = downloadSets.map((s) => {
      const on = !downloadSkip.has(s.id);
      return `<li class="${on ? '' : 'off'}"><label><input type="checkbox" data-board="${esc(s.id)}"${on ? ' checked' : ''}>`
        + `<span class="dl-board"><b>${esc(s.label)}</b> ${esc(s.type)}</span>`
        + `<span class="dl-files">${s.files.map((f) => esc(f.name)).join('<br>')}</span></label></li>`;
    }).join('') || '<li class="none">There is no board on the bench.</li>';
    const go = $('#download-go');
    go.disabled = !count;
    go.textContent = count ? `Download ${count} ${count === 1 ? 'file' : 'files'}` : 'Download';
    const withFw = picked.filter((s) => usesFirmware(s.id) && fwInfo.get(s.id).hash);
    $('#download-note').textContent = withFw.length
      ? `${withFw.map((s) => `${s.label} runs the firmware file ${fwInfo.get(s.id).name}`).join(', ')}. The archive holds the sketch of ${withFw.length > 1 ? 'these boards' : 'this board'}, not the firmware file.`
      : '';
  }

  $('#btn-download').addEventListener('click', () => {
    downloadSets = downloadFolders();
    for (const id of [...downloadSkip]) if (!downloadSets.some((s) => s.id === id)) downloadSkip.delete(id);
    $('#download-msg').textContent = '';
    renderDownload();
    showDialog(downloadDialog, $('#btn-download'));
    ($('#download-go').disabled ? $('#download-close') : $('#download-go')).focus();
  });
  $('#download-list').addEventListener('change', (e) => {
    const id = e.target.dataset.board;
    if (!id) return;
    if (e.target.checked) downloadSkip.delete(id); else downloadSkip.add(id);
    $('#download-msg').textContent = '';
    renderDownload();
    const box = $$('#download-list input').find((el) => el.dataset.board === id);
    if (box) box.focus();
  });
  $('#download-close').addEventListener('click', closeDialog);
  $('#download-go').addEventListener('click', () => {
    const picked = downloadSets.filter((s) => !downloadSkip.has(s.id));
    if (!picked.length) return;
    const name = 'blinkbench-' + (exampleId || 'bench') + '.zip';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([PG.zip.pack(picked.flatMap((s) => s.files))], { type: 'application/zip' }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    $('#download-msg').textContent = `Saved as ${name}, where your browser keeps its downloads.`;
  });

  // Import: a share link, the text of a bench, or a file with that text in it.
  $('#btn-import').addEventListener('click', () => {
    $('#import-text').value = '';
    $('#import-msg').textContent = '';
    showDialog(importDialog, $('#btn-import'));
    $('#import-text').focus();
  });
  $('#import-close').addEventListener('click', closeDialog);
  // Reads a bench out of a link or text and puts it on the bench. Resolves to what is
  // wrong with it, or to null when it is on the bench.
  function importText(text, message) {
    if (!String(text).trim()) return Promise.resolve('Nothing to import yet. Paste a share link or the text of a bench, or choose a file.');
    return storage.parse(text).then((data) => {
      const problem = validProject(data);
      if (problem) return problem;
      openProject(data, message);
      return null;
    }, () => (storage.hasLink(text)
      ? 'That link is not complete. It may have been cut short on the way: ask for the file instead.'
      : 'That is not a share link and not the text of a bench. Paste all of it and try again.'));
  }
  const importFrom = (text) => importText(text, 'Bench imported. Undo brings back the previous bench.').then((problem) => {
    if (problem) $('#import-msg').textContent = problem;
    else closeDialog();
  });
  $('#import-go').addEventListener('click', () => importFrom($('#import-text').value));
  $('#import-pick').addEventListener('click', () => $('#import-file').click());
  $('#import-file').addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';                  // the same file can be chosen again
    if (!file) return;
    if (file.size > 4e6) { $('#import-msg').textContent = 'That file is too big to be a bench.'; return; }
    file.text().then(importFrom, () => { $('#import-msg').textContent = 'The file could not be read.'; });
  });

  // A share link that was opened, or pasted into the address bar of the open page. The
  // bench comes out of the address again, so a reload does not undo what is changed after.
  function openLink() {
    if (!storage.hasLink(location.hash)) return;
    const hash = location.hash;
    try { window.history.replaceState(null, '', location.pathname + location.search); } catch (_) { /* the address just keeps it */ }
    importText(hash, 'Opened the shared bench. Undo brings back the bench you had before.').then((problem) => {
      if (problem) toast(problem);
      else { closeDialog(); run(); }
    });
  }
  window.addEventListener('hashchange', openLink);

  function emptyBench() {
    const board = cur() ? cur().board : BOARDS[BRD.DEFAULT];
    openProject({
      parts: [{ id: 'esp', type: board.type, x: 0, y: 0, rot: 0, props: {} }], wires: [], example: null,
      code: freshSketch('the ' + board.short),
    }, 'Empty bench. Add parts from the list on the left. Undo brings back the previous bench.');
  }

  function openProject(data, message) {
    if (hIndex >= 0) keepCodes();
    stop();
    exampleId = exampleOf(data);
    place(data.parts, data.wires, codesOf(data), data.scale, data.firmware, data.cards, data.tags);
    wb.fit();
    renderExampleList();
    renderInspect();
    clearSerial(true);
    if (message) toast(message);
  }

  /* ---------------------------------------------------------------- */
  /* Keyboard                                                         */
  /* ---------------------------------------------------------------- */

  window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key === 'Enter') { e.preventDefault(); run(); return; }
    if (dialogOpen()) { if (e.key === 'Escape') closeDialog(); return; }
    // the debugger keys work from anywhere, the editor included
    if (e.key === 'F8' && (sim.state === 'running' || sim.state === 'paused')) { e.preventDefault(); togglePause(); return; }
    if (e.key === 'F10' && sim.state === 'paused') { e.preventDefault(); step('over'); return; }
    if (e.key === 'F11' && sim.state === 'paused') { e.preventDefault(); step(e.shiftKey ? 'out' : 'into'); return; }
    const t = e.target;
    if (t.closest && t.closest('input, textarea, select, [contenteditable]')) return;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (mod && key === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (mod && key === 'y') { e.preventDefault(); redo(); return; }
    if (mod && key === 'd') { e.preventDefault(); wb.duplicateSelection(); return; }
    if (mod || e.altKey) return;
    switch (key) {
      case 'Delete': case 'Backspace': if (wb.deleteSelection()) e.preventDefault(); break;
      case 'r': wb.rotateSelection(); break;
      case 'Escape': wb.cancelWiring(); wb.select({}); showViewNote(false); break;
      case 'f': wb.fit(); break;
      case 'v': toggleViewMode(); break;
      case '+': case '=': wb.zoomBy(1.25); break;
      case '-': wb.zoomBy(0.8); break;
      case 'ArrowLeft': e.preventDefault(); wb.nudge(-1, 0); break;
      case 'ArrowRight': e.preventDefault(); wb.nudge(1, 0); break;
      case 'ArrowUp': e.preventDefault(); wb.nudge(0, -1); break;
      case 'ArrowDown': e.preventDefault(); wb.nudge(0, 1); break;
      default:
    }
  });

  /* ---------------------------------------------------------------- */
  /* Frame loop                                                       */
  /* ---------------------------------------------------------------- */

  let last = performance.now();
  let slow = 0;
  let execTick = 0;
  let shownStop = null;

  function frame(now) {
    const dt = Math.min(100, now - last);
    last = now;
    try {
      sim.frame(dt);
      wb.frame(dt);
    } catch (err) {
      // a fault in the simulator must not freeze the page
      console.error(err);
      sim.stop();
      toast('The simulator hit an internal error and stopped. Press Compile to start again.');
      stateChanged = true;
    }
    flushSerial();

    audio.update(sim, project.parts);

    // a sketch has just stopped at a breakpoint or after a step: show that board and the line
    const hit = sim.state === 'paused' ? sim.chipList.find((c) => c.stopped) : null;
    if (hit && hit.stopped !== shownStop) {
      setCurrent(hit.id);
      showFile(hit.where(hit.stopped.line).file);
      if (sideTab !== 'code') setSide('code');
      stateChanged = true;
    }
    shownStop = hit ? hit.stopped : null;

    const chip = cur(), state = curState();
    if (consoleTab === 'scope') scope.draw(chip || NO_CHIP);
    else if (consoleTab === 'plotter') plotter.draw(chip || NO_CHIP);
    net.update(consoleTab === 'network');

    if (sideTab === 'code') {
      // a place in the running sketch is a line of the editor only when it is in the file shown there
      const here = (pos) => { const at = pos ? chip.where(pos) : null; return at && at.file === shownFile.get(curId) ? at.line : null; };
      const pausedAt = state === 'paused' && chip.rt ? here(chip.stopped ? chip.stopped.line : chip.rt.L) : null;
      editor.setStopLine(pausedAt);
      if (pausedAt || ++execTick % 4 === 0) {
        editor.setExecLine(here(state === 'running' || state === 'paused' ? chip.rt && chip.rt.L : state === 'crashed' ? chip.crashLine : state === 'sleeping' && chip.sleep ? chip.sleep.line : null));
      }
    }

    slow += dt;
    if (stateChanged || slow > 200) {
      if (stateChanged) updateCodeStatus();
      stateChanged = false;
      slow = 0;
      updateStatus();
      refreshProblems(false);
      updateCtxRead();
      renderInspectLiveNow();
      watchCards();
      if (sideTab === 'code') renderVars();
      if (consoleTab === 'pins') renderPins();
    }
    requestAnimationFrame(frame);
  }

  /* ---------------------------------------------------------------- */
  /* Boot                                                             */
  /* ---------------------------------------------------------------- */

  try {
    const theme = localStorage.getItem(STORE_KEY + ':theme');
    if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
    const baud = Number(localStorage.getItem(STORE_KEY + ':baud'));
    if ([...$('#serial-baud').options].some((o) => Number(o.value) === baud)) setMonitorBaud(baud, false);
  } catch (_) { /* optional */ }

  renderPalette();
  const refPane = $('#pane-reference');
  refPane.innerHTML = renderReference(BOARDS[BRD.DEFAULT]);
  bindReference(refPane);

  const saved = (hot && hot.project) || stored;
  const savedOk = saved && !validProject(saved);
  if (savedOk) {
    exampleId = exampleOf(saved);
    place(saved.parts, saved.wires, codesOf(saved), saved.scale, saved.firmware, saved.cards, saved.tags);
    renderExampleList();
    renderInspect();
    run();
  } else {
    loadExample(DEFAULT_EXAMPLE, { quiet: true });
  }
  if (hot && hot.side && $(`[data-side="${hot.side}"]`)) setSide(hot.side);
  renderCtxBar();
  updateHint();
  updateUndoButtons();
  setConsole('serial');
  openLink();

  // the bench has no size until layout has happened
  requestAnimationFrame(() => { wb.fit(); requestAnimationFrame(frame); });
  let lastSize = '';
  new ResizeObserver(() => {
    const r = $('#bench-wrap').getBoundingClientRect();
    const size = Math.round(r.width) + 'x' + Math.round(r.height);
    if (lastSize && size !== lastSize && history.length <= 1) wb.fit();
    lastSize = size;
  }).observe($('#bench-wrap'));

  // handy in the browser console: playground.sim, playground.bench
  window.playground = { sim, bench: wb, editor, export: exportProject, show: setCurrent };

  if (window.claude && window.claude.hot && window.claude.hot.snapshot) {
    window.claude.hot.snapshot(() => ({ project: exportProject(), side: sideTab }));
  }
  window.addEventListener('pagehide', () => { clearTimeout(saveTimer); storage.save(exportProject()); });
}

// Reading the saved bench takes a moment (the cookie is compressed), so the app starts after it.
// The firmware files that bench names are fetched from the browser's storage first as well.
function boot(hot) {
  storage.load().then((stored) => stored, () => null).then((stored) => {
    const saved = (hot && hot.project) || stored;
    const fw = saved && saved.firmware && typeof saved.firmware === 'object' ? saved.firmware : {};
    const hashes = [...new Set(Object.values(fw).map((f) => f && f.hash).filter((h) => typeof h === 'string'))];
    const kept = new Map();
    const fetched = hashes.map((hash) => PG.firmware.store.get(hash)
      .then((rec) => (rec ? PG.firmware.load(rec.bytes, rec.name) : null))
      .then((r) => { if (r && r.ok && r.image.hash === hash) kept.set(hash, r.image); }, () => {}));
    return Promise.all(fetched).then(() => {
      // files no board of the saved bench names any more are forgotten
      if (saved) PG.firmware.store.prune(new Set(hashes));
      start(hot || {}, stored, kept);
    });
  });
}

if (window.claude && window.claude.hot && window.claude.hot.ready) window.claude.hot.ready(boot);
else boot((window.claude && window.claude.hot && window.claude.hot.data) || {});

})(globalThis.PG = globalThis.PG || {});
