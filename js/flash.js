// flash.js
// What a sketch keeps in the flash of its board besides the values of Preferences: the
// EEPROM library, and the data partition with LittleFS or SPIFFS on it.
//
// All of it belongs to the board, not to the run: it is still there after a reset, after
// deep sleep and after Stop and Compile, it is saved with the bench, and a board that is new
// on the bench starts with an erased flash. A Store holds it for one board (sim.js: the
// Chip has one as `nvm`); the libraries below read and write it as the chip would.
//
//   EEPROM     one block of bytes that the core keeps in the NVS. A sketch works on a copy
//              in the memory, and only commit() writes the copy into the flash.
//   LittleFS   files and folders in the data partition
//   SPIFFS     the same partition in the older format: files only, no folders
//
// The partition is not a stream of flash pages here. It is a list of files, like the card
// of the SD module (runtime.js: CardFs), and the File a sketch gets is the same class.

(function (PG) {
'use strict';

const { cstr, isBox, CardFs, File } = PG.runtime;
const { bytesOf, putBytes } = PG.netlib;

const PARTITION = 0x160000;       // the data partition of the default partition table: 1.4 MB
const SPIFFS_TOTAL = 1318001;     // what SPIFFS makes of it: the rest is its own bookkeeping
const BLOCK = 4096;               // a block of LittleFS
const PAGE = 256;                 // a page of SPIFFS
const SPIFFS_NAME = 31;           // characters of a name in SPIFFS, with the slash in front
const EEPROM_MAX = 4096;          // bytes EEPROM.begin() hands out at most
const LIBS = { littlefs: 'LittleFS', spiffs: 'SPIFFS' };

/* ------------------------------------------------------------------ */
/* What one board keeps                                               */
/* ------------------------------------------------------------------ */

// The files of the data partition. flat: as SPIFFS keeps them, every file by its whole
// name and no folders; a slash in a name is a character like any other then.
class DataFs extends CardFs {
  constructor(flat) { super(); this.flat = !!flat; }
  list(dir) {
    if (!this.flat) return super.list(dir);
    const pre = dir === '/' ? '/' : dir + '/';
    return [...this.files.keys()].filter((k) => k !== '/' && k.startsWith(pre));
  }
  add(path, bytes) {
    if (!this.flat) return super.add(path, bytes);
    const p = CardFs.path(path);
    if (p === '/' || !p.startsWith('/')) return false;
    const old = this.files.get(p);
    if (old) this.bytes -= old.data.length;
    this.files.set(p, { dir: false, data: Array.from(bytes), at: 0 });
    this.bytes += bytes.length;
    this.seq++;
    return true;
  }
  drop(path) {
    if (!this.flat) { super.drop(path); return; }
    const p = CardFs.path(path), e = this.files.get(p);
    if (!e || p === '/') return;
    this.bytes -= e.data.length;
    this.files.delete(p);
    if (this.last === p) this.last = null;
    this.seq++;
  }
  // SPIFFS takes the partition over: the folders go, the files keep their whole names
  flatten() {
    for (const [k, e] of [...this.files]) if (k !== '/' && e.dir) this.files.delete(k);
    this.flat = true;
    this.seq++;
  }
  // What the files take of the partition, as the file system counts it.
  used(without, extra = 0) {
    let sum = this.flat ? 0 : 2 * BLOCK;
    const one = (n) => (this.flat ? (1 + Math.ceil(n / (PAGE - 5))) * PAGE : n <= 512 ? 0 : Math.ceil(n / BLOCK) * BLOCK);
    for (const e of this.files.values()) {
      if (e === without) continue;
      sum += e.dir ? (e === this.files.get('/') ? 0 : 2 * BLOCK) : one(e.data.length);
    }
    return sum + (without ? one(extra) : 0);
  }
  get total() { return this.flat ? SPIFFS_TOTAL : PARTITION; }
  takeLost() {
    if (!this.lost.length) return '';
    const [path, n] = this.lost[0];
    this.lost = [];
    return `${path} lost its last ${n} byte${n === 1 ? '' : 's'}: the file was still open when the board started again. What is written only gets into the flash for good with close() or flush().`;
  }
  static from(entries, flat) {
    const fs = new DataFs(flat);
    for (const [path, bytes] of entries) {
      if (bytes === null) { if (!flat) fs.files.set(CardFs.path(path), { dir: true, data: null, at: 0 }); } else fs.add(path, bytes);
    }
    fs.seq = 0;
    return fs;
  }
}

class Store {
  constructor() {
    this.eeprom = null;       // Uint8Array: the block of the EEPROM library as it was last committed, or null
    this.unsaved = 0;         // bytes a sketch has written to the EEPROM and not committed
    this.fs = null;           // DataFs: the files of the data partition, or null while it is not formatted
    this.kind = null;         // 'littlefs' | 'spiffs'; null for files that were put there before any sketch mounted them
    this.seq = 0;             // goes up when the EEPROM block or the format changes; the files count in fs.seq
    this.live = null;         // the EEPROM object of the sketch that runs, for the read-out
  }
  // changes with everything that is saved with the bench
  stamp() { return `${this.seq}:${this.fs ? this.fs.seq : '-'}`; }
}

// host: the Chip of a board (sim.js), or whatever stands in for it
const storeOf = (host) => host.nvm || (host.nvm = new Store());

// A line for the Problems tab that is about the board, not about a line of the sketch.
function note(host, key, message) {
  if (host.sim && host.sim.addSticky) host.sim.addSticky(`${host.id}/${key}`, 'warn', message, null, undefined, host.id);
  else host.warn(key, message);
}

// The board goes off or starts again: what the EEPROM library had in the memory is gone.
function powerOff(host) {
  const st = host.nvm;
  if (!st) return;
  st.live = null;
  if (!st.unsaved) return;
  const n = st.unsaved;
  st.unsaved = 0;
  note(host, 'eeprom-lost', `The sketch wrote ${n} byte${n === 1 ? '' : 's'} to the EEPROM and never called EEPROM.commit(), so ${n === 1 ? 'it is' : 'they are'} gone: on an ESP32, write() and put() only change a copy in the memory, and commit() is what writes it into the flash.`);
}

/* ------------------------------------------------------------------ */
/* EEPROM                                                             */
/* ------------------------------------------------------------------ */

// The typed functions of the ESP32 library: name -> [bytes, read, write] on a DataView.
const EE_KINDS = {
  Byte: [1, (d, a) => d.getUint8(a), (d, a, v) => d.setUint8(a, v)],
  Char: [1, (d, a) => d.getInt8(a), (d, a, v) => d.setInt8(a, v)],
  UChar: [1, (d, a) => d.getUint8(a), (d, a, v) => d.setUint8(a, v)],
  Short: [2, (d, a) => d.getInt16(a, true), (d, a, v) => d.setInt16(a, v, true)],
  UShort: [2, (d, a) => d.getUint16(a, true), (d, a, v) => d.setUint16(a, v, true)],
  Int: [4, (d, a) => d.getInt32(a, true), (d, a, v) => d.setInt32(a, v, true)],
  UInt: [4, (d, a) => d.getUint32(a, true), (d, a, v) => d.setUint32(a, v, true)],
  Long: [4, (d, a) => d.getInt32(a, true), (d, a, v) => d.setInt32(a, v, true)],
  ULong: [4, (d, a) => d.getUint32(a, true), (d, a, v) => d.setUint32(a, v, true)],
  Long64: [8, (d, a) => Number(d.getBigInt64(a, true)), (d, a, v) => d.setBigInt64(a, BigInt.asIntN(64, BigInt(Math.trunc(Number(v) || 0))), true)],
  ULong64: [8, (d, a) => Number(d.getBigUint64(a, true)), (d, a, v) => d.setBigUint64(a, BigInt.asUintN(64, BigInt(Math.trunc(Number(v) || 0))), true)],
  Float: [4, (d, a) => d.getFloat32(a, true), (d, a, v) => d.setFloat32(a, v, true)],
  Double: [8, (d, a) => d.getFloat64(a, true), (d, a, v) => d.setFloat64(a, v, true)],
  Bool: [1, (d, a) => d.getUint8(a) !== 0, (d, a, v) => d.setUint8(a, v ? 1 : 0)],
};

// The bytes of what a sketch hands over as &value or as an array, in its full size: a
// char array is all of its bytes here, not only the text in it.
function refBytes(ref) {
  const v = isBox(ref) ? ref.v : ref;
  if (ArrayBuffer.isView(v) && !(v instanceof Float64Array)) return bytesOf(v, v.byteLength);
  return bytesOf(ref);
}
const isText = (ref) => typeof ref === 'string' || (isBox(ref) && (ref.k === 'String' || typeof ref.v === 'string'));

class EEPROMClass {
  constructor(rt) {
    this.rt = rt;
    this.data = null;           // the copy in the memory, from begin() to end()
    this.size = 0;
    this.dirty = false;
    this.seq = 0;
    powerOff(rt.host);          // what the run before this one left uncommitted
    storeOf(rt.host).live = this;
  }
  get store() { return storeOf(this.rt.host); }
  begin(size) {
    const rt = this.rt, st = this.store;
    size = Math.trunc(Number(size) || 0);
    if (size <= 0) { rt.host.warn('eeprom-size', 'EEPROM.begin() needs the number of bytes the sketch wants, for example EEPROM.begin(64).'); return false; }
    if (size > EEPROM_MAX) {
      rt.host.warn('eeprom-size', `EEPROM.begin(${size}) failed: the simulated EEPROM takes up to ${EEPROM_MAX} bytes. On the chip it is one block in the NVS partition, which has about 20 KB for everything. Files belong into LittleFS.`);
      return false;
    }
    // a second begin() lets go of the copy in the memory, committed or not
    // the block in the flash is made as long as the sketch asks for: new bytes are erased ones
    const data = new Uint8Array(size).fill(0xFF);
    if (st.eeprom) data.set(st.eeprom.subarray(0, size));
    if (!st.eeprom || st.eeprom.length !== size) { st.eeprom = data.slice(); st.seq++; }
    this.data = data;
    this.size = size;
    this.dirty = false;
    this.seq++;
    rt.t += 600;
    return true;
  }
  // true when the address and what follows it lie inside the block
  at(address, n, fn) {
    if (!this.data) {
      this.rt.host.warn('eeprom-begin', `EEPROM.${fn}() was used before EEPROM.begin(size), so nothing is read or stored. On an ESP32 the EEPROM is a block of the flash that begin() has to fetch first.`);
      return false;
    }
    if (!(address >= 0) || address + n > this.size) {
      this.rt.host.warn(`eeprom-range-${fn}`, `EEPROM.${fn}() at address ${Math.trunc(address)} is outside the ${this.size} bytes of EEPROM.begin(${this.size})${n > 1 ? `: it needs ${n} bytes from there` : ''}. Nothing is read or stored.`);
      return false;
    }
    return true;
  }
  touched(n) {
    this.dirty = true;
    this.seq++;
    this.store.unsaved += n;
  }
  read(address) {
    address = Math.trunc(address);
    return this.at(address, 1, 'read') ? this.data[address] : 0;
  }
  write(address, value) {
    address = Math.trunc(address);
    if (!this.at(address, 1, 'write')) return;
    value &= 255;
    if (this.data[address] !== value) { this.data[address] = value; this.touched(1); }
  }
  // The AVR boards have it; the ESP32 core does not.
  update(address, value) {
    this.rt.host.warn('eeprom-update', 'EEPROM.update() exists on the AVR boards only: with the ESP32 core the sketch does not compile. Use EEPROM.write(), which leaves a byte alone that already has the value.');
    this.write(address, value);
  }
  length() {
    this.rt.host.warn('eeprom-length', 'EEPROM.length() is 0 on an ESP32, whatever begin() was given. Keep the size in a constant and use that.');
    return 0;
  }
  commit() {
    const rt = this.rt, st = this.store;
    if (!this.data) { rt.host.warn('eeprom-begin', 'EEPROM.commit() was used before EEPROM.begin(size), so nothing is stored.'); return false; }
    if (!this.dirty) return true;
    st.eeprom = this.data.slice();
    st.unsaved = 0;
    st.seq++;
    this.dirty = false;
    this.seq++;
    rt.t += 2500 + this.size * 2;       // a write to the NVS: a few milliseconds
    return true;
  }
  end() {
    if (this.data) this.commit();
    this.data = null;
    this.size = 0;
    this.seq++;
  }
  // EEPROM.get(address, variable): fills the variable with the bytes from there on
  get(address, ref) {
    address = Math.trunc(address);
    const back = isBox(ref) ? ref.v : ref;
    if (isText(ref)) { this.rt.host.warn('eeprom-string', 'EEPROM.get() and put() do not work with a String: they would store the object, not its text. Use EEPROM.writeString() and EEPROM.readString(), or a char array.'); return back; }
    const n = refBytes(ref).length;
    if (!this.at(address, n, 'get')) return back;
    putBytes(ref, this.data.slice(address, address + n));
    this.rt.t += 1 + n * 0.02;
    return isBox(ref) ? ref.v : ref;
  }
  put(address, ref) {
    address = Math.trunc(address);
    const back = isBox(ref) ? ref.v : ref;
    if (isText(ref)) { this.rt.host.warn('eeprom-string', 'EEPROM.get() and put() do not work with a String: they would store the object, not its text. Use EEPROM.writeString() and EEPROM.readString(), or a char array.'); return back; }
    const bytes = refBytes(ref);
    if (!this.at(address, bytes.length, 'put')) return back;
    this.data.set(bytes, address);
    this.touched(bytes.length);
    this.rt.t += 1 + bytes.length * 0.02;
    return back;
  }
  readString(address, dest, maxLen) {
    address = Math.trunc(address);
    const none = dest === undefined ? '' : 0;
    if (!this.at(address, 1, 'readString')) return none;
    const end = this.data.indexOf(0, address);
    if (end < 0) return none;             // no end of text before the end of the block, as in erased flash
    const bytes = this.data.subarray(address, end);
    if (dest === undefined) return String.fromCharCode(...bytes);
    if (bytes.length > Math.trunc(maxLen)) return 0;
    putBytes(dest, Uint8Array.from([...bytes, 0]));
    return bytes.length;
  }
  writeString(address, text) {
    address = Math.trunc(address);
    const s = cstr(text);
    if (!this.at(address, s.length + 1, 'writeString')) return 0;
    for (let i = 0; i < s.length; i++) this.data[address + i] = s.charCodeAt(i) & 255;
    this.data[address + s.length] = 0;
    this.touched(s.length + 1);
    return s.length;
  }
  readBytes(address, dest, maxLen) {
    address = Math.trunc(address);
    const n = Math.max(0, Math.trunc(maxLen));
    if (!n || !this.at(address, n, 'readBytes')) return 0;
    putBytes(dest, this.data.slice(address, address + n));
    return n;
  }
  writeBytes(address, src, len) {
    address = Math.trunc(address);
    const n = Math.max(0, Math.trunc(len));
    if (!n || !this.at(address, n, 'writeBytes')) return 0;
    this.data.set(bytesOf(src, n), address);
    this.touched(n);
    return n;
  }
}
for (const [kind, [size, get, set]] of Object.entries(EE_KINDS)) {
  EEPROMClass.prototype['read' + kind] = function (address) {
    address = Math.trunc(address);
    if (!this.at(address, size, 'read' + kind)) return kind === 'Bool' ? false : 0;
    return get(new DataView(this.data.buffer), address);
  };
  EEPROMClass.prototype['write' + kind] = function (address, value) {
    address = Math.trunc(address);
    if (!this.at(address, size, 'write' + kind)) return 0;
    const before = this.data.slice(address, address + size);
    set(new DataView(this.data.buffer), address, typeof value === 'boolean' ? (value ? 1 : 0) : Number(value) || 0);
    if (before.some((b, i) => b !== this.data[address + i])) this.touched(size);
    return size;
  };
}

/* ------------------------------------------------------------------ */
/* LittleFS and SPIFFS                                                */
/* ------------------------------------------------------------------ */

// A folder of SPIFFS: there is none, but a name that other names start with can be opened
// and lists them.
class Listing extends File {
  constructor(rt, vol, fs, path) {
    super(rt, vol, fs, path, 'r');
    this.e = { dir: true, data: null, at: 0 };
  }
  ok() { return !!this.e; }
}

class FlashFS {
  constructor(rt, kind) {
    this.rt = rt;
    this.kind = kind;
    this.lib = LIBS[kind];      // File asks for it
    this.flat = kind === 'spiffs';
    this.mounted = false;
    this.tried = false;
    this.ended = false;         // end() was called after a begin() that worked
  }
  get store() { return storeOf(this.rt.host); }
  other() { return this.rt.o[this.flat ? 'LittleFS' : 'SPIFFS']; }
  wipe() {
    const st = this.store;
    st.fs = new DataFs(this.flat);
    st.fs.seq = 1;
    st.kind = this.kind;
    st.seq++;
  }
  *begin(formatOnFail) {
    const rt = this.rt, st = this.store, lib = this.lib, other = this.other();
    this.tried = true;
    if (this.mounted) return true;
    if (other && other.mounted) {
      rt.host.warn('fs-both', `${lib}.begin() failed: ${other.lib} is mounted on the same partition. A board with the usual partition table has one data partition, and it holds LittleFS or SPIFFS, not both.`);
      return false;
    }
    yield* rt.sleepUntil(rt.t + 12000);
    const wrong = st.fs && st.kind && st.kind !== this.kind;
    if (!st.fs || wrong) {
      if (!formatOnFail) {
        rt.host.warn(`${this.kind}-mount`, wrong
          ? `${lib}.begin() failed: the data partition of this board is formatted as ${LIBS[st.kind]}. ${lib}.begin(true) formats it for ${lib}, and the files that are there are gone then.`
          : `${lib}.begin() failed: the data partition of this board is not formatted, as on a board that is new. ${lib}.begin(true) formats it when mounting fails. Check what begin() returns before going on.`);
        return false;
      }
      if (wrong) {
        const n = [...st.fs.files.values()].filter((e) => !e.dir).length;
        if (n) rt.host.warn(`${this.kind}-reformat`, `${lib}.begin(true) found the partition formatted as ${LIBS[st.kind]} and formatted it again: the ${n} file${n === 1 ? '' : 's'} that ${n === 1 ? 'was' : 'were'} there ${n === 1 ? 'is' : 'are'} gone.`);
      }
      yield* this.erase();
    } else if (!st.kind) {
      // files that were put there from the computer, for whatever the sketch mounts
      st.kind = this.kind;
      if (this.flat) st.fs.flatten();
      st.seq++;
    }
    if (rt.host.unwarn) rt.host.unwarn(`${this.kind}-mount`);
    // a file the sketch before this start left open
    st.fs.cut();
    const lost = st.fs.takeLost();
    if (lost) rt.host.warn('fs-cut', `In the flash, ${lost}`);
    this.mounted = true;
    this.ended = false;
    return true;
  }
  *erase() {
    // SPIFFS erases every block, which takes seconds; LittleFS only writes its first two
    yield* this.rt.sleepUntil(this.rt.t + (this.flat ? 6e6 : 250000));
    this.wipe();
  }
  *format() {
    const other = this.other();
    if (other && other.mounted) { this.rt.host.warn('fs-both', `${this.lib}.format() did nothing: ${other.lib} is mounted on the same partition.`); return false; }
    yield* this.erase();
    return true;
  }
  end() { if (this.mounted) this.ended = true; this.mounted = false; }
  // File asks whether its file system is still there
  part() { return this.mounted && this.store.fs ? this : null; }
  // the files, or null when the file system is not mounted
  fs() {
    if (this.mounted && !this.store.fs) {
      // Erase the flash, in the Inspect tab of the board, while the sketch ran
      this.mounted = false;
      this.rt.host.warn(`${this.kind}-erased`, `The flash of the board was erased while the sketch ran, so ${this.lib} is not mounted any more. ${this.lib}.begin(true) formats it again.`);
      return null;
    }
    if (!this.mounted) {
      this.rt.host.warn(`${this.kind}-begin`, this.ended ? `${this.lib} was used after ${this.lib}.end(), so nothing is read or written.` : this.tried
        ? `${this.lib} is used although ${this.lib}.begin() returned false, so nothing is read or written. Check what begin() returns before going on.`
        : `${this.lib} was used before ${this.lib}.begin() was called, so nothing is read or written.`);
      return null;
    }
    return this.store.fs;
  }
  checked(path, fn) {
    const p = CardFs.path(path);
    if (p.startsWith('/')) return p;
    this.rt.host.warn(`${this.kind}-path-${p}`, `${this.lib}.${fn}("${p}") finds nothing: the name of a file starts with a slash, as in "/${p}".`);
    return null;
  }
  // File.put() asks before it writes `more` bytes: true when they do not fit
  full(file, more) {
    const fs = file.fs, e = file.e;
    const pos = file.mode === 'a' ? e.data.length : file.pos;
    if (fs.used(e, Math.max(e.data.length, pos + more)) <= fs.total) return false;
    this.rt.host.warn(`${this.kind}-full`, `The flash is full: ${this.lib} has ${(fs.total / 1048576).toFixed(1)} MB on this board, and ${file.p} does not fit any more. The write returned 0. Remove a file with ${this.lib}.remove().`);
    return true;
  }
  open(path, mode, create) {
    const rt = this.rt, lib = this.lib;
    const m = typeof mode === 'number' ? String.fromCharCode(mode) : cstr(mode === undefined ? 'r' : mode);
    const base = m[0] || 'r', plus = m.includes('+');
    const p = this.checked(path, 'open'), fs = p === null ? null : this.fs();
    rt.t += 400;
    if (!fs) return new File(rt);
    let e = fs.files.get(p);
    if (base === 'r') {
      if (e) return new File(rt, this, fs, p, plus && !e.dir ? 'u' : 'r');
      return this.flat && fs.list(p).length ? new Listing(rt, this, fs, p) : new File(rt);
    }
    if (e && e.dir) return new File(rt);
    if (!e) {
      if (this.flat && p.length > SPIFFS_NAME) {
        rt.host.warn(`spiffs-name-${p}`, `SPIFFS.open("${p}") cannot make the file: a name in SPIFFS has up to ${SPIFFS_NAME} characters with its slash, and this one has ${p.length}.`);
        return new File(rt);
      }
      if (!this.flat && !fs.files.get(CardFs.parent(p))) {
        if (!create) { rt.host.warn(`littlefs-nodir-${p}`, `LittleFS.open("${p}") cannot make the file: the folder ${CardFs.parent(p)} does not exist. Make it first with LittleFS.mkdir("${CardFs.parent(p)}"), or open the file with LittleFS.open("${p}", "${m}", true).`); return new File(rt); }
        if (!this.mkdirs(fs, CardFs.parent(p))) return new File(rt);
      } else if (!this.flat && !fs.files.get(CardFs.parent(p)).dir) return new File(rt);
      if (fs.used() + (this.flat ? 2 * PAGE : 0) > fs.total) { rt.host.warn(`${this.kind}-full`, `The flash is full, so ${lib}.open("${p}") could not make the file. Remove a file with ${lib}.remove().`); return new File(rt); }
      e = { dir: false, data: [], at: rt.t };
      fs.files.set(p, e);
      fs.seq++;
      rt.t += 2500;
    } else if (base === 'w') { fs.bytes -= e.data.length; e.data = []; delete e.safe; fs.seq++; }
    return new File(rt, this, fs, p, base === 'a' ? 'a' : 'w');
  }
  // makes a folder and the ones on the way to it
  mkdirs(fs, path) {
    let dir = '';
    for (const name of path.split('/').slice(1)) {
      dir += '/' + name;
      const e = fs.files.get(dir);
      if (e && !e.dir) return false;
      if (!e) fs.files.set(dir, { dir: true, data: null, at: this.rt.t });
    }
    fs.seq++;
    return true;
  }
  exists(path) {
    const p = this.checked(path, 'exists'), fs = p === null ? null : this.fs();
    return !!fs && fs.files.has(p) && (!this.flat || p !== '/');
  }
  remove(path) {
    const p = this.checked(path, 'remove'), fs = p === null ? null : this.fs();
    const e = fs && fs.files.get(p);
    if (!e || e.dir) return false;
    fs.bytes -= e.data.length;
    fs.files.delete(p);
    if (fs.last === p) fs.last = null;
    fs.seq++;
    this.rt.t += 3000;
    return true;
  }
  rename(from, to) {
    const a = this.checked(from, 'rename'), b = this.checked(to, 'rename'), fs = a === null || b === null ? null : this.fs();
    if (!fs || !fs.files.has(a) || a === '/' || b === '/') return false;
    const old = fs.files.get(b);
    if (this.flat) {
      if (b.length > SPIFFS_NAME || old) return false;
    } else {
      const up = fs.files.get(CardFs.parent(b));
      // LittleFS puts a file in the place of another file, and a folder in that of an empty one
      if (!up || !up.dir || b.startsWith(a + '/') || (old && (old.dir !== fs.files.get(a).dir || (old.dir && fs.list(b).length)))) return false;
      if (old && a !== b) { if (!old.dir) fs.bytes -= old.data.length; fs.files.delete(b); }
    }
    for (const k of [...fs.files.keys()]) {
      if (k !== a && (this.flat || !k.startsWith(a + '/'))) continue;
      const e = fs.files.get(k);
      fs.files.delete(k);
      fs.files.set(b + k.slice(a.length), e);
      if (fs.last === k) fs.last = b + k.slice(a.length);
    }
    fs.seq++;
    this.rt.t += 3000;
    return true;
  }
  mkdir(path) {
    const p = this.checked(path, 'mkdir'), fs = p === null ? null : this.fs();
    if (!fs) return false;
    if (this.flat) {
      this.rt.host.warn('spiffs-mkdir', `SPIFFS.mkdir("${p}") made nothing, although it says true: SPIFFS has no folders. A name such as ${p === '/' ? '/data' : p}/log.txt is one file whose name has slashes in it, and it needs no folder. LittleFS has real folders.`);
      return true;
    }
    if (fs.files.has(p)) return fs.files.get(p).dir;
    const up = fs.files.get(CardFs.parent(p));
    if (!up || !up.dir) return false;
    if (fs.used() + 2 * BLOCK > fs.total) return false;
    fs.files.set(p, { dir: true, data: null, at: this.rt.t });
    fs.seq++;
    this.rt.t += 3000;
    return true;
  }
  rmdir(path) {
    const p = this.checked(path, 'rmdir'), fs = p === null ? null : this.fs();
    const e = fs && fs.files.get(p);
    if (!e || !e.dir || p === '/' || this.flat || fs.list(p).length) return false;
    fs.files.delete(p);
    fs.seq++;
    return true;
  }
  totalBytes() { return this.part() ? this.store.fs.total : 0; }
  usedBytes() { return this.part() ? this.store.fs.used() : 0; }
}

/* ------------------------------------------------------------------ */
/* Saving the flash with the bench, and the page's hands on it         */
/* ------------------------------------------------------------------ */

const toB64 = (bytes) => {
  let t = '';
  for (let i = 0; i < bytes.length; i += 0x8000) t += String.fromCharCode.apply(null, Array.prototype.slice.call(bytes, i, i + 0x8000));
  return btoa(t);
};
const fromB64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
const isB64 = (s, max) => typeof s === 'string' && s.length <= max && s.length % 4 === 0 && B64.test(s);
const PREF_KINDS = new Set(['Int', 'UInt', 'Long', 'ULong', 'Short', 'UShort', 'Char', 'UChar', 'Float', 'Double', 'Bool', 'String']);

// The bytes of the files of a board, which is what decides whether they are saved.
const fileBytes = (host) => (host.nvm && host.nvm.fs ? host.nvm.fs.bytes : 0);

// What a board keeps, as plain data for the saved bench, or null when its flash is erased.
//   { nvs: { group: [[key, kind, value], ...] }, eeprom: base64,
//     fs: { kind: 'littlefs' | 'spiffs' | '', files: [[path, base64 or null for a folder], ...] } }
// files: false leaves the files out (they are too many to save); the format stays.
const packed = new WeakMap();        // Store -> { stamp, fs }: the files are packed again only after a change
function pack(host, files = true) {
  const out = {};
  const nvs = {};
  for (const [group, m] of host.flashMem || []) {
    const rows = [...m].map(([key, e]) => [key, e.kind, e.v]);
    if (rows.length) nvs[group] = rows;
  }
  if (Object.keys(nvs).length) out.nvs = nvs;
  const st = host.nvm;
  if (st && st.eeprom) out.eeprom = toB64(st.eeprom);
  if (st && st.fs) {
    out.fs = { kind: st.kind || '', files: [] };
    if (files) {
      let c = packed.get(st);
      if (!c || c.fs !== st.fs || c.seq !== st.fs.seq) {
        c = { fs: st.fs, seq: st.fs.seq, list: st.fs.entries().map(([path, bytes]) => [path, bytes === null ? null : toB64(bytes)]) };
        packed.set(st, c);
      }
      out.fs.files = c.list;
    } else out.fs.left = true;        // said for whoever reads the saved bench; the page does not use it
  }
  return Object.keys(out).length ? out : null;
}

// Puts saved data into the flash of a board; with nothing the flash is erased.
function unpack(host, data) {
  host.flashMem = new Map();
  host.nvm = null;
  host.flashSeq = (host.flashSeq || 0) + 1;
  if (!data) return;
  try {
    for (const [group, rows] of Object.entries(data.nvs || {})) host.flashMem.set(group, new Map(rows.map(([key, kind, v]) => [key, { kind, v }])));
    const st = storeOf(host);
    if (data.eeprom) st.eeprom = fromB64(data.eeprom);
    if (data.fs) {
      st.kind = data.fs.kind || null;
      st.fs = DataFs.from(data.fs.files.map(([path, b]) => [path, b === null ? null : fromB64(b)]), st.kind === 'spiffs');
    }
  } catch (_) { host.flashMem = new Map(); host.nvm = null; }
}

// Checks data that came from storage, from a file or from a link, which anybody can have
// written. Returns the part of it that is what pack() writes, or null.
function clean(data, maxFileChars) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const out = {};
  if (data.nvs && typeof data.nvs === 'object' && !Array.isArray(data.nvs)) {
    const nvs = {};
    let count = 0;
    const name = (s) => typeof s === 'string' && /^[\x20-\x7e]{1,15}$/.test(s);
    for (const [group, rows] of Object.entries(data.nvs)) {
      if (!name(group) || !Array.isArray(rows)) continue;
      const keep = [];
      for (const row of rows) {
        if (!Array.isArray(row) || row.length !== 3 || !name(row[0]) || !PREF_KINDS.has(row[1]) || ++count > 400) continue;
        const v = row[2];
        if (row[1] === 'String' ? typeof v === 'string' && v.length <= 4000 : row[1] === 'Bool' ? typeof v === 'boolean' : Number.isFinite(v)) keep.push([row[0], row[1], v]);
      }
      if (keep.length) nvs[group] = keep;
    }
    if (Object.keys(nvs).length) out.nvs = nvs;
  }
  if (isB64(data.eeprom, Math.ceil(EEPROM_MAX / 3) * 4) && data.eeprom.length) out.eeprom = data.eeprom;
  const fs = data.fs;
  if (fs && typeof fs === 'object' && Array.isArray(fs.files) && fs.files.length <= 2000 && (fs.kind === '' || fs.kind in LIBS)) {
    const entry = (e) => Array.isArray(e) && e.length === 2 && typeof e[0] === 'string' && /^\/[\x20-\x7e]{1,200}$/.test(e[0]) && !e[0].includes('//')
      && (e[1] === null || isB64(e[1], maxFileChars));
    const size = fs.files.every(entry) ? fs.files.reduce((n, e) => n + (e[1] ? e[1].length : 0), 0) : Infinity;
    if (size <= maxFileChars) out.fs = { kind: fs.kind, files: fs.files.map(([path, b]) => [path, b]) };
  }
  return Object.keys(out).length ? out : null;
}

// The files of a board for the Inspect tab. make: format the partition when it is not,
// for files that come from the computer.
function filesOf(host, make) {
  const st = make ? storeOf(host) : host.nvm;
  if (!st) return null;
  if (!st.fs && make) { st.fs = new DataFs(false); st.kind = null; st.seq++; }
  return st.fs;
}

// Puts a file from the computer into the partition. Returns '' or what kept it out.
function addFile(host, name, bytes) {
  const fs = filesOf(host, true);
  let path = '/' + name;
  if (fs.flat && path.length > SPIFFS_NAME) {
    const dot = name.lastIndexOf('.'), ext = dot > 0 ? name.slice(dot).slice(0, 8) : '';
    path = '/' + name.slice(0, SPIFFS_NAME - 1 - ext.length) + ext;
  }
  const old = fs.files.get(path);
  if (old && old.dir) return 'a folder has that name';
  if (fs.used(old || {}, bytes.length) > fs.total) return 'the flash is full';
  return fs.add(path, bytes) ? '' : 'a file is where a folder would have to be';
}

// What the Inspect tab says about the EEPROM of a board: null when there is nothing.
//   { size, bytes, open, unsaved }   open: a sketch has it open; unsaved: bytes not committed
function eepromView(host) {
  const st = host.nvm;
  if (!st) return null;
  const live = st.live && st.live.data ? st.live : null;
  if (!live && !st.eeprom) return null;
  const bytes = live ? live.data : st.eeprom;
  return { size: bytes.length, bytes, open: !!live, unsaved: live && live.dirty ? st.unsaved : 0 };
}

// stamp: changes with what is saved; viewKey: also with what the Inspect tab shows
const stamp = (host) => `${host.flashSeq || 0}:${host.nvm ? host.nvm.stamp() : '-'}`;
const viewKey = (host) => `${stamp(host)}:${host.nvm && host.nvm.live && host.nvm.live.data ? host.nvm.live.seq : '-'}`;

PG.flash = {
  objects: (rt) => ({ EEPROM: new EEPROMClass(rt), LittleFS: new FlashFS(rt, 'littlefs'), SPIFFS: new FlashFS(rt, 'spiffs') }),
  Store, DataFs, EEPROMClass, FlashFS, storeOf, powerOff, pack, unpack, clean, filesOf, addFile, eepromView, fileBytes, stamp, viewKey,
  PARTITION, EEPROM_MAX, LIBS,
};
})(globalThis.PG = globalThis.PG || {});
