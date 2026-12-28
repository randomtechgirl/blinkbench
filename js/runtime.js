// runtime.js
// The simulated Arduino-ESP32 core: virtual clock, GPIO state, PWM, Serial and the
// bundled libraries. It knows nothing about SVG or the DOM. Everything it needs from
// the outside world (voltages, wired parts, the serial monitor) comes through `host`.
//
// host interface:
//   serialWrite(text)                 text printed by the sketch
//   warn(key, message)                a problem worth showing once (key de-duplicates)
//   dirty(structural)                 pin drive changed; structural=false means only a duty cycle
//   settle()                          a pin is about to be used again after such a change
//   readPin(gpio) -> { v, floating }  instantaneous voltage at a GPIO
//   gpioEdge(gpio, level)             the sketch toggled an output (used by the HC-SR04)
//   partsOn(type, pinName, gpio)      powered parts of a type whose pin reaches this GPIO
//   i2cAddresses(sda, scl)            addresses of powered I2C parts wired to these GPIOs
//   touched(gpio)                     true while a touch pad on that pin is being touched
//   radioPlace(dev, part)             puts the transceiver of an nRF24L01 into the air where its module lies (null: takes it out)
//   net(notify)                       the WiFi chip of the board (devices.js), made on first use
//   netCall(fn)                       runs fn at the sketch's time on the simulated air
//   accessPoints()                    every access point on the bench, as this board hears it

