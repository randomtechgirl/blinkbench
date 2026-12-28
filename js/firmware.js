// firmware.js
// Runs firmware that was compiled to WebAssembly with the Blinkbench SDK (the sdk folder)
// on a board, in place of a sketch. The .wasm file is one module with no JavaScript of
// its own: everything it needs from the outside is an import, and every import is one
// of the functions a sketch calls (runtime.js, netlib.js).
//
// An import says in its name what it is and what it takes:
//
//   module "bb"     the Arduino side. A call here costs simulated time and may wait.
//     f.pinMode|v(ii)               a plain function:      rt.f.pinMode(a, b)
//     o.WiFi.status|i()             a method of an object: rt.o.WiFi.status()
//     u.begin|v(iuiii)              a serial port; the first argument picks Serial, Serial1 or Serial2
//     new.WiFiUDP|h()               makes an object and returns a handle for it
//     m.WiFiUDP.begin|i(hi)         a method of such an object; the first argument is the handle
//     x.uart_write|i(ib)            one of the few calls with glue of its own (EXTRA below)
//   module "bbrt"   housekeeping of the SDK itself: no time passes, nothing waits.
//
//   after the bar: the result, then the arguments.
//     v nothing   i int   u unsigned   d double   z bool   s text   l text, one byte per character
//     b bytes in (pointer, length; the function gets both)   B bytes in (the function gets the array only)
//     o / O the same for bytes that come back   m six bytes of a MAC address, or NULL
//     h handle of an object   p IPv4 address as a number   k0..k3 a callback of the firmware
//
// Calls that wait (delay(), a connect(), a read with a timeout) are generators on this
// side. The firmware cannot be paused in the middle of a call by itself, so it is built
// with Asyncify: the import starts an unwind, the firmware returns to here with its call
// stack saved in its own memory, the generator runs on from frame to frame, and then the
// firmware is rewound to the same place and gets the result. The same happens when a
// board has used up its time for a frame, so a firmware that polls a pin in a loop
// without ever waiting still shares the clock with the other boards.

