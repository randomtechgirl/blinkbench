// netlib.js
// The network libraries of the Arduino-ESP32 core, as a sketch sees them: WiFi, WiFiUDP,
// WiFiClient, WiFiServer, WebServer, HTTPClient and the ESP-NOW functions. They are thin:
// everything that happens on the air and on the network is done by the WiFi chip of the
// board (devices.js: ChipNet), frame by frame and packet by packet.
//
// The sketch runs a little ahead of the events on the air (see sim.js), so every call
// that makes the chip do something goes through host.netCall(), which gives it the time
// of the sketch. Calls that wait (connect(), GET(), scanNetworks()) are generators.

(function (PG) {
'use strict';

const { cstr, fmtValue, sprintf, isBox, CStr } = PG.runtime;
const { REASON, CHANNELS, WEAK_DBM } = PG.wifi;
const { toBytes, toText, isIp, ipNum, ipStr, netBroadcast, ANY, TCP_SND_BUF } = PG.ip;
const { NOW_PEERS, NOW_MAX } = PG.devices;

/* ------------------------------------------------------------------ */
/* Values as bytes                                                    */
/* ------------------------------------------------------------------ */

const SIZE = { bool: 1, char: 1, i8: 1, u8: 1, i16: 2, u16: 2, i32: 4, u32: 4, i64: 8, u64: 8, float: 4 };

function packOne(v, k) {
  const n = SIZE[k] || 4;
  const out = new Uint8Array(n), dv = new DataView(out.buffer);
  v = typeof v === 'boolean' ? (v ? 1 : 0) : Number(v) || 0;
  if (k === 'float') dv.setFloat32(0, v, true);
  else if (n === 8) dv.setBigInt64(0, BigInt(Math.trunc(v)), true);
  else if (n === 4) dv.setInt32(0, v | 0, true);
  else if (n === 2) dv.setInt16(0, v | 0, true);
  else out[0] = v & 255;
  return out;
}

function unpackOne(bytes, k) {
  const n = SIZE[k] || 4;
  const b = new Uint8Array(n);
  b.set(bytes.subarray(0, n));
  const dv = new DataView(b.buffer);
  switch (k) {
    case 'float': return dv.getFloat32(0, true);
    case 'bool': return b[0] !== 0;
    case 'i8': return dv.getInt8(0);
    case 'i16': return dv.getInt16(0, true);
    case 'u16': return dv.getUint16(0, true);
    case 'u32': return dv.getUint32(0, true);
    case 'i64': case 'u64': return Number(dv.getBigInt64(0, true));
    case 'char': case 'u8': return b[0];
    default: return dv.getInt32(0, true);
  }
}

const isStruct = (x) => x !== null && typeof x === 'object' && typeof x.$bytes === 'function';

// The bytes a value has in the memory of the chip. `ref` is what the compiler hands over
// for an argument such as &value or buffer: an array, a text, or a box around a variable.
// Without len: a text is its characters, anything else its full size.
function bytesOf(ref, len) {
  let b;
  if (isBox(ref)) {
    const v = ref.v;
    if (typeof v === 'string') b = toBytes(len === undefined ? v : v + '\u0000');
    else if (isStruct(v)) b = v.$bytes();
    else if (v !== null && typeof v === 'object') b = bytesOf(v);
    else b = packOne(v, ref.k);
  } else if (typeof ref === 'string') b = toBytes(len === undefined ? ref : ref + '\u0000');
  else if (ref instanceof CStr && len === undefined) b = toBytes(cstr(ref));
  else if (ref instanceof Float64Array) b = new Uint8Array(Float32Array.from(ref).buffer);
  else if (ArrayBuffer.isView(ref)) b = new Uint8Array(ref.buffer.slice(ref.byteOffset, ref.byteOffset + ref.byteLength));
  else if (Array.isArray(ref)) {
    const parts = ref.map((x) => (typeof x === 'boolean' ? Uint8Array.of(x ? 1 : 0) : typeof x === 'number' ? packOne(x, 'i32') : bytesOf(x, typeof x === 'string' ? 0 : undefined)));
    b = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { b.set(p, o); o += p.length; }
  } else if (isStruct(ref)) b = ref.$bytes();
  else b = packOne(ref, 'i32');
  if (len === undefined) return b;
  len = Math.max(0, Math.trunc(Number(len) || 0));
  if (b.length === len) return b;
  const out = new Uint8Array(len);
  out.set(b.subarray(0, len));
  return out;
}

// Writes bytes into a variable or an array, as memcpy() would. Returns how many were used.
function putBytes(dest, bytes) {
  if (isBox(dest)) {
    if (dest.k === 'String') { const z = bytes.indexOf(0); dest.v = toText(z < 0 ? bytes : bytes.subarray(0, z)); return bytes.length; }
    const v = dest.v;
    if (v !== null && typeof v === 'object') return putBytes(v, bytes);
    dest.v = unpackOne(bytes, dest.k);
    return Math.min(bytes.length, SIZE[dest.k] || 4);
  }
  if (isStruct(dest)) { dest.$set(bytes); return bytes.length; }
  if (dest instanceof Float64Array) {
    const n = Math.min(dest.length, Math.floor(bytes.length / 4));
    for (let i = 0; i < n; i++) dest[i] = unpackOne(bytes.subarray(i * 4), 'float');
    return n * 4;
  }
  if (ArrayBuffer.isView(dest)) {
    const view = new Uint8Array(dest.buffer, dest.byteOffset, dest.byteLength);
    const n = Math.min(view.length, bytes.length);
    view.set(bytes.subarray(0, n));
    return n;
  }
  if (Array.isArray(dest)) {
    const one = typeof dest[0] === 'boolean' ? 1 : 4;
    const n = Math.min(dest.length, Math.floor(bytes.length / one));
    for (let i = 0; i < n; i++) dest[i] = one === 1 ? bytes[i] !== 0 : unpackOne(bytes.subarray(i * 4), 'i32');
    return n * one;
  }
  return 0;
}

/* ------------------------------------------------------------------ */
/* Structs                                                            */
/* ------------------------------------------------------------------ */

// A struct of the sketch. rows: [name, kind, dims, sub, init] for each field, where kind
// is a plain type, dims the sizes of an array or null, sub the struct type of a field
// that is a struct itself, and init a function for the value written next to the field.
// The fields are laid out as the compiler of the chip does it: each one on a multiple of
// its own size, the whole struct padded to a multiple of its largest. Returns the function
// that makes one; it carries size, align and fields.
function structType(rt, name, rows) {
  const fields = [];
  let size = 0, align = 1;
  for (const [fname, kind, dims, sub, init] of rows) {
    const one = sub ? sub.size : kind === 'String' ? 16 : SIZE[kind] || 4;
    const al = sub ? sub.align : kind === 'String' ? 4 : one;
    const sizes = dims ? dims.map((n) => Math.max(0, Math.trunc(Number(n) || 0))) : null;
    const count = sizes ? sizes.reduce((a, b) => a * b, 1) : 1;
    size = Math.ceil(size / al) * al;
    fields.push({ name: fname, kind, dims: sizes, sub, init, offset: size, one, count });
    size += one * count;
    if (al > align) align = al;
  }
  size = Math.max(1, Math.ceil(size / align) * align);

  // calls fn(container, index, n) for every element of an array field, n counting up
  const each = (a, depth, last, fn, n = { i: 0 }) => {
    if (depth === last) for (let k = 0; k < a.length; k++) fn(a, k, n.i++);
    else for (const x of a) each(x, depth + 1, last, fn, n);
  };
  const put = (out, f, v, off) => {
    if (f.sub) out.set(v.$bytes(), off);
    else if (f.kind === 'String') {
      rt.host.warn(`struct-string-${name}`, `The struct ${name} has a String in it (${f.name}), and its bytes were copied or sent. A String keeps its text somewhere else in memory, so on a real board the other side gets an address and not the text. Use a char array with a fixed size instead: char ${f.name}[16];`);
      out.set(toBytes(String(v)).subarray(0, 15), off);
    } else out.set(packOne(v, f.kind), off);
  };
  const get = (bytes, f, old, off) => {
    const part = bytes.subarray(off, off + f.one);
    if (f.sub) { old.$set(part); return old; }
    if (f.kind === 'String') { const z = part.indexOf(0); return toText(z < 0 ? part : part.subarray(0, z)); }
    return unpackOne(part, f.kind);
  };

  const proto = {
    $bytes() {
      const out = new Uint8Array(size);
      for (const f of fields) {
        if (!f.dims) put(out, f, this[f.name], f.offset);
        else each(this[f.name], 0, f.dims.length - 1, (a, k, n) => put(out, f, a[k], f.offset + n * f.one));
      }
      return out;
    },
    // Fills the fields from bytes; where there are too few, the rest becomes zero.
    $set(bytes) {
      let b = bytes;
      if (b.length < size) { b = new Uint8Array(size); b.set(bytes); }
      for (const f of fields) {
        if (!f.dims) this[f.name] = get(b, f, this[f.name], f.offset);
        else each(this[f.name], 0, f.dims.length - 1, (a, k, n) => { a[k] = get(b, f, a[k], f.offset + n * f.one); });
      }
    },
    // a = b: every field is copied, arrays and structs inside included
    $from(o) {
      if (o === this || !o) return this;
      for (const f of fields) {
        const v = o[f.name];
        if (f.dims) { const src = []; each(v, 0, f.dims.length - 1, (a, k) => src.push(a[k])); each(this[f.name], 0, f.dims.length - 1, (a, k, n) => { if (f.sub) a[k].$from(src[n]); else a[k] = src[n]; }); }
        else if (f.sub) this[f.name].$from(v);
        else this[f.name] = v;
      }
      return this;
    },
    $copy() { return make().$from(this); },
    // the values of the fields in their order, as a { } list gives them
    $list() { const c = this.$copy(); return fields.map((f) => (f.sub && !f.dims ? c[f.name].$list() : f.sub ? c[f.name].map((x) => x.$list()) : c[f.name])); },
  };

  function make(init) {
    const o = Object.create(proto);
    fields.forEach((f, i) => {
      const given = init && i < init.length ? init[i] : f.init ? f.init() : undefined;
      if (f.dims && f.sub) o[f.name] = Array.from({ length: f.dims[0] }, (_, k) => f.sub(given ? given[k] : undefined));
      else if (f.dims) o[f.name] = given !== undefined && typeof given === 'object' && !Array.isArray(given) ? rt.mkArr(f.kind, f.dims, Array.from(given)) : rt.mkArr(f.kind, f.dims, given === undefined ? null : given);
      else if (f.sub) o[f.name] = f.sub(given);
      else o[f.name] = given !== undefined ? given : f.kind === 'String' ? '' : f.kind === 'bool' ? false : 0;
    });
    return o;
  }
  Object.defineProperty(proto, '$type', { value: make });
  make.size = size;
  make.align = align;
  make.fields = fields;
  make.typeName = name;
  return make;
}

// "AA:BB:CC:DD:EE:FF" from six bytes, from such a text, or null for NULL.
function macOf(x) {
  if (isBox(x)) x = x.v;
  if (x === 0 || x === null || x === undefined) return null;
  if (typeof x === 'string') return /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(x) ? x.toUpperCase() : null;
  if (typeof x === 'object' && 'length' in x && x.length >= 6) return Array.from({ length: 6 }, (_, i) => (Number(x[i]) & 255).toString(16).toUpperCase().padStart(2, '0')).join(':');
  return null;
}
const macBytes = (mac) => Uint8Array.from(mac.split(':').map((h) => parseInt(h, 16)));

// An address from four numbers, from one 32-bit number (lowest byte first, as lwIP keeps
// it), or from text.
function ip4(a, b, c, d) {
  if (b === undefined) {
    if (typeof a === 'number') { a >>>= 0; return [a & 255, (a >>> 8) & 255, (a >>> 16) & 255, a >>> 24].join('.'); }
    const s = cstr(a);
    return isIp(s) ? s : ANY;
  }
  return [a, b, c, d].map((x) => Math.trunc(Number(x) || 0) & 255).join('.');
}

// esp_now_peer_info_t and friends: a struct the sketch fills in field by field.
const STRUCTS = {
  esp_now_peer_info_t: () => {
    const s = { peer_addr: new Uint8Array(6), lmk: new Uint8Array(16), channel: 0, ifidx: 0, encrypt: false, priv: 0 };
    Object.defineProperty(s, '$bytes', { value: () => Uint8Array.of(...s.peer_addr, ...s.lmk, s.channel, s.ifidx, s.encrypt ? 1 : 0) });
    Object.defineProperty(s, '$set', { value: (b) => { s.peer_addr.set(b.subarray(0, 6)); s.channel = b[22] || 0; s.ifidx = b[23] || 0; s.encrypt = !!b[24]; } });
    return s;
  },
};

/* ------------------------------------------------------------------ */
/* WiFi                                                               */
/* ------------------------------------------------------------------ */

// arduino_event_id_t
const EV = {
  ready: 101, 'scan-done': 102, 'sta-start': 110, 'sta-stop': 111, 'sta-connected': 112, 'sta-disconnected': 113, 'sta-got-ip': 115, 'sta-lost-ip': 117,
  'ap-start': 130, 'ap-stop': 131, 'ap-sta-connected': 132, 'ap-sta-disconnected': 133, 'ap-sta-ip': 134,
};
const WL = { none: 1, up: 3, failed: 4, lost: 5, down: 6, joining: 6, idle: 6 };
const dbm = (x) => `${Math.round(x)} dBm`;
const FAR_DBM = -95;          // an access point whose signal is weaker than this on average is out of range

class WiFiClass {
  constructor(rt) {
    this.rt = rt;
    this.dev = null;            // the WiFi chip, once the sketch has touched WiFi
    this.found = [];            // result of the last scan
    this.scanState = -2;        // -2 none, -1 running, otherwise the number of networks
    this.handlers = [];
    this.hostname = null;
    this.stored = null;         // { ssid, pass } of the last begin()
    this.apName = '';
  }

  get net() {
    if (!this.dev) this.dev = this.rt.host.net((name, info) => this.event(name, info));
    return this.dev;
  }
  call(fn) { return this.rt.host.netCall(fn); }
  // the sketch has asked for a network at some point (what the Inspect tab looks at)
  get began() { return !!this.stored; }

  /* ---- events ---- */

  event(name, info) {
    const rt = this.rt, host = rt.host, n = this.dev;
    if (name === 'sta-disconnected') this.explain(info);
    if (name === 'sta-got-ip') host.unwarn && host.unwarn('wifi-');
    if (!this.handlers.length || !(name in EV)) return;
    const mac = (m) => (m ? macBytes(m) : new Uint8Array(6));
    const le = (ip) => { const x = ipNum(ip); return (((x & 255) << 24) | ((x >>> 8 & 255) << 16) | ((x >>> 16 & 255) << 8) | (x >>> 24)) >>> 0; };
    let data = {};
    if (name === 'sta-connected') data = { wifi_sta_connected: { ssid: info.ssid, ssid_len: info.ssid.length, bssid: mac(info.bssid), channel: info.channel, authmode: info.secure ? 3 : 0 } };
    else if (name === 'sta-disconnected') data = { wifi_sta_disconnected: { ssid: info.ssid, ssid_len: info.ssid.length, bssid: mac(info.bssid), reason: info.reason, rssi: info.rssi } };
    else if (name === 'sta-got-ip') data = { got_ip: { ip_info: { ip: { addr: le(info.ip) }, netmask: { addr: le(info.mask) }, gw: { addr: le(info.gw) } }, ip_changed: true } };
    else if (name === 'ap-sta-connected') data = { wifi_ap_staconnected: { mac: mac(info.mac), aid: info.aid } };
    else if (name === 'ap-sta-disconnected') data = { wifi_ap_stadisconnected: { mac: mac(info.mac), aid: info.aid } };
    else if (name === 'ap-sta-ip') data = { wifi_ap_staipassigned: { ip: { addr: le(info.ip) }, mac: mac(info.mac) } };
    else if (name === 'scan-done') data = { wifi_scan_done: { status: 0, number: this.found.length, scan_id: 1 } };
    for (const h of this.handlers) if (!h.id || h.id === EV[name]) rt.later(h.fn, 'a WiFi event function', [EV[name], data]);
    void n;
  }

  // Why the station is not on the network, in words, for the Problems tab.
  explain(info) {
    const host = this.rt.host, name = info.ssid, board = this.rt.board;
    const r = info.reason;
    if (r === REASON.ASSOC_LEAVE) return;
    const mine = this.dev.channels();
    // The strongest access point with that name is in reach, but only just: say so once.
    const weak = () => {
      const a = host.accessPoints().filter((x) => x.ssid === name && mine.includes(x.ch)).sort((x, y) => y.level - x.level)[0];
      if (!a || a.level >= WEAK_DBM) return;
      host.warn('wifi-weak', `"${name}" is at the edge of its range: ${a.label} is ${a.metres < 10 ? a.metres.toFixed(1) : Math.round(a.metres)} m from this board, and its signal arrives at about ${dbm(a.level)}, going up and down by several dB. Below roughly ${WEAK_DBM} dBm frames get lost and are repeated, joining can take several attempts, and the connection may drop and come back. Move the two closer together, or change the scale of the bench in the Network tab.`, 'info');
    };
    if (r === REASON.NO_AP_FOUND) {
      const all = host.accessPoints().filter((a) => a.ssid === name);
      const heard = all.filter((a) => mine.includes(a.ch));
      const near = heard.filter((a) => a.level > FAR_DBM);
      if (!all.length) {
        const others = [...new Set(host.accessPoints().map((a) => a.ssid))];
        host.warn('wifi-none', `WiFi.begin("${name}"): no access point with that name is on the air, so WiFi.status() is WL_NO_SSID_AVAIL and the board keeps scanning. ${others.length ? `The networks on this bench are ${others.map((s) => `"${s}"`).join(', ')}: the name must match letter for letter.` : 'There is no network on this bench at all: put a WiFi router on it (parts shelf, under Radio) and give it that name, or let another board open the network with WiFi.softAP().'}`);
      } else if (!heard.length) {
        host.warn('wifi-band', board.is5G
          ? `"${name}" is sending on ${all[0].band === 5 ? '5 GHz' : '2.4 GHz'} only, and WiFi.setBandMode() keeps this radio on the other band. The board cannot see the network until one of the two changes.`
          : `"${name}" is sending on 5 GHz only, and the ${board.chip} has a 2.4 GHz radio: it cannot see this network at all. Switch the router to 2.4 GHz, or use the ESP32-C5 board, which has both bands.`);
      } else if (!near.length) {
        host.warn('wifi-far', `"${name}" is too far away: ${heard[0].label} is ${heard[0].metres < 10 ? heard[0].metres.toFixed(1) : Math.round(heard[0].metres)} m from this board, and its signal arrives at about ${dbm(heard[0].level)}. Below roughly ${FAR_DBM} dBm a WiFi chip hears next to nothing. Move the two closer together, or change the scale of the bench in the Network tab.`);
      } else if (this.dev.sta.mismatch) {
        host.warn('wifi-open', this.dev.sta.mismatch === 'open'
          ? `"${name}" is an open network, but the sketch gave WiFi.begin() a password. A station that expects a protected network does not join an open one: leave the password out, or give the access point one.`
          : `"${name}" is protected with a password, but WiFi.begin() was called without one. Pass it as the second argument.`);
      } else weak();
    } else if (r === REASON.HANDSHAKE_4WAY_TIMEOUT || r === REASON.AUTH_FAIL) {
      host.warn('wifi-key', `"${name}" refused the password of this sketch. The access point and the station must have exactly the same one, capital letters included. ${r === REASON.AUTH_FAIL ? 'After two refusals the board gives up: WiFi.status() is now WL_CONNECT_FAILED.' : ''}`.trim());
    } else if (r === REASON.BEACON_TIMEOUT) {
      host.warn('wifi-lost', `The board has lost "${name}": no beacon of the access point arrived for six seconds${info.rssi ? `, and the last ones came in at ${dbm(info.rssi)}` : ''}. It is out of range or switched off. The board keeps looking and joins again when the network is back.`, 'info');
    } else if (r === REASON.AUTH_EXPIRE || r === REASON.ASSOC_EXPIRE || r === REASON.HANDSHAKE_TIMEOUT) {
      // no answer in the middle of joining: on a weak signal that is the distance
      weak();
    } else if (r === REASON.ASSOC_TOOMANY) {
      host.warn('wifi-full', `"${name}" has no room for another station. An access point opened with WiFi.softAP() takes four stations unless its fifth argument says otherwise (ten at most).`);
    } else if (r === REASON.AUTH_LEAVE || r === REASON.NOT_ASSOCED || r === REASON.NOT_AUTHED) {
      host.warn('wifi-kicked', `"${name}" sent the board away (reason ${r}): the access point was switched off, restarted or changed its settings. The board looks for it again.`, 'info');
    }
  }

  onEvent(fn, id) {
    if (typeof fn !== 'function') return 0;
    this.handlers.push({ fn, id: id === undefined ? 0 : Math.trunc(id) });
    return this.handlers.length;
  }
  removeEvent(id) { if (typeof id === 'number' && this.handlers[id - 1]) this.handlers[id - 1].fn = function* () {}; }

  /* ---- mode ---- */

  mode(m) {
    m = m === undefined ? 1 : Math.trunc(m) & 3;
    if (!this.dev && m === 0) return true;
    this.rt.t += 1500;
    this.call(() => this.net.setMode(m));
    return true;
  }
  getMode() { return this.dev ? this.dev.mode : 0; }
  enableSTA(on) { return this.mode(on ? this.getMode() | 1 : this.getMode() & 2); }
  enableAP(on) { return this.mode(on ? this.getMode() | 2 : this.getMode() & 1); }
  get started() { return !!this.dev && this.dev.mode !== 0; }

  /* ---- station ---- */

  begin(ssid, pass, channel, bssid) {
    const rt = this.rt;
    if (ssid === undefined) {
      if (!this.stored) { rt.host.warn('wifi-begin', 'WiFi.begin() without a name joins the network that was used last, and this sketch has not named one yet: write WiFi.begin(ssid, password).'); return 6; }
      ssid = this.stored.ssid; pass = this.stored.pass;
    }
    ssid = cstr(ssid); pass = pass === undefined || pass === 0 || pass === null ? '' : cstr(pass);
    if (!ssid || ssid.length > 32) { rt.host.warn('wifi-ssid', `WiFi.begin(): a network name has 1 to 32 characters, and this one has ${ssid.length}.`); return 4; }
    if (pass && pass.length < 8) { rt.host.warn('wifi-pass', `WiFi.begin(): the password "${pass}" has ${pass.length} characters. WPA2 needs at least 8, so the board does not even try.`); return 4; }
    this.stored = { ssid, pass };
    rt.t += 3000;
    const n = this.net;
    if (this.hostname) n.stack.hostname = this.hostname;
    this.call(() => n.begin(ssid, pass, channel ? Math.trunc(channel) : 0, macOf(bssid)));
    return this.status();
  }

  status() {
    const n = this.dev;
    if (!n || !(n.mode & 1)) return 255;
    if (n.status === 'up' && n.sta.state !== 'run') return 6;
    return WL[n.status] || 6;
  }
  isConnected() { return !!this.dev && this.dev.connected; }
  *waitForConnectResult(ms) {
    yield* this.rt.waitNet(() => { const s = this.status(); return s === 3 || s === 4 || s === 1; }, (ms === undefined ? 60000 : Number(ms)) * 1000);
    return this.status();
  }

  disconnect(off) {
    if (!this.dev) return true;
    this.call(() => { this.dev.disconnect(); if (off) this.dev.setMode(this.dev.mode & 2); });
    return true;
  }
  reconnect() {
    if (!this.stored) return false;
    this.call(() => this.net.begin(this.stored.ssid, this.stored.pass, 0, null));
    return true;
  }
  setAutoReconnect(on) { this.net.autoReconnect = on === undefined ? true : !!on; return true; }
  getAutoReconnect() { return this.dev ? this.dev.autoReconnect : true; }
  setSleep() { return true; }
  getSleep() { return true; }
  persistent() {}

  config(ip, gw, mask, dns) {
    const n = this.net;
    ip = ip4(ip);
    if (ip === ANY) { n.fixed = null; return true; }
    n.fixed = { ip, gw: gw === undefined ? ANY : ip4(gw), mask: mask === undefined ? '255.255.255.0' : ip4(mask), dns: dns === undefined ? (gw === undefined ? ANY : ip4(gw)) : ip4(dns) };
    if (n.sta.state === 'run') this.call(() => { n.dhcp.stop(); n.gotIp(n.fixed); });
    return true;
  }

  sta() { return this.dev && this.dev.connected ? this.dev.staNet : null; }
  localIP() { const i = this.sta(); return i ? i.ip : ANY; }
  subnetMask() { const i = this.sta(); return i ? i.mask : ANY; }
  gatewayIP() { const i = this.sta(); return i ? i.gw : ANY; }
  dnsIP() { const i = this.sta(); return i ? i.dns : ANY; }
  broadcastIP() { const i = this.sta(); return i ? netBroadcast(i.ip, i.mask) : ANY; }
  networkID() { const i = this.sta(); return i ? ipStr((ipNum(i.ip) & ipNum(i.mask)) >>> 0) : ANY; }
  macAddress(dest) {
    const mac = this.rt.host.mac;
    if (dest !== undefined && dest !== null && typeof dest === 'object') { putBytes(dest, macBytes(mac)); return dest; }
    return mac;
  }
  getHostname() { return this.hostname || this.rt.host.hostname; }
  setHostname(name) { this.hostname = cstr(name).slice(0, 32); if (this.dev) this.dev.stack.hostname = this.hostname; return true; }
  psk() { return this.stored ? this.stored.pass : ''; }

  SSID(i) {
    if (i !== undefined) { const n = this.found[Math.trunc(i)]; return n ? n.ssid : ''; }
    return this.isConnected() ? this.dev.sta.ap.ssid : '';
  }
  RSSI(i) {
    if (i !== undefined) { const n = this.found[Math.trunc(i)]; return n ? n.rssi : 0; }
    const n = this.dev;
    return n && n.sta.state === 'run' ? Math.round(n.sta.rssi) : 0;
  }
  channel(i) {
    if (i !== undefined) { const n = this.found[Math.trunc(i)]; return n ? n.channel : 0; }
    return this.started ? this.dev.radio.ch : 0;
  }
  encryptionType(i) { const n = this.found[Math.trunc(i)]; return n ? n.auth : 0; }
  BSSIDstr(i) {
    if (i !== undefined) { const n = this.found[Math.trunc(i)]; return n ? n.bssid : ''; }
    return this.isConnected() ? this.dev.sta.ap.bssid : '';
  }

  // in quarters of a dBm, as wifi_power_t counts
  setTxPower(q) {
    q = Math.trunc(q);
    if (!this.started) { this.rt.host.warn('wifi-power-early', 'WiFi.setTxPower() did nothing: the radio is still off. Call WiFi.mode() or WiFi.begin() first.'); return false; }
    this.dev.radio.dbm = Math.max(-1, Math.min(this.dev.radio.maxDbm, q / 4));
    return true;
  }
  getTxPower() { return this.started ? Math.round(this.dev.radio.dbm * 4) : 78; }

  /* ---- bands ---- */

  getBand() { return this.isConnected() && this.dev.radio.band === 5 ? 2 : 1; }
  getBandMode() { return this.rt.board.is5G ? (this.dev ? this.dev.bandMode : 3) : 1; }
  setBandMode(m) {
    m = Math.trunc(m);
    const host = this.rt.host, board = this.rt.board;
    if (m < 1 || m > 3) { host.warn('wifi-bandmode', `WiFi.setBandMode(${m}): the mode must be WIFI_BAND_MODE_2G_ONLY, WIFI_BAND_MODE_5G_ONLY or WIFI_BAND_MODE_AUTO.`); return false; }
    if (!board.is5G) {
      if (m === 2) host.warn('wifi-no5g', `WiFi.setBandMode(WIFI_BAND_MODE_5G_ONLY) failed: the ${board.chip} only has a 2.4 GHz radio. Of the boards here, the ESP32-C5 is the one that can use 5 GHz.`);
      return m !== 2;
    }
    if (!this.started) {
      host.warn('wifi-band-early', 'WiFi.setBandMode() did nothing: the radio is still off. Call WiFi.mode(WIFI_STA) first, then choose the band, then WiFi.begin().');
      return false;
    }
    const n = this.dev;
    if (m !== n.bandMode) {
      n.bandMode = m;
      this.rt.t += 100000;
      // a station that is joined on a band the radio no longer uses has to look again
      const off = n.sta.state !== 'idle' && !n.channels().includes(n.radio.ch);
      if (n.sta.want) { n.sta.want.channels = n.channels(); if (off) this.call(() => n.begin(this.stored.ssid, this.stored.pass, 0, null)); }
    }
    return true;
  }

  /* ---- scanning ---- */

  // Listens on every channel of the active bands. Returns how many networks answered, or
  // with scanNetworks(true) at once, and scanComplete() tells when it is over.
  *scanNetworks(async, hidden) {
    const rt = this.rt;
    if (!this.started || !(this.dev.mode & 1)) this.mode(this.getMode() | 1);
    const n = this.dev;
    this.found = [];
    this.scanState = -1;
    const ok = this.call(() => n.scan((list) => {
      this.found = list.filter((e) => hidden || e.ssid).map((e) => ({ ssid: e.ssid, band: e.band, channel: e.ch, rssi: Math.round(e.rssi), auth: e.secure ? 3 : 0, bssid: e.bssid }));
      this.scanState = this.found.length;
      this.event('scan-done', {});
    }));
    if (!ok) {
      this.scanState = -2;
      rt.host.warn('wifi-scan-busy', 'WiFi.scanNetworks() failed: the radio is in the middle of joining a network and cannot scan at the same time. Scan before WiFi.begin(), or once the board is connected.');
      return -2;
    }
    if (async) return -1;
    yield* rt.waitNet(() => this.scanState !== -1, 20e6);
    return this.scanState;
  }
  scanComplete() { return this.scanState; }
  scanDelete() { this.found = []; this.scanState = -2; }

  /* ---- access point ---- */

  softAP(ssid, pass, channel, hidden, max) {
    const rt = this.rt;
    ssid = cstr(ssid); pass = pass === undefined || pass === 0 || pass === null ? '' : cstr(pass);
    if (!ssid || ssid.length > 32) { rt.host.warn('ap-ssid', `WiFi.softAP(): a network name has 1 to 32 characters, and this one has ${ssid.length}. The access point was not started.`); return false; }
    if (pass && pass.length < 8) { rt.host.warn('ap-pass', `WiFi.softAP(): the password "${pass}" has ${pass.length} characters. WPA2 needs at least 8, so the access point was not started. Leave the password out for an open network.`); return false; }
    channel = channel === undefined ? 1 : Math.trunc(channel);
    max = max === undefined ? 4 : Math.trunc(max);
    if (max < 1 || max > 10) { rt.host.warn('ap-max', `WiFi.softAP(): the chip takes 1 to 10 stations, not ${max}. It uses ${Math.max(1, Math.min(10, max))}.`); max = Math.max(1, Math.min(10, max)); }
    const n = this.net;
    if (!n.channels().includes(channel)) { rt.host.warn('ap-channel', `WiFi.softAP(): channel ${channel} is not one this radio can use (${n.radio.bands.includes(5) ? '1 to 13, or 36 and up on 5 GHz' : '1 to 13'}). The access point uses channel ${n.channels()[0]}.`); channel = n.channels()[0]; }
    rt.t += 20000;
    this.apName = ssid;
    this.call(() => n.softAP({ ssid, pass, channel, hidden: !!hidden, max }));
    if (n.sta.state !== 'idle' && n.radio.ch !== channel) rt.host.warn('ap-follows', `The access point was asked for channel ${channel}, but the board has one radio, and its station side is on channel ${n.radio.ch}. The access point sends there too, and moves again whenever the station joins a network on another channel.`, 'info');
    return true;
  }
  softAPConfig(ip, gw, mask) {
    const n = this.net;
    n.apAddr = { ip: ip4(ip), gw: gw === undefined ? ip4(ip) : ip4(gw), mask: mask === undefined ? '255.255.255.0' : ip4(mask) };
    if (n.ap.up) this.call(() => { const o = { ssid: n.ap.ssid, pass: n.ap.pass, channel: n.radio.ch, hidden: n.ap.hidden, max: n.ap.max }; n.softAPstop(); n.softAP(o); });
    return true;
  }
  softAPdisconnect(off) {
    if (!this.dev) return true;
    this.call(() => { this.dev.softAPstop(); if (off) this.dev.setMode(this.dev.mode & 1); });
    return true;
  }
  softAPIP() { return this.dev && this.dev.ap.up ? this.dev.apNet.ip : ANY; }
  softAPBroadcastIP() { return this.dev && this.dev.ap.up ? netBroadcast(this.dev.apNet.ip, this.dev.apNet.mask) : ANY; }
  softAPSubnetMask() { return this.dev && this.dev.ap.up ? this.dev.apNet.mask : ANY; }
  softAPmacAddress() { return this.dev ? this.dev.ap.mac : PG.wifi.macAdd(this.rt.host.mac, 1); }
  softAPgetStationNum() { return this.dev && this.dev.ap.up ? this.dev.ap.count() : 0; }
  softAPSSID() { return this.dev && this.dev.ap.up ? this.dev.ap.ssid : ''; }
  softAPgetHostname() { return this.getHostname(); }
  softAPsetHostname(name) { return this.setHostname(name); }

  // Looks a name up; fills the IPAddress variable. 1 when it worked.
  *hostByName(name, dest) {
    let out;
    this.call(() => this.net.stack.resolve(cstr(name), (ip) => { out = ip; }));
    yield* this.rt.waitNet(() => out !== undefined, 5e6);
    if (out && isBox(dest)) dest.v = out;
    return out ? 1 : 0;
  }
}

/* ------------------------------------------------------------------ */
/* Text and bytes for the things a sketch can print to                */
/* ------------------------------------------------------------------ */

const printText = (v, fmt, isFloat) => (v === undefined ? '' : fmtValue(v, fmt, isFloat));
// write(byte), write("text"), write(buffer, len), write(&value, sizeof(value))
function writeBytes(v, len) {
  if (len === undefined) {
    if (isBox(v) && typeof v.v !== 'string' && (v.v === null || typeof v.v !== 'object')) return Uint8Array.of(Number(v.v) & 255);
    if (typeof v === 'number') return Uint8Array.of(v & 255);
  }
  return bytesOf(v, len);
}

// Why a name has no address, for the Problems tab.
const noName = (name) => `the name "${name}" could not be looked up. A WiFi router knows the boards that joined it by their host names, and with its uplink switched on it finds every other name out there, where a time server and an MQTT broker answer. The network a board opens itself has no name server: use addresses there.`;

/* ------------------------------------------------------------------ */
/* WiFiUDP                                                            */
/* ------------------------------------------------------------------ */

class WiFiUDP {
  constructor(rt) {
    this.rt = rt;
    this.port = 0;
    this.rx = [];               // datagrams that have arrived: { data, ip, port }
    this.cur = null;            // the one parsePacket() has opened, with the read position
    this.tx = null;             // the one beginPacket() has opened
    this.dropped = 0;
  }
  get stack() { return this.rt.o.WiFi.net.stack; }

  begin(port) {
    port = Math.trunc(port);
    this.stop();
    const ok = this.stack.udpOpen(port, (data, ip, from) => {
      // the chip keeps a few datagrams; what comes on top of that is lost
      if (this.rx.length >= 8) { this.dropped++; return; }
      this.rx.push({ data, ip, port: from });
    });
    if (!ok) { this.rt.host.warn(`udp-port-${port}`, `udp.begin(${port}) failed: another WiFiUDP object of this sketch already listens on that port.`); return 0; }
    this.port = port;
    return 1;
  }
  stop() { if (this.port) { this.stack.udpClose(this.port); this.port = 0; } this.rx = []; this.cur = null; this.tx = null; }

  // a name is looked up first, which takes a moment
  *beginPacket(ip, port) {
    const rt = this.rt;
    let to = cstr(ip);
    if (!isIp(to)) {
      const name = to;
      let found = this.stack.ifs.some((i) => i.up) ? undefined : null;
      if (found === undefined) {
        rt.host.netCall(() => this.stack.resolve(name, (a) => { found = a; }));
        yield* rt.waitNet(() => found !== undefined, 5e6);
      }
      if (!found) { rt.host.warn(`dns-${name}`, `udp.beginPacket("${name}", ...): ${noName(name)}`); return 0; }
      rt.host.unwarn(`dns-${name}`);
      to = found;
    }
    this.tx = { ip: to, port: Math.trunc(port), parts: [], size: 0 };
    return 1;
  }
  add(bytes) {
    if (!this.tx) { this.rt.host.warn('udp-nopacket', 'Data was written to a WiFiUDP object outside a packet. Call udp.beginPacket(address, port) first, and udp.endPacket() to send.'); return 0; }
    // one datagram takes as much as fits into one frame
    const n = Math.min(bytes.length, 1460 - this.tx.size);
    if (n < bytes.length) this.rt.host.warn('udp-big', 'A UDP packet takes 1460 bytes at most. What was written beyond that is left out: send it in a second packet.');
    if (n > 0) { this.tx.parts.push(bytes.subarray(0, n)); this.tx.size += n; }
    return n;
  }
  write(v, len) { return this.add(writeBytes(v, len)); }
  print(v, fmt, isFloat) { return this.add(toBytes(printText(v, fmt, isFloat))); }
  println(v, fmt, isFloat) { return this.add(toBytes(printText(v, fmt, isFloat) + '\r\n')); }
  printf(format, ...args) { return this.add(toBytes(sprintf(format, args))); }

  endPacket() {
    const rt = this.rt, tx = this.tx;
    if (!tx) return 0;
    this.tx = null;
    const data = new Uint8Array(tx.size);
    let o = 0;
    for (const p of tx.parts) { data.set(p, o); o += p.length; }
    // a socket that was never bound gets a port of its own, so that an answer finds it
    if (!this.port && !this.begin(this.stack.port())) return 0;
    rt.t += 150;
    const ok = rt.host.netCall(() => this.stack.udpSend(this.port, tx.ip, tx.port, data));
    if (!ok) rt.host.warn('udp-noroute', `udp.endPacket() could not send to ${tx.ip}: the board is on no network that leads there. Its addresses: ${this.stack.ifs.filter((i) => i.up).map((i) => i.ip).join(', ') || 'none, WiFi is not connected'}.`);
    return ok ? 1 : 0;
  }

  parsePacket() {
    this.cur = this.rx.shift() || null;
    if (!this.cur) return 0;
    this.cur.at = 0;
    return this.cur.data.length;
  }
  available() { return this.cur ? this.cur.data.length - this.cur.at : 0; }
  read(dest, len) {
    const c = this.cur;
    if (dest === undefined) return c && c.at < c.data.length ? c.data[c.at++] : -1;
    if (!c) return 0;
    const n = Math.max(0, Math.min(len === undefined ? Infinity : Math.trunc(len), c.data.length - c.at));
    const part = c.data.subarray(c.at, c.at + n);
    c.at += n;
    putBytes(dest, part);
    return n;
  }
  peek() { const c = this.cur; return c && c.at < c.data.length ? c.data[c.at] : -1; }
  flush() { if (this.cur) this.cur.at = this.cur.data.length; }
  clear() { this.flush(); }
  readString() { const c = this.cur; if (!c) return ''; const s = toText(c.data.subarray(c.at)); c.at = c.data.length; return s; }
  remoteIP() { return this.cur ? this.cur.ip : ANY; }
  remotePort() { return this.cur ? this.cur.port : 0; }
}

/* ------------------------------------------------------------------ */
/* WiFiClient and WiFiServer                                          */
/* ------------------------------------------------------------------ */

class WiFiClient {
  constructor(rt, conn) {
    this.rt = rt;
    this.conn = conn || null;
    this.timeout = 1000;        // of the reading functions, in milliseconds
    this.noDelay = false;
  }
  get stack() { return this.rt.o.WiFi.net.stack; }

  // What `if (client)` asks: is there a connection behind this object?
  ok() { return this.connected(); }

  *connect(host, port, ms) {
    const rt = this.rt;
    host = cstr(host); port = Math.trunc(port);
    this.stop();
    if (!this.stack.ifs.some((i) => i.up)) {
      rt.host.warn('tcp-nonet', `client.connect("${host}", ${port}) failed at once: the board is on no network. Wait for WiFi.status() == WL_CONNECTED, or start an access point, before connecting.`);
      return 0;
    }
    let ip = host;
    if (!isIp(host)) {
      ip = undefined;
      rt.host.netCall(() => this.stack.resolve(host, (a) => { ip = a; }));
      yield* rt.waitNet(() => ip !== undefined, 5e6);
      if (ip) rt.host.unwarn(`dns-${host}`);
      if (!ip) { rt.host.warn(`dns-${host}`, `client.connect("${host}", ${port}): ${noName(host)}`); return 0; }
    }
    const conn = rt.host.netCall(() => this.stack.connect(ip, port));
    if (!conn) { rt.host.warn(`tcp-noroute-${ip}`, `client.connect(): no network of this board leads to ${ip}. Its addresses: ${this.stack.ifs.filter((i) => i.up).map((i) => i.ip).join(', ')}. Only a WiFi router has a way out of its own network.`); return 0; }
    conn.noDelay = this.noDelay;
    yield* rt.waitNet(() => conn.state !== 'syn-sent', (ms === undefined ? 3000 : Number(ms)) * 1000);
    if (conn.state === 'syn-sent') { rt.host.netCall(() => conn.abort()); return 0; }
    if (!conn.open) return 0;
    this.conn = conn;
    return 1;
  }

  // as on the chip: true until the other side has closed and everything it sent is read
  connected() { const c = this.conn; return !!c && (c.inq.length > 0 || (c.open && !c.ended)); }
  available() { return this.conn ? this.conn.inq.length : 0; }
  read(dest, len) {
    const c = this.conn;
    if (dest === undefined) {
      if (!c || !c.inq.length) return -1;
      return this.rt.host.netCall(() => c.read(1))[0];
    }
    if (!c) return 0;
    const part = this.rt.host.netCall(() => c.read(Math.max(0, len === undefined ? c.inq.length : Math.trunc(len))));
    putBytes(dest, part);
    return part.length;
  }
  readBytes(dest, len) { return this.read(dest, len); }
  peek() { return this.conn && this.conn.inq.length ? this.conn.inq.byte(0) : -1; }

  *wait() {
    const c = this.conn;
    return yield* this.rt.waitNet(() => c.inq.length > 0 || c.ended, this.timeout * 1000);
  }
  *readStringUntil(term) {
    const c = this.conn;
    if (!c) return '';
    const t = typeof term === 'string' ? term.charCodeAt(0) : Number(term) & 255;
    const got = [];
    for (;;) {
      const i = c.inq.indexOf(t);
      if (i >= 0) { got.push(this.rt.host.netCall(() => c.read(i + 1)).subarray(0, i)); break; }
      if (c.inq.length) got.push(this.rt.host.netCall(() => c.read(c.inq.length)));
      if (c.ended || !(yield* this.wait()) || (c.ended && !c.inq.length)) break;
    }
    return toText(Uint8Array.from(got.flatMap((g) => [...g])));
  }
  *readString() {
    const c = this.conn;
    if (!c) return '';
    const got = [];
    for (;;) {
      if (c.inq.length) got.push(this.rt.host.netCall(() => c.read(c.inq.length)));
      if ((c.ended && !c.inq.length) || !(yield* this.wait())) break;
    }
    return toText(Uint8Array.from(got.flatMap((g) => [...g])));
  }

  // Hands bytes to the connection; waits while its buffer is full.
  *send(bytes) {
    const rt = this.rt, c = this.conn;
    if (!c || !c.open) return 0;
    let sent = 0;
    while (sent < bytes.length) {
      sent += rt.host.netCall(() => c.write(bytes.subarray(sent)));
      if (sent >= bytes.length) break;
      const ok = yield* rt.waitNet(() => c.space() > 0 || !c.open, 5e6);
      if (!ok || !c.open) break;
    }
    rt.t += 20 + bytes.length / 20;
    return sent;
  }
  *write(v, len) { return yield* this.send(writeBytes(v, len)); }
  *print(v, fmt, isFloat) { return yield* this.send(toBytes(printText(v, fmt, isFloat))); }
  *println(v, fmt, isFloat) { return yield* this.send(toBytes(printText(v, fmt, isFloat) + '\r\n')); }
  *printf(format, ...args) { return yield* this.send(toBytes(sprintf(format, args))); }

  flush() {}
  stop() {
    const c = this.conn;
    this.conn = null;
    if (c && c.state !== 'closed') this.rt.host.netCall(() => c.close());
  }
  setTimeout(ms) { this.timeout = Math.max(0, Number(ms) || 0); }
  setNoDelay(on) { this.noDelay = !!on; if (this.conn) this.conn.noDelay = this.noDelay; }
  remoteIP() { return this.conn ? this.conn.rip : ANY; }
  remotePort() { return this.conn ? this.conn.rport : 0; }
  localIP() { return this.conn ? this.conn.lip : ANY; }
  localPort() { return this.conn ? this.conn.lport : 0; }
}

class WiFiServer {
  constructor(rt, port, max) {
    this.rt = rt;
    this.port = port === undefined ? 80 : Math.trunc(port);
    this.max = max === undefined ? 4 : Math.trunc(max);
    this.listener = null;
    this.polls = 0;
    rt.tcpServers.push(this);
  }
  get stack() { return this.rt.o.WiFi.net.stack; }
  begin(port) {
    if (port !== undefined && port !== 0) this.port = Math.trunc(port);
    if (this.listener) return;
    this.listener = this.stack.listen(this.port, this.max);
    if (!this.listener) this.rt.host.warn(`tcp-port-${this.port}`, `server.begin(): port ${this.port} is in use by another server of this sketch.`);
  }
  // A client that has connected, or an empty WiFiClient.
  accept() {
    this.polls++;
    const c = this.listener ? this.listener.accept() : null;
    return new WiFiClient(this.rt, c);
  }
  available() { return this.accept(); }
  hasClient() { return !!this.listener && this.listener.queue.length > 0; }
  ok() { return !!this.listener; }
  end() { if (this.listener) { this.rt.host.netCall(() => this.listener.close()); this.listener = null; } }
  close() { this.end(); }
  stop() { this.end(); }
  setNoDelay() {}
}

/* ------------------------------------------------------------------ */
/* WebServer                                                          */
/* ------------------------------------------------------------------ */

const STATUS = { 200: 'OK', 201: 'Created', 204: 'No Content', 301: 'Moved Permanently', 302: 'Found', 303: 'See Other', 304: 'Not Modified', 307: 'Temporary Redirect',
  400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 500: 'Internal Server Error', 501: 'Not Implemented', 503: 'Service Unavailable' };
const METHOD = { GET: 1, POST: 2, DELETE: 4, PUT: 8, PATCH: 16, HEAD: 32, OPTIONS: 64 };

// Takes the bytes of a request or an answer apart. Null while the header is not complete;
// otherwise { line, headers, body, complete }. A request without a Content-Length has no
// body; an answer without one goes on until the server closes (final).
function parseHttp(bytes, final, request) {
  let cut = -1;
  for (let i = 0; i + 3 < bytes.length; i++) if (bytes[i] === 13 && bytes[i + 1] === 10 && bytes[i + 2] === 13 && bytes[i + 3] === 10) { cut = i; break; }
  if (cut < 0) return null;
  const lines = toText(bytes.subarray(0, cut)).split('\r\n');
  const headers = lines.slice(1).map((l) => { const i = l.indexOf(':'); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; });
  const h = headers.find((x) => x[0].toLowerCase() === 'content-length');
  const want = h ? Number(h[1]) || 0 : null;
  const have = bytes.length - cut - 4;
  const complete = want === null ? !!(final || request) : have >= want;
  return { line: lines[0], headers, body: bytes.subarray(cut + 4, want === null ? (request ? cut + 4 : bytes.length) : cut + 4 + want), complete, want };
}

const join = (a, b) => { const out = new Uint8Array(a.length + b.length); out.set(a); out.set(b, a.length); return out; };

class WebServer {
  constructor(rt, port) {
    this.rt = rt;
    this.port = port === undefined ? 80 : Math.trunc(port);
    this.routes = [];
    this.notFound = null;
    this.listening = false;
    this.listener = null;
    this.conn = null;           // the browser that is being served
    this.raw = new Uint8Array(0);
    this.cur = null;            // the request being answered
    this.sent = null;
    this.headers = [];
    this.polls = 0;             // how often handleClient() ran
    this.lastPoll = 0;
    this.served = 0;
    rt.servers.push(this);
  }
  on(path, a, b) {
    const fn = typeof a === 'function' ? a : b;
    if (typeof fn !== 'function') return;
    this.routes.push({ path: cstr(path), method: typeof a === 'function' ? 127 : Math.trunc(a), fn });
  }
  onNotFound(fn) { if (typeof fn === 'function') this.notFound = fn; }
  begin(port) {
    const rt = this.rt;
    if (port !== undefined) this.port = Math.trunc(port);
    if (this.listening) return;
    const wifi = rt.o.WiFi;
    if (!wifi.began && !(wifi.dev && wifi.dev.ap.up)) rt.host.warn('web-nowifi', 'server.begin() was called, but the board is on no network. Call WiFi.begin(ssid, password) and wait for WL_CONNECTED first, or open a network with WiFi.softAP().');
    this.listener = wifi.net.stack.listen(this.port, 5);
    this.listening = !!this.listener;
  }
  close() {
    if (this.listener) this.rt.host.netCall(() => { this.listener.close(); if (this.conn) this.conn.abort(); });
    this.listener = null; this.conn = null; this.listening = false;
  }
  stop() { this.close(); }

  *handleClient() {
    const rt = this.rt, host = rt.host;
    this.polls++;
    this.lastPoll = rt.t;
    if (!this.listener) return;
    if (!this.conn) {
      const c = this.listener.accept();
      if (!c) return;
      this.conn = c;
      this.raw = new Uint8Array(0);
      this.since = rt.t;
    }
    const c = this.conn;
    if (c.inq.length) this.raw = join(this.raw, host.netCall(() => c.read(c.inq.length)));
    const p = parseHttp(this.raw, c.ended, true);
    if (!p || !p.complete) {
      // a browser that connects and says nothing is dropped after five seconds
      if (c.state === 'closed' || (c.ended && !c.inq.length) || rt.t - this.since > 5e6) { host.netCall(() => c.close()); this.conn = null; }
      return;
    }
    this.conn = null;
    const m = /^(\S+) (\S+)/.exec(p.line) || [0, 'GET', '/'];
    const q = m[2].indexOf('?');
    let path = q < 0 ? m[2] : m[2].slice(0, q);
    try { path = decodeURIComponent(path); } catch (_) { /* keep it as it came */ }
    const body = toText(p.body);
    const args = [];
    const addArgs = (text) => { for (const [k, v] of new URLSearchParams(text)) args.push([k, v]); };
    if (q >= 0) addArgs(m[2].slice(q + 1));
    const type = (p.headers.find((x) => x[0].toLowerCase() === 'content-type') || ['', ''])[1];
    if (m[1] === 'POST' && body && /x-www-form-urlencoded/i.test(type)) addArgs(body);
    const req = { method: METHOD[m[1]] || 1, path, args, body, headers: p.headers, from: c.rip };
    rt.t += 400;
    this.cur = req;
    this.sent = null;
    this.headers = [];
    const route = this.routes.find((r) => r.path === req.path && (r.method === 127 || r.method === req.method));
    const fn = route ? route.fn : this.notFound;
    if (fn) {
      rt.d++;
      try { yield* fn(); } finally { rt.d--; this.cur = null; }
    }
    this.cur = null;
    let res = this.sent;
    if (!fn) res = { code: 404, type: 'text/plain', body: 'Not found: ' + req.path };
    else if (!res) {
      host.warn(`web-nosend-${req.path}`, `The function for ${req.path} returned without calling server.send(). The browser gets an empty answer. Every handler must end with server.send(code, type, text).`);
      res = { code: 200, type: 'text/plain', body: '' };
    }
    const payload = toBytes(res.body);
    const head = `HTTP/1.1 ${res.code} ${STATUS[res.code] || ''}\r\nContent-Type: ${res.type}\r\nContent-Length: ${payload.length}\r\nConnection: close\r\n${this.headers.map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n`;
    const out = join(toBytes(head), payload);
    // the answer goes into the connection as fast as the browser takes it
    let done = 0;
    while (done < out.length && c.open) {
      done += host.netCall(() => c.write(out.subarray(done)));
      if (done >= out.length) break;
      if (!(yield* rt.waitNet(() => c.space() > 0 || !c.open, 5e6))) break;
    }
    host.netCall(() => c.close());
    this.served++;
  }
  send(code, type, body) {
    if (!this.cur) {
      this.rt.host.warn('web-send-outside', 'server.send() only works inside a function that answers a request, one you registered with server.on().');
      return;
    }
    this.sent = { code: Math.trunc(code) || 200, type: type === undefined ? 'text/html' : cstr(type), body: body === undefined ? '' : typeof body === 'string' ? body : cstr(body) };
  }
  sendHeader(name, value) { this.headers.push([cstr(name), cstr(value)]); }
  arg(name) {
    if (!this.cur) return '';
    if (typeof name === 'number') { const e = this.cur.args[Math.trunc(name)]; return e ? e[1] : ''; }
    name = cstr(name);
    if (name === 'plain') return this.cur.body || '';
    const e = this.cur.args.find((x) => x[0] === name);
    return e ? e[1] : '';
  }
  hasArg(name) { name = cstr(name); return !!this.cur && (name === 'plain' ? !!this.cur.body : this.cur.args.some((x) => x[0] === name)); }
  args() { return this.cur ? this.cur.args.length : 0; }
  argName(i) { const e = this.cur && this.cur.args[Math.trunc(i)]; return e ? e[0] : ''; }
  uri() { return this.cur ? this.cur.path : ''; }
  method() { return this.cur ? this.cur.method : 1; }
  header(name) { name = cstr(name).toLowerCase(); const h = this.cur && this.cur.headers.find((x) => x[0].toLowerCase() === name); return h ? h[1] : ''; }
  hasHeader(name) { return this.header(name) !== ''; }
  clientIP() { return this.cur ? this.cur.from : ANY; }
}

/* ------------------------------------------------------------------ */
/* HTTPClient                                                         */
/* ------------------------------------------------------------------ */

const HTTP_ERR = {
  '-1': 'connection refused', '-2': 'send header failed', '-3': 'send payload failed', '-4': 'not connected', '-5': 'connection lost', '-6': 'no stream',
  '-7': 'no HTTP server', '-8': 'too less ram', '-9': 'Transfer-Encoding not supported', '-10': 'Stream write error', '-11': 'read Timeout',
};

class HTTPClient {
  constructor(rt) {
    this.rt = rt;
    this.url = null;
    this.headers = [];
    this.timeout = 5000;
    this.connectTimeout = 5000;
    this.body = '';
    this.size = -1;
    this.code = 0;
    this.resHeaders = [];
    this.client = null;
  }

  // begin(url) or begin(client, url)
  begin(a, b) {
    const url = cstr(b === undefined ? a : b);
    const m = /^(https?):\/\/([^/:?#]+)(?::(\d+))?([^#]*)/i.exec(url);
    this.url = null;
    this.headers = [];
    this.body = ''; this.size = -1; this.code = 0;
    if (!m) { this.rt.host.warn('http-url', `http.begin("${url}"): that is not an address. It looks like "http://192.168.4.1/path".`); return false; }
    if (m[1].toLowerCase() === 'https') { this.rt.host.warn('http-tls', 'http.begin(): https addresses need encryption (WiFiClientSecure), which this simulator does not have. Use http:// between the boards on the bench; there are no web servers behind the router.'); return false; }
    this.url = { host: m[2], port: m[3] ? Number(m[3]) : 80, path: m[4] || '/' };
    if (this.url.path[0] !== '/') this.url.path = '/' + this.url.path;
    return true;
  }
  addHeader(name, value) { this.headers.push([cstr(name), cstr(value)]); }
  setTimeout(ms) { this.timeout = Number(ms) || 0; }
  setConnectTimeout(ms) { this.connectTimeout = Number(ms) || 0; }
  setReuse() {}
  setUserAgent(v) { this.agent = cstr(v); }

  *request(method, payload) {
    const rt = this.rt;
    if (!this.url) { rt.host.warn('http-begin', `http.${method}() was called before http.begin(url), so there is nowhere to send the request.`); return -4; }
    const u = this.url;
    const client = this.client = new WiFiClient(rt);
    if (!(yield* client.connect(u.host, u.port, this.connectTimeout))) { this.code = -1; return -1; }
    const body = payload === undefined ? new Uint8Array(0) : bytesOf(payload);
    const has = (n) => this.headers.some((h) => h[0].toLowerCase() === n);
    const head = `${method} ${u.path} HTTP/1.1\r\nHost: ${u.host}${u.port === 80 ? '' : ':' + u.port}\r\nUser-Agent: ${this.agent || 'ESP32HTTPClient'}\r\nAccept-Encoding: identity;q=1,chunked;q=0.1,*;q=0\r\nConnection: close\r\n`
      + this.headers.map(([k, v]) => `${k}: ${v}\r\n`).join('')
      + (body.length || method === 'POST' || method === 'PUT' ? `Content-Length: ${body.length}\r\n` : '')
      + (body.length && !has('content-type') ? 'Content-Type: text/plain\r\n' : '') + '\r\n';
    const all = join(toBytes(head), body);
    if ((yield* client.send(all)) < all.length) { client.stop(); this.code = body.length ? -3 : -2; return this.code; }
    // the answer: header first, then as many bytes as it announces, or all until the server closes
    const c = client.conn;
    let raw = new Uint8Array(0), p = null;
    const end = rt.t + this.timeout * 1000;
    for (;;) {
      if (c.inq.length) raw = join(raw, rt.host.netCall(() => c.read(c.inq.length)));
      p = parseHttp(raw, c.ended && !c.inq.length);
      if (p && p.complete) break;
      if (c.ended && !c.inq.length) break;
      if (rt.t >= end) break;
      yield* rt.waitNet(() => c.inq.length > 0 || c.ended, Math.max(1, end - rt.t));
    }
    client.stop();
    if (!p) { this.code = raw.length ? -7 : c.error ? -5 : -11; return this.code; }
    const m = /^HTTP\/1\.[01] (\d{3})/.exec(p.line);
    if (!m) { this.code = -7; return -7; }
    if (!p.complete && p.want !== null) { this.code = -11; return -11; }
    this.resHeaders = p.headers;
    this.body = toText(p.body);
    this.size = p.body.length;
    this.code = Number(m[1]);
    return this.code;
  }
  *GET() { return yield* this.request('GET'); }
  *POST(payload) { return yield* this.request('POST', payload === undefined ? '' : payload); }
  *PUT(payload) { return yield* this.request('PUT', payload === undefined ? '' : payload); }
  *sendRequest(method, payload) { return yield* this.request(cstr(method).toUpperCase(), payload); }
  getString() { return this.body; }
  getSize() { return this.size; }
  header(name) { name = cstr(name).toLowerCase(); const h = this.resHeaders.find((x) => x[0].toLowerCase() === name); return h ? h[1] : ''; }
  hasHeader(name) { return this.header(name) !== ''; }
  collectHeaders() {}
  connected() { return false; }
  errorToString(code) { return HTTP_ERR[String(Math.trunc(code))] || ''; }
  end() { if (this.client) this.client.stop(); this.client = null; }
}

/* ------------------------------------------------------------------ */
/* ESP-NOW and the plain functions                                    */
/* ------------------------------------------------------------------ */

const ESP_ERR = { OK: 0, FAIL: -1, NOT_INIT: 0x3065, ARG: 0x3066, NO_MEM: 0x3067, FULL: 0x3068, NOT_FOUND: 0x3069, INTERNAL: 0x306A, EXIST: 0x306B, IF: 0x306C, CHAN: 0x306D };
const ESP_ERR_NAME = {
  0: 'ESP_OK', '-1': 'ESP_FAIL', 0x3001: 'ESP_ERR_WIFI_NOT_INIT', 0x3065: 'ESP_ERR_ESPNOW_NOT_INIT', 0x3066: 'ESP_ERR_ESPNOW_ARG', 0x3067: 'ESP_ERR_ESPNOW_NO_MEM',
  0x3068: 'ESP_ERR_ESPNOW_FULL', 0x3069: 'ESP_ERR_ESPNOW_NOT_FOUND', 0x306A: 'ESP_ERR_ESPNOW_INTERNAL', 0x306B: 'ESP_ERR_ESPNOW_EXIST', 0x306C: 'ESP_ERR_ESPNOW_IF', 0x306D: 'ESP_ERR_ESPNOW_CHAN',
};

function functions(rt) {
  const host = rt.host;
  const wifi = () => rt.o.WiFi;
  const dev = () => wifi().dev;
  const up = () => { const d = dev(); return d && d.mode !== 0 ? d : null; };
  // the address a callback gets: six bytes, which is also the info struct of newer cores
  const addr = (mac, other, extra) => Object.assign(macBytes(mac), { src_addr: macBytes(mac), des_addr: macBytes(other || mac), ...extra });
  const why = {
    NOT_FOUND: () => 'that address is not in the list of peers. Call esp_now_add_peer() for it first, also for the broadcast address FF:FF:FF:FF:FF:FF.',
    CHAN: (d, p) => `the peer was added with channel ${p.channel}, but the radio is on channel ${d.radio.ch}. Give the peer channel 0, which means "the channel the radio is on".`,
    IF: (d, p) => `the peer was added for the ${p.ifidx === 1 ? 'access point' : 'station'} interface, which is off in this WiFi mode.`,
    ARG: () => `a message carries 1 to ${NOW_MAX} bytes.`,
    NO_MEM: () => 'the chip has 32 frames waiting already. The sketch sends faster than the radio can; wait for the send callback.',
  };

  return {
    esp_now_init: () => {
      const d = up();
      if (!d) { host.warn('now-wifi', 'esp_now_init() failed: the radio is off. ESP-NOW uses the WiFi radio, so call WiFi.mode(WIFI_STA) first.'); return 0x3001; }
      d.now.on = true;
      rt.t += 300;
      return 0;
    },
    esp_now_deinit: () => { const d = dev(); if (d) { d.now.on = false; d.now.peers.clear(); d.now.onRecv = null; d.now.onSent = null; } return 0; },
    esp_now_add_peer: (p) => {
      const d = dev();
      if (isBox(p)) p = p.v;
      if (!d || !d.now.on) return ESP_ERR.NOT_INIT;
      const mac = p && macOf(p.peer_addr);
      if (!mac) { host.warn('now-peer', 'esp_now_add_peer() needs an esp_now_peer_info_t with the address of the other board in peer_addr: memcpy(peer.peer_addr, address, 6);'); return ESP_ERR.ARG; }
      if (d.now.peers.has(mac)) return ESP_ERR.EXIST;
      if (d.now.peers.size >= NOW_PEERS) return ESP_ERR.FULL;
      if (p.encrypt) host.warn('now-encrypt', 'This peer was added with encrypt = true. ESP-NOW encryption is not simulated: the messages go out in the clear.', 'info');
      d.now.peers.set(mac, { channel: Math.trunc(Number(p.channel) || 0), ifidx: Math.trunc(Number(p.ifidx) || 0) });
      return 0;
    },
    esp_now_mod_peer: (p) => {
      const d = dev();
      if (isBox(p)) p = p.v;
      const mac = p && macOf(p.peer_addr);
      if (!d || !d.now.on) return ESP_ERR.NOT_INIT;
      if (!mac || !d.now.peers.has(mac)) return ESP_ERR.NOT_FOUND;
      d.now.peers.set(mac, { channel: Math.trunc(Number(p.channel) || 0), ifidx: Math.trunc(Number(p.ifidx) || 0) });
      return 0;
    },
    esp_now_del_peer: (m) => { const d = dev(); if (!d || !d.now.on) return ESP_ERR.NOT_INIT; return d.now.peers.delete(macOf(m)) ? 0 : ESP_ERR.NOT_FOUND; },
    esp_now_is_peer_exist: (m) => { const d = dev(); return !!d && d.now.peers.has(macOf(m)); },
    esp_now_send: (m, data, len) => {
      const d = dev();
      if (!d || !d.now.on) { host.warn('now-init', 'esp_now_send() was called before esp_now_init(), so nothing is sent.'); return ESP_ERR.NOT_INIT; }
      const mac = macOf(m);
      const bytes = bytesOf(data, len);
      rt.t += 60;
      const res = host.netCall(() => d.nowSend(mac, bytes));
      if (res !== 'OK') {
        const p = mac ? d.now.peers.get(mac) : null;
        host.warn(`now-send-${res}`, `esp_now_send() returned ${ESP_ERR_NAME[ESP_ERR[res]]}: ${(why[res] || (() => 'the message was not sent.'))(d, p || {})}`);
      }
      return ESP_ERR[res];
    },
    esp_now_register_recv_cb: (fn) => {
      const d = dev();
      if (!d || !d.now.on) return ESP_ERR.NOT_INIT;
      d.now.onRecv = typeof fn !== 'function' ? null : (from, data, rssi, to) => rt.later(fn, 'an ESP-NOW receive function', [addr(from, to, { rx_ctrl: { rssi, channel: d.radio.ch } }), Uint8Array.from(data), data.length]);
      return 0;
    },
    esp_now_register_send_cb: (fn) => {
      const d = dev();
      if (!d || !d.now.on) return ESP_ERR.NOT_INIT;
      d.now.onSent = typeof fn !== 'function' ? null : (to, ok) => rt.later(fn, 'an ESP-NOW send function', [addr(to, d.sta.mac, { tx_status: ok ? 0 : 1 }), ok ? 0 : 1]);
      return 0;
    },
    esp_now_unregister_recv_cb: () => { const d = dev(); if (d) d.now.onRecv = null; return 0; },
    esp_now_unregister_send_cb: () => { const d = dev(); if (d) d.now.onSent = null; return 0; },

    esp_wifi_set_channel: (ch) => {
      const d = up();
      ch = Math.trunc(ch);
      if (!d) { host.warn('chan-off', 'esp_wifi_set_channel() failed: the radio is off. Call WiFi.mode() first.'); return 0x3001; }
      if (!host.netCall(() => d.setChannel(ch))) {
        host.warn('chan-busy', d.sta.state !== 'idle'
          ? `esp_wifi_set_channel(${ch}) failed: the station side is joined to a network, or joining one, and has to stay on its channel (${d.radio.ch}).`
          : `esp_wifi_set_channel(${ch}) failed: this radio uses the channels ${CHANNELS[2][0]} to ${CHANNELS[2][CHANNELS[2].length - 1]}${d.radio.bands.includes(5) ? ' and those of 5 GHz' : ''}.`);
        return 0x102;
      }
      return 0;
    },
    esp_wifi_set_promiscuous: () => 0,
    esp_wifi_set_ps: () => 0,
    esp_wifi_set_max_tx_power: (q) => (wifi().setTxPower(q) ? 0 : 0x3001),
    esp_wifi_get_mac: (ifx, dest) => { putBytes(dest, macBytes(Math.trunc(ifx) === 1 ? wifi().softAPmacAddress() : host.mac)); return 0; },
    esp_read_mac: (dest, type) => { putBytes(dest, macBytes(Math.trunc(type) === 1 ? wifi().softAPmacAddress() : host.mac)); return 0; },
    esp_err_to_name: (code) => ESP_ERR_NAME[Math.trunc(code)] || 'UNKNOWN ERROR',

    memcpy: (dest, src, n) => { putBytes(dest, bytesOf(src, n)); },
    memmove: (dest, src, n) => { putBytes(dest, bytesOf(src, n)); },
    memset: (dest, v, n) => { putBytes(dest, new Uint8Array(Math.max(0, Math.trunc(n))).fill(Number(v) & 255)); },
    memcmp: (a, b, n) => {
      const x = bytesOf(a, n), y = bytesOf(b, n);
      for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
      return 0;
    },
  };
}

PG.netlib = { structType, WiFiClass, classes: { WiFiUDP, WiFiClient, WiFiServer, WebServer, HTTPClient }, functions, bytesOf, putBytes, ip4, macOf, STRUCTS, EV, ESP_ERR };
})(globalThis.PG = globalThis.PG || {});