(function (PG) {
'use strict';

const BRD = PG.board;
const { VDD } = BRD;
const { glyph } = PG.font;
const { Nrf24, PA_NAME, airtime, addressText } = PG.nrf24;

const TICK_US = 1;            // simulated cost of one loop iteration or call
const FRAME_BUDGET = 60000;   // ticks we allow per animation frame
const OUT_R = 30;                    // output resistance of a GPIO driver, ohms
const PULL_R = 45000;                // internal pull-up / pull-down, ohms

class SketchCrash extends Error {
  constructor(reason, detail) { super(detail || reason); this.name = 'SketchCrash'; this.reason = reason; }
}
class RestartSignal extends Error {
  constructor() { super('restart'); this.name = 'RestartSignal'; }
}
// thrown by esp_deep_sleep_start(): the sketch ends here, the simulator takes over
class SleepSignal extends Error {
  constructor() { super('deep sleep'); this.name = 'SleepSignal'; }
}

// char arrays are their own class so print() can tell them from byte arrays
class CStr extends Uint8Array {}

/* ------------------------------------------------------------------ */
/* Formatting helpers                                                 */
/* ------------------------------------------------------------------ */

function cstr(a) {
  if (typeof a === 'string') return a;
  if (a == null) return '';
  if (a instanceof Uint8Array || Array.isArray(a)) {
    let s = '';
    for (let i = 0; i < a.length && a[i] !== 0; i++) s += String.fromCharCode(a[i]);
    return s;
  }
  return String(a);
}

function fmtFloat(v, digits) {
  if (Number.isNaN(v)) return 'nan';
  if (!Number.isFinite(v)) return v > 0 ? 'inf' : '-inf';
  const d = Math.max(0, Math.min(20, digits | 0));
  return v.toFixed(d);
}

function fmtValue(v, fmt, isFloat) {
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (typeof v === 'number') {
    if (isFloat) return fmtFloat(v, fmt === undefined ? 2 : fmt);
    if (fmt === 16 || fmt === 2 || fmt === 8) {
      let n = Math.trunc(v);
      if (n < 0) n >>>= 0;
      return n.toString(fmt).toUpperCase();
    }
    if (Number.isInteger(v)) return String(v);
    return fmtFloat(v, fmt === undefined || fmt === 10 ? 2 : fmt);
  }
  if (v instanceof Uint8Array) return cstr(v);
  if (v == null) return '0';
  return String(v);
}

function sprintf(format, args) {
  let i = 0;
  const next = () => args[i++];
  return cstr(format).replace(/%([-+ 0#]*)(\*|\d+)?(?:\.(\*|\d+))?(hh|h|ll|l|z|L)?([diuxXofFeEgGcsp%])/g, (m, flags, width, prec, len, spec) => {
    if (spec === '%') return '%';
    if (width === '*') width = next();
    if (prec === '*') prec = next();
    width = width === undefined ? 0 : Number(width);
    const hasPrec = prec !== undefined;
    prec = hasPrec ? Number(prec) : 6;
    let v = next();
    let out;
    switch (spec) {
      case 'd': case 'i': {
        const n = Math.trunc(Number(typeof v === 'boolean' ? (v ? 1 : 0) : v) || 0);
        out = String(Math.abs(n));
        if (hasPrec) out = out.padStart(prec, '0');
        if (n < 0) out = '-' + out; else if (flags.includes('+')) out = '+' + out; else if (flags.includes(' ')) out = ' ' + out;
        break;
      }
      case 'u': { let n = Math.trunc(Number(v) || 0); if (n < 0) n >>>= 0; out = String(n); break; }
      case 'x': case 'X': {
        let n = Math.trunc(Number(v) || 0); if (n < 0) n >>>= 0;
        out = n.toString(16);
        if (hasPrec) out = out.padStart(prec, '0');
        if (flags.includes('#')) out = '0x' + out;
        if (spec === 'X') out = out.toUpperCase();
        break;
      }
      case 'o': { let n = Math.trunc(Number(v) || 0); if (n < 0) n >>>= 0; out = n.toString(8); break; }
      case 'f': case 'F': {
        const n = Number(v);
        out = fmtFloat(n, prec);
        if (n >= 0 && flags.includes('+')) out = '+' + out;
        break;
      }
      case 'e': case 'E': {
        out = Number(v).toExponential(prec).replace(/e([+-])(\d)$/, 'e$10$2');
        if (spec === 'E') out = out.toUpperCase();
        break;
      }
      case 'g': case 'G': out = String(Number(Number(v).toPrecision(hasPrec ? Math.max(1, prec) : 6))); break;
      case 'c': out = typeof v === 'number' ? String.fromCharCode(v) : cstr(v).charAt(0); break;
      case 's': out = typeof v === 'boolean' ? (v ? '1' : '0') : cstr(v); if (hasPrec) out = out.slice(0, prec); break;
      case 'p': out = '0x3ffb' + ((Number(v) || 0) & 0xffff).toString(16).padStart(4, '0'); break;
      default: out = m;
    }
    if (out.length < width) {
      if (flags.includes('-')) out = out.padEnd(width, ' ');
      else if (flags.includes('0') && 'diuxXfFeE'.includes(spec)) {
        const sign = /^[+-]/.test(out) ? out[0] : '';
        out = sign + out.slice(sign.length).padStart(width - sign.length, '0');
      } else out = out.padStart(width, ' ');
    }
    return out;
  });
}

// Arduino String methods, written as plain functions over JavaScript strings.
const StringOps = {
  length: (s) => s.length,
  charAt: (s, i) => (i >= 0 && i < s.length ? s.charCodeAt(i) : 0),
  substring: (s, a, b) => (b === undefined ? s.substring(a) : s.substring(a, b)),
  indexOf: (s, x, from) => s.indexOf(typeof x === 'number' ? String.fromCharCode(x) : x, from),
  lastIndexOf: (s, x, from) => (from === undefined ? s.lastIndexOf(typeof x === 'number' ? String.fromCharCode(x) : x) : s.lastIndexOf(x, from)),
  toInt: (s) => { const m = /^\s*[-+]?\d+/.exec(s); return m ? (parseInt(m[0], 10) | 0) : 0; },
  toFloat: (s) => { const v = parseFloat(s); return Number.isNaN(v) ? 0 : v; },
  toDouble: (s) => { const v = parseFloat(s); return Number.isNaN(v) ? 0 : v; },
  equals: (s, x) => s === cstr(x),
  equalsIgnoreCase: (s, x) => s.toLowerCase() === cstr(x).toLowerCase(),
  compareTo: (s, x) => (s < x ? -1 : s > x ? 1 : 0),
  startsWith: (s, x, from) => s.startsWith(x, from || 0),
  endsWith: (s, x) => s.endsWith(x),
  isEmpty: (s) => s.length === 0,
  c_str: (s) => s,
  toString: (s) => s,
  toUpperCase: (s) => s.toUpperCase(),
  toLowerCase: (s) => s.toLowerCase(),
  trim: (s) => s.trim(),
  concat: (s, x) => s + fmtValue(x),
  replace: (s, a, b) => (a === '' ? s : s.split(a).join(b)),
  remove: (s, i, n) => (n === undefined ? s.slice(0, i) : s.slice(0, i) + s.slice(i + n)),
  setCharAt: (s, i, c) => (i >= 0 && i < s.length ? s.slice(0, i) + (typeof c === 'number' ? String.fromCharCode(c) : c.charAt(0)) + s.slice(i + 1) : s),
  reserve: (s) => s,
};

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A variable's value as the debugger shows it. `type` is the C++ type as written.
function describeValue(v, type) {
  if (v === undefined || v === null) return '?';
  if (type === 'bool') return v ? 'true' : 'false';
  if (type === 'char') {
    const c = Number(v) & 255;
    return c >= 32 && c < 127 ? `'${String.fromCharCode(c)}' (${c})` : String(c);
  }
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') {
    if (type === 'float' || type === 'double' || !Number.isInteger(v)) {
      if (!Number.isFinite(v)) return Number.isNaN(v) ? 'nan' : v > 0 ? 'inf' : '-inf';
      return Number.isInteger(v) ? v.toFixed(1) : String(Number(v.toPrecision(7)));
    }
    return String(v);
  }
  if (v instanceof CStr) return JSON.stringify(cstr(v));
  if (typeof v === 'object' && v.$type) {
    return `{${v.$type.fields.map((f) => `${f.name}: ${describeValue(v[f.name], (f.kind || '') + (f.dims ? '[]' : ''))}`).join(', ')}}`;
  }
  if (typeof v === 'object' && 'length' in v) {
    const n = v.length;
    const inner = type.endsWith('[]') ? type.slice(0, -2) : type;
    const shown = Array.from({ length: Math.min(n, 8) }, (_, i) => describeValue(v[i], inner));
    return `{${shown.join(', ')}${n > 8 ? `, … ${n} in all` : ''}}`;
  }
  return typeof v === 'function' ? 'function' : String(v);
}

/* ------------------------------------------------------------------ */
/* Runtime                                                            */
/* ------------------------------------------------------------------ */

class Runtime {
  constructor(host) {
    this.host = host;
    this.t = 0;                 // simulated microseconds since boot
    this.L = 0;                 // source line being executed
    this.d = 0;                 // how deep in the sketch's own function calls
    this.r = undefined;         // scratch: the value a sketch function returned
    this.bp = false;            // true while the debugger looks at every statement
    this.breaks = null;         // Set of lines with a breakpoint
    this.stepMode = null;       // { kind: 'into' | 'over' | 'out', line, depth }
    this.hookL = 0;             // where the statement before this one was
    this.hookD = 0;
    this.broke = false;         // set when the sketch has just stopped at a statement
    this.frameVars = null;      // reads the local variables at that statement
    this.frameFn = null;
    this.frameTarget = 0;
    this.budget = FRAME_BUDGET;
    this.events = [];           // sorted by time: { t, fn }
    this.board = host.board;    // the board this sketch runs on
    this.pins = {};
    for (const n of Object.keys(this.board.GPIO)) {
      this.pins[n] = { mode: 'none', level: 0, pwm: null, dac: null, servo: null, isr: null };
    }
    this.used = [];             // GPIO numbers the sketch has touched, in order of first use
    this.channels = [];         // LEDC channels (core 2.x style)
    this.ledcV3 = false;
    this.adcBits = 12;
    this.awBits = 8;
    this.awFreq = 1000;
    this.isrCount = 0;
    this.isrWhat = null;        // what kind of callback is running, for the delay() message
    this.rtcMem = null;         // values of RTC_DATA_ATTR variables kept through deep sleep
    this.rtcSave = null;        // set by the sketch: reads those variables
    this.wakeCause = 0;         // why the chip woke: 0 power-up, 2 pin (ext0), 4 timer
    this.sleepCfg = { timerUs: null, ext0: null, pulls: {} };
    this.servers = [];          // WebServer objects of the sketch
    this.tcpServers = [];       // WiFiServer objects of the sketch
    this.irqCheck = false;
    this.unsettled = false;     // set by the host when it wants settle() before the next pin call
    this.irqOff = false;
    this.inISR = false;
    this.rand = Math.random;
    this.i2c = new Map();       // address -> display model, read by the parts
    this.neo = new Map();       // gpio -> { colors: Uint32Array, seq }
    this.ledLevel = 0;          // what digitalWrite(LED_BUILTIN) last wrote to an addressable LED
    this.floatSeed = Math.random() * 1000;
    this.S = StringOps;
    this.serial = new HardwareSerial(this, 0);
    this.uarts = [this.serial, new HardwareSerial(this, 1), new HardwareSerial(this, 2)];
    this.wire = new TwoWire(this);
    this.spi = new SPIClass(this);
    this.radios = [];           // RF24 objects of the sketch
    // WiFi and what builds on it live in netlib.js
    this.o = { Serial: this.serial, Serial1: this.uarts[1], Serial2: this.uarts[2], Wire: this.wire, SPI: this.spi, WiFi: new PG.netlib.WiFiClass(this), ESP: new EspClass(this) };
    this.cls = { Servo, DHT, Adafruit_NeoPixel, LiquidCrystal_I2C, Adafruit_SSD1306, Preferences, Ticker, RF24, ...PG.netlib.classes };
    this.f = buildFunctions(this);
  }

  /* ---- time ---- */

  schedule(time, fn) {
    const ev = { t: time, fn };
    const list = this.events;
    let i = list.length;
    while (i > 0 && list[i - 1].t > time) i--;
    list.splice(i, 0, ev);
    return ev;
  }

  cancel(ev) {
    const i = this.events.indexOf(ev);
    if (i >= 0) this.events.splice(i, 1);
  }

  // Runs every event that is due at or before `time`, then moves the clock there.
  advanceTo(time) {
    const list = this.events;
    while (list.length && list[0].t <= time) {
      const ev = list.shift();
      if (ev.t > this.t) this.t = ev.t;
      ev.fn();
      if (this.irqCheck) this.pollInterrupts();
    }
    if (time > this.t) this.t = time;
  }

  // Called at every loop iteration and function entry. True means "pause the sketch
  // until the next animation frame".
  tick() {
    this.t += TICK_US;
    if (this.events.length && this.events[0].t <= this.t) this.advanceTo(this.t);
    if (this.irqCheck) this.pollInterrupts();
    if (--this.budget <= 0) {
      // Out of host CPU for this frame: jump the clock so wall time stays in sync.
      if (this.t < this.frameTarget) this.advanceTo(this.frameTarget);
      return true;
    }
    return this.t >= this.frameTarget;
  }

  *sleepUntil(end) {
    if (this.inISR) {
      if (this.isrWhat === 'an interrupt handler') this.host.warn('isr-delay', 'delay() was called inside an interrupt handler. On a real ESP32 that crashes or hangs. Set a flag in the handler and do the waiting in loop().');
      else this.host.warn('cb-delay', `delay() was called inside ${this.isrWhat}. That holds up the timers and the WiFi of the chip, so the simulator skips the wait. Set a flag there and do the waiting in loop().`);
      return;
    }
    for (;;) {
      this.advanceTo(Math.min(end, this.frameTarget));
      if (this.t >= end) return;
      yield;
    }
  }

  // Waits until something has happened on the network, or the time is up. The air moves
  // on between the turns of the boards, so the sketch looks again after every one.
  *waitNet(ready, timeoutUs) {
    if (this.inISR) return ready();
    const end = this.t + timeoutUs;
    for (;;) {
      if (ready()) return true;
      if (this.t >= end) return false;
      yield* this.sleepUntil(Math.min(end, this.t + 100));
    }
  }

  // Calls a function of the sketch as soon as the sketch gets its turn: a WiFi event, a
  // received ESP-NOW message.
  later(fn, what, args) {
    this.schedule(this.t, () => this.runISR(fn, what, undefined, args));
  }

  // A struct of the libraries that a sketch declares as a variable.
  struct(name) { return PG.netlib.STRUCTS[name](); }
  // A struct the sketch defines: returns the function that makes one.
  structType(name, rows) { return PG.netlib.structType(this, name, rows); }
  ip4(a, b, c, d) { return PG.netlib.ip4(a, b, c, d); }

  /* ---- debugger ---- */

  // Called in front of every statement while rt.bp is set. True means: stop here.
  brk(locals, fn) {
    if (this.inISR) return false;
    const L = this.L, d = this.d;
    const fresh = L !== this.hookL || d !== this.hookD;      // a line counts once, however many statements it holds
    this.hookL = L;
    this.hookD = d;
    let hit = false;
    const st = this.stepMode;
    if (st) {
      if (st.kind === 'into') hit = L !== st.line || d !== st.depth;
      else if (st.kind === 'over') hit = d < st.depth || (d === st.depth && L !== st.line);
      else hit = d < st.depth;
    }
    if (!hit && fresh && this.breaks && this.breaks.has(L)) hit = true;
    if (!hit) return false;
    this.stepMode = null;
    this.bp = !!(this.breaks && this.breaks.size);
    this.frameVars = locals;
    this.frameFn = fn;
    this.broke = true;
    return true;
  }

  // setup() or loop() has returned. "Step out" from there stops at the next statement.
  returned() {
    this.hookL = 0;
    if (this.stepMode && this.stepMode.kind === 'out') this.stepMode = { kind: 'into', line: 0, depth: 0 };
  }

  setBreaks(lines) {
    this.breaks = lines && lines.size ? lines : null;
    this.bp = !!this.breaks || !!this.stepMode;
  }

  step(kind) {
    this.stepMode = { kind, line: this.L, depth: this.d };
    this.hookL = this.L;
    this.hookD = this.d;
    this.bp = true;
  }

  /* ---- pins ---- */

  pin(n, fn) {
    if (this.unsettled) { this.unsettled = false; this.host.settle(); }
    const p = this.pins[n];
    if (p) {
      if (!p.used) { p.used = true; this.used.push(Number(n)); }
      return p;
    }
    this.host.warn(`badpin-${n}`, `${fn}(${n}, ...) has no effect: ${BRD.whyInvalid(n, this.board)}.`);
    return null;
  }

  // Colour of the board's addressable LED as 0xRRGGBB: the first pixel last sent down its data pin.
  boardLed() {
    const f = this.neo.get(this.board.led.gpio);
    return f && f.colors.length ? f.colors[0] : 0;
  }

  changed(structural = true) {
    this.host.dirty(structural);
    if (this.isrCount) this.irqCheck = true;
  }

  // How a pin drives the circuit, or null when it is high impedance.
  drive(n) {
    const p = this.pins[n];
    if (!p) return null;
    if (p.servo) return { pwm: true, duty: p.servo.us / 20000, freq: 50, r: OUT_R, v: VDD };
    if (p.dac !== null) return { v: (p.dac / 255) * VDD, r: 100 };
    if (p.pwm) return { pwm: true, duty: p.pwm.duty, freq: p.pwm.freq, r: OUT_R, v: VDD };
    switch (p.mode) {
      case 'out': return { v: p.level ? VDD : 0, r: OUT_R };
      case 'pu': return { v: VDD, r: PULL_R };
      case 'pd': return { v: 0, r: PULL_R };
      default: return null;
    }
  }

  // Digital level seen at a pin, with input hysteresis and floating-pin noise.
  level(n) {
    const p = this.pins[n];
    const r = this.host.readPin(n);
    if (r.floating) {
      if (p.mode !== 'out') {
        this.host.warn(`float-${n}`, `GPIO${n} is floating: nothing is pulling it HIGH or LOW, so digitalRead(${n}) returns noise. Use pinMode(${n}, INPUT_PULLUP), or add a resistor to 3V3 or GND.`);
      }
      // slow pseudo-random flicker, like mains hum on a real floating pin
      const x = Math.sin(this.t * 0.00037 + this.floatSeed + n) + Math.sin(this.t * 0.0000913 + n * 7) * 0.8;
      return x > 0.2 ? 1 : 0;
    }
    if (r.v >= VDD * 0.75) p.seen = 1;
    else if (r.v <= VDD * 0.25) p.seen = 0;
    else if (p.seen === undefined) p.seen = r.v > VDD / 2 ? 1 : 0;
    return p.seen;
  }

  pollInterrupts() {
    this.irqCheck = false;
    if (this.irqOff || this.inISR || !this.isrCount) return;
    for (const n of Object.keys(this.pins)) {
      const p = this.pins[n];
      if (!p.isr) continue;
      const lvl = this.level(Number(n));
      if (lvl === p.isr.last) continue;
      const rising = lvl === 1;
      p.isr.last = lvl;
      if (p.isr.mode === 3 || (p.isr.mode === 1 && rising) || (p.isr.mode === 2 && !rising)) this.runISR(p.isr.fn);
    }
  }

  // Runs a function of the sketch to its end, between two steps of the main program.
  // `what` names it in messages: interrupt handlers and Ticker functions come this way.
  // args: a list of arguments, where the function takes more than one
  runISR(fn, what, arg, args) {
    if (this.inISR) {
      // a callback that comes while another one runs waits for it to end
      if (args) this.schedule(this.t + 1, () => this.runISR(fn, what, arg, args));
      return;
    }
    this.inISR = true;
    this.isrWhat = what || 'an interrupt handler';
    const line = this.L, depth = this.d;
    try {
      const g = args ? fn(...args) : fn(arg);
      let guard = 0;
      while (!g.next().done) {
        if (++guard > 200000) {
          if (what) throw new SketchCrash('Task watchdog got triggered', `${what[0].toUpperCase() + what.slice(1)} ran for too long. It must return at once: set a flag there and do the work in loop().`);
          throw new SketchCrash('Interrupt wdt timeout on CPU1', 'An interrupt handler ran for too long. Handlers must finish in microseconds: set a flag and return.');
        }
      }
    } finally {
      this.inISR = false;
      this.L = line;
      this.d = depth;
    }
  }

  // RTC_DATA_ATTR: after a wake-up from deep sleep the old value, otherwise the initial one
  rtc(key, init) {
    return this.rtcMem && Object.prototype.hasOwnProperty.call(this.rtcMem, key) ? this.rtcMem[key] : init();
  }

  /* ---- helpers used by generated code ---- */

  idiv(a, b) {
    if (b === 0) throw new SketchCrash('IntegerDivideByZero', 'Division by zero. On a real ESP32 this resets the board.');
    return Math.trunc(a / b);
  }

  imod(a, b) {
    if (b === 0) throw new SketchCrash('IntegerDivideByZero', 'Modulo (%) by zero. On a real ESP32 this resets the board.');
    return a % b;
  }

  fstr(v, digits) { return typeof v === 'number' ? fmtFloat(v, digits === undefined ? 2 : digits) : fmtValue(v); }
  // String(255, HEX) gives lower case, unlike Serial.print(255, HEX)
  nstr(v, arg, isFloat) { const s = fmtValue(v, arg, isFloat); return isFloat ? s : s.toLowerCase(); }
  str(v) { return cstr(v); }
  num(v) { const x = parseFloat(cstr(v)); return Number.isNaN(x) ? 0 : x; }
  chr(s, i) { return typeof s === 'string' ? (i >= 0 && i < s.length ? s.charCodeAt(i) : 0) : s[i]; }
  idx(o, i) { return typeof o === 'string' ? this.chr(o, i) : o[i]; }
  iter(x) { return typeof x === 'string' ? Array.from(x, (c) => c.charCodeAt(0)) : x; }

  szof(a, elemSize) {
    if (typeof a === 'string') return a.length + 1;
    if (Array.isArray(a) && a.length && typeof a[0] === 'object' && a[0] !== null && 'length' in a[0]) {
      return a.length * this.szof(a[0], elemSize);
    }
    return a.length * elemSize;
  }

  mkArr(kind, dims, init) {
    const alloc = (n) => {
      if (!(n >= 0 && n <= 2000000)) throw new SketchCrash('StoreProhibited', `An array was created with the impossible size ${n}.`);
      switch (kind) {
        case 'char': return new CStr(n);
        case 'u8': return new Uint8Array(n);
        case 'i8': return new Int8Array(n);
        case 'u16': return new Uint16Array(n);
        case 'i16': return new Int16Array(n);
        case 'i32': return new Int32Array(n);
        case 'u32': return new Uint32Array(n);
        case 'float': case 'i64': case 'u64': return new Float64Array(n);
        case 'bool': return new Array(n).fill(false);
        case 'String': return new Array(n).fill('');
        default: return new Array(n).fill(0);
      }
    };
    const make = (d, ini) => {
      let n = dims[d];
      if (d === dims.length - 1) {
        if (typeof ini === 'string') {
          if (n == null) n = ini.length + 1;
          const a = alloc(n);
          for (let i = 0; i < ini.length && i < n; i++) a[i] = ini.charCodeAt(i) & 255;
          return a;
        }
        if (n == null) n = ini ? ini.length : 0;
        const a = alloc(Math.trunc(n));
        if (ini) for (let i = 0; i < ini.length && i < n; i++) a[i] = ini[i];
        return a;
      }
      if (n == null) n = ini ? ini.length : 0;
      const a = new Array(Math.trunc(n));
      for (let i = 0; i < a.length; i++) a[i] = make(d + 1, ini ? ini[i] : null);
      return a;
    };
    return make(0, init);
  }

  strcpy(dest, src) {
    const s = cstr(src);
    if (!(dest instanceof Uint8Array)) return dest;
    const n = Math.min(s.length, dest.length - 1);
    for (let i = 0; i < n; i++) dest[i] = s.charCodeAt(i) & 255;
    dest[Math.max(0, n)] = 0;
    return dest;
  }

  // Serial input typed by the user in the monitor
  serialInput(text) {
    for (let i = 0; i < text.length; i++) this.serial.rx.push(text.charCodeAt(i) & 255);
  }
}

/* ------------------------------------------------------------------ */
/* Global functions                                                   */
/* ------------------------------------------------------------------ */

function buildFunctions(rt) {
  const host = rt.host;
  const board = rt.board, GPIO = board.GPIO;
  const isAdcPin = (n) => !!(GPIO[n] && GPIO[n].adc);
  const isTouchPin = (n) => !!(GPIO[n] && GPIO[n].touch);
  // LED_BUILTIN of a board with an addressable LED is a number past the real pins
  const isLedPin = (n) => board.led.rgb && n === board.ledPin;

  // Sends one colour down a pin, the way the core drives a single WS2812 pixel.
  function sendPixel(n, r, g, b) {
    const c = (((r & 255) << 16) | ((g & 255) << 8) | (b & 255)) >>> 0;
    const prev = rt.neo.get(n);
    rt.neo.set(n, { colors: new Uint32Array([c]), seq: prev ? prev.seq + 1 : 1 });
    rt.t += 330;
    rt.changed(false);
  }
  const int = (x) => Math.trunc(Number(x) || 0);

  function setPwm(n, pwm) {
    const p = rt.pins[n];
    const had = p.pwm;
    p.pwm = pwm;
    p.dac = null;
    if (pwm && p.mode !== 'out') p.mode = 'out';
    rt.changed(!had || !pwm || had.freq !== pwm.freq || had !== pwm);
  }

  function checkOutputCapable(n, fn) {
    if (GPIO[n].inputOnly) {
      host.warn(`inonly-${n}`, `GPIO${n} is input only, so ${fn} cannot drive it. ${board.hints.out || ''}`.trim());
      return false;
    }
    return true;
  }

  function ledcTarget(x, fn) {
    x = int(x);
    if (rt.ledcV3) {
      const p = rt.pins[x];
      if (p && p.pwm) return p.pwm;
      host.warn(`ledc-${fn}-${x}`, `${fn}(${x}, ...): no PWM is attached to GPIO${x}. Call ledcAttach(${x}, frequency, bits) first.`);
      return null;
    }
    const ch = rt.channels[x];
    if (ch) return ch;
    host.warn(`ledc-${fn}-${x}`, `${fn}(${x}, ...): channel ${x} is not set up. Call ledcSetup(${x}, frequency, bits) and ledcAttachPin(pin, ${x}) first. If you use the newer core 3.x functions, start with ledcAttach(pin, frequency, bits).`);
    return null;
  }

  const maxDuty = (bits) => Math.pow(2, bits) - 1;

  const F = {
    /* ---- digital ---- */
    pinMode(n, mode) {
      n = int(n);
      if (isLedPin(n)) n = board.led.gpio;
      const p = rt.pin(n, 'pinMode');
      if (!p) return;
      let m;
      if (mode === 3) m = 'out';
      else if (mode === 5) m = 'pu';
      else if (mode === 9) m = 'pd';
      else if (mode === 1) m = 'in';
      else { host.warn(`pinmode-${n}`, `pinMode(${n}, ${mode}): the mode must be OUTPUT, INPUT, INPUT_PULLUP or INPUT_PULLDOWN.`); return; }
      if (m === 'out' && !checkOutputCapable(n, 'pinMode(OUTPUT)')) return;
      if ((m === 'pu' || m === 'pd') && GPIO[n].inputOnly) {
        host.warn(`nopull-${n}`, `GPIO${n} has no internal pull-up or pull-down resistor. Add an external 10 kΩ resistor, or ${board.hints.pull || 'move the wire to another pin'}.`);
        m = 'in';
      }
      p.mode = m;
      if (m !== 'out') { p.pwm = null; p.dac = null; }
      p.seen = undefined;
      rt.changed(true);
    },

    digitalWrite(n, value) {
      n = int(n);
      if (isLedPin(n)) {
        // the core turns this into "all three colours on, at RGB_BRIGHTNESS"
        rt.ledLevel = value ? 1 : 0;
        const v = value ? 64 : 0;
        sendPixel(board.led.gpio, v, v, v);
        return;
      }
      const p = rt.pin(n, 'digitalWrite');
      if (!p) return;
      const lvl = value ? 1 : 0;
      if (p.mode !== 'out') {
        host.warn(`noout-${n}`, `digitalWrite(${n}, ...) is ignored because GPIO${n} is not an output. Add pinMode(${n}, OUTPUT); to setup().`);
        p.level = lvl;
        return;
      }
      const wasPwm = p.pwm || p.dac !== null;
      if (wasPwm) { p.pwm = null; p.dac = null; }
      if (p.level !== lvl || wasPwm) {
        p.level = lvl;
        rt.changed(true);
        host.gpioEdge(n, lvl);
      }
    },

    digitalRead(n) {
      n = int(n);
      if (isLedPin(n)) return rt.ledLevel;
      const p = rt.pin(n, 'digitalRead');
      if (!p) return 0;
      return rt.level(n);
    },

    /* ---- analog ---- */
    analogRead(n) {
      n = int(n);
      const p = rt.pin(n, 'analogRead');
      if (!p) return 0;
      if (!isAdcPin(n)) {
        host.warn(`noadc-${n}`, `GPIO${n} has no analog-to-digital converter, so analogRead(${n}) returns 0. ${board.hints.adc}`);
        return 0;
      }
      rt.t += 40;
      const max = Math.pow(2, rt.adcBits) - 1;
      const r = host.readPin(n);
      if (r.floating) {
        host.warn(`afloat-${n}`, `GPIO${n} is not connected to anything, so analogRead(${n}) returns drifting noise. Wire the pin to your sensor.`);
        const x = 0.22 + 0.12 * Math.sin(rt.t * 0.0000041 + n) + 0.05 * Math.sin(rt.t * 0.00031 + rt.floatSeed);
        return Math.round(x * max);
      }
      return Math.max(0, Math.min(max, Math.round((r.v / VDD) * max)));
    },

    analogReadMilliVolts(n) {
      const bits = rt.adcBits;
      rt.adcBits = 12;
      const raw = F.analogRead(n);
      rt.adcBits = bits;
      return Math.round((raw / 4095) * VDD * 1000);
    },

    analogReadResolution(bits) { rt.adcBits = Math.max(9, Math.min(12, int(bits))); },
    analogSetAttenuation() {},
    analogSetPinAttenuation() {},

    analogWrite(n, value) {
      n = int(n);
      const p = rt.pin(n, 'analogWrite');
      if (!p || !checkOutputCapable(n, 'analogWrite()')) return;
      const duty = Math.max(0, Math.min(1, int(value) / maxDuty(rt.awBits)));
      if (p.pwm && p.pwm.aw) { p.pwm.duty = duty; p.pwm.raw = int(value); rt.changed(false); return; }
      setPwm(n, { freq: rt.awFreq, res: rt.awBits, duty, raw: int(value), aw: true });
    },
    analogWriteResolution(bits) { rt.awBits = Math.max(1, Math.min(16, int(bits))); },
    analogWriteFrequency(hz) { rt.awFreq = Math.max(1, Number(hz) || 1000); },

    dacWrite(n, value) {
      n = int(n);
      if (!board.dac.length) {
        host.warn('nodac', `dacWrite(${n}, ...) does nothing: the ${board.chip} has no digital-to-analog converter. Of the boards here, only the ESP32 DevKit V1 has one. analogWrite() gives you PWM instead.`);
        return;
      }
      const p = rt.pin(n, 'dacWrite');
      if (!p) return;
      if (!board.dac.includes(n)) { host.warn(`nodac-${n}`, `dacWrite(${n}, ...) does nothing: only GPIO${board.dac.join(' and GPIO')} have a DAC.`); return; }
      p.dac = Math.max(0, Math.min(255, int(value)));
      p.pwm = null;
      p.mode = 'out';
      rt.changed(true);
    },

    touchRead(n) {
      n = int(n);
      const p = rt.pin(n, 'touchRead');
      if (!p) return 0;
      if (!board.touch) { host.warn('notouch', `touchRead(${n}) returns 0: the ${board.chip} has no touch sensor. Of the boards here, the ESP32 DevKit V1 and the ESP32-S3 have one.`); return 0; }
      if (!isTouchPin(n)) { host.warn(`notouch-${n}`, `GPIO${n} is not a touch pin. ${board.hints.touch || `Touch-capable pins are ${BRD.pinList(board.touch.pins)} (T0 to T9).`}`); return 0; }
      rt.t += 500;
      const jitter = Math.round(Math.sin(rt.t * 0.000013 + n) * 2 + (rt.rand() - 0.5) * 2);
      // the S3 counts the other way round, and in much bigger numbers: a finger raises the reading
      if (board.touch.rising) return (host.touched(n) ? 96400 : 27300) + jitter * 37;
      return (host.touched(n) ? 13 : 72) + jitter;
    },

    /* ---- LEDC ---- */
    ledcSetup(ch, freq, bits) {
      ch = int(ch);
      if (ch < 0 || ch > 15) { host.warn('ledc-ch', `ledcSetup(${ch}, ...): the ESP32 has PWM channels 0 to 15.`); return 0; }
      const old = rt.channels[ch];
      const c = old || { duty: 0, raw: 0 };
      c.freq = Math.max(1, Number(freq) || 1);
      c.res = Math.max(1, Math.min(20, int(bits)));
      c.duty = Math.min(1, c.raw / maxDuty(c.res));
      rt.channels[ch] = c;
      if (old) rt.changed(true);
      return c.freq;
    },
    ledcAttachPin(n, ch) {
      n = int(n); ch = int(ch);
      const p = rt.pin(n, 'ledcAttachPin');
      if (!p || !checkOutputCapable(n, 'ledcAttachPin()')) return;
      if (!rt.channels[ch]) rt.channels[ch] = { freq: 5000, res: 8, duty: 0, raw: 0 };
      setPwm(n, rt.channels[ch]);
    },
    ledcAttach(n, freq, bits) {
      n = int(n);
      const p = rt.pin(n, 'ledcAttach');
      if (!p || !checkOutputCapable(n, 'ledcAttach()')) return false;
      rt.ledcV3 = true;
      setPwm(n, { freq: Math.max(1, Number(freq) || 1), res: Math.max(1, Math.min(20, int(bits))), duty: 0, raw: 0 });
      return true;
    },
    ledcWrite(target, duty) {
      const c = ledcTarget(target, 'ledcWrite');
      if (!c) return;
      c.raw = Math.max(0, int(duty));
      c.duty = Math.min(1, c.raw / maxDuty(c.res));
      rt.changed(false);
    },
    ledcWriteTone(target, freq) {
      const c = ledcTarget(target, 'ledcWriteTone');
      if (!c) return 0;
      freq = Number(freq) || 0;
      if (freq <= 0) { c.duty = 0; c.raw = 0; }
      else { c.freq = freq; c.duty = 0.5; c.raw = Math.round(maxDuty(c.res) / 2); }
      rt.changed(true);
      return freq;
    },
    ledcRead(target) { const c = ledcTarget(target, 'ledcRead'); return c ? c.raw : 0; },
    ledcChangeFrequency(target, freq, bits) {
      const c = ledcTarget(target, 'ledcChangeFrequency');
      if (!c) return 0;
      c.freq = Math.max(1, Number(freq) || 1);
      c.res = Math.max(1, Math.min(20, int(bits)));
      rt.changed(true);
      return c.freq;
    },
    ledcDetachPin(n) { n = int(n); const p = rt.pin(n, 'ledcDetachPin'); if (p && p.pwm) setPwm(n, null); },
    ledcDetach(n) { n = int(n); const p = rt.pin(n, 'ledcDetach'); if (p && p.pwm) setPwm(n, null); return true; },

    tone(n, freq, duration) {
      n = int(n);
      const p = rt.pin(n, 'tone');
      if (!p || !checkOutputCapable(n, 'tone()')) return;
      freq = Number(freq) || 0;
      if (p.toneStop) { rt.cancel(p.toneStop); p.toneStop = null; }
      if (freq <= 0) { F.noTone(n); return; }
      setPwm(n, { freq, res: 10, duty: 0.5, raw: 511, tone: true });
      if (duration > 0) p.toneStop = rt.schedule(rt.t + duration * 1000, () => { p.toneStop = null; F.noTone(n); });
    },
    noTone(n) {
      n = int(n);
      const p = rt.pin(n, 'noTone');
      if (!p) return;
      if (p.toneStop) { rt.cancel(p.toneStop); p.toneStop = null; }
      if (p.pwm) { p.level = 0; setPwm(n, null); }
    },

    /* ---- time ---- */
    *delay(ms) { yield* rt.sleepUntil(rt.t + Math.max(0, Number(ms) || 0) * 1000); },
    *delayMicroseconds(us) { yield* rt.sleepUntil(rt.t + Math.max(0, Number(us) || 0)); },
    millis() { return Math.floor(rt.t / 1000) >>> 0; },
    micros() { return Math.floor(rt.t) >>> 0; },
    yield() {},

    *pulseIn(n, state, timeout) {
      n = int(n);
      const p = rt.pin(n, 'pulseIn');
      if (!p) return 0;
      state = state ? 1 : 0;
      const deadline = rt.t + (timeout === undefined ? 1000000 : Math.max(0, Number(timeout)));
      const wait = function* () {
        // step to the next scheduled event, at most half a millisecond at a time
        const next = rt.events.length ? rt.events[0].t : Infinity;
        yield* rt.sleepUntil(Math.min(next, deadline, rt.t + 500));
        return rt.t < deadline;
      };
      while (rt.level(n) === state) { if (!(yield* wait())) return 0; }
      while (rt.level(n) !== state) { if (!(yield* wait())) return 0; }
      const start = rt.t;
      while (rt.level(n) === state) { if (!(yield* wait())) return 0; }
      return Math.round(rt.t - start);
    },

    /* ---- deep sleep ---- */
    esp_sleep_enable_timer_wakeup(us) {
      rt.sleepCfg.timerUs = Math.max(0, Number(us) || 0);
      return 0;
    },
    esp_sleep_enable_ext0_wakeup(n, level) {
      n = int(n);
      if (!board.wake.ext0) {
        rt.host.warn('sleep-ext0', `esp_sleep_enable_ext0_wakeup() does not exist on the ${board.chip}, so no pin will wake the board. That chip wakes by pin ${board.wake.how}, which this simulator does not have. The timer wake-up works on every board.`);
        return 258;
      }
      if (!board.wake.pins.includes(n)) {
        rt.host.warn(`sleep-pin-${n}`, `GPIO${n} cannot wake the chip from deep sleep. Only the RTC pins stay awake: ${board.wake.pins.join(', ')}.`);
        return 258;
      }
      rt.sleepCfg.ext0 = { pin: n, level: int(level) ? 1 : 0 };
      return 0;
    },
    rtc_gpio_pullup_en(n) { rt.sleepCfg.pulls[int(n)] = 'pu'; return 0; },
    rtc_gpio_pulldown_en(n) { rt.sleepCfg.pulls[int(n)] = 'pd'; return 0; },
    rtc_gpio_pullup_dis(n) { if (rt.sleepCfg.pulls[int(n)] === 'pu') delete rt.sleepCfg.pulls[int(n)]; return 0; },
    rtc_gpio_pulldown_dis(n) { if (rt.sleepCfg.pulls[int(n)] === 'pd') delete rt.sleepCfg.pulls[int(n)]; return 0; },
    esp_deep_sleep_start() {
      if (rt.inISR) return;
      rt.serial.flush();
      throw new SleepSignal();
    },
    esp_deep_sleep(us) {
      if (rt.inISR) return;
      rt.sleepCfg.timerUs = Math.max(0, Number(us) || 0);
      rt.serial.flush();
      throw new SleepSignal();
    },
    esp_sleep_get_wakeup_cause() { return rt.wakeCause; },

    /* ---- interrupts ---- */
    attachInterrupt(n, fn, mode) {
      n = int(n);
      const p = rt.pin(n, 'attachInterrupt');
      if (!p) return;
      if (typeof fn !== 'function') return;
      if (!p.isr) rt.isrCount++;
      p.isr = { fn, mode: int(mode), last: rt.level(n) };
    },
    detachInterrupt(n) {
      const p = rt.pins[int(n)];
      if (p && p.isr) { p.isr = null; rt.isrCount--; }
    },
    digitalPinToInterrupt(n) { return int(n); },
    noInterrupts() { rt.irqOff = true; },
    interrupts() { rt.irqOff = false; rt.irqCheck = rt.isrCount > 0; },

    /* ---- math ---- */
    map(x, inMin, inMax, outMin, outMax) {
      x = int(x); inMin = int(inMin); inMax = int(inMax); outMin = int(outMin); outMax = int(outMax);
      if (inMax === inMin) throw new SketchCrash('IntegerDivideByZero', 'map() was called with the same value for inMin and inMax, which divides by zero.');
      return Math.trunc(((x - inMin) * (outMax - outMin)) / (inMax - inMin)) + outMin;
    },
    constrain: (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x),
    min: (a, b) => (a < b ? a : b),
    max: (a, b) => (a > b ? a : b),
    abs: (x) => Math.abs(x),
    fabs: (x) => Math.abs(x),
    sq: (x) => x * x,
    sqrt: Math.sqrt, pow: Math.pow, sin: Math.sin, cos: Math.cos, tan: Math.tan,
    atan: Math.atan, atan2: Math.atan2, asin: Math.asin, acos: Math.acos,
    exp: Math.exp, log: Math.log, log10: Math.log10, floor: Math.floor, ceil: Math.ceil,
    round: (x) => (x < 0 ? -Math.round(-x) : Math.round(x)),
    fmod: (a, b) => a % b,
    isnan: (x) => Number.isNaN(x),
    isinf: (x) => x === Infinity || x === -Infinity,
    radians: (d) => (d * Math.PI) / 180,
    degrees: (r) => (r * 180) / Math.PI,
    random(a, b) {
      let lo = 0, hi = int(a);
      if (b !== undefined) { lo = int(a); hi = int(b); }
      if (hi <= lo) return lo;
      return lo + Math.floor(rt.rand() * (hi - lo));
    },
    randomSeed(seed) { rt.rand = mulberry32(int(seed) || 1); },
    esp_random: () => Math.floor(Math.random() * 4294967296),

    /* ---- bits ---- */
    bitRead: (v, b) => (v >> b) & 1,
    bitSet: (v, b) => v | (1 << b),
    bitClear: (v, b) => v & ~(1 << b),
    bitWrite: (v, b, x) => (x ? v | (1 << b) : v & ~(1 << b)),
    bit: (b) => 1 << b,
    lowByte: (x) => x & 255,
    highByte: (x) => (x >> 8) & 255,
    shiftOut(data, clock, order, value) {
      for (let i = 0; i < 8; i++) {
        const b = order === 0 ? (value >> i) & 1 : (value >> (7 - i)) & 1;
        F.digitalWrite(data, b);
        F.digitalWrite(clock, 1);
        F.digitalWrite(clock, 0);
      }
    },

    /* ---- text ---- */
    F: (s) => s,
    isDigit: (c) => c >= 48 && c <= 57,
    isAlpha: (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122),
    isAlphaNumeric: (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122),
    isSpace: (c) => c === 32 || (c >= 9 && c <= 13),
    isUpperCase: (c) => c >= 65 && c <= 90,
    isLowerCase: (c) => c >= 97 && c <= 122,
    toupper: (c) => (c >= 97 && c <= 122 ? c - 32 : c),
    tolower: (c) => (c >= 65 && c <= 90 ? c + 32 : c),
    strlen: (s) => cstr(s).length,
    strcmp: (a, b) => { a = cstr(a); b = cstr(b); return a < b ? -1 : a > b ? 1 : 0; },
    strcpy: (d, s) => { rt.strcpy(d, s); },
    strcat: (d, s) => { rt.strcpy(d, cstr(d) + cstr(s)); },
    sprintf: (buf, fmt, ...args) => { const s = sprintf(fmt, args); rt.strcpy(buf, s); return s.length; },
    snprintf: (buf, size, fmt, ...args) => { const s = sprintf(fmt, args); rt.strcpy(buf, s.slice(0, Math.max(0, int(size) - 1))); return s.length; },
    atoi: (s) => StringOps.toInt(cstr(s)),
    atof: (s) => StringOps.toFloat(cstr(s)),

    /* ---- chip ---- */
    temperatureRead: () => 53.33 + Math.sin(rt.t * 0.0000002) * 1.2,
    getCpuFrequencyMhz: () => board.cpu.mhz,
    setCpuFrequencyMhz: () => true,

    /* ---- the addressable LED ---- */
    rgbLedWrite(n, r, g, b) {
      n = int(n);
      if (isLedPin(n)) n = board.led.gpio;
      const p = rt.pin(n, 'rgbLedWrite');
      if (!p) return;
      if (GPIO[n].inputOnly) { host.warn(`inonly-${n}`, `GPIO${n} is input only, so rgbLedWrite() cannot send data on it.`); return; }
      p.mode = 'out'; p.level = 0; p.pwm = null; p.dac = null;
      sendPixel(n, int(r), int(g), int(b));
      rt.changed(true);
      const own = board.led.rgb && n === board.led.gpio;
      if (!own && !host.partsOn('neopixel', 'DIN', n).length) {
        host.warn(`rgb-missing-${n}`, board.led.rgb
          ? `rgbLedWrite(${n}, ...) sent a colour down GPIO${n}, but nothing listens there. The LED on the board is RGB_BUILTIN (GPIO${board.led.gpio}).`
          : `rgbLedWrite(${n}, ...) sent a colour down GPIO${n}, but no powered NeoPixel has its DIN pin there. The LED on the ${board.name} is a plain one: switch it with digitalWrite(LED_BUILTIN, HIGH).`);
      }
    },
  };
  F.neopixelWrite = F.rgbLedWrite;
  F.pulseInLong = F.pulseIn;
  Object.assign(F, PG.netlib.functions(rt));
  return F;
}

/* ------------------------------------------------------------------ */
/* Print base class                                                   */
/* ------------------------------------------------------------------ */

class Print {
  // subclasses implement writeText(string)
  print(v, fmt, isFloat) {
    if (v === undefined) return 0;
    const s = fmtValue(v, fmt, isFloat);
    this.writeText(s);
    return s.length;
  }
  println(v, fmt, isFloat) {
    const n = v === undefined ? 0 : this.print(v, fmt, isFloat);
    this.writeText('\n');
    return n + 2;
  }
  printf(format, ...args) {
    const s = sprintf(format, args);
    this.writeText(s);
    return s.length;
  }
  write(v) {
    const s = typeof v === 'number' ? String.fromCharCode(v & 255) : cstr(v);
    this.writeText(s);
    return s.length;
  }
}

/* ------------------------------------------------------------------ */
/* Serial                                                             */
/* ------------------------------------------------------------------ */

// Serial is the port behind the USB socket: what it sends shows up in the Serial tab. Serial1
// and Serial2 only exist on pins. All three talk over wires: what leaves a TX pin arrives at
// every RX pin wired to it, on the same board or on another one.
class HardwareSerial extends Print {
  constructor(rt, port) {
    super();
    this.rt = rt;
    this.port = port || 0;
    this.name = this.port ? 'Serial' + this.port : 'Serial';
    this.begun = false;
    this.baud = 115200;
    this.rx = [];
    this.timeout = 1000;
    const pins = (this.port ? rt.board.uart && rt.board.uart[this.port] : rt.board.uart0) || null;
    this.rxPin = pins ? pins.rx : -1;
    this.txPin = pins ? pins.tx : -1;
  }
  // begin(baud) or begin(baud, SERIAL_8N1, rxPin, txPin)
  begin(baud, config, rx, tx) {
    this.begun = true;
    this.baud = Number(baud) || 115200;
    this.setPins(rx, tx);
    if (this.port && this.rxPin < 0 && this.txPin < 0) {
      this.rt.host.warn(`uart-pins-${this.port}`, `${this.name}.begin() needs to know its pins on the ${this.rt.board.name}: write ${this.name}.begin(${this.baud}, SERIAL_8N1, rxPin, txPin).`);
    }
  }
  setPins(rx, tx) {
    const rt = this.rt;
    const take = (n, what) => {
      if (n === undefined || n === null || Number(n) < 0) return null;
      n = Math.trunc(Number(n));
      return rt.pin(n, `${this.name}.${what}`) ? n : null;
    };
    const r = take(rx, 'begin'), t = take(tx, 'begin');
    if (r !== null) this.rxPin = r;
    if (t !== null) {
      if (rt.board.GPIO[t].inputOnly) rt.host.warn(`inonly-${t}`, `GPIO${t} is input only, so ${this.name} cannot send on it. ${rt.board.hints.out || ''}`.trim());
      else this.txPin = t;
    }
    if (!this.begun || !this.port) return true;
    // an idle serial line rests HIGH; the receiving pin has a pull-up so it reads HIGH with nothing connected
    const txp = rt.pins[this.txPin], rxp = rt.pins[this.rxPin];
    if (txp) { rt.pin(this.txPin); txp.mode = 'out'; txp.level = 1; txp.pwm = null; txp.dac = null; }
    if (rxp && this.rxPin !== this.txPin) { rt.pin(this.rxPin); rxp.mode = 'pu'; rxp.pwm = null; rxp.dac = null; }
    rt.changed(true);
    return true;
  }
  end() { this.begun = false; }
  writeText(s) {
    if (!this.begun) {
      this.rt.host.warn(`serial-begin${this.port || ''}`, `${this.name} output is being dropped because ${this.name}.begin() was never called. Add ${this.name}.begin(${this.port ? '9600, SERIAL_8N1, rxPin, txPin' : '115200'}); to setup().`);
      return;
    }
    // ten bits per character on the wire
    this.rt.t += (s.length * 1e7) / this.baud;
    if (!this.port) this.rt.host.serialWrite(s);
    if (this.txPin >= 0) this.rt.host.uartSend(this, s);
  }
  // Characters that came in over the wire from another port.
  receive(text, baud) {
    if (!this.begun) return;
    for (let i = 0; i < text.length; i++) {
      // at the wrong speed the bits are cut up differently, and rubbish comes out
      this.rx.push(baud === this.baud ? text.charCodeAt(i) & 255 : (text.charCodeAt(i) * 73 + i * 151 + 0x80) & 255);
    }
    if (this.rx.length > 4096) this.rx.splice(0, this.rx.length - 4096);
  }
  available() { return this.rx.length; }
  read() { return this.rx.length ? this.rx.shift() : -1; }
  peek() { return this.rx.length ? this.rx[0] : -1; }
  flush() {}
  setTimeout(ms) { this.timeout = Number(ms) || 0; }

  *waitForData(deadline) {
    while (!this.rx.length && this.rt.t < deadline) yield* this.rt.sleepUntil(Math.min(deadline, this.rt.t + 1000));
    return this.rx.length > 0;
  }
  *readString() {
    let out = '';
    let deadline = this.rt.t + this.timeout * 1000;
    while (yield* this.waitForData(deadline)) {
      while (this.rx.length) out += String.fromCharCode(this.rx.shift());
      deadline = this.rt.t + this.timeout * 1000;
    }
    return out;
  }
  *readStringUntil(term) {
    const t = typeof term === 'string' ? term.charCodeAt(0) : term;
    let out = '';
    const deadline = this.rt.t + this.timeout * 1000;
    for (;;) {
      if (!(yield* this.waitForData(deadline))) return out;
      const c = this.rx.shift();
      if (c === t) return out;
      out += String.fromCharCode(c);
    }
  }
  *parseNumber(allowDot) {
    const deadline = this.rt.t + this.timeout * 1000;
    const isStart = (c) => (c >= 48 && c <= 57) || c === 45;
    // skip until a digit or minus sign
    for (;;) {
      if (!(yield* this.waitForData(deadline))) return 0;
      if (isStart(this.rx[0])) break;
      this.rx.shift();
    }
    let text = '';
    for (;;) {
      if (!this.rx.length) {
        // give the rest of the number a moment to arrive
        if (!(yield* this.waitForData(Math.min(deadline, this.rt.t + 20000)))) break;
      }
      const c = this.rx[0];
      const ok = (c >= 48 && c <= 57) || (c === 45 && text === '') || (allowDot && c === 46 && !text.includes('.'));
      if (!ok) break;
      text += String.fromCharCode(this.rx.shift());
    }
    const v = allowDot ? parseFloat(text) : parseInt(text, 10);
    return Number.isNaN(v) ? 0 : v;
  }
  *parseInt() { return yield* this.parseNumber(false); }
  *parseFloat() { return yield* this.parseNumber(true); }
}

/* ------------------------------------------------------------------ */
/* Wire, ESP                                                          */
/* ------------------------------------------------------------------ */

class TwoWire {
  constructor(rt) { this.rt = rt; this.sda = rt.board.consts.SDA; this.scl = rt.board.consts.SCL; this.begun = false; this.addr = -1; }
  begin(sda, scl) {
    if (sda !== undefined && scl !== undefined && sda >= 0 && scl >= 0) { this.sda = Math.trunc(sda); this.scl = Math.trunc(scl); }
    this.begun = true;
    return true;
  }
  setClock() {}
  beginTransmission(addr) { this.addr = Math.trunc(addr); }
  endTransmission() {
    if (!this.begun) { this.rt.host.warn('wire-begin', 'Wire.begin() has not been called, so the I2C bus is not running.'); return 4; }
    this.rt.t += 250;
    return this.rt.host.i2cAddresses(this.sda, this.scl).includes(this.addr) ? 0 : 2;
  }
  write() { return 1; }
  requestFrom() { return 0; }
  available() { return 0; }
  read() { return -1; }
  // true when a device with this address is wired to the bus and powered
  present(addr) { return this.rt.host.i2cAddresses(this.sda, this.scl).includes(addr); }
}

class EspClass {
  constructor(rt) { this.rt = rt; }
  restart() { throw new RestartSignal(); }
  getFreeHeap() { return this.rt.board.cpu.heap - 98056 - (Math.floor(this.rt.t / 1e6) % 7) * 16; }
  getHeapSize() { return this.rt.board.cpu.heap; }
  getChipModel() { return this.rt.board.cpu.model; }
  getChipRevision() { return this.rt.board.cpu.revision; }
  getChipCores() { return this.rt.board.cpu.cores; }
  getCpuFreqMHz() { return this.rt.board.cpu.mhz; }
  getFlashChipSize() { return this.rt.board.cpu.flashMB * 1048576; }
  getSdkVersion() { return 'v5.1.4'; }
  getEfuseMac() { return parseInt(this.rt.host.mac.replace(/:/g, '').slice(6), 16); }
}

/* ------------------------------------------------------------------ */
/* Preferences: named values in the flash memory                      */
/* ------------------------------------------------------------------ */

// How each kind is stored. The real library keeps the type with the value and refuses
// to read an int back as a float, so this does too.
const PREF_KINDS = {
  Int: (v) => v | 0, UInt: (v) => v >>> 0, Long: (v) => v | 0, ULong: (v) => v >>> 0,
  Short: (v) => (v << 16) >> 16, UShort: (v) => v & 0xFFFF, Char: (v) => (v << 24) >> 24, UChar: (v) => v & 0xFF,
  Float: (v) => Math.fround(Number(v) || 0), Double: (v) => Number(v) || 0, Bool: (v) => !!v,
};
const PREF_SIZE = { Int: 4, UInt: 4, Long: 4, ULong: 4, Short: 2, UShort: 2, Char: 1, UChar: 1, Float: 4, Double: 8, Bool: 1 };

class Preferences {
  constructor(rt) { this.rt = rt; this.store = null; this.ns = ''; this.readOnly = false; }
  begin(name, readOnly) {
    name = cstr(name);
    if (!name || name.length > 15) {
      this.rt.host.warn('prefs-name', `Preferences.begin("${name}") failed: the name needs 1 to 15 characters.`);
      return false;
    }
    this.ns = name;
    this.readOnly = !!readOnly;
    this.store = this.rt.host.flash(name);
    return true;
  }
  end() { this.store = null; }
  ok(key, writing) {
    if (!this.store) {
      this.rt.host.warn('prefs-closed', 'A Preferences value was used before begin(). Call prefs.begin("name") first, usually in setup().');
      return false;
    }
    if (writing && this.readOnly) {
      this.rt.host.warn('prefs-ro', `The Preferences group "${this.ns}" was opened read-only, so nothing can be stored. Use begin("${this.ns}", false).`);
      return false;
    }
    if (key !== undefined && (!key || key.length > 15)) {
      this.rt.host.warn('prefs-key', `The Preferences key "${key}" is not allowed: a key needs 1 to 15 characters.`);
      return false;
    }
    return true;
  }
  put(kind, key, value) {
    key = cstr(key);
    if (!this.ok(key, true)) return 0;
    this.store.set(key, { kind, v: kind === 'String' ? cstr(value) : PREF_KINDS[kind](value) });
    this.rt.host.flashChanged();
    return kind === 'String' ? cstr(value).length : PREF_SIZE[kind];
  }
  get(kind, key, fallback, empty) {
    key = cstr(key);
    if (!this.ok(key, false)) return fallback === undefined ? empty : fallback;
    const e = this.store.get(key);
    if (e && e.kind !== kind && !(PREF_SIZE[e.kind] && PREF_SIZE[e.kind] === PREF_SIZE[kind] && kind !== 'Float' && e.kind !== 'Float')) {
      this.rt.host.warn(`prefs-type-${key}`, `"${key}" was stored with put${e.kind}() but is read with get${kind}(). The types must match, otherwise the default comes back.`);
      return fallback === undefined ? empty : fallback;
    }
    if (!e) return fallback === undefined ? empty : (kind === 'String' ? cstr(fallback) : PREF_KINDS[kind](fallback));
    return kind === 'String' ? e.v : PREF_KINDS[kind](e.v);
  }
  isKey(key) { key = cstr(key); return this.ok(key, false) && this.store.has(key); }
  remove(key) {
    key = cstr(key);
    if (!this.ok(key, true)) return false;
    const had = this.store.delete(key);
    this.rt.host.flashChanged();
    return had;
  }
  clear() {
    if (!this.ok(undefined, true)) return false;
    this.store.clear();
    this.rt.host.flashChanged();
    return true;
  }
  putString(key, value) { return this.put('String', key, value); }
  getString(key, fallback) { return this.get('String', key, fallback, ''); }
}
for (const kind of Object.keys(PREF_KINDS)) {
  Preferences.prototype['put' + kind] = function (key, value) { return this.put(kind, key, value); };
  Preferences.prototype['get' + kind] = function (key, fallback) { return this.get(kind, key, fallback, kind === 'Bool' ? false : 0); };
}

/* ------------------------------------------------------------------ */
/* Ticker: call a function at a fixed interval                        */
/* ------------------------------------------------------------------ */

class Ticker {
  constructor(rt) { this.rt = rt; this.ev = null; }
  start(us, fn, repeat, arg) {
    const rt = this.rt;
    this.detach();
    if (typeof fn !== 'function') return;
    us = Math.max(1000, Math.round(us) || 0);
    let due = rt.t + us;
    const fire = () => {
      due += us;
      this.ev = repeat ? rt.schedule(due, fire) : null;
      rt.runISR(fn, 'a Ticker function', arg);
    };
    this.ev = rt.schedule(due, fire);
  }
  attach(seconds, fn, arg) { this.start(Number(seconds) * 1e6, fn, true, arg); }
  attach_ms(ms, fn, arg) { this.start(Number(ms) * 1000, fn, true, arg); }
  once(seconds, fn, arg) { this.start(Number(seconds) * 1e6, fn, false, arg); }
  once_ms(ms, fn, arg) { this.start(Number(ms) * 1000, fn, false, arg); }
  detach() { if (this.ev) { this.rt.cancel(this.ev); this.ev = null; } }
  active() { return !!this.ev; }
}

/* ------------------------------------------------------------------ */
/* Servo                                                              */
/* ------------------------------------------------------------------ */

class Servo {
  constructor(rt) { this.rt = rt; this.pinNo = -1; this.min = 544; this.max = 2400; this.us = 1472; }
  attach(pin, min, max) {
    pin = Math.trunc(pin);
    const p = this.rt.pin(pin, 'Servo.attach');
    if (!p) return 0;
    if (this.rt.board.GPIO[pin].inputOnly) { this.rt.host.warn(`inonly-${pin}`, `GPIO${pin} is input only and cannot send servo pulses.`); return 0; }
    if (min !== undefined) this.min = min;
    if (max !== undefined) this.max = max;
    this.detach();
    this.pinNo = pin;
    p.servo = this;
    p.pwm = null;
    p.mode = 'out';
    this.rt.changed(true);
    return 1;
  }
  detach() {
    if (this.pinNo < 0) return;
    const p = this.rt.pins[this.pinNo];
    if (p && p.servo === this) { p.servo = null; this.rt.changed(true); }
    this.pinNo = -1;
  }
  attached() { return this.pinNo >= 0; }
  write(value) {
    value = Number(value) || 0;
    if (value >= 500) return this.writeMicroseconds(value);
    const a = Math.max(0, Math.min(180, value));
    return this.writeMicroseconds(this.min + ((this.max - this.min) * a) / 180);
  }
  writeMicroseconds(us) {
    if (this.pinNo < 0) {
      this.rt.host.warn('servo-attach', 'A servo was told to move before attach() was called, so no pulses are sent.');
    }
    this.us = Math.max(this.min, Math.min(this.max, Number(us) || 0));
    this.rt.changed(false);
  }
  read() { return Math.round(((this.us - this.min) * 180) / (this.max - this.min)); }
  readMicroseconds() { return Math.round(this.us); }
  setPeriodHertz() {}
}

/* ------------------------------------------------------------------ */
/* DHT                                                                */
/* ------------------------------------------------------------------ */

class DHT {
  constructor(rt, pin, type) {
    this.rt = rt; this.pinNo = Math.trunc(pin); this.type = type === undefined ? 22 : type;
    this.begun = false; this.lastRead = -Infinity; this.t = NaN; this.h = NaN;
  }
  begin() {
    this.begun = true;
    const p = this.rt.pin(this.pinNo, 'DHT');
    if (p) { p.mode = 'pu'; this.rt.changed(true); }
  }
  sample() {
    const rt = this.rt;
    if (!this.begun) { rt.host.warn('dht-begin', 'dht.begin() has not been called, so reads return NaN.'); return false; }
    // the real sensor needs two seconds between measurements; the library caches
    if (rt.t - this.lastRead < 2000000 && !Number.isNaN(this.t)) return true;
    this.lastRead = rt.t;
    rt.t += 5000;
    const part = rt.host.partsOn('dht22', 'DATA', this.pinNo)[0];
    if (!part) {
      this.t = NaN; this.h = NaN;
      rt.host.warn(`dht-missing-${this.pinNo}`, `No DHT sensor answered on GPIO${this.pinNo}, so the reading is NaN. Check that DATA goes to GPIO${this.pinNo}, VCC to 3V3 and GND to GND.`);
      return false;
    }
    let t = Number(part.props.temperature), h = Number(part.props.humidity);
    if (this.type === 11) { t = Math.round(t); h = Math.round(h); }
    this.t = t; this.h = h;
    return true;
  }
  readTemperature(fahrenheit) {
    if (!this.sample()) return NaN;
    return fahrenheit ? this.convertCtoF(this.t) : this.t;
  }
  readHumidity() { return this.sample() ? this.h : NaN; }
  convertCtoF(c) { return (c * 9) / 5 + 32; }
  convertFtoC(f) { return ((f - 32) * 5) / 9; }
  computeHeatIndex(t, h, isF) {
    if (isF === undefined) isF = true;
    if (!isF) t = this.convertCtoF(t);
    let hi = 0.5 * (t + 61.0 + (t - 68.0) * 1.2 + h * 0.094);
    if (hi > 79) {
      hi = -42.379 + 2.04901523 * t + 10.14333127 * h - 0.22475541 * t * h - 0.00683783 * t * t
        - 0.05481717 * h * h + 0.00122874 * t * t * h + 0.00085282 * t * h * h - 0.00000199 * t * t * h * h;
    }
    return isF ? hi : this.convertFtoC(hi);
  }
}

/* ------------------------------------------------------------------ */
/* NeoPixel                                                           */
/* ------------------------------------------------------------------ */

class Adafruit_NeoPixel {
  constructor(rt, n, pin) {
    this.rt = rt;
    this.n = Math.max(0, Math.trunc(n) || 0);
    this.pinNo = pin === undefined ? -1 : Math.trunc(pin);
    this.px = new Uint32Array(this.n);
    this.bright = 255;
    this.begun = false;
  }
  begin() {
    this.begun = true;
    const p = this.rt.pin(this.pinNo, 'Adafruit_NeoPixel');
    if (p && !this.rt.board.GPIO[this.pinNo].inputOnly) { p.mode = 'out'; p.level = 0; p.pwm = null; this.rt.changed(true); }
  }
  setPin(pin) { this.pinNo = Math.trunc(pin); }
  updateLength(n) { this.n = Math.max(0, Math.trunc(n)); this.px = new Uint32Array(this.n); }
  numPixels() { return this.n; }
  setBrightness(b) { this.bright = Math.max(0, Math.min(255, Math.trunc(b))); }
  getBrightness() { return this.bright; }
  Color(r, g, b) { return (((r & 255) << 16) | ((g & 255) << 8) | (b & 255)) >>> 0; }
  ColorHSV(hue, sat, val) {
    if (sat === undefined) sat = 255;
    if (val === undefined) val = 255;
    let r, g, b;
    hue = Math.trunc(hue) & 65535;
    hue = Math.trunc((hue * 1530 + 32768) / 65536);
    if (hue < 510) { b = 0; if (hue < 255) { r = 255; g = hue; } else { r = 510 - hue; g = 255; } }
    else if (hue < 1020) { r = 0; if (hue < 765) { g = 255; b = hue - 510; } else { g = 1020 - hue; b = 255; } }
    else if (hue < 1530) { g = 0; if (hue < 1275) { r = hue - 1020; b = 255; } else { r = 255; b = 1530 - hue; } }
    else { r = 255; g = 0; b = 0; }
    const v1 = 1 + (val & 255), s1 = 1 + (sat & 255), s2 = 255 - (sat & 255);
    const ch = (c) => ((((c * s1) >> 8) + s2) * v1) >> 8;
    return ((ch(r) << 16) | (ch(g) << 8) | ch(b)) >>> 0;
  }
  gamma32(c) {
    const g = (x) => Math.round(Math.pow(x / 255, 2.6) * 255);
    return ((g((c >> 16) & 255) << 16) | (g((c >> 8) & 255) << 8) | g(c & 255)) >>> 0;
  }
  setPixelColor(i, r, g, b) {
    i = Math.trunc(i);
    if (i < 0 || i >= this.n) return;
    this.px[i] = g === undefined ? r >>> 0 : this.Color(r, g, b);
  }
  getPixelColor(i) { return i >= 0 && i < this.n ? this.px[i] : 0; }
  fill(c, first, count) {
    c = c === undefined ? 0 : c >>> 0;
    first = first === undefined ? 0 : Math.trunc(first);
    const end = count === undefined || count === 0 ? this.n : Math.min(this.n, first + Math.trunc(count));
    for (let i = Math.max(0, first); i < end; i++) this.px[i] = c;
  }
  clear() { this.px.fill(0); }
  show() {
    const rt = this.rt;
    if (!this.begun) { rt.host.warn('neo-begin', 'show() was called before begin(), so the data pin is not set up and the LEDs stay dark.'); return; }
    if (!rt.pins[this.pinNo]) return;
    const out = new Uint32Array(this.n);
    const k = this.bright / 255;
    for (let i = 0; i < this.n; i++) {
      const c = this.px[i];
      out[i] = ((Math.round(((c >> 16) & 255) * k) << 16) | (Math.round(((c >> 8) & 255) * k) << 8) | Math.round((c & 255) * k)) >>> 0;
    }
    const prev = rt.neo.get(this.pinNo);
    rt.neo.set(this.pinNo, { colors: out, seq: prev ? prev.seq + 1 : 1 });
    rt.t += this.n * 30 + 300;      // 30 µs per pixel on the wire, plus the latch gap
    const own = rt.board.led.rgb && this.pinNo === rt.board.led.gpio;      // the pixel on the board itself
    if (!own && !rt.host.partsOn('neopixel', 'DIN', this.pinNo).length) {
      rt.host.warn(`neo-missing-${this.pinNo}`, `show() sent data on GPIO${this.pinNo}, but no powered NeoPixel has its DIN pin there. Check DIN, 5V and GND.`);
    }
  }
}

/* ------------------------------------------------------------------ */
/* SPI and the nRF24L01 radio                                         */
/* ------------------------------------------------------------------ */

// The SPI bus exists as the pins it uses. The one device behind it is the nRF24L01, and
// that is simulated as whole packets on the air (nrf24.js), not as bytes on the bus.
class SPIClass {
  constructor(rt) {
    const c = rt.board.consts;
    this.rt = rt; this.sck = c.SCK; this.miso = c.MISO; this.mosi = c.MOSI; this.ss = c.SS; this.begun = false;
  }
  begin(sck, miso, mosi, ss) {
    if (sck !== undefined && sck >= 0) this.sck = Math.trunc(sck);
    if (miso !== undefined && miso >= 0) this.miso = Math.trunc(miso);
    if (mosi !== undefined && mosi >= 0) this.mosi = Math.trunc(mosi);
    if (ss !== undefined && ss >= 0) this.ss = Math.trunc(ss);
    this.begun = true;
    return true;
  }
  end() { this.begun = false; }
  setFrequency() {}
  setDataMode() {}
  setBitOrder() {}
  setClockDivider() {}
  transfer() {
    this.rt.host.warn('spi-raw', 'SPI.transfer() sends a byte, but no part on this bench answers to raw SPI bytes, so it returns 0. The nRF24L01 is driven through the RF24 library.');
    return 0;
  }
}

// What an argument passed by address holds: read(&value, sizeof(value)). The compiler hands
// over the array itself, or for a single variable a box { v, k } that reads and writes it.
const isBox = (x) => x !== null && typeof x === 'object' && !('length' in x) && 'k' in x;

function refValues(ref) {
  if (isBox(ref)) return typeof ref.v === 'string' ? { text: ref.v } : { vals: [Number(ref.v) || 0], one: true };
  if (typeof ref === 'string') return { text: ref };
  if (ref !== null && typeof ref === 'object' && 'length' in ref) return { vals: Array.from(ref, (x) => Number(x) || 0) };
  return { vals: [Number(ref) || 0], one: true };
}

// Five address bytes from "00001", from a byte array, or from a number such as 0xF0F0F0F0E1.
function radioAddress(a) {
  const bytes = [];
  if (typeof a === 'number') for (let i = 0, x = Math.abs(Math.trunc(a)); i < 5; i++) { bytes.push(x % 256); x = Math.floor(x / 256); }
  else if (typeof a === 'string') for (let i = 0; i < 5; i++) bytes.push(i < a.length ? a.charCodeAt(i) & 255 : 0);
  else if (a && typeof a === 'object' && 'length' in a) for (let i = 0; i < 5; i++) bytes.push(i < a.length ? Number(a[i]) & 255 : 0);
  else return null;
  return bytes.join('.');
}

const showAddress = addressText;

// The RF24 library. The radio itself, with its registers and what it does on the air, is
// the transceiver of nrf24.js; this class finds the module on the SPI pins, checks what
// the sketch asks for, and carries values in and out of packets.
class RF24 {
  constructor(rt, ce, csn) {
    this.rt = rt;
    this.ce = ce === undefined ? -1 : Math.trunc(ce);
    this.csn = csn === undefined ? -1 : Math.trunc(csn);
    this.begun = false;
    this.dev = new Nrf24();
    this.dev.live = () => { const l = this.link(); return !!(l.part && l.ce); };
    this.dev.onPacket = () => { this.got++; this.last = 'received'; rt.changed(true); };   // IRQ goes LOW
    this.part = null;           // the module the SPI wiring reaches
    this.maskRx = false;
    this.sent = 0; this.lost = 0; this.got = 0;
    this.last = null;           // 'sent' | 'lost' | 'received'
    this.misses = 0;
    this.seen = null; this.seenAt = -1;
    rt.radios.push(this);
  }

  // counts everything that went over the air, for the drawing
  get stamp() { return this.dev.stamp; }

  // The module this object talks to: { part, ce, why }. part is null when the SPI wiring
  // does not reach a powered module; ce says whether its CE pin is on the right GPIO too.
  link() {
    const rt = this.rt;
    if (this.seen && rt.t - this.seenAt < 2000 && this.seenAt <= rt.t) return this.seen;
    const h = rt.host, spi = rt.spi;
    const on = (pin, gpio) => (gpio >= 0 ? h.partsOn('nrf24', pin, gpio) : []);
    let out = { part: null, ce: false, why: `no powered nRF24L01 has its CSN pin on GPIO${this.csn}` };
    for (const part of on('CSN', this.csn)) {
      const miss = [['SCK', spi.sck], ['MOSI', spi.mosi], ['MISO', spi.miso]].find(([pin, gpio]) => !on(pin, gpio).includes(part));
      if (miss) { out = { part: null, ce: false, why: `the ${miss[0]} pin of the module is not on GPIO${miss[1]}` }; continue; }
      out = { part, ce: on('CE', this.ce).includes(part), why: '' };
      break;
    }
    this.seen = out; this.seenAt = rt.t;
    // the antenna is where the module lies
    const part = this.begun ? out.part : null;
    if (part !== this.part) { this.part = part; h.radioPlace(this.dev, part); }
    return out;
  }

  // Does something with the transceiver at the time of the sketch.
  air(fn) { return this.rt.host.netCall(fn); }

  begin() {
    const rt = this.rt;
    for (const [n, level] of [[this.ce, 0], [this.csn, 1]]) {
      const p = rt.pin(n, 'RF24');
      if (p && !rt.board.GPIO[n].inputOnly) { p.mode = 'out'; p.level = level; p.pwm = null; }
      else if (p) rt.host.warn(`inonly-${n}`, `GPIO${n} is input only, so it cannot be the ${level ? 'CSN' : 'CE'} pin of the radio.`);
    }
    rt.spi.begin();
    this.begun = true;
    this.air(() => this.dev.listen(false));
    this.dev.rx = []; this.seen = null;
    rt.changed(true);
    rt.t += 5000;               // the chip needs 5 ms after power-up
    const l = this.link();
    if (!l.part) {
      rt.host.warn(`rf24-missing-${this.csn}`, `radio.begin() found no nRF24L01: ${l.why}. Check VCC to 3V3, GND to GND, CSN to GPIO${this.csn}, SCK to GPIO${rt.spi.sck}, MOSI to GPIO${rt.spi.mosi} and MISO to GPIO${rt.spi.miso}.`);
      return false;
    }
    if (!l.ce) rt.host.warn(`rf24-ce-${this.ce}`, `The radio answers on SPI, but its CE pin is not on GPIO${this.ce}. Without CE it neither sends nor listens.`);
    return true;
  }
  isChipConnected() { this.seen = null; return !!this.link().part; }
  isPVariant() { return true; }

  ready(fn) {
    if (!this.begun) { this.rt.host.warn('rf24-begin', `radio.${fn}() was called before radio.begin(), so the radio is not set up.`); return null; }
    const l = this.link();
    return l.part && l.ce && this.dev.up ? l : null;
  }

  setPALevel(level) { this.dev.pa = Math.max(0, Math.min(3, Math.trunc(level))); }
  getPALevel() { return this.dev.pa; }
  setChannel(ch) { this.dev.channel = Math.max(0, Math.min(125, Math.trunc(ch))); }
  getChannel() { return this.dev.channel; }
  setDataRate(rate) { this.dev.rate = Math.max(0, Math.min(2, Math.trunc(rate))); return true; }
  getDataRate() { return this.dev.rate; }
  setPayloadSize(n) { this.dev.size = Math.max(1, Math.min(32, Math.trunc(n))); }
  getPayloadSize() { return this.dev.size; }
  enableDynamicPayloads() { this.dev.dynamic = true; }
  disableDynamicPayloads() { this.dev.dynamic = false; }
  getDynamicPayloadSize() { return this.dev.rx.length ? this.dev.rx[0].bytes : 0; }
  setAutoAck(a, b) { this.dev.autoAck = !!(b === undefined ? a : b); }
  setRetries(wait, count) { this.dev.retries = [Math.max(0, Math.min(15, Math.trunc(wait))), Math.max(0, Math.min(15, Math.trunc(count)))]; }
  setAddressWidth() {}
  setCRCLength() {}
  disableCRC() {}
  maskIRQ(txOk, txFail, rxReady) { this.maskRx = !!rxReady; this.rt.changed(true); }
  powerDown() { this.dev.up = false; this.rt.changed(true); }
  powerUp() { this.dev.up = true; this.rt.t += 5000; this.rt.changed(true); }
  // true when something stronger than -64 dBm was on the channel while the radio listened
  testRPD() { return this.begun && this.air(() => this.dev.carrier()); }
  testCarrier() { return this.testRPD(); }
  failureDetected() { return false; }

  openWritingPipe(address) {
    const a = radioAddress(address);
    if (a === null) { this.rt.host.warn('rf24-addr', 'openWritingPipe() needs an address: five bytes such as "00001", the same on both boards.'); return; }
    this.dev.txAddr = a;
  }
  openReadingPipe(pipe, address) {
    pipe = Math.trunc(pipe);
    const a = radioAddress(address);
    if (pipe < 0 || pipe > 5 || a === null) { this.rt.host.warn('rf24-pipe', 'openReadingPipe(pipe, address) takes a pipe number from 0 to 5 and an address of five bytes such as "00001".'); return; }
    this.dev.pipes[pipe] = a;
  }
  closeReadingPipe(pipe) { pipe = Math.trunc(pipe); if (pipe >= 0 && pipe <= 5) this.dev.pipes[pipe] = null; }
  startListening() {
    if (!this.ready('startListening')) return;
    if (!this.dev.pipes.some((p) => p)) this.rt.host.warn('rf24-nopipe', 'radio.startListening() was called, but no reading pipe is open, so nothing can arrive. Call radio.openReadingPipe(0, address) first.');
    this.rt.t += 130;
    this.air(() => this.dev.listen(true));
    this.rt.changed(true);
  }
  stopListening() {
    if (!this.begun) return;
    this.air(() => this.dev.listen(false));
    this.rt.t += 130;
    this.rt.changed(true);
  }
  irqLow() { return this.dev.rx.length > 0 && !this.maskRx; }

  // pipe: optional, a variable that gets the number of the pipe the packet came in on
  available(pipe) {
    const rx = this.dev.rx;
    if (!this.begun || !rx.length) return false;
    if (isBox(pipe)) pipe.v = rx[0].pipe;
    return true;
  }
  rxFifoFull() { return this.dev.rx.length >= 3; }
  flush_rx() { if (this.dev.rx.length) { this.dev.rx = []; this.rt.changed(true); } }
  flush_tx() {}

  read(dest, len) {
    const rt = this.rt;
    const pkt = this.dev.rx.shift();
    rt.t += 60;
    if (!pkt) return;
    if (!this.dev.rx.length) rt.changed(true);   // IRQ goes back up
    if (isBox(dest)) {
      if (dest.k === 'String') dest.v = pkt.text !== undefined ? pkt.text : String(pkt.vals[0]);
      else dest.v = pkt.vals ? pkt.vals[0] : pkt.text.charCodeAt(0) || 0;
      return;
    }
    if (dest === null || typeof dest !== 'object' || !('length' in dest)) {
      rt.host.warn('rf24-read', 'radio.read() needs somewhere to put the packet: radio.read(&value, sizeof(value)) for a variable, or radio.read(text, sizeof(text)) for an array.');
      return;
    }
    const vals = pkt.vals || Array.from(pkt.text, (ch) => ch.charCodeAt(0) & 255).concat(0);
    for (let i = 0; i < dest.length; i++) dest[i] = i < vals.length ? vals[i] : 0;
  }

  // Sends one packet and waits until the radio is done with it: acknowledged, or given up
  // after the last repeat.
  *write(src, len) {
    const rt = this.rt, dev = this.dev;
    const l = this.ready('write');
    if (!l) {
      if (this.begun) rt.t += 1000;
      return false;
    }
    if (dev.listening) {
      rt.host.warn('rf24-listening', 'radio.write() was called while the radio is listening. One radio cannot do both at once: call radio.stopListening() before you send.');
      return false;
    }
    if (!dev.txAddr) {
      rt.host.warn('rf24-noaddr', 'radio.write() has nowhere to send to: call radio.openWritingPipe(address) first, with the address the other radio reads on.');
      return false;
    }
    const data = refValues(src);
    len = len === undefined ? 32 : Math.max(0, Math.trunc(len));
    if (len > 32) {
      rt.host.warn('rf24-size', `radio.write() was asked to send ${len} bytes. One packet carries 32 at most, so the rest is cut off. Send less, or split it up.`);
      if (data.text !== undefined) data.text = data.text.slice(0, 31);
      else { const per = Math.max(1, Math.round(len / data.vals.length)); data.vals.length = Math.max(1, Math.min(data.vals.length, Math.floor(32 / per))); }
      len = 32;
    }
    const pkt = { addr: dev.txAddr, bytes: dev.dynamic ? len : dev.size, dynamic: dev.dynamic, ...data };
    let res;
    this.air(() => dev.send(pkt, (r) => { res = r; }));
    // the longest a packet can take: sixteen transmissions at the slowest rate and the longest wait
    yield* rt.waitNet(() => res !== undefined, 100000);
    if (res === undefined) {
      // inside an interrupt handler or a callback nothing can be waited for
      rt.host.warn('rf24-isr', `radio.write() was called inside ${rt.isrWhat || 'a callback'}. The packet goes out, but the call cannot wait there for the acknowledgement and does not know whether it came. Set a flag and send from loop().`);
      return !dev.autoAck;
    }
    if (res.ok) {
      this.sent++; this.misses = 0; this.last = 'sent';
      return true;
    }
    this.lost++; this.last = 'lost';
    if (++this.misses === 3) rt.host.warn(`rf24-lost-${res.why}`, 'radio.write() got no answer three times in a row: ' + (RF24.WHY[res.why] || RF24.WHY.deaf)(dev, res.at || {}), 'info');
    return false;
  }
  *writeFast(src, len) { return yield* this.write(src, len); }
  txStandBy() { return true; }

  printDetails() {
    const out = this.rt.serial, dev = this.dev, l = this.begun ? this.link() : { part: null };
    const line = (k, v) => out.writeText((k + ' ').padEnd(18, ' ') + '= ' + v + '\n');
    line('Chip', l.part ? 'nRF24L01+, connected' : 'not found');
    line('Channel', `${dev.channel} (${dev.mhz} MHz)`);
    line('Data rate', dev.spec.name);
    line('PA level', `${PA_NAME[dev.pa]} (${dev.dbm} dBm)`);
    line('Payload', dev.dynamic ? 'dynamic' : dev.size + ' bytes');
    line('Auto ack', dev.autoAck ? 'on' : 'off');
    line('Retries', `${dev.retries[1]}, ${(dev.retries[0] + 1) * 250} us apart`);
    line('Mode', !dev.up ? 'powered down' : dev.listening ? 'listening' : 'standby');
    line('Writing pipe', showAddress(dev.txAddr));
    dev.pipes.forEach((p, i) => { if (p) line('Reading pipe ' + i, showAddress(p)); });
  }
  printPrettyDetails() { this.printDetails(); }
}

// Why write() got no answer. r is the transceiver that sent; at says how the radio that
// came nearest heard it: { rx, rssi, need, rise, by, metres }.
const radioMetres = PG.radio.metresText;
const radioWho = (at) => (at.rx ? `the other radio (${at.rx.label})` : 'the other radio');
// the sender that was in the way, and where to go
const radioNoise = (at) => {
  const by = at.by && at.by.node ? ` The strongest of them there is ${at.by.node.label}, sending ${at.by.sys === 'wifi' ? `WiFi on channel ${at.by.ch}, which covers about ${at.by.mhz - 11} to ${at.by.mhz + 11} MHz` : `on ${at.by.mhz} MHz`}.` : '';
  return `${by} Move both radios to a free frequency with radio.setChannel(): channel n is 2400 + n MHz.`;
};
RF24.WHY = {
  none: () => 'there is no other radio on the bench that has been started with radio.begin().',
  deaf: () => 'no other radio is listening. The receiver has to call radio.startListening(), and its module needs power, SPI and CE.',
  channel: (r) => `the other radio listens on another channel. This one sends on channel ${r.channel}; give both the same radio.setChannel().`,
  rate: (r) => `the other radio uses another data rate. This one sends at ${r.spec.name}; give both the same radio.setDataRate().`,
  range: (r, at) => `${radioWho(at)} is ${radioMetres(at.metres)} away, and the packets arrive there at ${Math.round(at.rssi)} dBm. At ${r.spec.name} it needs ${at.need} dBm or more. `
    + `Move the modules closer together on the bench${r.pa < 3 ? `, raise the power with radio.setPALevel() (it is at ${PA_NAME[r.pa]}, ${r.dbm} dBm)` : ''}${r.rate !== 2 ? ', or set both to RF24_250KBPS, which gets by with less signal' : ''}.`,
  noise: (r, at) => `other senders on the same frequency drown the packets: at ${radioWho(at)}, ${radioMetres(at.metres)} away, they arrive at ${Math.round(at.rssi)} dBm, and what else is in the air there lifts the noise by ${Math.round(at.rise)} dB.${radioNoise(at)}`,
  address: (r) => `the other radio listens on another address. This one sends to "${showAddress(r.txAddr)}"; the receiver needs radio.openReadingPipe(0, address) with the same five bytes.`,
  size: () => 'the two radios disagree about the packet length. Give both the same radio.setPayloadSize(), or radio.enableDynamicPayloads() on both.',
  full: () => 'the other radio has three unread packets waiting and takes no more. Its sketch has to call radio.read() more often.',
  noack: () => 'the other radio takes the packets but is set not to acknowledge them. Give both the same radio.setAutoAck().',
  ackweak: (r, at) => `the packets arrive, but the acknowledgement of ${radioWho(at)}, ${radioMetres(at.metres)} away, gets here at ${Math.round(at.rssi)} dBm, and ${r.spec.name} needs ${at.need} dBm or more. Raise radio.setPALevel() on the board that receives, or move the modules closer together.`,
  acknoise: (r, at) => `the packets arrive, but other senders on the same frequency drown the acknowledgements on their way back.${radioNoise(at)}`,
  ackwait: (r) => `the acknowledgement is still in the air when this radio stops waiting for it. At ${r.spec.name} it takes ${130 + airtime(r.spec, 0)} µs, and radio.setRetries(${r.retries[0]}, ${r.retries[1]}) waits ${(r.retries[0] + 1) * 250} µs. Give setRetries() a first number of ${Math.ceil((130 + airtime(r.spec, 0)) / 250) - 1} or more.`,
};

/* ------------------------------------------------------------------ */
/* LCD 16x2 over I2C                                                  */
/* ------------------------------------------------------------------ */

class LiquidCrystal_I2C extends Print {
  constructor(rt, addr, cols, rows) {
    super();
    this.rt = rt;
    this.addr = addr === undefined ? 0x27 : Math.trunc(addr);
    this.m = {
      kind: 'lcd', cols: Math.trunc(cols) || 16, rows: Math.trunc(rows) || 2,
      mem: new Uint8Array(4 * 40).fill(32), col: 0, row: 0, shift: 0,
      backlight: false, on: true, cursor: false, blink: false,
      custom: new Array(8).fill(null), inited: false, seq: 0,
    };
  }
  touch() { this.m.seq++; }
  init() {
    const rt = this.rt;
    rt.wire.begin();
    rt.i2c.set(this.addr, this.m);
    this.m.inited = true;
    this.m.mem.fill(32);
    this.m.col = 0; this.m.row = 0; this.m.shift = 0;
    rt.t += 50000;
    if (!rt.wire.present(this.addr)) {
      rt.host.warn(`i2c-missing-${this.addr}`, `No I2C device answered at address 0x${this.addr.toString(16).toUpperCase()}. For the LCD check SDA to GPIO${rt.wire.sda}, SCL to GPIO${rt.wire.scl}, VCC to VIN (5 V) and GND to GND. The address must match the part (0x27 by default).`);
    }
    this.touch();
  }
  begin() { this.init(); }
  backlight() { this.m.backlight = true; this.touch(); }
  noBacklight() { this.m.backlight = false; this.touch(); }
  clear() { this.m.mem.fill(32); this.m.col = 0; this.m.row = 0; this.m.shift = 0; this.rt.t += 2000; this.touch(); }
  home() { this.m.col = 0; this.m.row = 0; this.m.shift = 0; this.rt.t += 2000; this.touch(); }
  setCursor(col, row) {
    this.m.col = Math.max(0, Math.min(39, Math.trunc(col)));
    this.m.row = Math.max(0, Math.min(this.m.rows - 1, Math.trunc(row)));
    this.touch();
  }
  display() { this.m.on = true; this.touch(); }
  noDisplay() { this.m.on = false; this.touch(); }
  cursor() { this.m.cursor = true; this.touch(); }
  noCursor() { this.m.cursor = false; this.touch(); }
  blink() { this.m.blink = true; this.touch(); }
  noBlink() { this.m.blink = false; this.touch(); }
  scrollDisplayLeft() { this.m.shift = (this.m.shift + 1) % 40; this.touch(); }
  scrollDisplayRight() { this.m.shift = (this.m.shift + 39) % 40; this.touch(); }
  createChar(slot, rows) {
    slot = Math.trunc(slot) & 7;
    const g = new Uint8Array(8);
    for (let i = 0; i < 8; i++) g[i] = (rows && rows[i]) & 31;
    this.m.custom[slot] = g;
    this.touch();
  }
  putc(code) {
    const m = this.m;
    if (!m.inited) {
      this.rt.host.warn('lcd-init', 'The LCD was written to before lcd.init() was called, so nothing appears.');
      return;
    }
    if (m.col < 40) m.mem[m.row * 40 + m.col] = code & 255;
    m.col++;
    this.rt.t += 40;
  }
  writeText(s) {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c === 10 || c === 13) continue;      // a character LCD has no line feed
      this.putc(c);
    }
    this.touch();
  }
  write(v) {
    if (typeof v === 'number') { this.putc(v); this.touch(); return 1; }
    return super.write(v);
  }
}