(function (PG) {
'use strict';

const { Runtime, SketchCrash, cstr } = PG.runtime;
const BRD = PG.board;

const ABI = 1;                    // what the SDK and this file agree on; the firmware carries its number
const MAX_BYTES = 8 * 1048576;    // browsers start a module on the page itself only up to this size
const DATA_BYTES = 65536;         // room for one saved call stack
const FRAME_MS = 10;              // real time a board may take per animation frame before its clock jumps
const BLOCK_CYCLES = 5;           // --cpu-time: processor cycles one basic block is counted as
const enc = new TextEncoder();
const dec = new TextDecoder();
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

// Something is wrong with the file or with the way it is used. The message is for the Problems tab.
class FirmwareError extends Error {
  constructor(message) { super(message); this.name = 'FirmwareError'; }
}

/* ------------------------------------------------------------------ */
/* What an import is                                                  */
/* ------------------------------------------------------------------ */

// 'i(sk0)' -> { ret: 'i', args: ['s', 'k0'] }, or null
function parseSig(text) {
  const m = /^([viudzslhp])\(([iudzsbBoOmhpk0-9]*)\)$/.exec(text);
  if (!m) return null;
  const args = [];
  for (let i = 0; i < m[2].length; i++) {
    const c = m[2][i];
    if (c === 'k') { args.push('k' + m[2][++i]); if (!/^k[0-3]$/.test(args[args.length - 1])) return null; } else if (/\d/.test(c)) return null; else args.push(c);
  }
  return { ret: m[1], args };
}

// _ZN3Foo3barEv -> Foo::bar, for symbols the linker left undefined
function demangle(name) {
  const m = /^_ZN?K?/.exec(name);
  if (!m) return name;
  const parts = [];
  let at = m[0].length;
  for (;;) {
    const n = /^\d+/.exec(name.slice(at));
    if (!n) break;
    at += n[0].length;
    parts.push(name.slice(at, at + Number(n[0])));
    at += Number(n[0]);
  }
  return parts.length ? parts.join('::') : name;
}

// One import of a module, taken apart. `label` is how messages name it.
function describe(imp) {
  const d = { module: imp.module, name: imp.name, kind: imp.kind, type: 'other', label: `${imp.module}.${imp.name}` };
  if (imp.kind !== 'function') return d;
  if (imp.module === 'bbrt') { d.type = 'rt'; return d; }
  if (imp.module === 'wasi_snapshot_preview1') { d.type = 'wasi'; d.label = imp.name + '() of the C library'; return d; }
  if (imp.module === 'env') { d.type = 'env'; d.label = demangle(imp.name) + '()'; return d; }
  if (imp.module !== 'bb') return d;
  const bar = imp.name.indexOf('|');
  const path = (bar < 0 ? imp.name : imp.name.slice(0, bar)).split('.');
  d.sig = bar < 0 ? null : parseSig(imp.name.slice(bar + 1));
  d.type = 'api';
  d.target = path[0];
  d.path = path.slice(1);
  const [a, b] = d.path;
  d.label = { f: `${a}()`, o: `${a}.${b}()`, u: `Serial.${a}()`, m: `${a}::${b}()`, new: `the ${a} class`, x: (EXTRA[a] && EXTRA[a].label) || `${a}()` }[d.target] || d.label;
  return d;
}

/* ------------------------------------------------------------------ */
/* Calls with glue of their own                                       */
/* ------------------------------------------------------------------ */

const latin1 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return s; };
const ipBytes = (text) => Uint8Array.from(String(text).split('.').map((x) => Number(x) & 255));

// name -> { label, call(fw, ...arguments) }. raw: the import is built by hand.
const EXTRA = {
  // Bytes out of a serial port. The monitor shows them as text; a wire to another board carries them as they are.
  uart_write: {
    label: 'Serial.write()',
    call(fw, port, bytes) {
      const rt = fw.rt, u = rt.uarts[port];
      if (!u) return 0;
      if (!u.begun) { u.writeText(''); return 0; }      // says once that begin() is missing
      rt.t += (bytes.length * 1e7) / u.baud;
      if (!u.port) rt.host.serialWrite(fw.utf8(port).decode(bytes, { stream: true }));
      if (u.txPin >= 0) rt.host.uartSend(u, latin1(bytes));
      return bytes.length;
    },
  },
  // Text for a display: one character per byte, as an HD44780 or the GFX font takes it.
  text: {
    label: 'print() on a display',
    call(fw, obj, bytes) { if (obj && obj.writeText) obj.writeText(latin1(bytes)); return bytes.length; },
  },
  hostByName: {
    label: 'WiFi.hostByName()',
    *call(fw, name, out) {
      const box = { k: 'String', v: '' };
      const ok = yield* fw.rt.o.WiFi.hostByName(name, box);
      if (ok) out.set(ipBytes(box.v));
      return ok;
    },
  },
  esp_now_peer: {
    label: 'esp_now_add_peer()',
    call(fw, modify, mac, channel, ifidx, encrypt) {
      const peer = { peer_addr: mac || new Uint8Array(6), channel, ifidx, encrypt };
      return modify ? fw.rt.f.esp_now_mod_peer(peer) : fw.rt.f.esp_now_add_peer(peer);
    },
  },
  rf24_available: {
    label: 'RF24::available()',
    call(fw, radio, out) {
      const box = { k: 'u8', v: 0 };
      const any = radio.available(box);
      out[0] = box.v;
      return any;
    },
  },
  // --cpu-time: so many basic blocks have run since the last call.
  cpu: {
    label: 'the processor time of a build with --cpu-time',
    raw(fw) {
      const rt = fw.rt;
      const us = BLOCK_CYCLES / rt.board.cpu.mhz;
      return (blocks) => {
        if (fw.mode === 2) return fw.resume();
        if (rt.inISR) { fw.isrGuard(); return undefined; }
        if (fw.tick(blocks * us, true) && fw.cur) return fw.unwind({ value: undefined, finish: () => undefined });
        return undefined;
      };
    },
  },
};

/* ------------------------------------------------------------------ */
/* The C library                                                      */
/* ------------------------------------------------------------------ */

// What the C library of the firmware asks its host for (WASI). printf() ends up in
// fd_write and goes to the serial monitor, as it does on the UART of a real board.
function wasi(fw) {
  const rt = fw.rt;
  const zero2 = (a, b) => { const m = fw.u32(); m[a >> 2] = 0; m[b >> 2] = 0; return 0; };
  return {
    fd_write(fd, iov, count, written) {
      const u8 = fw.u8(), u32 = fw.u32();
      let total = 0, text = '';
      for (let i = 0; i < count; i++) {
        const ptr = u32[(iov >> 2) + i * 2], len = u32[(iov >> 2) + i * 2 + 1];
        if (fd === 1 || fd === 2) text += fw.utf8('c' + fd).decode(u8.subarray(ptr, ptr + len), { stream: true });
        total += len;
      }
      if (text) { rt.t += total * 87; rt.host.serialWrite(text); }     // 115200 baud
      fw.u32()[written >> 2] = total;
      return 0;
    },
    fd_read(fd, iov, count, got) { fw.u32()[got >> 2] = 0; return 0; },
    fd_close: () => 0,
    fd_seek: () => 70,
    fd_sync: () => 0,
    fd_fdstat_get(fd, out) { const u8 = fw.u8(); u8.fill(0, out, out + 24); u8[out] = 2; return 0; },
    environ_sizes_get: zero2,
    environ_get: () => 0,
    args_sizes_get: zero2,
    args_get: () => 0,
    clock_res_get(id, out) { new DataView(fw.mem.buffer).setBigUint64(out, 1000n, true); return 0; },
    clock_time_get(id, precision, out) { new DataView(fw.mem.buffer).setBigUint64(out, BigInt(Math.floor(rt.t)) * 1000n, true); return 0; },
    random_get(ptr, len) { const u8 = fw.u8(); for (let i = 0; i < len; i++) u8[ptr + i] = Math.floor(Math.random() * 256); return 0; },
    proc_exit(code) { throw new SketchCrash('abort() was called', `The firmware ended itself with exit(${code}). Firmware has nowhere to return to: on a real board this is a reset.`); },
  };
}

// The few things the C library of Emscripten asks for by name.
function env(fw) {
  const rt = fw.rt;
  const abort = () => { throw new SketchCrash('abort() was called', 'The firmware called abort(). A failed assert() does that too; what it printed last is in the serial monitor.'); };
  return {
    emscripten_notify_memory_growth() {},
    emscripten_get_now: () => rt.t / 1000,
    emscripten_date_now: () => rt.t / 1000,
    _abort_js: abort,
    abort,
    __assert_fail(cond, file, line, func) {
      throw new SketchCrash('assert failed', `The firmware stopped at assert(${fw.cstr(cond)}) in ${fw.cstr(func)}(), ${fw.cstr(file)} line ${line}.`);
    },
  };
}

/* ------------------------------------------------------------------ */
/* A file that was loaded                                             */
/* ------------------------------------------------------------------ */

// A short name for the content of a file: its size and two 53-bit sums. It only has to
// tell one build from the next, so nothing cryptographic is needed (and crypto.subtle is
// not there for every page that is opened from a folder).
function fingerprint(bytes) {
  const sum = (seed) => {
    let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < bytes.length; i++) {
      h1 = Math.imul(h1 ^ bytes[i], 2654435761);
      h2 = Math.imul(h2 ^ bytes[i], 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
  };
  return bytes.length.toString(16) + '-' + sum(1) + sum(2);
}

// What kind of file this is when it is not WebAssembly, in words.
function guessKind(bytes, name) {
  const head = latin1(bytes.subarray(0, 4));
  if (bytes[0] === 0xE9) return 'It looks like an image for the flash memory of a real ESP32 (a .bin file). That is machine code for the chip, which this simulator does not run.';
  if (head === '\x7fELF') return 'It is an ELF file: machine code for a real processor, which this simulator does not run.';
  if (head === 'PK\x03\x04') return 'It is a ZIP archive. Unpack it and load the .wasm file inside.';
  if (/\.(ino|c|cc|cpp|h|hpp)$/i.test(name || '')) return 'It is source code. A sketch goes into the editor; firmware has to be built into a .wasm file first.';
  if (/\.(js|mjs|html)$/i.test(name || '')) return 'It is the JavaScript or HTML that Emscripten writes next to a .wasm file in its default mode. Firmware for Blinkbench is the single .wasm file the SDK build makes.';
  return 'It is not a WebAssembly file.';
}

let probeRt = null;
// A runtime nobody runs: only there to ask which functions exist.
function probe() {
  if (!probeRt) probeRt = new Runtime({ board: BRD.BOARDS[BRD.DEFAULT] });
  return probeRt;
}

// The function of the simulator an import stands for, or null when there is none.
function resolve(rt, d) {
  const [a, b] = d.path;
  const own = (o, k) => (o !== null && o !== undefined && typeof o[k] === 'function' ? o[k] : null);
  switch (d.target) {
    case 'f': return Object.prototype.hasOwnProperty.call(rt.f, a) ? own(rt.f, a) : null;
    case 'o': return Object.prototype.hasOwnProperty.call(rt.o, a) ? own(rt.o[a], b) : null;
    case 'u': return own(rt.uarts[0], a);
    case 'm': return Object.prototype.hasOwnProperty.call(rt.cls, a) ? own(rt.cls[a].prototype, b) : null;
    case 'new': return Object.prototype.hasOwnProperty.call(rt.cls, a) ? rt.cls[a] : null;
    case 'x': return Object.prototype.hasOwnProperty.call(EXTRA, a) ? EXTRA[a] : null;
    default: return null;
  }
}

const RT_NAMES = new Set(['take|v(ii)', 'release|v(i)']);
const NEEDED = ['memory', 'bb_setup', 'bb_loop', 'bb_event', 'bb_alloc', 'bb_free'];
const ASYNCIFY = ['asyncify_start_unwind', 'asyncify_stop_unwind', 'asyncify_start_rewind', 'asyncify_stop_rewind'];

// Reads a .wasm file. Resolves to { ok: true, image } or { ok: false, error }, never rejects.
// An image is the compiled module with what is known about it; it can run on any number
// of boards at once, each with a memory of its own.
//   image.notes     [{ level, message }] things to say in the Problems tab while it runs
//   image.missing   labels of the functions it imports that the simulator does not have
async function load(buffer, name) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const file = String(name || 'firmware.wasm').replace(/[^\x20-\x7e]/g, '?').slice(0, 120);
  const fail = (message) => ({ ok: false, error: message });
  if (!bytes.length) return fail(`${file} is empty.`);
  if (latin1(bytes.subarray(0, 4)) !== '\0asm') {
    return fail(`${file} is not firmware this page can run. ${guessKind(bytes, file)} Build the project with the Blinkbench SDK (the sdk folder, build.py) and load the .wasm file it writes.`);
  }
  if (bytes.length > MAX_BYTES) return fail(`${file} is ${(bytes.length / 1048576).toFixed(1)} MB. A browser starts WebAssembly on the page itself only up to 8 MB, and a board is restarted that way with every reset.`);
  let module;
  try { module = await WebAssembly.compile(bytes); } catch (e) {
    return fail(`${file} starts like a WebAssembly file, but the browser cannot read it: ${e.message}. The file may be cut short, or built with a feature this browser does not have.`);
  }
  const imports = WebAssembly.Module.imports(module).map(describe);
  const exports = new Map(WebAssembly.Module.exports(module).map((e) => [e.name, e.kind]));

  let meta = null;
  for (const section of WebAssembly.Module.customSections(module, 'blinkbench')) {
    try { meta = JSON.parse(dec.decode(section).replace(/\0+$/, '')); } catch (_) { /* not ours */ }
  }
  const ours = imports.some((d) => d.module === 'bb' || d.module === 'bbrt');
  if (!meta || typeof meta !== 'object' || (!ours && !exports.has('bb_setup'))) {
    const glue = imports.some((d) => d.module === 'env' && /^(invoke_|emscripten_|__syscall)/.test(d.name)) || exports.has('main') || exports.has('_start') || exports.has('__main_argc_argv');
    return fail(`${file} is WebAssembly, but it was not built with the Blinkbench SDK${glue ? ': it is a program for Emscripten\u2019s own JavaScript loader, or one with a main() function' : ''}. Firmware for this page includes the headers of the sdk folder, has setup() and loop(), and is linked by sdk/build.py or the CMake preset.`);
  }
  if (meta.abi !== ABI) {
    return fail(`${file} was built with ${Number(meta.abi) > ABI ? 'a newer' : 'an older'} Blinkbench SDK (interface ${String(meta.abi).slice(0, 8)}) than this page understands (interface ${ABI}). Take the page and the sdk folder from the same copy of Blinkbench and build again.`);
  }
  const lost = NEEDED.filter((n) => !exports.has(n));
  if (lost.length) {
    return fail(`${file} does not export ${lost.join(', ')}. ${lost.includes('bb_setup') || lost.includes('bb_loop') ? 'The firmware needs a setup() and a loop() function, and the file sdk/src/blinkbench.cpp has to be part of the build.' : 'The file sdk/src/blinkbench.cpp has to be part of the build.'}`);
  }
  if (ASYNCIFY.some((n) => !exports.has(n))) {
    return fail(`${file} was linked without Asyncify, so calls such as delay() could not wait. Link it with the options sdk/build.py uses (-sASYNCIFY and -sASYNCIFY_IMPORTS=bb.*).`);
  }
  const foreign = imports.filter((d) => d.kind !== 'function');
  if (foreign.length) {
    return fail(`${file} wants to be given its ${foreign.map((d) => `${d.kind} (${d.module}.${d.name})`).join(' and ')} from outside. Firmware for this page brings its own: link it with the options sdk/build.py uses.`);
  }

  const board = typeof meta.board === 'string' && BRD.BOARDS[meta.board] ? meta.board : null;
  const image = {
    name: file, size: bytes.length, hash: fingerprint(bytes), module, imports,
    board, sdk: String(meta.sdk || '').replace(/[^\w.+-]/g, '').slice(0, 20), cpuTime: !!meta.cpuTime,
    rtc: exports.has('bb_rtc'), notes: [], missing: [],
  };

  // every function it wants from outside has to be one this page has
  const rt = probe(), sys = { wasi: wasi({ rt }), env: env({ rt }) };
  const unknown = [], odd = [];
  for (const d of imports) {
    let ok;
    if (d.type === 'api') {
      ok = !!d.sig && !!resolve(rt, d);
      if (ok && d.target === 'new' && d.sig.ret !== 'h') ok = false;
      if (ok && d.target === 'm' && d.sig.args[0] !== 'h') ok = false;
      if (ok && d.target === 'u' && d.sig.args[0] !== 'i') ok = false;
    } else if (d.type === 'rt') ok = RT_NAMES.has(d.name);
    else if (d.type === 'wasi' || d.type === 'env') ok = typeof sys[d.type][d.name] === 'function';
    else ok = false;
    d.known = ok;
    if (ok) continue;
    (d.type === 'api' || d.type === 'rt' ? unknown : odd).push(d.label);
  }
  image.missing = [...new Set([...unknown, ...odd])];
  const list = (names) => { const u = [...new Set(names)]; return u.slice(0, 12).join(', ') + (u.length > 12 ? ` and ${u.length - 12} more` : ''); };
  if (unknown.length) {
    image.notes.push({ level: 'warn', message: `${file} uses ${unknown.length === 1 ? 'a function' : 'functions'} this version of Blinkbench does not have: ${list(unknown)}. It was built with a newer SDK than this page, or it declares imports of its own. It runs until it calls ${unknown.length === 1 ? 'it' : 'one of them'}.` });
  }
  if (odd.length) {
    image.notes.push({ level: 'warn', message: `${file} was linked with ${odd.length === 1 ? 'a function' : 'functions'} that nothing provides: ${list(odd)}. Only what the SDK headers declare exists here: no FreeRTOS, no ESP-IDF drivers, no files. It runs until it calls ${odd.length === 1 ? 'it' : 'one of them'}.` });
  }
  return { ok: true, image };
}

/* ------------------------------------------------------------------ */
/* A firmware that is running on a board                              */
/* ------------------------------------------------------------------ */

class Machine {
  constructor(image, rt, chip) {
    this.image = image;
    this.rt = rt;
    this.chip = chip;
    this.objs = [null];           // handle -> object of the simulator; 0 is no object
    this.spare = [];              // handles that are free again
    this.callbacks = new Map();
    this.decoders = new Map();
    this.text = new Uint8Array(0);    // the text the last call returned, until the firmware has fetched it
    this.mode = 0;                // 0 running, 1 unwinding, 2 rewinding
    this.cur = null;              // the call into the firmware that is innermost right now
    this.pool = [];
    this.calls = 0;
    this.isrCalls = 0;
    this.frameEnd = Infinity;
    this.dead = false;

    let instance;
    try { instance = new WebAssembly.Instance(image.module, this.imports()); } catch (e) {
      throw new FirmwareError(`${image.name} could not be started: ${e.message}`);
    }
    this.ex = instance.exports;
    this.mem = this.ex.memory;
    this._u8 = new Uint8Array(this.mem.buffer);
    this._u32 = new Uint32Array(this.mem.buffer);

    // RTC_DATA_ATTR variables live in one stretch of memory, which is kept through deep sleep
    if (image.rtc) {
      const from = this.ex.bb_rtc(0) >>> 0, to = this.ex.bb_rtc(1) >>> 0;
      if (to > from) {
        const kept = rt.rtcMem && rt.rtcMem.$fw;
        if (kept && kept.length === to - from) this.u8().set(kept, from);
        rt.rtcSave = () => ({ $fw: this.u8().slice(from, to) });
      }
    }
  }

  /* ---- memory ---- */

  u8() { if (this._u8.buffer !== this.mem.buffer) this._u8 = new Uint8Array(this.mem.buffer); return this._u8; }
  u32() { if (this._u32.buffer !== this.mem.buffer) this._u32 = new Uint32Array(this.mem.buffer); return this._u32; }
  cstr(ptr) {
    const u8 = this.u8();
    let end = u8.indexOf(0, ptr);
    if (end < 0) end = u8.length;
    return dec.decode(u8.subarray(ptr, end));
  }
  // decoders that keep the first bytes of a character that was cut in two by a write
  utf8(key) {
    let d = this.decoders.get(key);
    if (!d) { d = new TextDecoder(); this.decoders.set(key, d); }
    return d;
  }

  handle(obj) {
    const h = this.spare.length ? this.spare.pop() : this.objs.length;
    this.objs[h] = obj;
    return h;
  }

  /* ---- time ---- */

  // The firmware has used some simulated time. True: its turn is over for now.
  // weighed: the caller counts real work, so the time itself is its cost.
  tick(us, weighed) {
    const rt = this.rt;
    rt.t += us;
    if (rt.events.length && rt.events[0].t <= rt.t) rt.advanceTo(rt.t);
    if (rt.irqCheck) rt.pollInterrupts();
    rt.budget -= weighed ? 64 : 1;
    if (rt.budget <= 0 || ((++this.calls & 255) === 0 && now() > this.frameEnd)) {
      // out of real time for this frame: the clock jumps, so that it keeps step with the wall
      rt.budget = 0;
      if (rt.t < rt.frameTarget) rt.advanceTo(rt.frameTarget);
      return true;
    }
    return rt.t >= rt.frameTarget;
  }

  isrGuard() {
    if (++this.isrCalls > 500000) throw new SketchCrash('Interrupt wdt timeout on CPU1', `${this.rt.isrWhat ? this.rt.isrWhat[0].toUpperCase() + this.rt.isrWhat.slice(1) : 'A callback'} of the firmware ran for too long. It must return at once: set a flag there and do the work in loop().`);
  }

  /* ---- calls into the firmware ---- */

  // Calls a function of the firmware and sees it through to its end, however often it
  // has to wait on the way. A generator: it yields whenever the board's turn is over.
  *invoke(fn, a, b, c, d, e) {
    if (this.dead) return undefined;
    const lv = this.pool.pop() || { data: this.ex.bb_alloc(DATA_BYTES), pending: null, resume: null };
    if (!lv.data) throw new SketchCrash('out of memory', 'The firmware has no memory left for the simulator to save its call stack in.');
    const call = () => {
      const outer = this.cur;
      this.cur = lv;
      try { return fn(a, b, c, d, e); } catch (err) { this.dead = true; throw err; } finally { this.cur = outer; }
    };
    let ret = call();
    while (this.mode === 1) {
      this.mode = 0;
      this.ex.asyncify_stop_unwind();
      const p = lv.pending;
      lv.pending = null;
      yield;
      this.calls = 255;           // look at the real clock with the very next call
      const value = p.gen ? yield* p.gen : p.value;
      lv.resume = () => p.finish(value);
      this.mode = 2;
      this.ex.asyncify_start_rewind(lv.data);
      ret = call();
    }
    this.pool.push(lv);
    return ret;
  }

  // An import asks to wait: the firmware returns to invoke() with its stack saved.
  unwind(p) {
    const lv = this.cur, m = this.u32();
    lv.pending = p;
    m[lv.data >> 2] = lv.data + 8;
    m[(lv.data >> 2) + 1] = lv.data + DATA_BYTES;
    this.mode = 1;
    this.ex.asyncify_start_unwind(lv.data);
    return 0;
  }

  // The firmware is back at the import it waited in: here is the result.
  resume() {
    this.mode = 0;
    this.ex.asyncify_stop_rewind();
    const f = this.cur.resume;
    this.cur.resume = null;
    return f();
  }

  // What every call of the Arduino side ends with: r is what the simulator's function
  // returned, finish turns it into what the firmware gets.
  settle(r, finish) {
    const rt = this.rt;
    if (r !== null && typeof r === 'object' && typeof r.next === 'function' && typeof r[Symbol.iterator] === 'function') {
      const first = r.next();
      if (first.done) r = first.value;
      else if (rt.inISR || !this.cur) {
        // inside an interrupt handler or a timer function nothing can wait
        let s, n = 0;
        while (!(s = r.next()).done) if (++n > 200000) throw new SketchCrash('Task watchdog got triggered', 'A callback of the firmware waited for something that never came.');
        r = s.value;
      } else return this.unwind({ gen: r, finish });
    }
    if (rt.inISR) { this.isrGuard(); return finish(r); }
    if (this.tick(1) && this.cur) return this.unwind({ value: r, finish });
    return finish(r);
  }

  /* ---- callbacks: the simulator calls a function of the firmware ---- */

  // kind 0: void(), 1: a WiFi event, 2: an ESP-NOW message came, 3: an ESP-NOW message was sent
  callback(kind, id) {
    const key = kind * 1e9 + id;
    let fn = this.callbacks.get(key);
    if (fn) return fn;
    const fw = this;
    const pack = [null, wifiEvent, nowReceived, nowSent][kind];
    fn = function* (...args) {
      if (fw.dead) return;
      if (fw.rt.inISR) fw.isrCalls = 0;
      let block = 0, a = 0, b = 0, c = 0;
      if (pack) {
        const data = pack(args);
        block = fw.ex.bb_alloc(data.bytes.length || 1);
        if (!block) return;
        fw.u8().set(data.bytes, block);
        [a, b, c] = data.args(block);
      }
      yield* fw.invoke(fw.ex.bb_event, kind, id, a, b, c);
      if (block && !fw.dead) fw.ex.bb_free(block);
    };
    this.callbacks.set(key, fn);
    return fn;
  }

  /* ---- imports ---- */

  imports() {
    const out = {};
    const sys = { wasi: wasi(this), env: env(this) };
    for (const d of this.image.imports) {
      if (!out[d.module]) out[d.module] = {};
      let fn = null;
      if (d.known) {
        if (d.type === 'api') fn = this.api(d);
        else if (d.type === 'rt') fn = this.internal(d.name);
        else fn = sys[d.type][d.name];
      }
      out[d.module][d.name] = fn || (() => {
        throw new SketchCrash('IllegalInstruction', `The firmware called ${d.label}, which Blinkbench does not provide. The Reference tab lists what firmware can use.`);
      });
    }
    return out;
  }

  internal(name) {
    if (name === 'take|v(ii)') return (ptr, cap) => { this.u8().set(this.text.length > cap ? this.text.subarray(0, cap) : this.text, ptr); };
    if (name === 'release|v(i)') return (h) => { if (h > 0 && h < this.objs.length && this.objs[h] !== null) { this.objs[h] = null; this.spare.push(h); } };
    return null;
  }

  // One import of the Arduino side, as the function the firmware calls.
  api(d) {
    const fw = this, rt = this.rt;
    const [a, b] = d.path;
    const found = resolve(rt, d);
    if (d.target === 'x' && found.raw) return found.raw(this);
    const first = d.target === 'u' || d.target === 'm' ? 1 : 0;       // the argument that says which object
    const plan = d.sig.args.slice(first), ret = d.sig.ret;
    const gone = () => { throw new SketchCrash('LoadProhibited', `The firmware called ${d.label} on an object that does not exist (any more).`); };
    let call;
    switch (d.target) {
      case 'f': call = (self, args) => found.apply(rt.f, args); break;
      case 'o': { const obj = rt.o[a]; call = (self, args) => found.apply(obj, args); break; }
      case 'u': call = (self, args) => { const u = rt.uarts[self]; return u ? u[a](...args) : gone(); }; break;
      case 'm': call = (self, args) => { const o = fw.objs[self]; return o && typeof o[b] === 'function' ? o[b](...args) : gone(); }; break;
      case 'new': call = (self, args) => new found(rt, ...args); break;
      default: call = (self, args) => found.call(fw, ...args);
    }

    const convert = (v) => {
      switch (ret) {
        case 'v': return undefined;
        case 'z': return v ? 1 : 0;
        case 'd': return typeof v === 'number' ? v : Number(v) || 0;
        case 's': fw.text = enc.encode(typeof v === 'string' ? v : v === null || v === undefined ? '' : cstr(v)); return fw.text.length;
        case 'l': { const s = typeof v === 'string' ? v : ''; const t = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) t[i] = s.charCodeAt(i) & 255; fw.text = t; return t.length; }
        case 'h': return v !== null && typeof v === 'object' ? fw.handle(v) : 0;
        case 'p': { const q = typeof v === 'string' ? v.split('.') : []; return q.length === 4 ? ((q[0] & 255) | ((q[1] & 255) << 8) | ((q[2] & 255) << 16) | ((q[3] & 255) << 24)) : 0; }
        default: return typeof v === 'number' ? v : v === true ? 1 : Number(v) || 0;
      }
    };

    return function (...w) {
      if (fw.mode === 2) return fw.resume();
      const u8 = fw.u8();
      const args = [];
      let outs = null;
      let i = first;
      for (const t of plan) {
        const x = w[i++];
        switch (t) {
          case 'i': case 'd': args.push(x); break;
          case 'u': args.push(x >>> 0); break;
          case 'z': args.push(x !== 0); break;
          case 's': args.push(x ? fw.cstr(x) : null); break;
          case 'h': args.push(x ? fw.objs[x] : undefined); break;
          case 'p': args.push(PG.netlib.ip4(x >>> 0)); break;
          case 'm': args.push(x ? u8.slice(x, x + 6) : null); break;
          case 'b': case 'B': case 'o': case 'O': {
            const n = w[i++] >>> 0;
            const arr = u8.slice(x, x + n);
            args.push(arr);
            if (t === 'b' || t === 'o') args.push(n);
            if (t === 'o' || t === 'O') (outs || (outs = [])).push([arr, x]);
            break;
          }
          default: args.push(x ? fw.callback(Number(t[1]), x) : null);
        }
      }
      const r = call(first ? w[0] : null, args);
      const finish = outs
        ? (v) => { const mem = fw.u8(); for (const [arr, ptr] of outs) mem.set(arr, ptr); return convert(v); }
        : convert;
      return fw.settle(r, finish);
    };
  }
}

