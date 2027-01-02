// complete.js
// What the editor offers while you type: the functions, classes and constants of api.js,
// the pin names of the board on the bench, and the names the sketch declares itself.
// Nothing here touches the page. The editor asks suggest() and draws the answer.

(function (PG) {
'use strict';

const { CONSTS, PIN_CONSTS, FLOAT_CONSTS, FUNCS, CLASSES, OBJECTS, CLASS_ALIASES, STRING_METHODS } = PG.api;

const KEYWORDS = ['if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'break', 'continue', 'return',
  'const', 'static', 'volatile', 'unsigned', 'signed', 'enum', 'struct', 'typedef', 'sizeof', 'true', 'false', 'nullptr',
  'IRAM_ATTR', 'RTC_DATA_ATTR'];
const BASE_TYPES = ['void', 'int', 'long', 'short', 'float', 'double', 'char', 'bool', 'boolean', 'byte', 'word', 'String', 'size_t',
  'uint8_t', 'int8_t', 'uint16_t', 'int16_t', 'uint32_t', 'int32_t', 'uint64_t', 'int64_t', 'auto', 'IPAddress'];
const QUALIFIERS = new Set(['const', 'static', 'volatile', 'extern', 'inline', 'constexpr', 'unsigned', 'signed', 'struct',
  'IRAM_ATTR', 'RTC_DATA_ATTR', 'DRAM_ATTR', 'PROGMEM']);
const KEYWORD_SET = new Set(KEYWORDS);

// Types of the libraries that a sketch names but that have no entry in api.js.
const LIB_TYPES = ['esp_err_t', 'gpio_num_t', 'wl_status_t', 'esp_sleep_wakeup_cause_t', 'WiFiEvent_t', 'WiFiEventInfo_t',
  'esp_now_peer_info_t', 'esp_now_recv_info_t', 'esp_now_send_status_t', 'wifi_mode_t', 'wifi_power_t', 'wifi_band_mode_t',
  'sensors_event_t', 'TS_Point', 'tm', 'timeval', 'time_t', 'sntp_sync_status_t',
  'TaskHandle_t', 'QueueHandle_t', 'SemaphoreHandle_t', 'TimerHandle_t', 'TickType_t', 'BaseType_t', 'UBaseType_t', 'portMUX_TYPE', 'hw_timer_t',
  'esp_task_wdt_config_t'];

// The fields of the library structs: name -> type of the field.
const LIB_FIELDS = {
  esp_now_peer_info_t: { peer_addr: 'uint8_t', lmk: 'uint8_t', channel: 'uint8_t', ifidx: 'wifi_interface_t', encrypt: 'bool' },
  sensors_event_t: { acceleration: '$xyz', gyro: '$xyz', temperature: 'float', timestamp: 'int32_t' },
  $xyz: { x: 'float', y: 'float', z: 'float' },
  TS_Point: { x: 'int16_t', y: 'int16_t', z: 'int16_t' },
  timeval: { tv_sec: 'time_t', tv_usec: 'long' },
  tm: { tm_sec: 'int', tm_min: 'int', tm_hour: 'int', tm_mday: 'int', tm_mon: 'int', tm_year: 'int', tm_wday: 'int', tm_yday: 'int', tm_isdst: 'int' },
  esp_task_wdt_config_t: { timeout_ms: 'uint32_t', idle_core_mask: 'uint32_t', trigger_panic: 'bool' },
  esp_now_recv_info_t: { src_addr: 'uint8_t', des_addr: 'uint8_t', rx_ctrl: '$rx_ctrl' },
  $rx_ctrl: { rssi: 'int', channel: 'uint8_t' },
  WiFiEventInfo_t: {
    wifi_sta_connected: '$sta_connected', wifi_sta_disconnected: '$sta_disconnected', got_ip: '$got_ip',
    wifi_ap_staconnected: '$ap_sta', wifi_ap_stadisconnected: '$ap_sta', wifi_ap_staipassigned: '$ap_ip', wifi_scan_done: '$scan_done',
  },
  $sta_connected: { ssid: 'uint8_t', ssid_len: 'uint8_t', bssid: 'uint8_t', channel: 'uint8_t', authmode: 'wifi_auth_mode_t' },
  $sta_disconnected: { ssid: 'uint8_t', ssid_len: 'uint8_t', bssid: 'uint8_t', reason: 'uint8_t', rssi: 'int8_t' },
  $got_ip: { ip_info: '$ip_info', ip_changed: 'bool' },
  $ip_info: { ip: '$ip4', netmask: '$ip4', gw: '$ip4' },
  $ip4: { addr: 'uint32_t' },
  $ap_sta: { mac: 'uint8_t', aid: 'uint8_t' },
  $ap_ip: { ip: '$ip4', mac: 'uint8_t' },
  $scan_done: { status: 'uint32_t', number: 'uint8_t', scan_id: 'uint8_t' },
};
const TYPE_ALIASES = { ...CLASS_ALIASES, arduino_event_info_t: 'WiFiEventInfo_t', esp_now_recv_info: 'esp_now_recv_info_t' };

const HEADERS = ['Arduino.h', 'Wire.h', 'SPI.h', 'WiFi.h', 'ESP32Servo.h', 'DHT.h', 'Adafruit_NeoPixel.h', 'LiquidCrystal_I2C.h',
  'Adafruit_GFX.h', 'Adafruit_SSD1306.h', 'Adafruit_ILI9341.h', 'XPT2046_Touchscreen.h', 'Adafruit_MPU6050.h', 'Adafruit_Sensor.h',
  'Adafruit_BME280.h', 'PCF8574.h', 'Adafruit_ADS1X15.h', 'RTClib.h', 'Keypad.h', 'TM1637Display.h', 'Stepper.h', 'AccelStepper.h', 'OneWire.h', 'DallasTemperature.h', 'SD.h', 'FS.h', 'EEPROM.h', 'LittleFS.h', 'SPIFFS.h', 'LedControl.h', 'IRremote.hpp', 'MFRC522.h', 'TinyGPS++.h', 'pitches.h', 'Preferences.h', 'Ticker.h', 'WebServer.h', 'HTTPClient.h', 'WiFiUdp.h',
  'WiFiClient.h', 'WiFiServer.h', 'RF24.h', 'nRF24L01.h', 'esp_now.h', 'esp_wifi.h', 'esp_mac.h', 'esp_sleep.h', 'driver/rtc_io.h', 'math.h',
  'time.h', 'esp_sntp.h', 'NTPClient.h', 'PubSubClient.h'];

// The lines that start with #, as far as the compiler knows them. `then` opens the list
// again once the entry is in place: the headers follow #include <
const DIRECTIVES = [
  { name: 'include', insert: 'include <', then: true }, { name: 'define', insert: 'define ' },
  { name: 'ifdef', insert: 'ifdef ' }, { name: 'ifndef', insert: 'ifndef ' }, { name: 'if', insert: 'if ' },
  { name: 'elif', insert: 'elif ' }, { name: 'else', insert: 'else' }, { name: 'endif', insert: 'endif' }, { name: 'undef', insert: 'undef ' },
];
// hash: the # stands in the sketch already, so only the word after it is put in.
const directiveItems = (hash) => DIRECTIVES.map((d) => ({
  label: '#' + d.name, match: d.name, kind: 'directive', detail: '', sig: '', doc: '', insert: (hash ? '' : '#') + d.insert, then: !!d.then,
}));

// How api.js writes a return type, and how a sketch would.
const RET_LABEL = { void: 'void', bool: 'bool', char: 'char', i32: 'int', u32: 'uint32_t', float: 'float', String: 'String', num: 'number', unknown: '' };
const retLabel = (ret) => (ret && typeof ret === 'object' ? ret.cls : RET_LABEL[ret] || '');
// The type the result of a call has, as a name member completion can look up.
const retType = (ret) => (ret && typeof ret === 'object' ? ret.cls : ret === 'String' ? 'String' : null);

const isWord = (c) => c !== undefined && /\w/.test(c);

/* ------------------------------------------------------------------ */
/* Where the caret is                                                 */
/* ------------------------------------------------------------------ */

const SKIP = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|\bR"([^\s()\\"]{0,16})\([\s\S]*?(?:\)\1"|(?![\s\S]))|"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?/g;
const CLOSED_TEXT = /^(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')$/;

// True when pos lies inside a comment or a string.
function inCommentOrString(code, pos) {
  SKIP.lastIndex = 0;
  let m;
  while ((m = SKIP.exec(code)) && m.index < pos) {
    const end = m.index + m[0].length;
    if (end > pos) return true;
    if (end === pos) {
      const s = m[0];
      if (s.startsWith('//')) return true;
      if (s.startsWith('/*')) return !s.endsWith('*/') || s.length < 4;
      if (s.startsWith('R"')) return !s.endsWith('"') || s.length < 5;
      return !CLOSED_TEXT.test(s);
    }
    if (m[0].length === 0) SKIP.lastIndex++;
  }
  return false;
}

// The code with comments, strings and preprocessor lines blanked out. Every character keeps
// its position, so an index into the result is an index into the sketch.
function mask(code) {
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  return code.replace(SKIP, blank).replace(/^[ \t]*#[^\n]*/gm, blank);
}

/* ------------------------------------------------------------------ */
/* What the sketch declares                                           */
/* ------------------------------------------------------------------ */

const TOKEN = /[A-Za-z_]\w*|\d[\w.]*|->|::|\S/g;

function tokenize(text) {
  const toks = [];
  TOKEN.lastIndex = 0;
  let m;
  while ((m = TOKEN.exec(text))) toks.push({ v: m[0], at: m.index, id: /^[A-Za-z_]/.test(m[0]) });
  return toks;
}

// Index of the token that closes the bracket opened at token i, or -1.
function closing(toks, i) {
  const open = toks[i].v, close = { '(': ')', '{': '}', '[': ']' }[open];
  let depth = 0;
  for (let k = i; k < toks.length; k++) {
    if (toks[k].v === open) depth++;
    else if (toks[k].v === close && --depth === 0) return k;
  }
  return -1;
}

const lineAt = (code, at) => {
  const a = code.lastIndexOf('\n', at - 1) + 1;
  let b = code.indexOf('\n', at);
  if (b < 0) b = code.length;
  return code.slice(a, b).trim();
};

// Reads the sketch for its own names. Returns
//   symbols: [{ name, kind: 'var' | 'fn' | 'macro' | 'enum' | 'type', type, decl, at, scope }]
//   structs: { name: { field: type } }
//   regions: [[from, to]] the functions, parameters included
// scope is null for a global name, or [from, to] for one that lives inside a function.
// moreTypes: names of types that are declared elsewhere, in another file of the sketch.
function scan(code, moreTypes = []) {
  const symbols = [];
  const structs = {};
  const types = new Set([...BASE_TYPES, ...Object.keys(CLASSES), ...Object.keys(TYPE_ALIASES), ...LIB_TYPES, ...moreTypes]);

  // #define NAME value  and  #define NAME(a, b) ...
  const DEFINE = /^[ \t]*#[ \t]*define[ \t]+([A-Za-z_]\w*)(\()?/gm;
  const plain = code.replace(SKIP, (s) => s.replace(/[^\n]/g, ' '));
  let m;
  while ((m = DEFINE.exec(plain))) {
    symbols.push({ name: m[1], kind: m[2] ? 'fn' : 'macro', type: '', decl: lineAt(code, m.index), at: m.index, scope: null, call: !!m[2] });
  }

  const text = mask(code);
  const toks = tokenize(text);

  // First the type names, so that a variable of a struct declared further down is still seen.
  for (let i = 0; i < toks.length; i++) {
    const v = toks[i].v;
    if (v !== 'struct' && v !== 'enum') continue;
    let k = i + 1;
    const named = toks[k] && toks[k].id ? toks[k++] : null;
    if (!toks[k] || toks[k].v !== '{') continue;
    const end = closing(toks, k);
    const names = [];
    if (named) names.push(named);
    // typedef struct { ... } Name;
    if (end > 0 && toks[i - 1] && toks[i - 1].v === 'typedef' && toks[end + 1] && toks[end + 1].id) names.push(toks[end + 1]);
    for (const n of names) {
      if (types.has(n.v)) continue;
      types.add(n.v);
      symbols.push({ name: n.v, kind: 'type', type: v, decl: `${v} ${n.v}`, at: n.at, scope: null });
    }
    toks[i].body = { open: k, close: end < 0 ? toks.length : end, names: names.map((n) => n.v), what: v };
  }

  // The bodies of structs and enums: fields and values, which are not variables.
  const skip = new Set();
  for (const t of toks) {
    if (!t.body) continue;
    const { open, close, names, what } = t.body;
    if (what === 'enum') {
      for (let k = open + 1; k < close; k++) {
        if (toks[k].id && (toks[k - 1].v === '{' || toks[k - 1].v === ',')) {
          symbols.push({ name: toks[k].v, kind: 'enum', type: names[0] || 'enum', decl: `enum ${names[0] || ''}`.trim(), at: toks[k].at, scope: null });
        }
      }
    } else {
      const fields = {};
      for (const d of declarations(code, toks, open + 1, close, types)) if (d.kind === 'var') fields[d.name] = d.type;
      for (const n of names) structs[n] = fields;
    }
    for (let k = open; k <= close && k < toks.length; k++) skip.add(k);
  }

  // Functions: a body belongs to the function until its closing brace, or until the next
  // function starts, whichever comes first. That holds while a brace is still missing.
  const decls = declarations(code, toks, 0, toks.length, types, skip);
  const fns = decls.filter((d) => d.kind === 'fn' && d.body >= 0);
  const regions = fns.map((f, n) => {
    const from = toks[f.params].at;
    const end = closing(toks, f.body);
    const next = fns[n + 1] ? toks[fns[n + 1].start].at : text.length;
    return [from, Math.min(end < 0 ? text.length : toks[end].at + 1, next)];
  });
  for (const d of decls) {
    const region = regions.find((r) => d.at >= r[0] && d.at < r[1]);
    const scope = d.kind === 'fn' ? null : region || null;
    if (d.kind === 'fn' && symbols.some((s) => s.kind === 'fn' && s.name === d.name)) continue;   // prototype and definition
    symbols.push({ name: d.name, kind: d.kind, type: d.type, decl: d.kind === 'fn' ? d.decl : lineAt(code, d.at), at: d.at, scope, call: d.kind === 'fn', args: d.args });
  }
  return { symbols, structs, regions };
}

// Walks tokens from..to and yields what is declared there: "Type name" followed by one of
// ( = ; , [ ) { :   A name followed by ( is a function when a body follows, or a ; after
// a list of parameters. Otherwise it is an object with arguments: DHT dht(4, DHT22);
function declarations(code, toks, from, to, types, skip) {
  const out = [];
  const isType = (t) => t && t.id && types.has(t.v);
  for (let i = from; i < to; i++) {
    if ((skip && skip.has(i)) || !isType(toks[i])) continue;
    // unsigned long, long long: the last type word of the run names the type
    let k = i, last = i;
    while (isType(toks[k + 1]) || (toks[k + 1] && QUALIFIERS.has(toks[k + 1].v))) { k++; if (isType(toks[k])) last = k; }
    const type = TYPE_ALIASES[toks[last].v] || toks[last].v;
    let n = k + 1;
    while (toks[n] && (toks[n].v === '*' || toks[n].v === '&')) n++;
    const name = toks[n], after = toks[n + 1];
    if (!name || !name.id || KEYWORD_SET.has(name.v) || types.has(name.v) || !after || !'(=;,[){:'.includes(after.v)) { i = k; continue; }

    if (after.v === '(') {
      const close = closing(toks, n + 1);
      const next = close < 0 ? null : toks[close + 1];
      const inner = close < 0 ? '' : code.slice(after.at + 1, toks[close].at).trim();
      const first = toks[n + 2];
      const params = inner === '' || inner === 'void' || isType(first) || (first && QUALIFIERS.has(first.v));
      if (next && (next.v === '{' || (next.v === ';' && params && !(type in CLASSES)))) {
        let a = i;
        while (a > 0 && QUALIFIERS.has(toks[a - 1].v) && toks[a - 1].v !== 'struct') a--;
        const head = code.slice(toks[a].at, name.at).trim().replace(/\s+/g, ' ');
        const decl = `${head}${/[*&]$/.test(head) ? '' : ' '}${name.v}(${inner.replace(/\s+/g, ' ')})`;
        out.push({ kind: 'fn', name: name.v, type, at: name.at, start: i, params: n + 1, body: next.v === '{' ? close + 1 : -1, args: !(inner === '' || inner === 'void'), decl });
        i = n + 1;          // the parameters are read as declarations of their own
        continue;
      }
    }
    out.push({ kind: 'var', name: name.v, type, at: name.at });
    // int a = 1, b = 2;
    let depth = 0;
    for (let j = n + 1; j < to; j++) {
      const v = toks[j].v;
      if ('([{'.includes(v)) depth++;
      else if (')]}'.includes(v)) { if (--depth < 0) break; }
      else if (v === ';') break;
      else if (v === ',' && depth === 0) {
        let q = j + 1;
        while (toks[q] && (toks[q].v === '*' || toks[q].v === '&')) q++;
        if (toks[q] && toks[q].id && !types.has(toks[q].v) && !QUALIFIERS.has(toks[q].v) && toks[q + 1] && '=;,['.includes(toks[q + 1].v)) {
          out.push({ kind: 'var', name: toks[q].v, type, at: toks[q].at });
        }
      }
    }
    i = n;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Members: what can follow a dot                                     */
/* ------------------------------------------------------------------ */

const visible = (s, pos) => !s.scope || (pos >= s.scope[0] && pos <= s.scope[1]);

// The symbol a name stands for at pos: the one of the function around it before a global one.
function lookup(info, name, pos) {
  let found = null;
  for (const s of info.symbols) {
    if (s.name !== name || !visible(s, pos)) continue;
    if (!found || (s.scope && !found.scope)) found = s;
  }
  return found;
}

// The type of the expression that ends at token index i (inclusive), or null.
// Understands names, calls, [index] and chains of them: server.available().readString()
function typeBefore(toks, i, info, pos) {
  const t = toks[i];
  if (!t) return null;
  if (t.v === ']') {
    let depth = 0;
    for (let k = i; k >= 0; k--) {
      if (toks[k].v === ']') depth++;
      else if (toks[k].v === '[' && --depth === 0) return typeBefore(toks, k - 1, info, pos);
    }
    return null;
  }
  let call = false;
  if (t.v === ')') {
    let depth = 0, k = i;
    for (; k >= 0; k--) {
      if (toks[k].v === ')') depth++;
      else if (toks[k].v === '(' && --depth === 0) break;
    }
    i = k - 1;
    call = true;
    if (i < 0 || !toks[i].id) return null;
  } else if (!t.id) return null;

  const name = toks[i].v;
  const dot = toks[i - 1] && (toks[i - 1].v === '.' || toks[i - 1].v === '->');
  if (dot) {
    const owner = typeBefore(toks, i - 2, info, pos);
    if (!owner) return null;
    if (call) {
      const m = owner === 'String' ? STRING_METHODS[name] : CLASSES[owner] && CLASSES[owner].methods[name];
      return m ? retType(m.ret) : null;
    }
    const inner = objectFields(owner)[name];
    if (inner) return inner;
    const fields = info.structs[owner] || LIB_FIELDS[owner];
    return fields && fields[name] ? TYPE_ALIASES[fields[name]] || fields[name] : null;
  }
  if (call) {
    if (name === 'String' || name === 'F') return 'String';
    if (name in CLASSES) return name;
    const own = lookup(info, name, pos);
    if (own && own.kind === 'fn') return TYPE_ALIASES[own.type] || own.type;
    return FUNCS[name] ? retType(FUNCS[name].ret) : null;
  }
  const own = lookup(info, name, pos);
  if (own) return own.kind === 'var' ? own.type : null;
  return OBJECTS[name] || null;
}

// The objects a library object keeps inside itself, by name: gps.location is a TinyGPSLocation.
function objectFields(type) {
  const out = {};
  const fields = (CLASSES[type] && CLASSES[type].fields) || {};
  for (const [name, t] of Object.entries(fields)) if (t && typeof t === 'object' && t.cls) out[name] = t.cls;
  return out;
}

function memberItems(type, info) {
  const items = [];
  const cls = CLASSES[type];
  if (cls) {
    for (const [name, inner] of Object.entries(objectFields(type))) {
      const first = Object.values(CLASSES[inner].methods).find((m) => m.sig && !m.quiet);
      items.push({ label: name, kind: 'object', detail: '', sig: first ? first.sig : '', doc: '', insert: name });
    }
    for (const [name, m] of Object.entries(cls.methods)) {
      items.push({ label: name, kind: 'method', detail: retLabel(m.ret), sig: m.sig || '', doc: m.doc || '', insert: name + callTail(m.sig, name) });
    }
  } else if (type === 'String') {
    for (const [name, m] of Object.entries(STRING_METHODS)) {
      items.push({ label: name, kind: 'method', detail: retLabel(m.ret), sig: '', doc: '', insert: name + (NO_ARGS.has(name) ? '()' : '(') });
    }
  } else if (type === 'IPAddress') {
    items.push({ label: 'toString', kind: 'method', detail: 'String', sig: '', doc: '', insert: 'toString()' });
  } else {
    const fields = info.structs[type] || LIB_FIELDS[type];
    if (fields) {
      for (const [name, t] of Object.entries(fields)) items.push({ label: name, kind: 'field', detail: t.startsWith('$') ? 'struct' : t, sig: '', doc: '', insert: name });
    }
  }
  return items;
}

const NO_ARGS = new Set(['length', 'toInt', 'toFloat', 'toDouble', 'isEmpty', 'c_str', 'toString', 'toUpperCase', 'toLowerCase', 'trim']);

// What to put after the name of a function: "()" when its signature takes nothing, else "(".
function callTail(sig, name) {
  if (!sig) return '(';
  const at = sig.indexOf(name + '(');
  return at >= 0 && sig[at + name.length + 1] === ')' ? '()' : '(';
}

/* ------------------------------------------------------------------ */
/* Everything that can stand on its own                               */
/* ------------------------------------------------------------------ */

let apiItems = null;

function buildApiItems() {
  const items = [];
  for (const [name, f] of Object.entries(FUNCS)) {
    items.push({ label: name, kind: 'function', detail: retLabel(f.ret), sig: f.sig || '', doc: f.doc || '', insert: name + callTail(f.sig, name) });
  }
  for (const [name, cls] of Object.entries(OBJECTS)) {
    items.push({ label: name, kind: 'object', detail: CLASSES[cls].group, sig: '', doc: CLASSES[cls].doc, insert: name });
  }
  for (const [name, c] of Object.entries(CLASSES)) {
    if (c.construct === null) continue;
    items.push({ label: name, kind: 'class', detail: c.group, sig: c.construct || '', doc: c.doc + (c.include ? ` Needs #include <${c.include}>.` : ''), insert: name });
  }
  for (const [name, v] of Object.entries(CONSTS)) items.push({ label: name, kind: 'constant', detail: String(v), sig: '', doc: '', insert: name });
  for (const [name, v] of Object.entries(FLOAT_CONSTS)) items.push({ label: name, kind: 'constant', detail: String(+v.toFixed(6)), sig: '', doc: '', insert: name });
  for (const name of [...BASE_TYPES, ...LIB_TYPES]) items.push({ label: name, kind: 'type', detail: '', sig: '', doc: '', insert: name });
  for (const name of KEYWORDS) items.push({ label: name, kind: 'keyword', detail: '', sig: '', doc: '', insert: name });
  return items;
}

function pinItems(board) {
  if (board && board.consts) {
    return Object.entries(board.consts).map(([name, v]) => ({ label: name, kind: 'pin', detail: 'GPIO' + v, sig: '', doc: '', insert: name }));
  }
  return [...PIN_CONSTS].map((name) => ({ label: name, kind: 'pin', detail: '', sig: '', doc: '', insert: name }));
}

// asArgument: the name is typed where an argument goes. A void function cannot be a value
// there, so it is being handed over by name: attachInterrupt(pin, onPress, RISING)
function sketchItems(info, pos, asArgument) {
  const byName = new Map();
  for (const s of info.symbols) {
    if (!visible(s, pos)) continue;
    const old = byName.get(s.name);
    if (old && old.scope && !s.scope) continue;
    byName.set(s.name, s);
  }
  return [...byName.values()].map((s) => ({
    label: s.name,
    kind: s.kind === 'fn' ? 'function' : s.kind === 'var' ? 'variable' : s.kind === 'macro' || s.kind === 'enum' ? 'constant' : 'type',
    detail: s.kind === 'macro' ? '#define' : s.kind === 'type' ? s.type : s.type || '',
    sig: s.decl || '', doc: '', own: true,
    insert: s.name + (!s.call || (asArgument && s.type === 'void') ? '' : s.args === false ? '()' : '('),
  }));
}

/* ------------------------------------------------------------------ */
/* Matching and order                                                 */
/* ------------------------------------------------------------------ */

// The capitals and the letters after an underscore: digitalWrite -> dw, LED_BUILTIN -> lb
const initials = (name) => (name === name.toUpperCase() ? name : name.replace(/([a-z0-9])([A-Z])/g, '$1_$2'))
  .split('_').map((part) => part[0] || '').join('').toLowerCase();

// 0 the name starts with what was typed · 1 the same without regard to case ·
// 2 its initials do · 3 it is somewhere inside · -1 no match
function score(name, typed) {
  if (!typed) return 0;
  if (name.startsWith(typed)) return 0;
  const n = name.toLowerCase(), t = typed.toLowerCase();
  if (n.startsWith(t)) return 1;
  if (t.length > 1 && initials(name).startsWith(t)) return 2;
  if (t.length > 2 && n.includes(t)) return 3;
  return -1;
}

function rank(items, typed, keepOrder) {
  const out = [];
  items.forEach((item, n) => {
    const s = score(item.match || item.label, typed);
    if (s < 0) return;
    out.push({ item, s, n });
  });
  out.sort((a, b) =>
    a.s - b.s
    || ((a.item.match || a.item.label) === typed ? -1 : 0) - ((b.item.match || b.item.label) === typed ? -1 : 0)
    || (a.item.lead ? 0 : 1) - (b.item.lead ? 0 : 1)
    || (a.item.lead && b.item.lead ? a.n - b.n : 0)
    || (a.item.own ? 0 : 1) - (b.item.own ? 0 : 1)
    || (a.item.kind === 'class' ? 1 : 0) - (b.item.kind === 'class' ? 1 : 0)
    || (keepOrder ? a.n - b.n : a.item.label.length - b.item.label.length || (a.item.label < b.item.label ? -1 : 1)));
  return out.map((o) => o.item);
}

/* ------------------------------------------------------------------ */
/* The question the editor asks                                       */
/* ------------------------------------------------------------------ */

let cache = { code: null, info: null };
const fileCache = new Map();      // name of another file of the sketch -> { code, info }
let others = [];                  // those files, [{ name, code }], for the question being answered

// What the file in the editor declares, together with the global names of the other
// files of its sketch. Those are offered wherever the caret is: whether the file really
// reaches them, through an #include or an extern, is for the compiler to say.
function scanCached(code) {
  if (cache.code === code && cache.others === others) return cache.info;
  const read = others.map((f) => {
    let c = fileCache.get(f.name);
    if (!c || c.code !== f.code) { c = { code: f.code, info: scan(f.code) }; fileCache.set(f.name, c); }
    return c;
  });
  // a struct of a header is a type here too: "Reading r;" declares a variable
  const info = scan(code, read.flatMap((c) => c.info.symbols.filter((s) => s.kind === 'type').map((s) => s.name)));
  if (others.length) {
    const have = new Set(info.symbols.filter((s) => !s.scope).map((s) => s.name));
    for (const [n, f] of others.entries()) {
      const c = read[n];
      for (const sym of c.info.symbols) {
        if (sym.scope || have.has(sym.name)) continue;
        have.add(sym.name);
        // at: -1 keeps it apart from the names of this file, which have a place in it
        info.symbols.push({ ...sym, at: -1, decl: `${sym.decl || sym.name}  (${f.name})` });
      }
      for (const [name, fields] of Object.entries(c.info.structs)) if (!(name in info.structs)) info.structs[name] = fields;
    }
  }
  cache = { code, others, info };
  return info;
}

// What fits at pos in code. Returns null when there is nothing to offer, otherwise
//   { from, to, typed, items, member }   with from..to the text an item replaces.
// opts.board is the board the sketch is for; opts.manual says the user asked (Ctrl+Space),
// which also lists everything where nothing has been typed yet. opts.open says the list is
// showing already: then one typed letter is enough to keep it.
function suggest(code, pos, opts = {}) {
  const manual = !!opts.manual;
  const lineStart = code.lastIndexOf('\n', pos - 1) + 1;
  const line = code.slice(lineStart, pos);
  // the other files of the sketch; the same list as last time keeps what was read from it
  const files = opts.files || [];
  if (files.length !== others.length || files.some((f, i) => f.name !== others[i].name || f.code !== others[i].code)) others = files.map((f) => ({ name: f.name, code: f.code }));

  // #include <...
  const inc = /^[ \t]*#[ \t]*include[ \t]*([<"])([\w./-]*)$/.exec(line);
  if (inc) {
    const close = inc[1] === '<' ? '>' : '"';
    const rest = /^[\w./-]*/.exec(code.slice(pos))[0];
    const closed = code[pos + rest.length] === close;
    // the headers of the sketch itself come first, and after a quote they are what is meant
    const own = others.filter((f) => /\.(h|hpp)$/i.test(f.name)).map((f) => f.name);
    const names = inc[1] === '"' ? [...own, ...HEADERS] : [...HEADERS, ...own];
    const items = rank(names.map((h) => ({ label: h, kind: 'header', detail: own.includes(h) ? 'this sketch' : '', sig: '', doc: '', insert: h + (closed ? '' : close) })), inc[2], true);
    return items.length ? { from: pos - inc[2].length, to: pos + rest.length, typed: inc[2], items, member: false } : null;
  }
  // #inc...   the word after the # itself
  const dir = /^[ \t]*#[ \t]*([A-Za-z]*)$/.exec(line);
  if (dir && inCommentOrString(code, pos)) return null;
  if (dir) return finish(rank(directiveItems(true), dir[1], true), pos - dir[1].length, pos, dir[1], false, manual);
  if (/^[ \t]*#[ \t]*(?:include\b|define[ \t]+\w*$)/.test(line)) return null;
  if (inCommentOrString(code, pos)) return null;

  let from = pos;
  while (from > lineStart && isWord(code[from - 1])) from--;
  const typed = code.slice(from, pos);
  if (/^\d/.test(typed)) return null;                    // a number: 10, 0x1F, 2e3

  let b = from;
  while (b > 0 && /\s/.test(code[b - 1])) b--;
  const member = code[b - 1] === '.' ? 1 : code[b - 1] === '>' && code[b - 2] === '-' ? 2 : 0;

  if (member) {
    if (member === 1 && /(?:^|\W)\d\w*$/.test(code.slice(Math.max(0, b - 40), b - 1))) return null;      // 3.14
    const info = scanCached(code);
    const toks = tokenize(mask(code.slice(0, b - member)));
    const type = typeBefore(toks, toks.length - 1, info, pos);
    if (!type) return null;
    const items = rank(memberItems(type, info), typed, true);
    return finish(items, from, pos, typed, true, manual);
  }

  if (!typed && !manual) return null;
  if (!manual) {
    if (typed.length < (opts.open ? 1 : 2)) return null;
    // the name of something new is being typed: int cou|, void blin|, struct Rea|
    const before = /([A-Za-z_]\w*)(?:\s+|\s*[*&]+\s*)$/.exec(code.slice(Math.max(0, from - 80), from));
    if (before && declaresName(before[1], code)) return null;
  }

  const info = scanCached(code);
  if (!apiItems) apiItems = buildApiItems();
  const own = sketchItems(info, pos, /[(,]\s*$/.test(code.slice(Math.max(0, from - 200), from))).filter((it) => !(it.label === typed && lookupAt(info, typed, from)));
  const taken = new Set(own.map((it) => it.label));
  const all = [...own, ...pinItems(opts.board), ...apiItems].filter((it) => it.own || !taken.has(it.label));
  // asked for at the start of a line: that is where an #include can go. Outside the
  // functions it is among the first things to offer.
  if (manual && !code.slice(lineStart, from).trim()) {
    const outside = !info.regions.some((r) => pos >= r[0] && pos <= r[1]);
    all.push(...directiveItems(false).map((it) => ({ ...it, lead: outside })));
  }
  return finish(rank(all, typed, false), from, pos, typed, false, manual);
}

// True when the only declaration of name is the one being typed at this very spot.
function lookupAt(info, name, at) {
  const same = info.symbols.filter((s) => s.name === name);
  return same.length === 1 && same[0].at === at;
}

function declaresName(word, code) {
  if (word === 'struct' || word === 'enum' || word === 'define') return true;
  if (BASE_TYPES.includes(word) || word in CLASSES || word in TYPE_ALIASES || LIB_TYPES.includes(word)) return true;
  return scanCached(code).symbols.some((s) => s.kind === 'type' && s.name === word);
}

function finish(items, from, to, typed, member, manual) {
  // nothing to add when the one thing that fits is already there
  if (!items.length || (!manual && items.length === 1 && items[0].insert === typed)) return null;
  return { from, to, typed, items: items.slice(0, 200), member };
}

/* ------------------------------------------------------------------ */
/* What a name is                                                     */
/* ------------------------------------------------------------------ */

// Where the tables name a constant: HIGH -> digitalWrite(), WL_CONNECTED -> WiFi.status().
let usedBy = null;

function constantUses(name) {
  if (!usedBy) {
    usedBy = new Map();
    const note = (text, label) => {
      for (const w of String(text || '').match(/\b[A-Z][A-Z0-9_]{2,}\b/g) || []) {
        if (!(w in CONSTS) && !(w in FLOAT_CONSTS) && !PIN_CONSTS.has(w)) continue;
        if (!usedBy.has(w)) usedBy.set(w, []);
        const list = usedBy.get(w);
        if (!list.includes(label)) list.push(label);
      }
    };
    for (const [fn, f] of Object.entries(FUNCS)) note((f.sig || '') + ' ' + (f.doc || ''), fn + '()');
    const owner = {};
    for (const [obj, cls] of Object.entries(OBJECTS)) if (!(cls in owner)) owner[cls] = obj;
    for (const [cls, c] of Object.entries(CLASSES)) {
      for (const [m, d] of Object.entries(c.methods)) note((d.sig || '') + ' ' + (d.doc || ''), `${owner[cls] || c.title || cls}.${m}()`);
    }
  }
  return usedBy.get(name) || [];
}

const structText = (name, fields) => {
  const list = Object.entries(fields).map(([f, t]) => `${t.startsWith('$') ? 'struct' : t} ${f};`);
  const text = `struct ${name} { ${list.join(' ')} }`;
  return text.length > 150 ? `struct ${name} { ${list.slice(0, 6).join(' ')} ... }` : text;
};

// The class whose heading the Reference lists a class under: an object inside another one is listed there.
const refClass = (cls) => (CLASSES[cls] && CLASSES[cls].inside) || cls;

// What a pin name is on a board.
function describePin(name, board) {
  if (!board || !board.consts) return null;
  if (!(name in board.consts)) return { sig: name, doc: '', note: `The ${board.name} has no pin of this name.`, ref: null };
  const n = board.consts[name];
  const g = (board.GPIO && board.GPIO[n]) || null;
  const can = g ? [g.adc, g.touch && 'touch ' + g.touch, g.dac, g.spi, g.i2c, g.uart].filter((x) => typeof x === 'string') : [];
  if (!g) {
    // the name of an addressable LED is a number past the real pins
    const led = board.led && board.led.rgb && n === board.ledPin;
    const at = led && board.GPIO && board.GPIO[board.led.gpio];
    return { sig: `${name} = ${n}`, doc: (at && at.note) || '', note: led ? `The LED of the ${board.name}, on GPIO${board.led.gpio}` : `A number of the ${board.name}, not a GPIO`, ref: null };
  }
  return { sig: `${name} = ${n}`, doc: g.note || '', note: `GPIO${n} on the ${board.name}${can.length ? ': ' + can.join(', ') : ''}`, ref: null };
}

// What the name at pos is, for the note the editor shows next to it. Returns null for
// a keyword, a number, a comment, a string and a name nothing is known about, otherwise
//   { from, to, sig, doc, note, ref }
// from..to is the name in the text, sig a line of code, doc a paragraph, note a short
// remark, and ref the entry of the Reference tab that tells more, or null.
// opts.board and opts.files are what suggest() takes.
function describe(code, pos, opts = {}) {
  let from = pos, to = pos;
  while (from > 0 && isWord(code[from - 1])) from--;
  while (to < code.length && isWord(code[to])) to++;
  if (from === to) return null;
  const name = code.slice(from, to);
  if (/^\d/.test(name)) return null;
  const files = opts.files || [];
  if (files.length !== others.length || files.some((f, i) => f.name !== others[i].name || f.code !== others[i].code)) others = files.map((f) => ({ name: f.name, code: f.code }));
  const hit = (d) => (d ? { from, to, sig: '', doc: '', note: '', ref: null, ...d } : null);

  const lineStart = code.lastIndexOf('\n', from - 1) + 1;
  let lineEnd = code.indexOf('\n', from);
  if (lineEnd < 0) lineEnd = code.length;
  const line = code.slice(lineStart, lineEnd);
  const directive = /^[ \t]*#/.test(line);
  // #include <Wire.h>: the library, or the file of the sketch
  const inc = /^[ \t]*#[ \t]*include[ \t]*[<"]([^>"\n]*)[>"]?/.exec(line);
  if (inc) {
    const at = lineStart + line.indexOf(inc[1], line.indexOf('include') + 7);
    if (from < at || to > at + inc[1].length) return null;
    const header = inc[1].trim();
    const own = others.find((f) => f.name === header);
    if (own) return { from: at, to: at + inc[1].length, sig: `#include "${header}"`, doc: '', note: 'A file of this sketch', ref: null };
    let classes = Object.entries(CLASSES).filter(([, c]) => c.include === header && !c.inside);
    // <Wire.h> and <SPI.h> bring an object of that name
    const stem = header.replace(/\.h(pp)?$/, '');
    if (!classes.length && OBJECTS[stem]) classes = [[OBJECTS[stem], CLASSES[OBJECTS[stem]]]];
    if (!classes.length) return null;
    const [cls, c] = classes[0];
    const names = classes.map(([n, k]) => Object.keys(OBJECTS).find((o) => OBJECTS[o] === n) || k.title || n);
    return { from: at, to: at + inc[1].length, sig: `#include <${header}>`, doc: c.doc || '', note: names.length > 1 ? 'Brings ' + names.join(', ') : '', ref: cls };
  }
  if (inCommentOrString(code, from + 1)) return null;
  if (KEYWORD_SET.has(name) || QUALIFIERS.has(name) || (BASE_TYPES.includes(name) && name !== 'IPAddress')) return null;

  // after a dot, an arrow or ::
  let b = from;
  while (b > lineStart && /[ \t]/.test(code[b - 1])) b--;
  const member = code[b - 1] === '.' ? 1 : (code[b - 1] === '>' && code[b - 2] === '-') || (code[b - 1] === ':' && code[b - 2] === ':') ? 2 : 0;
  if (member && !directive) {
    const info = scanCached(code);
    const toks = tokenize(mask(code.slice(0, b - member)));
    const lastTok = toks[toks.length - 1];
    const type = code[b - 1] === ':' ? (lastTok && (TYPE_ALIASES[lastTok.v] || lastTok.v)) : typeBefore(toks, toks.length - 1, info, from);
    if (!type) return null;
    const cls = CLASSES[type];
    if (cls) {
      const m = cls.methods[name];
      const title = cls.title || type;
      if (m) {
        const ret = retLabel(m.ret);
        return hit({ sig: m.sig || `${name}()`, doc: m.doc || '', note: `${title}${ret && ret !== 'void' ? ', gives ' + (ret === 'number' ? 'a number' : ret) : ''}`, ref: m.quiet || !m.sig ? refClass(type) : `${refClass(type)}.${name}` });
      }
      const inner = objectFields(type)[name];
      if (inner) return hit({ sig: name, doc: CLASSES[inner].doc || '', note: `Inside ${title}`, ref: refClass(inner) });
      if (cls.consts && name in cls.consts) return hit({ sig: `${type}::${name} = ${cls.consts[name]}`, note: `A constant of ${title}`, ref: refClass(type) });
      if (cls.types && name in cls.types) return hit({ sig: `${type}::${name}`, note: `A type of ${title}`, ref: refClass(type) });
      return null;
    }
    if (type === 'String' && STRING_METHODS[name]) {
      const ret = retLabel(STRING_METHODS[name].ret);
      return hit({ sig: `${name}()`, note: `A function of String${ret && ret !== 'void' ? ', gives ' + ret : ''}` });
    }
    const fields = info.structs[type] || LIB_FIELDS[type];
    if (fields && fields[name]) return hit({ sig: `${fields[name].startsWith('$') ? 'struct' : fields[name]} ${name}`, note: `A field of ${type.startsWith('$') ? 'that struct' : type}` });
    return null;
  }

  // a name of the sketch itself
  const info = scanCached(code);
  const own = lookup(info, name, from);
  if (own) {
    if (own.at === from && !directive) return null;             // this is where it is declared
    let sig = own.decl || name, where = '';
    const far = /^(.*?)\s{2}\(([^()]+)\)$/.exec(sig);
    if (own.at < 0 && far) { sig = far[1]; where = ` in ${far[2]}`; }
    else if (own.at >= 0) where = `, line ${code.slice(0, own.at).split('\n').length}`;
    if (own.kind === 'type' && own.type === 'struct' && info.structs[name]) sig = structText(name, info.structs[name]);
    const what = own.kind === 'fn' ? (own.call && /^\s*#/.test(sig) ? 'A macro of this sketch' : 'A function of this sketch')
      : own.kind === 'macro' ? 'A #define of this sketch'
        : own.kind === 'enum' ? `A value of ${own.type === 'enum' ? 'an enum' : 'enum ' + own.type}`
          : own.kind === 'type' ? `A${own.type === 'enum' ? 'n enum' : ' struct'} of this sketch`
            : own.scope ? 'Declared in this function' : 'A global variable of this sketch';
    return hit({ sig, note: what + where });
  }

  if (PIN_CONSTS.has(name)) return hit(describePin(name, opts.board) || { sig: name, note: 'The name of a pin' });
  if (name in FUNCS) {
    const f = FUNCS[name];
    return hit({ sig: f.sig || `${name}()`, doc: f.doc || '', note: f.group || '', ref: f.quiet ? null : name });
  }
  if (name in OBJECTS) {
    const cls = OBJECTS[name], c = CLASSES[cls];
    return hit({ sig: name, doc: c.doc || '', note: (c.title && c.title !== name ? c.title : c.group) || '', ref: refClass(cls) });
  }
  const clsName = TYPE_ALIASES[name] in CLASSES ? TYPE_ALIASES[name] : name;
  if (clsName in CLASSES) {
    const c = CLASSES[clsName];
    return hit({ sig: c.construct || clsName, doc: c.doc || '', note: c.include ? `#include <${c.include}>` : c.group || '', ref: refClass(clsName) });
  }
  if (name in CONSTS || name in FLOAT_CONSTS) {
    const v = name in CONSTS ? CONSTS[name] : +FLOAT_CONSTS[name].toFixed(6);
    const uses = constantUses(name).slice(0, 3);
    const hex = typeof v === 'number' && Number.isInteger(v) && v > 255 && !/^NOTE_/.test(name) ? ` (0x${v.toString(16).toUpperCase()})` : '';
    return hit({ sig: `${name} = ${v}${hex}`, note: /^NOTE_/.test(name) ? 'A note: its frequency in hertz' : uses.length ? 'Used with ' + uses.join(', ') : 'A constant of the core' });
  }
  const libType = TYPE_ALIASES[name] || name;
  if (LIB_FIELDS[libType]) return hit({ sig: structText(libType, LIB_FIELDS[libType]), note: 'A struct of the libraries' });
  return null;
}

PG.complete = { suggest, describe, scan, score, inCommentOrString, HEADERS };
})(globalThis.PG = globalThis.PG || {});