/* ------------------------------------------------------------------ */
/* SSD1306 OLED with a small Adafruit GFX                             */
/* ------------------------------------------------------------------ */

class Adafruit_SSD1306 extends Print {
  constructor(rt, w, h) {
    super();
    this.rt = rt;
    this.w = Math.trunc(w) || 128;
    this.h = Math.trunc(h) || 64;
    this.fb = new Uint8Array(this.w * this.h);
    this.cx = 0; this.cy = 0; this.size = 1; this.color = 1; this.bg = 1; this.wrap = true;
    this.m = { kind: 'oled', w: this.w, h: this.h, shown: new Uint8Array(this.w * this.h), inverted: false, dim: false, inited: false, seq: 0 };
    this.addr = 0x3C;
  }
  begin(vcc, addr) {
    const rt = this.rt;
    this.addr = addr === undefined ? 0x3C : Math.trunc(addr);
    rt.wire.begin();
    rt.i2c.set(this.addr, this.m);
    this.m.inited = true;
    this.fb.fill(0);
    rt.t += 20000;
    if (!rt.wire.present(this.addr)) {
      rt.host.warn(`i2c-missing-${this.addr}`, `No I2C device answered at address 0x${this.addr.toString(16).toUpperCase()}. For the OLED check SDA to GPIO${rt.wire.sda}, SCL to GPIO${rt.wire.scl}, VCC to 3V3 and GND to GND.`);
    }
    return true;
  }
  display() {
    if (!this.m.inited) { this.rt.host.warn('oled-begin', 'display.display() was called before display.begin(), so the screen stays dark.'); return; }
    this.m.shown.set(this.fb);
    this.m.seq++;
    this.rt.t += 2500;      // 1 kB over 400 kHz I2C
  }
  clearDisplay() { this.fb.fill(0); }
  fillScreen(c) { this.fb.fill(c ? 1 : 0); }
  invertDisplay(on) { this.m.inverted = !!on; this.m.seq++; }
  dim(on) { this.m.dim = !!on; this.m.seq++; }
  width() { return this.w; }
  height() { return this.h; }
  setRotation() {}
  cp437() {}
  setTextSize(s) { this.size = Math.max(1, Math.trunc(s) || 1); }
  setTextColor(c, bg) { this.color = c; this.bg = bg === undefined ? c : bg; this.textColorSet = true; }
  setCursor(x, y) { this.cx = Math.trunc(x); this.cy = Math.trunc(y); }
  setTextWrap(w) { this.wrap = !!w; }
  getCursorX() { return this.cx; }
  getCursorY() { return this.cy; }