/* ---- what a callback is handed, as bytes in the firmware's memory ---- */

const macOf = (m) => (m && m.length >= 6 ? m : new Uint8Array(6));

// (event id, info) of WiFi.onEvent(). One flat record for every kind of event; the SDK
// turns it into the union the real core has (see sdk/include/WiFi.h).
function wifiEvent([id, info]) {
  const out = new Uint8Array(64), dv = new DataView(out.buffer);
  const i = info || {};
  const net = i.wifi_sta_connected || i.wifi_sta_disconnected;
  if (net) {
    const ssid = enc.encode(String(net.ssid || '')).subarray(0, 32);
    out.set(ssid, 0);
    out[33] = ssid.length;
    out.set(macOf(net.bssid).subarray(0, 6), 34);
    out[40] = net.channel || 0;
    out[41] = net.authmode || 0;
    out[42] = net.reason || 0;
    dv.setInt8(43, Math.max(-128, Math.min(0, Math.round(net.rssi || 0))));
  }
  const ip = i.got_ip && i.got_ip.ip_info;
  if (ip) { dv.setUint32(44, ip.ip.addr, true); dv.setUint32(48, ip.netmask.addr, true); dv.setUint32(52, ip.gw.addr, true); }
  const sta = i.wifi_ap_staconnected || i.wifi_ap_stadisconnected || i.wifi_ap_staipassigned;
  if (sta) {
    out.set(macOf(sta.mac).subarray(0, 6), 34);
    dv.setUint16(56, sta.aid || 0, true);
    if (sta.ip) dv.setUint32(44, sta.ip.addr, true);
  }
  if (i.wifi_scan_done) dv.setUint16(58, i.wifi_scan_done.number || 0, true);
  return { bytes: out, args: (p) => [id, p, 0] };
}

// (address, data, length) of an ESP-NOW receive function
function nowReceived([addr, data]) {
  const out = new Uint8Array(16 + data.length), dv = new DataView(out.buffer);
  out.set(macOf(addr.src_addr || addr).subarray(0, 6), 0);
  out.set(macOf(addr.des_addr || addr).subarray(0, 6), 6);
  dv.setInt8(12, Math.max(-128, Math.min(0, Math.round((addr.rx_ctrl && addr.rx_ctrl.rssi) || 0))));
  out[13] = (addr.rx_ctrl && addr.rx_ctrl.channel) || 0;
  out.set(data, 16);
  return { bytes: out, args: (p) => [p, p + 16, data.length] };
}

// (address, status) of an ESP-NOW send function
function nowSent([addr, status]) {
  const out = new Uint8Array(8);
  out.set(macOf(addr).subarray(0, 6), 0);
  return { bytes: out, args: (p) => [p, status, 0] };
}

/* ------------------------------------------------------------------ */
/* The program of a board that runs firmware                          */
/* ------------------------------------------------------------------ */

// What sim.js runs in place of a compiled sketch: start-up, setup() once, loop() for ever.
function* program(image, rt, chip) {
  const fw = new Machine(image, rt, chip);
  rt.fw = fw;
  if (fw.ex._initialize) yield* fw.invoke(fw.ex._initialize);
  yield* fw.invoke(fw.ex.bb_setup);
  rt.returned();
  for (;;) {
    yield* fw.invoke(fw.ex.bb_loop);
    rt.returned();
    if (fw.tick(1)) yield;
  }
}