  drawPixel(x, y, c) {
    x = Math.trunc(x); y = Math.trunc(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = y * this.w + x;
    if (c === 2) this.fb[i] ^= 1; else this.fb[i] = c ? 1 : 0;
  }
  drawFastHLine(x, y, w, c) { for (let i = 0; i < w; i++) this.drawPixel(x + i, y, c); }
  drawFastVLine(x, y, h, c) { for (let i = 0; i < h; i++) this.drawPixel(x, y + i, c); }
  drawLine(x0, y0, x1, y1, c) {
    x0 = Math.trunc(x0); y0 = Math.trunc(y0); x1 = Math.trunc(x1); y1 = Math.trunc(y1);
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (let guard = 0; guard < 4096; guard++) {
      this.drawPixel(x0, y0, c);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }
  drawRect(x, y, w, h, c) {
    this.drawFastHLine(x, y, w, c); this.drawFastHLine(x, y + h - 1, w, c);
    this.drawFastVLine(x, y + 1, h - 2, c); this.drawFastVLine(x + w - 1, y + 1, h - 2, c);
  }
  fillRect(x, y, w, h, c) { for (let j = 0; j < h; j++) this.drawFastHLine(x, y + j, w, c); }
  drawCircle(x0, y0, r, c) {
    x0 = Math.trunc(x0); y0 = Math.trunc(y0); r = Math.trunc(r);
    let f = 1 - r, ddx = 1, ddy = -2 * r, x = 0, y = r;
    this.drawPixel(x0, y0 + r, c); this.drawPixel(x0, y0 - r, c); this.drawPixel(x0 + r, y0, c); this.drawPixel(x0 - r, y0, c);
    while (x < y) {
      if (f >= 0) { y--; ddy += 2; f += ddy; }
      x++; ddx += 2; f += ddx;
      this.drawPixel(x0 + x, y0 + y, c); this.drawPixel(x0 - x, y0 + y, c);
      this.drawPixel(x0 + x, y0 - y, c); this.drawPixel(x0 - x, y0 - y, c);
      this.drawPixel(x0 + y, y0 + x, c); this.drawPixel(x0 - y, y0 + x, c);
      this.drawPixel(x0 + y, y0 - x, c); this.drawPixel(x0 - y, y0 - x, c);
    }
  }
  fillCircle(x0, y0, r, c) {
    x0 = Math.trunc(x0); y0 = Math.trunc(y0); r = Math.trunc(r);
    for (let dy = -r; dy <= r; dy++) {
      const half = Math.floor(Math.sqrt(r * r - dy * dy + r * 0.8));
      this.drawFastHLine(x0 - half, y0 + dy, half * 2 + 1, c);
    }
  }
  shape(x, y, w, h, inside, c, outline) {
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        if (!inside(i, j)) continue;
        if (outline && inside(i - 1, j) && inside(i + 1, j) && inside(i, j - 1) && inside(i, j + 1)) continue;
        this.drawPixel(x + i, y + j, c);
      }
    }
  }
  roundInside(w, h, r) {
    r = Math.max(0, Math.min(r, Math.floor(Math.min(w, h) / 2)));
    return (i, j) => {
      if (i < 0 || j < 0 || i >= w || j >= h) return false;
      const cx = i < r ? r : i >= w - r ? w - r - 1 : i;
      const cy = j < r ? r : j >= h - r ? h - r - 1 : j;
      const dx = i - cx, dy = j - cy;
      return dx * dx + dy * dy <= r * r + r * 0.8;
    };
  }
  drawRoundRect(x, y, w, h, r, c) { this.shape(Math.trunc(x), Math.trunc(y), w, h, this.roundInside(w, h, Math.trunc(r)), c, true); }
  fillRoundRect(x, y, w, h, r, c) { this.shape(Math.trunc(x), Math.trunc(y), w, h, this.roundInside(w, h, Math.trunc(r)), c, false); }
  drawTriangle(x0, y0, x1, y1, x2, y2, c) {
    this.drawLine(x0, y0, x1, y1, c); this.drawLine(x1, y1, x2, y2, c); this.drawLine(x2, y2, x0, y0, c);
  }
  fillTriangle(x0, y0, x1, y1, x2, y2, c) {
    const minX = Math.floor(Math.min(x0, x1, x2)), maxX = Math.ceil(Math.max(x0, x1, x2));
    const minY = Math.floor(Math.min(y0, y1, y2)), maxY = Math.ceil(Math.max(y0, y1, y2));
    const edge = (ax, ay, bx, by, px, py) => (bx - ax) * (py - ay) - (by - ay) * (px - ax);
    const area = edge(x0, y0, x1, y1, x2, y2);
    if (area === 0) { this.drawTriangle(x0, y0, x1, y1, x2, y2, c); return; }
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const a = edge(x0, y0, x1, y1, x, y), b = edge(x1, y1, x2, y2, x, y), d = edge(x2, y2, x0, y0, x, y);
        if ((a >= 0 && b >= 0 && d >= 0) || (a <= 0 && b <= 0 && d <= 0)) this.drawPixel(x, y, c);
      }
    }
  }
  drawChar(x, y, code, color, bg, size) {
    const g = glyph(code);
    for (let col = 0; col < 6; col++) {
      const bits = col < 5 ? g[col] : 0;
      for (let row = 0; row < 8; row++) {
        const on = (bits >> row) & 1;
        if (!on && bg === color) continue;
        const c = on ? color : bg;
        if (size === 1) this.drawPixel(x + col, y + row, c);
        else this.fillRect(x + col * size, y + row * size, size, size, c);
      }
    }
  }
  writeText(s) {
    if (!this.textColorSet) {
      this.rt.host.warn('oled-color', 'Text was printed to the OLED before setTextColor(). The default colour is not visible on every library version: add display.setTextColor(SSD1306_WHITE);');
      this.textColorSet = true;
    }
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c === 10) { this.cx = 0; this.cy += 8 * this.size; continue; }
      if (c === 13) continue;
      if (this.wrap && this.cx + 6 * this.size > this.w) { this.cx = 0; this.cy += 8 * this.size; }
      this.drawChar(this.cx, this.cy, c, this.color, this.bg, this.size);
      this.cx += 6 * this.size;
    }
  }
}

PG.runtime = { TICK_US, FRAME_BUDGET, isBox, Print, SketchCrash, RestartSignal, SleepSignal, CStr, cstr, fmtValue, sprintf, describeValue, Runtime };
})(globalThis.PG = globalThis.PG || {});