// A new animation frame: so much real time is there for this board.
function frameStart(rt) { if (rt.fw) rt.fw.frameEnd = now() + FRAME_MS; }

// The names of the firmware's functions an error passed through, innermost first.
function trace(e) {
  const out = [];
  for (const line of String((e && e.stack) || '').split('\n')) {
    if (!/wasm-function\[|wasm:\/\//.test(line)) continue;
    let m = /^\s*at (.+?) \((?:[^()]*wasm[^()]*)\)\s*$/.exec(line) || /^(.*?)@.*wasm-function\[\d+\]/.exec(line);
    let name = m ? m[1].trim() : '';
    if (!name) { m = /wasm-function\[(\d+)\]/.exec(line); if (m) name = 'function ' + m[1]; }
    name = name.replace(/^.*\.wasm\./, '').replace(/\(.*$/, '');
    // what the SDK puts around the firmware's own functions is not named
    if (name === 'bb_setup' || name === 'bb_loop') name = name.slice(3);
    if (!name || /^(bb_event|_initialize|__wasm_call_ctors|std::__2::function|std::__2::__function)/.test(name)) continue;
    if (out[out.length - 1] !== name) out.push(name);
    if (out.length >= 6) break;
  }
  return out;
}

// What a crash of the firmware means: { serial, message }.
function explain(e) {
  let reason = 'LoadProhibited', message;
  const text = String((e && e.message) || e);
  if (e instanceof SketchCrash) { reason = e.reason; message = e.message; }
  else if (e instanceof FirmwareError) { reason = 'the firmware did not start'; message = e.message; }
  else if (e instanceof RangeError || /call stack/i.test(text)) {
    reason = 'Stack overflow';
    message = 'Stack overflow: a function of the firmware keeps calling itself, or the calls are nested too deeply.';
  } else if (/unreachable/.test(text)) {
    reason = 'abort() was called';
    message = 'The firmware stopped itself: abort(), a failed assert(), or an error the C++ library can only report by ending the program (firmware is built without exceptions). What it printed last is in the serial monitor.';
  } else if (/out of bounds/.test(text)) {
    reason = 'LoadProhibited';
    message = 'The firmware read or wrote memory it does not have: a pointer that points nowhere, or an index far outside its array.';
  } else if (/divide by zero|remainder by zero/.test(text)) {
    reason = 'IntegerDivideByZero';
    message = 'Division by zero. On a real ESP32 this resets the board.';
  } else if (/null function|signature mismatch|table index|indirect call/.test(text)) {
    reason = 'InstrFetchProhibited';
    message = 'The firmware called through a function pointer that is NULL, or that points at a function of another type.';
  } else if (/integer overflow|not representable|invalid conversion/.test(text)) {
    reason = 'IllegalInstruction';
    message = `A calculation of the firmware has no result that fits its type (${text}).`;
  } else message = `The firmware ran into an error the simulator has no words for: ${text}`;
  const where = trace(e);
  if (where.length) message += ` It happened in ${where[0]}()${where.length > 1 ? ', called from ' + where.slice(1).map((n) => n + '()').join(', from ') : ''}.`;
  return { serial: `Guru Meditation Error: Core  1 panic'ed (${reason}). Exception was unhandled.\n`, message };
}

/* ------------------------------------------------------------------ */
/* Keeping the files                                                  */
/* ------------------------------------------------------------------ */

// A .wasm file is far too big for a cookie, and local storage takes text only and about
// five megabytes of it. So the files go into IndexedDB, which stores bytes as they are and
// also works for a page that was opened from a folder. The bench itself (storage.js) only
// remembers the fingerprint and the name of each board's file.
const DB = 'blinkbench', STORE = 'firmware';
const store = {
  state: 'unknown',             // unknown | ok | blocked

  open() {
    return new Promise((done, fail) => {
      let req;
      try { req = indexedDB.open(DB, 1); } catch (e) { fail(e); return; }
      req.onupgradeneeded = () => { req.result.createObjectStore(STORE, { keyPath: 'hash' }); };
      req.onsuccess = () => done(req.result);
      req.onerror = () => fail(req.error);
      req.onblocked = () => fail(new Error('blocked'));
    });
  },

  async run(mode, work) {
    const db = await this.open();
    try {
      return await new Promise((done, fail) => {
        const tx = db.transaction(STORE, mode);
        const req = work(tx.objectStore(STORE));
        tx.oncomplete = () => done(req ? req.result : undefined);
        tx.onerror = tx.onabort = () => fail(tx.error);
      });
    } finally { db.close(); }
  },

  // Resolves to true when the file is kept. Never rejects.
  async put(image, bytes) {
    try {
      await this.run('readwrite', (s) => s.put({ hash: image.hash, name: image.name, size: image.size, time: Date.now(), bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }));
      this.state = 'ok';
      return true;
    } catch (_) { this.state = 'blocked'; return false; }
  },

  // Resolves to { name, bytes } or null. Never rejects.
  async get(hash) {
    try {
      const rec = await this.run('readonly', (s) => s.get(hash));
      this.state = 'ok';
      return rec && rec.bytes ? { name: rec.name, bytes: new Uint8Array(rec.bytes) } : null;
    } catch (_) { this.state = 'blocked'; return null; }
  },

  // Forgets every file that is not in `keep` (a Set of fingerprints).
  async prune(keep) {
    try {
      const keys = await this.run('readonly', (s) => s.getAllKeys());
      const old = keys.filter((k) => !keep.has(k));
      if (old.length) await this.run('readwrite', (s) => { for (const k of old) s.delete(k); return null; });
    } catch (_) { /* nothing to tidy up */ }
  },
};

/* ------------------------------------------------------------------ */
/* What the SDK offers                                                */
/* ------------------------------------------------------------------ */

// The functions and classes that the headers of the sdk folder declare, for the Reference
// tab: [header, object or class ('' for plain functions), names]. Made from the headers;
// when a header changes, this list and the one in the README change with it.
const SUPPORTED = [
  ["Arduino.h", "", ["constrain", "radians", "degrees", "sq", "lowByte", "highByte", "bitRead", "bitSet", "bitClear", "bitToggle", "bitWrite", "bit", "digitalPinToInterrupt", "pinMode", "digitalWrite", "digitalRead", "analogRead", "analogReadMilliVolts", "analogReadResolution", "analogSetAttenuation", "analogSetPinAttenuation", "analogWrite", "analogWriteResolution", "analogWriteFrequency", "dacWrite", "touchRead", "rgbLedWrite", "neopixelWrite", "ledcSetup", "ledcAttachPin", "ledcAttach", "ledcWrite", "ledcWriteTone", "ledcRead", "ledcChangeFrequency", "ledcDetachPin", "ledcDetach", "noTone", "delay", "delayMicroseconds", "millis", "micros", "yield", "attachInterrupt", "attachInterruptArg", "detachInterrupt", "noInterrupts", "interrupts", "shiftOut", "randomSeed", "getCpuFrequencyMhz", "setCpuFrequencyMhz", "temperatureRead", "noToneOrTone", "map", "tone", "pulseIn", "pulseInLong", "random", "makeWord", "isAlpha", "isAlphaNumeric", "isAscii", "isControl", "isDigit", "isGraph", "isHexadecimalDigit", "isLowerCase", "isPrintable", "isPunct", "isSpace", "isUpperCase", "isWhitespace", "min", "max"]],
  ["WString.h", "String", ["reserve", "isEmpty", "clear", "concat", "compareTo", "equals", "equalsIgnoreCase", "startsWith", "endsWith", "charAt", "setCharAt", "getBytes", "toCharArray", "c_str", "begin", "end", "indexOf", "lastIndexOf", "substring", "replace", "remove", "toLowerCase", "toUpperCase", "trim", "toInt", "toFloat", "toDouble"]],
  ["Print.h", "Print", ["write", "availableForWrite", "flush", "getWriteError", "clearWriteError", "printf", "vprintf", "print", "println"]],
  ["Stream.h", "Stream", ["available", "read", "peek", "setTimeout", "find", "findUntil", "parseInt", "parseFloat", "readBytes", "readBytesUntil", "readString", "readStringUntil"]],
  ["HardwareSerial.h", "Serial, Serial1, Serial2", ["begin", "end", "setPins", "updateBaudRate", "baudRate", "setDebugOutput", "setRxBufferSize", "setTxBufferSize", "available", "read", "peek", "flush", "availableForWrite", "write", "setTimeout", "parseInt", "parseFloat", "readString", "readStringUntil"]],
  ["IPAddress.h", "IPAddress", ["fromString", "toString", "printTo"]],
  ["Esp.h", "ESP", ["restart", "getFreeHeap", "getHeapSize", "getMinFreeHeap", "getMaxAllocHeap", "getChipModel", "getChipRevision", "getChipCores", "getCpuFreqMHz", "getFlashChipSize", "getSdkVersion", "getEfuseMac"]],
  ["esp_system.h", "", ["esp_restart", "esp_get_free_heap_size", "esp_random"]],
  ["esp_sleep.h", "", ["esp_sleep_enable_ext0_wakeup", "esp_deep_sleep_start", "esp_sleep_get_wakeup_cause", "esp_sleep_enable_timer_wakeup", "esp_deep_sleep"]],
  ["driver/rtc_io.h", "", ["rtc_gpio_pullup_en", "rtc_gpio_pullup_dis", "rtc_gpio_pulldown_en", "rtc_gpio_pulldown_dis"]],
  ["WiFi.h", "WiFi", ["mode", "getMode", "enableSTA", "enableAP", "begin", "status", "isConnected", "waitForConnectResult", "disconnect", "reconnect", "setAutoReconnect", "getAutoReconnect", "setSleep", "getSleep", "persistent", "config", "localIP", "subnetMask", "gatewayIP", "dnsIP", "broadcastIP", "networkID", "macAddress", "getHostname", "setHostname", "psk", "SSID", "RSSI", "channel", "BSSIDstr", "BSSID", "setTxPower", "getTxPower", "getBand", "getBandMode", "setBandMode", "scanNetworks", "scanComplete", "scanDelete", "encryptionType", "softAP", "softAPConfig", "softAPdisconnect", "softAPIP", "softAPBroadcastIP", "softAPSubnetMask", "softAPmacAddress", "softAPgetStationNum", "softAPSSID", "softAPgetHostname", "softAPsetHostname", "hostByName", "onEvent", "removeEvent"]],
  ["WiFiClient.h", "WiFiClient", ["connect", "stop", "connected", "available", "read", "peek", "flush", "clear", "write", "setTimeout", "setNoDelay", "readStringUntil", "readString", "readBytes", "remoteIP", "remotePort", "localIP", "localPort"]],
  ["WiFiServer.h", "WiFiServer", ["begin", "accept", "available", "hasClient", "end", "close", "stop", "setNoDelay"]],
  ["WiFiUdp.h", "WiFiUDP", ["begin", "stop", "beginPacket", "endPacket", "write", "parsePacket", "available", "read", "peek", "flush", "clear", "remoteIP", "remotePort"]],
  ["WebServer.h", "WebServer", ["begin", "close", "stop", "handleClient", "on", "onNotFound", "send", "sendHeader", "uri", "method", "arg", "argName", "args", "hasArg", "header", "hasHeader", "collectHeaders", "clientIP"]],
  ["HTTPClient.h", "HTTPClient", ["begin", "end", "addHeader", "setTimeout", "setConnectTimeout", "setReuse", "setUserAgent", "collectHeaders", "GET", "POST", "PUT", "sendRequest", "getString", "getSize", "header", "hasHeader", "connected", "errorToString"]],
  ["esp_now.h", "", ["esp_now_init", "esp_now_del_peer", "esp_now_is_peer_exist", "esp_now_send", "esp_now_deinit", "esp_now_register_recv_cb", "esp_now_register_send_cb", "esp_now_unregister_recv_cb", "esp_now_unregister_send_cb", "esp_now_add_peer", "esp_now_mod_peer"]],
  ["esp_wifi.h", "", ["esp_wifi_set_channel", "esp_wifi_set_promiscuous", "esp_wifi_set_ps", "esp_wifi_set_max_tx_power", "esp_wifi_get_mac"]],
  ["esp_mac.h", "", ["esp_read_mac"]],
  ["esp_err.h", "", ["esp_err_to_name"]],
  ["Wire.h", "Wire", ["begin", "setPins", "end", "setClock", "beginTransmission", "endTransmission", "requestFrom", "write", "available", "read", "peek", "flush"]],
  ["SPI.h", "SPI", ["begin", "end", "setFrequency", "setDataMode", "setBitOrder", "setClockDivider", "beginTransaction", "endTransaction", "transfer", "transfer16"]],
  ["Preferences.h", "Preferences", ["begin", "end", "clear", "remove", "isKey", "putChar", "putUChar", "putShort", "putUShort", "putInt", "putUInt", "putLong", "putULong", "putFloat", "putDouble", "putBool", "putString", "getChar", "getUChar", "getShort", "getUShort", "getInt", "getUInt", "getLong", "getULong", "getFloat", "getDouble", "getBool", "getString"]],
  ["Ticker.h", "Ticker", ["attach", "attach_ms", "attach_us", "once", "once_ms", "once_us", "detach", "active"]],
  ["ESP32Servo.h", "Servo", ["attach", "detach", "attached", "write", "writeMicroseconds", "read", "readMicroseconds", "setPeriodHertz"]],
  ["DHT.h", "DHT", ["begin", "readTemperature", "readHumidity", "convertCtoF", "convertFtoC", "computeHeatIndex", "read"]],
  ["Adafruit_NeoPixel.h", "Adafruit_NeoPixel", ["begin", "show", "setPin", "updateLength", "numPixels", "setBrightness", "getBrightness", "setPixelColor", "getPixelColor", "fill", "clear", "canShow", "Color", "ColorHSV", "gamma32", "gamma8"]],
  ["LiquidCrystal_I2C.h", "LiquidCrystal_I2C", ["init", "begin", "backlight", "noBacklight", "setBacklight", "clear", "home", "setCursor", "display", "noDisplay", "cursor", "noCursor", "blink", "noBlink", "scrollDisplayLeft", "scrollDisplayRight", "createChar", "write"]],
  ["Adafruit_SSD1306.h", "Adafruit_SSD1306", ["begin", "display", "clearDisplay", "fillScreen", "invertDisplay", "dim", "width", "height", "setRotation", "cp437", "setTextSize", "setTextColor", "setCursor", "setTextWrap", "getCursorX", "getCursorY", "drawPixel", "drawFastHLine", "drawFastVLine", "drawLine", "drawRect", "fillRect", "drawCircle", "fillCircle", "drawRoundRect", "fillRoundRect", "drawTriangle", "fillTriangle", "drawChar", "write"]],
  ["RF24.h", "RF24", ["begin", "isChipConnected", "isPVariant", "setPALevel", "getPALevel", "setChannel", "getChannel", "setDataRate", "getDataRate", "setPayloadSize", "getPayloadSize", "enableDynamicPayloads", "disableDynamicPayloads", "getDynamicPayloadSize", "setAutoAck", "setRetries", "setAddressWidth", "setCRCLength", "disableCRC", "maskIRQ", "powerDown", "powerUp", "testRPD", "testCarrier", "openWritingPipe", "openReadingPipe", "closeReadingPipe", "startListening", "stopListening", "available", "rxFifoFull", "flush_rx", "flush_tx", "read", "write", "writeFast", "txStandBy", "printDetails", "printPrettyDetails"]],
];

PG.firmware = { ABI, MAX_BYTES, BLOCK_CYCLES, load, program, frameStart, explain, store, FirmwareError, describe, parseSig, SUPPORTED };
})(globalThis.PG = globalThis.PG || {});
