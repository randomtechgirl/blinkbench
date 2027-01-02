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
//   i2cTalk(sda, scl, address)        the part that answers there: { part, s, t }, its chip in s.dev (sensors.js)
//   stateOf(part)                     what the simulation keeps for a part, such as where a touch panel is pressed
//   t0                                the time on the bench at which this board started, in microseconds
//   unwarn(prefix)                    takes back the warnings whose key starts like this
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
const SENS = PG.sensors;

const TICK_US = 0.25;         // simulated cost of one loop iteration or call of a sketch function
const LOOP_US = 1;            // and of one round of loop(): what the core does between two calls
const FRAME_BUDGET = 80000;   // ticks we allow per animation frame: a little more than a busy loop needs to keep up with the clock
const TX_FIFO = 128;          // characters a serial port takes at once before print() has to wait

// What a measurement is off by: mostly a little, now and then up to one and a half times amp.
const noise = (amp) => (Math.random() + Math.random() + Math.random() - 1.5) * amp;

// The analog-to-digital converter. It does not see the whole of 0 to 3.3 V: the readings
// start a little above 0 V (lo) and are at their maximum before 3.3 V (hi), both in volts
// at the full range of 11 dB. The classic ESP32 is the worst at this; the newer chips
// start at 0 V. Less attenuation makes the range smaller (ADC_ATTEN: the share of it
// for ADC_0db, ADC_2_5db, ADC_6db and ADC_11db). ADC_NOISE: what a reading jitters by,
// in steps of 12 bits.
const ADC_RANGE = { esp32: { lo: 0.14, hi: 3.15 }, other: { lo: 0, hi: 3.1 } };
const ADC_ATTEN = [0.3, 0.4, 0.56, 1];
const ADC_NOISE = 7;
// What it is wired to should have no more than about 10 kilohms. ADC_SOURCE: the ohms at
// which the noise has doubled; ADC_LEAK: the resistance the input itself has to ground.
const ADC_SOURCE = 15000;
const ADC_LEAK = 13e6;
const OUT_R = 30;                    // output resistance of a GPIO driver, ohms
// true when a powered ring, strip or matrix of WS2812 LEDs has its DIN pin on this GPIO
const neoOn = (host, gpio) => ['neopixel', 'strip', 'neomatrix'].some((type) => host.partsOn(type, 'DIN', gpio).length > 0);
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
  if (v === null && type.endsWith('[]')) return 'NULL';         // a pointer that points at nothing
  if (v === undefined || v === null) return '?';
  // a pointer at a variable: what it points at
  if (isBox(v)) { let at; try { at = v.v; } catch (_) { return 'pointer'; } return '-> ' + describeValue(at, type.endsWith('[]') ? type.slice(0, -2) : type); }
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

// Libraries in files of their own, loaded after this one: rtos.js (FreeRTOS and the hardware
// timers), flash.js (EEPROM and the file systems in the flash) and timelib.js (the clock and
// MQTT). Each may have
//   classes          { Name: class }      what a sketch declares objects of
//   objects(rt)      { Name: object }     the objects that are simply there, like Serial
//   functions(rt)    { name: function }   the plain functions, as in buildFunctions()
//   STRUCTS          { name: () => ({}) } structs of the library a sketch declares
const extraLibs = () => [PG.rtos, PG.flash, PG.timelib].filter(Boolean);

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
    this.adcAtten = 3;          // ADC_11db, and what single pins were given instead
    this.pinAtten = {};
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
    this.pwmPins = [];          // the pins that ever had PWM: they are watched for an infrared carrier
    this.irqOff = false;
    this.inISR = false;
    // FreeRTOS, in rtos.js: nothing of it is in the way while the sketch has made no task
    this.rtos = null;           // the scheduler of this board
    this.task = null;           // the task whose code is running
    this.multi = false;         // true from the first xTaskCreate() on
    this.switchAt = Infinity;   // when tick() has to hand over to the scheduler
    this.resched = false;       // set in front of a yield that means "switch tasks", not "end of the frame"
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
    this.tfts = [];             // Adafruit_ILI9341 objects of the sketch
    this.tms = [];              // TM1637Display objects of the sketch
    this.rfids = [];            // MFRC522 objects of the sketch
    // WiFi and what builds on it live in netlib.js
    this.o = { Serial: this.serial, Serial1: this.uarts[1], Serial2: this.uarts[2], Wire: this.wire, SPI: this.spi, WiFi: new PG.netlib.WiFiClass(this), ESP: new EspClass(this), SD: new SDClass(this), IrReceiver: new IRrecv(this), IrSender: new IRsend(this) };
    this.cls = { Servo, DHT, Adafruit_NeoPixel, LiquidCrystal_I2C, Adafruit_SSD1306, Adafruit_ILI9341, XPT2046_Touchscreen, Adafruit_MPU6050, Adafruit_BME280, PCF8574, Adafruit_ADS1115, RTC_DS3231, DateTime, Preferences, Ticker, RF24, Keypad, TM1637Display, Stepper, AccelStepper, OneWire, DallasTemperature, File, LedControl, IRrecv, IRsend, MFRC522, TinyGPSPlus, ...PG.netlib.classes };
    // the libraries that live in files of their own add their objects and classes
    for (const lib of extraLibs()) {
      if (lib.objects) Object.assign(this.o, lib.objects(this));
      if (lib.classes) Object.assign(this.cls, lib.classes);
    }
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
  tick(us) {
    this.t += us === undefined ? TICK_US : us;
    if (this.events.length && this.events[0].t <= this.t) this.advanceTo(this.t);
    if (this.irqCheck) this.pollInterrupts();
    // the time slice of the task is over, or a task that waited is due
    if (this.t >= this.switchAt && !this.inISR && !this.irqOff) { this.resched = true; return true; }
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
    // with tasks only the one that waits stands still; the others go on
    if (this.multi) { yield* this.rtos.sleep(end); return; }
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
  struct(name) {
    const make = LIB_STRUCTS[name] || PG.netlib.STRUCTS[name] || extraLibs().map((lib) => lib.STRUCTS && lib.STRUCTS[name]).find(Boolean);
    return make();
  }
  // A struct the sketch defines: returns the function that makes one.
  structType(name, rows) {
    const make = PG.netlib.structType(this, name, rows);
    if (name === 'tm') this.tmType = make;        // what localtime() hands back (timelib.js)
    if (name === 'timeval') this.timevalType = make;
    return make;
  }
  ip4(a, b, c, d) { return PG.netlib.ip4(a, b, c, d); }

  /* ---- debugger ---- */

  // Called in front of every statement while rt.bp is set. True means: stop here.
  // later: set for every statement of a line but its first. A breakpoint stops at the first
  // one, so a line with several statements counts once and a line inside a loop every time round.
  brk(locals, fn, later) {
    if (this.inISR) return false;
    const L = this.L, d = this.d;
    this.hookL = L;
    this.hookD = d;
    let hit = false;
    const st = this.stepMode;
    if (st && st.task === this.task) {            // a step stays in the task it was started in
      if (st.kind === 'into') hit = L !== st.line || d !== st.depth;
      else if (st.kind === 'over') hit = d < st.depth || (d === st.depth && L !== st.line);
      else hit = d < st.depth;
    }
    this.bpNote = null;
    if (!hit && !later && this.breaks && this.breaks.has(L)) {
      // a breakpoint with a condition stops when it holds, or when it cannot be worked out
      const cond = this.conds && this.conds.get(L);
      const r = cond && PG.debug ? PG.debug.passes(this, cond, locals, fn, L) : true;
      if (typeof r === 'string') this.bpNote = { text: cond.text, why: r };
      hit = r !== false;
    }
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
    if (this.stepMode && this.stepMode.kind === 'out' && this.stepMode.task === this.task) this.stepMode = { kind: 'into', line: 0, depth: 0, task: this.task };
  }

  // lines: the places with a breakpoint; conds: for those that have one, place -> the
  // condition as sim.placeBreaks() read it
  setBreaks(lines, conds) {
    this.breaks = lines && lines.size ? lines : null;
    this.conds = conds && conds.size ? conds : null;
    this.bp = !!this.breaks || !!this.stepMode;
  }

  step(kind) {
    this.stepMode = { kind, line: this.L, depth: this.d, task: this.task };
    this.hookL = this.L;
    this.hookD = this.d;
    this.bp = true;
  }

  /* ---- pins ---- */

  pin(n, fn) {
    if (this.unsettled) this.unsettled = this.host.settle() === true;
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
    if (this.pwmPins.length) this.carriers();
  }

  // A pin that starts or stops flashing at 30 to 60 kHz is what an IR LED sends a remote
  // control code with: the host hears of every such start and stop at once.
  carriers() {
    for (const n of this.pwmPins) {
      const p = this.pins[n];
      const live = p.mode === 'out' && !p.servo && p.dac === null && !!p.pwm;
      const on = live && PG.parts.IR.carries(p.pwm);
      if (on !== !!p.carrier) { p.carrier = on; this.host.carrier(n, on); }
      // a buzzer changes its tone at this moment, not at the end of the frame
      const sig = live ? p.pwm.freq + '/' + p.pwm.duty : '';
      if (sig !== (p.sig || '')) { p.sig = sig; this.host.pwmChange(n, live ? p.pwm : null); }
    }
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

  // *p: what a pointer points at, as something with a value to read and to set. A pointer
  // is the box around a variable that went over as &variable, an array, or a struct.
  ptr(p) {
    if (isBox(p)) return p;
    if (p !== null && typeof p === 'object') return 'length' in p ? { get v() { return p[0]; }, set v(x) { p[0] = x; } } : { v: p };
    throw new SketchCrash('LoadProhibited', 'A pointer was followed with * that does not point at a variable. It was NULL, or it was made from a plain number.');
  }
  // (int) pointer, (char *) pointer: the value that was handed over in place of an address
  unbox(p) { return isBox(p) ? p.v : p; }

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
    if (pwm && !rt.pwmPins.includes(n)) rt.pwmPins.push(n);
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
  // a function of the core that takes `us` microseconds of the chip's time
  const slow = (fn, us) => (a, b) => { rt.t += us; return fn(a, b); };

  // The voltages between which the converter tells anything apart on a pin, at its attenuation.
  function adcRange(n) {
    const r = ADC_RANGE[board.type] || ADC_RANGE.other;
    const k = ADC_ATTEN[rt.pinAtten[n] === undefined ? rt.adcAtten : rt.pinAtten[n]];
    return { lo: r.lo * (0.5 + 0.5 * k), hi: r.hi * k };
  }

  // One reading of a pin, 0 to 1 of the converter's full scale, with what it costs in time.
  function adcSample(n) {
    rt.t += 40;
    const r = host.readPin(n);
    const jitter = noise(ADC_NOISE) / 4095;
    if (r.floating) {
      host.warn(`afloat-${n}`, `GPIO${n} is not connected to anything, so analogRead(${n}) returns drifting noise. Wire the pin to your sensor.`);
      // what an open pin picks up: a slow wander, the hum of the mains, and noise
      const x = 0.1 + 0.07 * Math.sin(rt.t * 0.0000041 + n) + 0.008 * Math.sin(rt.t * 0.000314 + rt.floatSeed) + jitter * 8;
      return Math.max(0, Math.min(1, x));
    }
    const a = adcRange(n);
    // The converter charges a small capacitor from the pin for every reading. Through more
    // than some ten kilohms that takes too long: the readings scatter and come out low.
    const ohms = host.pinOhms ? host.pinOhms(n) : 0;
    const weak = Math.min(12, ohms / ADC_SOURCE);
    const x = ((r.v * (1 - ohms / (ohms + ADC_LEAK))) - a.lo) / (a.hi - a.lo);
    // at either end of its range the converter sticks to 0 or to its maximum
    return x <= 0 ? 0 : x >= 1 ? 1 : Math.max(0, Math.min(1, x + jitter * (1 + weak)));
  }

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
      if (/^ADC2/.test(GPIO[n].adc || '') && host.netDev && host.netDev.radio.on) {
        host.warn(`adc2-wifi-${n}`, `analogRead(${n}) returns 0 while WiFi is on: GPIO${n} belongs to ADC2, and the radio uses that converter. Move the wire to a pin of ADC1. ${board.hints.adc}`);
        return 0;
      }
      return Math.round(adcSample(n) * (Math.pow(2, rt.adcBits) - 1));
    },

    // The core knows the curve of its converter and turns a reading back into volts, as far
    // as the converter can see: what is below or above its range reads as the end of it.
    analogReadMilliVolts(n) {
      n = int(n);
      const a = adcRange(n);
      const bits = rt.adcBits;
      rt.adcBits = 12;
      const raw = F.analogRead(n);
      rt.adcBits = bits;
      return Math.round((a.lo + (raw / 4095) * (a.hi - a.lo)) * 1000);
    },

    analogReadResolution(bits) { rt.adcBits = Math.max(9, Math.min(12, int(bits))); },
    analogSetAttenuation(a) { rt.adcAtten = Math.max(0, Math.min(3, int(a))); rt.pinAtten = {}; },
    analogSetPinAttenuation(n, a) { rt.pinAtten[int(n)] = Math.max(0, Math.min(3, int(a))); },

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
    // the chip has no hardware for these: each takes a few microseconds of calculating
    sqrt: slow(Math.sqrt, 0.5), pow: slow(Math.pow, 8), sin: slow(Math.sin, 5), cos: slow(Math.cos, 5), tan: slow(Math.tan, 6),
    atan: slow(Math.atan, 6), atan2: slow(Math.atan2, 6), asin: slow(Math.asin, 6), acos: slow(Math.acos, 6),
    exp: slow(Math.exp, 5), log: slow(Math.log, 5), log10: slow(Math.log10, 5), floor: Math.floor, ceil: Math.ceil,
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
    makeKeymap: (keys) => keys,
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
      if (!own && !neoOn(host, n)) {
        host.warn(`rgb-missing-${n}`, board.led.rgb
          ? `rgbLedWrite(${n}, ...) sent a colour down GPIO${n}, but nothing listens there. The LED on the board is RGB_BUILTIN (GPIO${board.led.gpio}).`
          : `rgbLedWrite(${n}, ...) sent a colour down GPIO${n}, but no powered NeoPixel has its DIN pin there. The LED on the ${board.name} is a plain one: switch it with digitalWrite(LED_BUILTIN, HIGH).`);
      }
    },
  };
  F.neopixelWrite = F.rgbLedWrite;
  F.pulseInLong = F.pulseIn;
  Object.assign(F, PG.netlib.functions(rt));
  for (const lib of extraLibs()) if (lib.functions) Object.assign(F, lib.functions(rt));
  return F;
}

/* ------------------------------------------------------------------ */
/* Print base class                                                   */
/* ------------------------------------------------------------------ */

class Print {
  // subclasses implement writeText(string)
  print(v, fmt, isFloat) {
    if (v === undefined) return 0;
    // a struct tm prints as the time it holds: Serial.println(&timeinfo, "%H:%M:%S")
    const s = v !== null && typeof v === 'object' && 'tm_year' in v && PG.timelib ? PG.timelib.formatTime(v, fmt, this.rt) : fmtValue(v, fmt, isFloat);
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
    this.txEnd = 0;             // when the last character given to the port will have left it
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
    // Ten bits per character on the wire. The port takes 128 characters at once and sends
    // them by itself: print() only has to wait when more than that are still to go.
    const rt = this.rt, per = 1e7 / this.baud;
    const waiting = Math.max(0, this.txEnd - rt.t) / per + s.length;
    rt.t += 2;
    if (waiting > TX_FIFO) rt.t += (waiting - TX_FIFO) * per;
    this.txEnd = rt.t + Math.min(waiting, TX_FIFO) * per;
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
  // waits until everything that was printed has left the port
  flush() { if (this.begun && this.txEnd > this.rt.t) this.rt.t = this.txEnd; }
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

// What a library hands back through its arguments, such as the three events of
// mpu.getEvent(&a, &g, &temp): a struct with every field at zero.
const LIB_STRUCTS = {
  sensors_event_t: () => ({
    version: 0, sensor_id: 0, type: 0, timestamp: 0,
    acceleration: { x: 0, y: 0, z: 0 }, gyro: { x: 0, y: 0, z: 0 }, magnetic: { x: 0, y: 0, z: 0 },
    temperature: 0, relative_humidity: 0, pressure: 0,
  }),
  TS_Point: () => ({ x: 0, y: 0, z: 0 }),
  // IRremote: what decode(&results) fills in
  decode_results: () => ({ value: 0, bits: 0, decode_type: 0, address: 0, command: 0, isRepeat: false, rawlen: 0, rawbuf: new Uint16Array(1), overflow: false }),
  // MFRC522: the six bytes that unlock a sector of a card
  MIFARE_Key: () => ({ keyByte: new Uint8Array(6) }),
};

// The I2C bus. The displays are driven through their libraries and only say that they
// are there; the sensors have their registers (sensors.js) and take and give real bytes.
class TwoWire {
  constructor(rt) {
    this.rt = rt; this.sda = rt.board.consts.SDA; this.scl = rt.board.consts.SCL; this.begun = false; this.addr = -1;
    this.hz = 100000;
    this.tx = []; this.rx = []; this.at = 0;
  }
  begin(sda, scl) {
    if (sda !== undefined && scl !== undefined && sda >= 0 && scl >= 0) { this.sda = Math.trunc(sda); this.scl = Math.trunc(scl); }
    this.begun = true;
    return true;
  }
  setClock(hz) { hz = Number(hz) || 0; if (hz >= 1000) this.hz = Math.min(1000000, hz); }
  // nine clock pulses for every byte, and the address goes first
  cost(bytes) { this.rt.t += ((bytes + 1) * 9e6) / this.hz + 20; }
  beginTransmission(addr) { this.addr = Math.trunc(addr); this.tx = []; }
  // one byte, an array with its length, or a text
  write(v, n) {
    if (typeof v === 'number') { this.tx.push(v & 255); return 1; }
    if (typeof v === 'string') { for (let i = 0; i < v.length; i++) this.tx.push(v.charCodeAt(i) & 255); return v.length; }
    if (v && typeof v === 'object' && 'length' in v) {
      const len = n === undefined ? v.length : Math.max(0, Math.min(v.length, Math.trunc(n)));
      for (let i = 0; i < len; i++) this.tx.push(v[i] & 255);
      return len;
    }
    return 0;
  }
  endTransmission() {
    if (!this.begun) { this.rt.host.warn('wire-begin', 'Wire.begin() has not been called, so the I2C bus is not running.'); return 4; }
    const bytes = this.tx;
    this.tx = [];
    this.cost(bytes.length);
    const hit = this.rt.host.i2cTalk(this.sda, this.scl, this.addr);
    if (!hit) return 2;
    if (hit.s.dev && bytes.length) hit.s.dev.write(bytes, hit.t);
    return 0;
  }
  requestFrom(addr, count) {
    this.rx = []; this.at = 0;
    if (!this.begun) { this.rt.host.warn('wire-begin', 'Wire.begin() has not been called, so the I2C bus is not running.'); return 0; }
    addr = Math.trunc(addr);
    count = Math.max(0, Math.min(255, Math.trunc(count) || 0));
    const hit = this.rt.host.i2cTalk(this.sda, this.scl, addr);
    this.cost(hit ? count : 0);
    if (!hit) return 0;
    if (!hit.s.dev) {
      this.rt.host.warn(`wire-read-${addr}`, `Wire.requestFrom(0x${addr.toString(16).toUpperCase()}, ${count}) asked a display for bytes. The displays on this bench are driven through their libraries and send nothing back.`);
      return 0;
    }
    this.rx = Array.from(hit.s.dev.read(count, hit.t));
    return this.rx.length;
  }
  available() { return this.rx.length - this.at; }
  read() { return this.at < this.rx.length ? this.rx[this.at++] : -1; }
  peek() { return this.at < this.rx.length ? this.rx[this.at] : -1; }
  flush() {}
  // true when a device with this address is wired to the bus and powered
  present(addr) { return this.rt.host.i2cAddresses(this.sda, this.scl).includes(addr); }
  // The chip of a sensor library: { dev, t } when a part of that kind answers at the
  // address, otherwise null and, once, a line in the Problems tab that says what is wrong.
  chip(addr, kind, name, hint) {
    const rt = this.rt, hex = '0x' + addr.toString(16).toUpperCase();
    const hit = rt.host.i2cTalk(this.sda, this.scl, addr);
    if (hit && hit.s.dev && hit.s.dev.kind === kind) return { dev: hit.s.dev, t: hit.t };
    if (hit && hit.clash) { rt.host.warn(`i2c-clash-${addr}`, `Two parts answer at I2C address ${hex}, so what ${name} sends is garbled by the other one. ${hint}`); return null; }
    if (hit) rt.host.warn(`i2c-other-${addr}-${kind}`, `The part at I2C address ${hex} is not ${name}, so its library gets no sensible answer. ${hint}`);
    else rt.host.warn(`i2c-missing-${addr}`, `No I2C device answered at address ${hex}. For ${name} check SDA to GPIO${this.sda}, SCL to GPIO${this.scl}, power and GND. ${hint}`);
    return null;
  }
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
    // the sensor answers in tenths, and two answers in a row differ by a tenth or two
    let t = Math.round((Number(part.props.temperature) + noise(0.12)) * 10) / 10;
    let h = Math.round(Math.max(0, Math.min(100, Number(part.props.humidity) + noise(0.35))) * 10) / 10;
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
    if (!own && !neoOn(rt.host, this.pinNo)) {
      rt.host.warn(`neo-missing-${this.pinNo}`, `show() sent data on GPIO${this.pinNo}, but no powered NeoPixel has its DIN pin there. Check DIN, 5V and GND.`);
    }
  }
}

/* ------------------------------------------------------------------ */
/* SPI and the nRF24L01 radio                                         */
/* ------------------------------------------------------------------ */

// The SPI bus exists as the pins it uses. The devices behind it are the nRF24L01, which is
// simulated as whole packets on the air (nrf24.js), the touch display, which is a picture
// in memory, and the SD card, which is its files: none of them is bytes on the bus.
class SPIClass {
  constructor(rt) {
    const c = rt.board.consts;
    this.rt = rt; this.sck = c.SCK; this.miso = c.MISO; this.mosi = c.MOSI; this.ss = c.SS; this.begun = false;
    this.lsbFirst = false;      // setBitOrder(LSBFIRST)
    this.bitUs = 1;             // microseconds a bit takes: 1 MHz unless setFrequency() says otherwise
  }
  begin(sck, miso, mosi, ss) {
    if (sck !== undefined && sck >= 0) this.sck = Math.trunc(sck);
    if (miso !== undefined && miso >= 0) this.miso = Math.trunc(miso);
    if (mosi !== undefined && mosi >= 0) this.mosi = Math.trunc(mosi);
    if (ss !== undefined && ss >= 0) this.ss = Math.trunc(ss);
    this.begun = true;
    this.rest(true);
    return true;
  }
  end() { if (this.begun) this.rest(false); this.begun = false; }
  // The bus between two transfers: the clock and the data out are outputs and LOW. The data
  // in is left alone: it is the selected part that drives it.
  rest(on) {
    const rt = this.rt;
    let changed = false;
    for (const gpio of [this.sck, this.mosi]) {
      const p = rt.pins[gpio];
      if (!p || rt.board.GPIO[gpio].inputOnly || (p.mode === 'out') === on) continue;
      if (!p.used) { p.used = true; rt.used.push(Number(gpio)); }
      p.mode = on ? 'out' : 'in'; p.level = 0; p.pwm = null;
      changed = true;
    }
    if (changed) rt.changed(true);
  }
  setFrequency(hz) { hz = Number(hz); if (hz > 0) this.bitUs = Math.max(0.0125, 1e6 / hz); }
  setDataMode() {}
  setBitOrder(order) { this.lsbFirst = order === 0; }
  setClockDivider() {}
  // One byte, bit by bit, on the clock and the data-out pin: a 74HC595 or a MAX7219 on them
  // takes it in. Nothing on this bench sends bytes back, so what comes in is 0.
  transfer(value, bits = 8) {
    const rt = this.rt;
    if (!this.begun) { rt.host.warn('spi-begin', 'SPI.transfer() was called before SPI.begin(), so the pins of the bus are not outputs yet and nothing is sent. Call SPI.begin() in setup().'); return 0; }
    const ck = rt.pins[this.sck], mo = rt.pins[this.mosi];
    if (!ck || !mo || ck.mode !== 'out' || mo.mode !== 'out') return 0;
    value = Math.trunc(Number(value)) || 0;
    let heard = 0;
    for (let i = 0; i < bits; i++) {
      const b = (this.lsbFirst ? value >> i : value >> (bits - 1 - i)) & 1;
      if (mo.level !== b) { mo.level = b; heard += rt.host.gpioEdge(this.mosi, b) || 0; }
      ck.level = 1; heard += rt.host.gpioEdge(this.sck, 1) || 0;
      ck.level = 0; heard += rt.host.gpioEdge(this.sck, 0) || 0;
    }
    rt.t += bits * this.bitUs;
    rt.changed(true);
    if (!heard) rt.host.warn('spi-raw', 'SPI.transfer() sends its bits, but no part that takes raw SPI bytes has its clock on the SCK pin. A 74HC595 and a MAX7219 do; the nRF24L01, the touch display, the SD card and the RFID reader are driven through their libraries.');
    return 0;
  }
  transfer16(value) { return this.transfer(value, 16); }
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

// The drawing functions of Adafruit GFX, shared by the OLED and the colour display. A
// display says how wide and high it is (w, h) and how one pixel is set (drawPixel).
class GFX extends Print {
  constructor() {
    super();
    this.cx = 0; this.cy = 0; this.size = 1; this.color = 1; this.bg = 1; this.wrap = true;
  }
  width() { return this.w; }
  height() { return this.h; }
  setRotation() {}
  beforeText() {}
  cp437() {}
  setTextSize(s) { this.size = Math.max(1, Math.trunc(s) || 1); }
  setTextColor(c, bg) { this.color = c; this.bg = bg === undefined ? c : bg; this.textColorSet = true; }
  setCursor(x, y) { this.cx = Math.trunc(x); this.cy = Math.trunc(y); }
  setTextWrap(w) { this.wrap = !!w; }
  getCursorX() { return this.cx; }
  getCursorY() { return this.cy; }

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
    this.beforeText();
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

class Adafruit_SSD1306 extends GFX {
  constructor(rt, w, h) {
    super();
    this.rt = rt;
    this.w = Math.trunc(w) || 128;
    this.h = Math.trunc(h) || 64;
    this.fb = new Uint8Array(this.w * this.h);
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
    this.rt.t += 23500;     // 1 kB over 400 kHz I2C, nine bits a byte
  }
  clearDisplay() { this.fb.fill(0); }
  fillScreen(c) { this.fb.fill(c ? 1 : 0); }
  invertDisplay(on) { this.m.inverted = !!on; this.m.seq++; }
  dim(on) { this.m.dim = !!on; this.m.seq++; }
  drawPixel(x, y, c) {
    x = Math.trunc(x); y = Math.trunc(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = y * this.w + x;
    this.rt.t += 0.05;          // a pixel in the memory of the chip: quick, but not free
    if (c === 2) this.fb[i] ^= 1; else this.fb[i] = c ? 1 : 0;
  }
  beforeText() {
    if (this.textColorSet) return;
    this.rt.host.warn('oled-color', 'Text was printed to the OLED before setTextColor(). The default colour is not visible on every library version: add display.setTextColor(SSD1306_WHITE);');
    this.textColorSet = true;
  }
}

/* ------------------------------------------------------------------ */
/* ILI9341 colour display and the XPT2046 touch chip on top of it      */
/* ------------------------------------------------------------------ */

// A 16-bit colour (five bits of red, six of green, five of blue) as one pixel of a canvas.
function rgba565(c) {
  c &= 0xFFFF;
  const r = (((c >> 11) & 31) * 527 + 23) >> 6, g = (((c >> 5) & 63) * 259 + 33) >> 6, b = ((c & 31) * 527 + 23) >> 6;
  return (0xFF000000 | (b << 16) | (g << 8) | r) >>> 0;
}

const TFT_W = 240, TFT_H = 320;

// The Adafruit_ILI9341 library. The picture is the memory of the display itself: what is
// drawn is on the glass at once, and every pixel costs the time its 16 bits take on the
// SPI bus. Whether the picture is seen is up to the part: it looks at the wiring.
class Adafruit_ILI9341 extends GFX {
  // (cs, dc, [rst]) on the SPI bus of the board, or (cs, dc, mosi, sclk, [rst, miso]) on pins of your choice
  constructor(rt, cs, dc, a, b, c) {
    super();
    const pin = (x) => (x === undefined ? -1 : Math.trunc(x));
    this.rt = rt;
    this.cs = pin(cs); this.dc = pin(dc);
    this.soft = b === undefined ? null : { mosi: pin(a), sck: pin(b) };
    this.rst = this.soft ? pin(c) : pin(a);
    this.rot = 0; this.w = TFT_W; this.h = TFT_H;
    this.color = 0xFFFF; this.bg = 0xFFFF;
    this.begun = false;
    this.quiet = 0;             // while a shape is drawn pixel by pixel: counts them, charges once
    // px: the picture, one canvas pixel for each of the 240 x 320, the pin header at the bottom
    this.m = { kind: 'tft', w: TFT_W, h: TFT_H, px: new Uint32Array(TFT_W * TFT_H), inverted: false, seq: 0 };
    rt.tfts.push(this);
  }
  bus() { return this.soft || { mosi: this.rt.spi.mosi, sck: this.rt.spi.sck }; }
  begin() {
    const rt = this.rt;
    for (const [n, name] of [[this.cs, 'CS'], [this.dc, 'DC'], [this.rst, 'RESET']]) {
      if (n < 0) continue;
      const p = rt.pin(n, 'Adafruit_ILI9341');
      if (p && !rt.board.GPIO[n].inputOnly) { p.mode = 'out'; p.level = 1; p.pwm = null; }
      else if (p) rt.host.warn(`inonly-${n}`, `GPIO${n} is input only, so it cannot be the ${name} pin of the display.`);
    }
    if (!this.soft) rt.spi.begin();
    this.begun = true;
    this.m.px.fill(0xFFFFFFFF);         // the memory of a display that was just reset shows as white
    this.m.inverted = false;
    this.m.seq++;
    this.cx = 0; this.cy = 0;
    rt.changed(true);
    rt.t += 270000;                     // the reset and the wake-up of the panel
    if (this.cs < 0 || !rt.host.partsOn('tft', 'CS', this.cs).length) {
      rt.host.warn(`tft-missing-${this.cs}`, `tft.begin() reaches no display: no powered TFT has its CS pin on GPIO${this.cs}. Check VCC, GND and CS, then DC to GPIO${this.dc}, SDI (MOSI) to GPIO${this.bus().mosi} and SCK to GPIO${this.bus().sck}.`);
    }
  }
  ready() {
    if (this.begun) return true;
    this.rt.host.warn('tft-begin', 'The display was drawn on before tft.begin() was called, so nothing appears.');
    return false;
  }
  // n pixels went over the bus: a few bytes that say where, then two bytes each at 40 MHz
  sent(n) {
    if (this.quiet) { this.quiet += n; return; }
    this.m.seq++;
    this.rt.t += 3 + n * 0.4;
  }
  // Runs a drawing function that sets its pixels one by one, as one transfer.
  bulk(fn) {
    if (this.quiet) { fn(); return; }
    this.quiet = 1;
    try { fn(); } finally { const n = this.quiet - 1; this.quiet = 0; this.sent(n); }
  }
  setRotation(r) {
    this.rot = Math.trunc(r) & 3;
    this.w = this.rot & 1 ? TFT_H : TFT_W;
    this.h = this.rot & 1 ? TFT_W : TFT_H;
  }
  getRotation() { return this.rot; }
  invertDisplay(on) { this.m.inverted = !!on; this.m.seq++; }
  color565(r, g, b) { return ((r & 0xF8) << 8) | ((g & 0xFC) << 3) | ((b & 0xFF) >> 3); }
  setTextColor(c, bg) { this.color = c; this.bg = bg === undefined ? c : bg; }

  drawPixel(x, y, c) {
    x = Math.trunc(x); y = Math.trunc(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h || !this.ready()) return;
    let nx = x, ny = y;
    switch (this.rot) {
      case 1: nx = TFT_W - 1 - y; ny = x; break;
      case 2: nx = TFT_W - 1 - x; ny = TFT_H - 1 - y; break;
      case 3: nx = y; ny = TFT_H - 1 - x; break;
      default:
    }
    this.m.px[ny * TFT_W + nx] = rgba565(c);
    this.sent(1);
  }
  fillRect(x, y, w, h, c) {
    x = Math.trunc(x); y = Math.trunc(y); w = Math.trunc(w); h = Math.trunc(h);
    if (w < 0) { x += w + 1; w = -w; }
    if (h < 0) { y += h + 1; h = -h; }
    const x1 = Math.min(this.w, x + w), y1 = Math.min(this.h, y + h);
    x = Math.max(0, x); y = Math.max(0, y);
    if (x >= x1 || y >= y1 || !this.ready()) return;
    // the same rectangle on the panel as it is built: [nx0, nx1) x [ny0, ny1)
    let nx0 = x, nx1 = x1, ny0 = y, ny1 = y1;
    switch (this.rot) {
      case 1: nx0 = TFT_W - y1; nx1 = TFT_W - y; ny0 = x; ny1 = x1; break;
      case 2: nx0 = TFT_W - x1; nx1 = TFT_W - x; ny0 = TFT_H - y1; ny1 = TFT_H - y; break;
      case 3: nx0 = y; nx1 = y1; ny0 = TFT_H - x1; ny1 = TFT_H - x; break;
      default:
    }
    const v = rgba565(c), px = this.m.px;
    for (let j = ny0; j < ny1; j++) px.fill(v, j * TFT_W + nx0, j * TFT_W + nx1);
    this.sent((x1 - x) * (y1 - y));
  }
  drawFastHLine(x, y, w, c) { this.fillRect(x, y, w, 1, c); }
  drawFastVLine(x, y, h, c) { this.fillRect(x, y, 1, h, c); }
  fillScreen(c) { this.fillRect(0, 0, this.w, this.h, c); }
  drawLine(x0, y0, x1, y1, c) { this.bulk(() => super.drawLine(x0, y0, x1, y1, c)); }
  drawCircle(x, y, r, c) { this.bulk(() => super.drawCircle(x, y, r, c)); }
  fillCircle(x, y, r, c) { this.bulk(() => super.fillCircle(x, y, r, c)); }
  drawRoundRect(x, y, w, h, r, c) { this.bulk(() => super.drawRoundRect(x, y, w, h, r, c)); }
  fillRoundRect(x, y, w, h, r, c) { this.bulk(() => super.fillRoundRect(x, y, w, h, r, c)); }
  fillTriangle(x0, y0, x1, y1, x2, y2, c) { this.bulk(() => super.fillTriangle(x0, y0, x1, y1, x2, y2, c)); }
  drawChar(x, y, code, color, bg, size) { this.bulk(() => super.drawChar(x, y, code, color, bg, size)); }
}

// The XPT2046_Touchscreen library. The chip measures where the panel is pressed as two
// numbers from 0 to 4095; what it reports for the edges of the glass is about 200 and 3800.
const TOUCH_MIN = 200, TOUCH_MAX = 3800;

class XPT2046_Touchscreen {
  constructor(rt, cs, irq) {
    this.rt = rt;
    this.cs = cs === undefined ? -1 : Math.trunc(cs);
    this.irq = irq === undefined || irq === 255 ? -1 : Math.trunc(irq);
    this.rot = 1;
    this.begun = false;
    this.last = { x: 0, y: 0, z: 0 };
    this.lastAt = -Infinity;
  }
  begin() {
    const rt = this.rt;
    const p = this.cs >= 0 ? rt.pin(this.cs, 'XPT2046_Touchscreen') : null;
    if (p && !rt.board.GPIO[this.cs].inputOnly) { p.mode = 'out'; p.level = 1; p.pwm = null; }
    if (this.irq >= 0) { const q = rt.pin(this.irq, 'XPT2046_Touchscreen'); if (q) q.mode = 'in'; }
    rt.spi.begin();
    this.begun = true;
    rt.changed(true);
    if (!this.panel()) {
      rt.host.warn(`touch-missing-${this.cs}`, `ts.begin() reaches no touch panel: ${this.why}. The touch chip of the display needs T_CS on GPIO${this.cs}, T_CLK on GPIO${rt.spi.sck}, T_DIN on GPIO${rt.spi.mosi} and T_DO on GPIO${rt.spi.miso}.`);
    }
    return true;
  }
  // The display whose touch chip the SPI wiring reaches, or null; this.why says what is missing.
  panel() {
    const h = this.rt.host, spi = this.rt.spi;
    const on = (pin, gpio) => (gpio >= 0 ? h.partsOn('tft', pin, gpio) : []);
    this.why = `no powered display has its T_CS pin on GPIO${this.cs}`;
    for (const part of on('T_CS', this.cs)) {
      const miss = [['T_CLK', spi.sck], ['T_DIN', spi.mosi], ['T_DO', spi.miso]].find(([pin, gpio]) => !on(pin, gpio).includes(part));
      if (!miss) return part;
      this.why = `its ${miss[0]} pin is not on GPIO${miss[1]}`;
    }
    return null;
  }
  setRotation(n) { this.rot = ((Math.trunc(n) % 4) + 4) % 4; }
  // One measurement. The library asks the chip every three milliseconds at most.
  sample() {
    const rt = this.rt;
    if (!this.begun) { rt.host.warn('touch-begin', 'The touch panel was read before ts.begin() was called.'); return this.last; }
    if (rt.t - this.lastAt < 3000 && rt.t >= this.lastAt) return this.last;
    this.lastAt = rt.t;
    rt.t += 60;
    const part = this.panel();
    const at = part ? rt.host.stateOf(part).touch : null;
    if (!at) { this.last = { x: this.last.x, y: this.last.y, z: 0 }; return this.last; }
    // where that is on the picture as the display is turned
    let sx = at.x, sy = at.y, w = TFT_W, h = TFT_H;
    switch (this.rot) {
      case 1: sx = at.y; sy = TFT_W - 1 - at.x; w = TFT_H; h = TFT_W; break;
      case 2: sx = TFT_W - 1 - at.x; sy = TFT_H - 1 - at.y; break;
      case 3: sx = TFT_H - 1 - at.y; sy = at.x; w = TFT_H; h = TFT_W; break;
      default:
    }
    const raw = (v, n) => Math.round(TOUCH_MIN + (v / (n - 1)) * (TOUCH_MAX - TOUCH_MIN) + (Math.random() - 0.5) * 12);
    this.last = { x: raw(sx, w), y: raw(sy, h), z: Math.round(1500 + (Math.random() - 0.5) * 300) };
    return this.last;
  }
  touched() { return this.sample().z >= 400; }
  tirqTouched() { return this.irq < 0 || this.touched(); }
  bufferEmpty() { return false; }
  bufferSize() { return 1; }
  getPoint() { const p = this.sample(), out = LIB_STRUCTS.TS_Point(); out.x = p.x; out.y = p.y; out.z = p.z; return out; }
  readData(x, y, z) {
    const p = this.sample();
    for (const [ref, v] of [[x, p.x], [y, p.y], [z, p.z]]) if (isBox(ref)) ref.v = v;
  }
}

/* ------------------------------------------------------------------ */
/* The libraries of the I2C sensors (their chips are in sensors.js)   */
/* ------------------------------------------------------------------ */

// what a library was handed for &event: the struct itself, or a box around it
const unbox = (ref) => (isBox(ref) ? ref.v : ref);

class Adafruit_MPU6050 {
  constructor(rt) { this.rt = rt; this.addr = 0x68; this.begun = false; }
  chip() {
    if (!this.begun) { this.rt.host.warn('mpu-begin', 'The MPU6050 was used before mpu.begin() was called, so it answers nothing.'); return null; }
    return this.rt.wire.chip(this.addr, 'mpu6050', 'the MPU6050', this.addr === 0x68 ? 'With AD0 on 3V3 its address is 0x69: mpu.begin(0x69).' : 'With AD0 left empty its address is 0x68: mpu.begin().');
  }
  begin(addr) {
    const rt = this.rt;
    this.addr = addr === undefined ? 0x68 : Math.trunc(addr);
    rt.wire.begin();
    this.begun = true;
    rt.t += 110000;                     // the reset of the chip takes 100 ms
    const c = this.chip();
    if (!c) return false;
    c.dev.reset();
    c.dev.reg[0x6B] = 0x01;             // awake, clocked by the X gyroscope
    c.dev.reg[0x1B] = 1 << 3;           // 500 degrees a second, what the library sets
    return true;
  }
  // reads a register, or sets some of its bits
  reg(n, mask, value) {
    const c = this.chip();
    this.rt.wire.cost(2);
    if (!c) return 0;
    if (mask !== undefined) c.dev.reg[n] = (c.dev.reg[n] & ~mask) | (value & mask);
    return n === 0x3A ? c.dev.get(n) : c.dev.reg[n];
  }
  setAccelerometerRange(r) { this.reg(0x1C, 0x18, (Math.trunc(r) & 3) << 3); }
  getAccelerometerRange() { return (this.reg(0x1C) >> 3) & 3; }
  setGyroRange(r) { this.reg(0x1B, 0x18, (Math.trunc(r) & 3) << 3); }
  getGyroRange() { return (this.reg(0x1B) >> 3) & 3; }
  setFilterBandwidth(b) { this.reg(0x1A, 0x07, Math.trunc(b) & 7); }
  getFilterBandwidth() { return this.reg(0x1A) & 7; }
  setSampleRateDivisor(n) { this.reg(0x19, 0xFF, Math.trunc(n) & 255); }
  getSampleRateDivisor() { return this.reg(0x19); }
  setHighPassFilter() {}
  enableSleep(on) { this.reg(0x6B, 0x40, on ? 0x40 : 0); return true; }
  setMotionDetectionThreshold(n) { this.reg(0x1F, 0xFF, Math.trunc(n) & 255); }
  setMotionDetectionDuration(n) { this.reg(0x20, 0xFF, Math.trunc(n) & 255); }
  setInterruptPinLatch(on) { this.reg(0x37, 0x20, on ? 0x20 : 0); }
  setInterruptPinPolarity(low) { this.reg(0x37, 0x80, low ? 0x80 : 0); }
  setMotionInterrupt(on) { this.reg(0x38, 0x40, on ? 0x40 : 0); }
  getMotionInterruptStatus() { return !!(this.reg(0x3A) & 0x40); }
  // Acceleration in m/s², rotation in radians a second, temperature in °C, in the steps
  // the 16 bits of the chip can tell apart.
  getEvent(a, g, temp) {
    const A = unbox(a), G = unbox(g), T = unbox(temp);
    const c = this.chip();
    this.rt.wire.cost(15);
    const m = c && !c.dev.asleep ? c.dev.measure() : { a: [0, 0, 0], g: [0, 0, 0], temp: 0 };
    const al = c ? SENS.ACCEL_LSB[c.dev.accelRange] : 16384, gl = c ? SENS.GYRO_LSB[c.dev.gyroRange] : 131;
    const stamp = Math.floor(this.rt.t / 1000);
    if (A && A.acceleration) { ['x', 'y', 'z'].forEach((k, i) => { A.acceleration[k] = (Math.round(m.a[i] * al) / al) * 9.80665; }); A.timestamp = stamp; }
    if (G && G.gyro) { ['x', 'y', 'z'].forEach((k, i) => { G.gyro[k] = ((Math.round(m.g[i] * gl) / gl) * Math.PI) / 180; }); G.timestamp = stamp; }
    if (T && 'temperature' in T) { T.temperature = Math.round(m.temp * 340) / 340; T.timestamp = stamp; }
    return !!c;
  }
}

class Adafruit_BME280 {
  constructor(rt) { this.rt = rt; this.addr = 0x77; this.begun = false; }
  chip() {
    if (!this.begun) { this.rt.host.warn('bme-begin', 'The BME280 was read before bme.begin() was called, so the reading is NaN.'); return null; }
    return this.rt.wire.chip(this.addr, 'bme280', 'the BME280', `The address in bme.begin(0x${this.addr.toString(16).toUpperCase()}) must be the one of the part; most modules use 0x76.`);
  }
  begin(addr) {
    const rt = this.rt;
    this.addr = addr === undefined ? 0x77 : Math.trunc(addr);
    rt.wire.begin();
    this.begun = true;
    rt.t += 12000;
    const c = this.chip();
    if (!c) return false;
    c.dev.reset();
    c.dev.ctrlHum = 5; c.dev.ctrlMeas = 0xB7;       // 16 samples for each value, measuring all the time
    return true;
  }
  value(key, digits) {
    const c = this.chip();
    this.rt.wire.cost(8);
    if (!c) return NaN;
    const k = Math.pow(10, digits);
    return Math.round(c.dev.measure()[key] * k) / k;
  }
  readTemperature() { return this.value('t', 2); }
  readPressure() { return this.value('p', 1); }
  readHumidity() { return this.value('h', 2); }
  readAltitude(seaLevel) { return SENS.altitude(this.readPressure(), seaLevel === undefined ? 1013.25 : Number(seaLevel)); }
  seaLevelForAltitude(altitude, atmospheric) { return atmospheric / Math.pow(1 - altitude / 44330, 5.255); }
  sensorID() { return this.chip() ? 0x60 : 0; }
  takeForcedMeasurement() { return !!this.chip(); }
}

// The PCF8574 I/O expander, the way the two libraries in common use have it: read8() and
// write8() with a pin at a time next to them, and pinMode(), digitalWrite() and
// digitalRead(). The chip cannot be asked what was written to it, so the library keeps
// that byte and sends the whole of it for every pin that changes.
const PCF_OK = 0x00, PCF_PIN_ERROR = 0x81, PCF_I2C_ERROR = 0x82;

class PCF8574 {
  // PCF8574 pcf(0x20); also with &Wire before or behind the address, or with the two pins of the bus
  constructor(rt, a, b, c) {
    this.rt = rt;
    const nums = [a, b, c].filter((x) => typeof x === 'number');
    this.addr = nums.length ? Math.trunc(nums[0]) : 0x20;
    this.bus = nums.length >= 3 ? [Math.trunc(nums[1]), Math.trunc(nums[2])] : null;
    this.out = 0xFF;            // the byte that was written last
    this.last = 0xFF;           // and the one that was read last
    this.buttons = 0xFF;
    this.err = PCF_OK;
    this.begun = false;
  }
  chip() {
    if (!this.begun) {
      this.rt.host.warn('pcf-begin', 'The PCF8574 was used before pcf.begin() was called, so nothing reaches the chip.');
      this.err = PCF_I2C_ERROR;
      return null;
    }
    const c = this.rt.wire.chip(this.addr, 'pcf8574', 'the PCF8574', 'Its address is 0x20 with A0, A1 and A2 on GND; each of them on VDD adds 1, 2 or 4 to it.');
    this.err = c ? PCF_OK : PCF_I2C_ERROR;
    return c;
  }
  pinOk(pin) {
    if (pin >= 0 && pin <= 7) return true;
    this.err = PCF_PIN_ERROR;
    this.rt.host.warn('pcf-pin', `The PCF8574 has the pins 0 to 7, and the sketch asked for pin ${pin}.`);
    return false;
  }
  send() {
    this.rt.wire.cost(1);
    const c = this.chip();
    if (c) c.dev.write([this.out], c.t);
    return !!c;
  }
  // begin(), begin(value) or begin(sda, scl, value): every pin is let go unless a value or pinMode() says otherwise
  begin(a, b, c) {
    const rt = this.rt;
    let value = a;
    if (b !== undefined) { this.bus = [Math.trunc(a), Math.trunc(b)]; value = c; }
    if (this.bus) rt.wire.begin(this.bus[0], this.bus[1]); else rt.wire.begin();
    this.begun = true;
    if (value !== undefined) this.out = Math.trunc(value) & 255;
    return this.send();
  }
  isConnected() { this.rt.wire.cost(0); return this.begun && this.rt.wire.present(this.addr); }
  setAddress(addr) { this.addr = Math.trunc(addr); return this.isConnected(); }
  getAddress() { return this.addr; }
  read8() {
    this.rt.wire.cost(1);
    const c = this.chip();
    if (c) this.last = c.dev.read(1, c.t)[0];
    return this.last;
  }
  read(pin) {
    pin = Math.trunc(pin);
    if (!this.pinOk(pin)) return 0;
    return (this.read8() >> pin) & 1;
  }
  value() { return this.last; }
  write8(v) { this.out = Math.trunc(v) & 255; this.send(); }
  write(pin, v) {
    pin = Math.trunc(pin);
    if (!this.pinOk(pin)) return;
    this.out = v ? this.out | (1 << pin) : this.out & ~(1 << pin);
    this.send();
  }
  valueOut() { return this.out; }
  toggle(pin) { pin = Math.trunc(pin); if (this.pinOk(pin)) this.toggleMask(1 << pin); }
  toggleMask(mask) { this.out ^= (mask === undefined ? 0xFF : Math.trunc(mask)) & 255; this.send(); }
  shiftRight(n) { n = n === undefined ? 1 : Math.trunc(n); this.out = n > 7 ? 0 : this.out >> n; this.send(); }
  shiftLeft(n) { n = n === undefined ? 1 : Math.trunc(n); this.out = n > 7 ? 0 : (this.out << n) & 255; this.send(); }
  rotateRight(n) { n = (n === undefined ? 1 : Math.trunc(n)) & 7; this.out = ((this.out >> n) | (this.out << (8 - n))) & 255; this.send(); return this.out; }
  rotateLeft(n) { return this.rotateRight(8 - ((n === undefined ? 1 : Math.trunc(n)) & 7)); }
  reverse() { let v = 0; for (let i = 0; i < 8; i++) if (this.out & (1 << i)) v |= 0x80 >> i; this.out = v; this.send(); }
  // buttons: the pins of the mask are let go for the read, and what was written comes back after it
  setButtonMask(mask) { this.buttons = Math.trunc(mask) & 255; }
  getButtonMask() { return this.buttons; }
  readButton8(mask) {
    const keep = this.out;
    this.write8((mask === undefined ? this.buttons : Math.trunc(mask) & 255) | keep);
    this.read8();
    this.write8(keep);
    return this.last;
  }
  readButton(pin) {
    pin = Math.trunc(pin);
    if (!this.pinOk(pin)) return 0;
    return (this.readButton8(1 << pin) >> pin) & 1;
  }
  lastError() { const e = this.err; this.err = PCF_OK; return e; }
  // the other library: an input is a pin that is let go, an output starts LOW unless a third value says HIGH
  pinMode(pin, mode, start) {
    pin = Math.trunc(pin);
    if (!this.pinOk(pin)) return;
    const high = mode !== 3 || !!start;
    this.out = high ? this.out | (1 << pin) : this.out & ~(1 << pin);
    if (this.begun) this.send();
  }
  digitalWrite(pin, v) { this.write(pin, v); return this.err === PCF_OK; }
  digitalRead(pin) { return this.read(pin); }
  digitalReadAll() { return this.read8(); }
  digitalWriteAll(v) { this.write8(v); return this.err === PCF_OK; }
}

// The ADS1115 as Adafruit_ADS1X15 drives it: every reading is one conversion that the
// library starts and then waits for.
class Adafruit_ADS1115 {
  constructor(rt) { this.rt = rt; this.addr = 0x48; this.begun = false; this.gain = 0x0000; this.rate = 0x0080; }
  chip() {
    if (!this.begun) { this.rt.host.warn('ads-begin', 'The ADS1115 was read before ads.begin() was called, so the reading is 0.'); return null; }
    return this.rt.wire.chip(this.addr, 'ads1115', 'the ADS1115', 'Its address is 0x48 with ADDR on GND or left empty, 0x49 with ADDR on VDD, 0x4A on SDA and 0x4B on SCL.');
  }
  begin(addr) {
    this.addr = typeof addr === 'number' ? Math.trunc(addr) : 0x48;
    this.rt.wire.begin();
    this.begun = true;
    return !!this.chip();
  }
  // one register of sixteen bits: written when a value is given, read otherwise
  reg(n, value) {
    const wire = this.rt.wire;
    if (value !== undefined) {
      wire.cost(3);
      const c = this.chip();
      if (c) c.dev.write([n, (value >> 8) & 255, value & 255], c.t);
      return 0;
    }
    wire.cost(1); wire.cost(2);
    const c = this.chip();
    if (!c) return 0;
    c.dev.write([n], c.t);
    const b = c.dev.read(2, c.t);
    return (b[0] << 8) | b[1];
  }
  get range() { return SENS.ADS_RANGE[(this.gain >> 9) & 7]; }
  setGain(gain) { this.gain = Math.trunc(gain) & 0x0E00; }
  getGain() { return this.gain; }
  setDataRate(rate) { this.rate = Math.trunc(rate) & 0x00E0; }
  getDataRate() { return this.rate; }
  startADCReading(mux, continuous) {
    this.reg(1, 0x8003 | (Math.trunc(mux) & 0x7000) | this.gain | (continuous ? 0 : 0x0100) | this.rate);
  }
  conversionComplete() { return (this.reg(1) & 0x8000) !== 0; }
  getLastConversionResults() { const v = this.reg(0); return v >= 0x8000 ? v - 0x10000 : v; }
  convert(mux) {
    this.startADCReading(mux, false);
    // the library asks the chip again and again until it is done: as long as one conversion takes
    this.rt.t += 1e6 / SENS.ADS_RATE[(this.rate >> 5) & 7] + 40;
    return this.conversionComplete() ? this.getLastConversionResults() : 0;
  }
  readADC_SingleEnded(channel) {
    channel = Math.trunc(channel);
    if (channel < 0 || channel > 3) return 0;
    return this.convert(0x4000 + (channel << 12));
  }
  readADC_Differential_0_1() { return this.convert(0x0000); }
  readADC_Differential_0_3() { return this.convert(0x1000); }
  readADC_Differential_1_3() { return this.convert(0x2000); }
  readADC_Differential_2_3() { return this.convert(0x3000); }
  computeVolts(counts) { return Number(counts) * (this.range / 32768); }
  startComparator_SingleEnded() {
    this.rt.host.warn('ads-comparator', 'The comparator of the ADS1115 and its ALRT pin are not simulated: startComparator_SingleEnded() does nothing here. Read the input and compare in the sketch.');
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const two = (n) => String(n).padStart(2, '0');

// A date and a time of day, as RTClib has it. It is a value: nothing changes one once it is made.
class DateTime {
  // nothing: 1 January 2000. One number: seconds since 1970. Two texts: __DATE__ and __TIME__. Otherwise year, month, day, hour, minute, second.
  constructor(rt, a, b, c, d, e, f) {
    const n = (x) => Math.trunc(Number(x) || 0);
    if (a === undefined) this.ms = SENS.Y2K;
    else if (typeof a === 'object' && a && 'ms' in a) this.ms = a.ms;
    else if (typeof a === 'string' || (a && typeof a === 'object')) {
      const date = /^(\w{3})\s+(\d+)\s+(\d+)/.exec(cstr(a)), time = /^(\d+):(\d+):(\d+)/.exec(cstr(b));
      const mo = date ? Math.max(0, MONTHS.indexOf(date[1])) + 1 : 1;
      this.ms = date ? SENS.stampOf(n(date[3]), mo, n(date[2]), time ? n(time[1]) : 0, time ? n(time[2]) : 0, time ? n(time[3]) : 0) : SENS.Y2K;
    } else if (b === undefined) this.ms = n(a) * 1000;
    else this.ms = SENS.stampOf(n(a) < 100 ? 2000 + n(a) : n(a), n(b), n(c), n(d), n(e), n(f));
    this.f = SENS.fields(this.ms);
  }
  static at(ms) { return new DateTime(null, { ms: Math.floor(ms / 1000) * 1000 }); }
  year() { return this.f.y; }
  month() { return this.f.mo; }
  day() { return this.f.d; }
  hour() { return this.f.h; }
  minute() { return this.f.mi; }
  second() { return this.f.s; }
  dayOfTheWeek() { return this.f.dow; }
  twelveHour() { return this.f.h % 12 || 12; }
  isPM() { return this.f.h >= 12 ? 1 : 0; }
  unixtime() { return Math.floor(this.ms / 1000); }
  secondstime() { return Math.floor((this.ms - SENS.Y2K) / 1000); }
  isValid() { return this.f.y >= 2000 && this.f.y < 2100; }
  timestamp(kind) {
    const f = this.f, date = `${f.y}-${two(f.mo)}-${two(f.d)}`, time = `${two(f.h)}:${two(f.mi)}:${two(f.s)}`;
    return kind === 1 ? time : kind === 2 ? date : `${date}T${time}`;
  }
  // Fills a pattern such as "DD.MM.YYYY hh:mm:ss" in place and returns the text.
  toString(buffer) {
    const f = this.f, ap = /AP|ap/.test(cstr(buffer));
    const text = cstr(buffer).replace(/YYYY|YY|MMM|MM|DDD|DD|hh|mm|ss|AP|ap/g, (k) => ({
      YYYY: String(f.y), YY: two(f.y % 100), MMM: MONTHS[f.mo - 1], MM: two(f.mo), DDD: WEEKDAYS[f.dow], DD: two(f.d),
      hh: two(ap ? this.twelveHour() : f.h), mm: two(f.mi), ss: two(f.s), AP: f.h >= 12 ? 'PM' : 'AM', ap: f.h >= 12 ? 'pm' : 'am',
    })[k]);
    if (buffer && typeof buffer === 'object' && 'length' in buffer) {
      for (let i = 0; i < buffer.length; i++) buffer[i] = i < text.length && i < buffer.length - 1 ? text.charCodeAt(i) & 255 : 0;
    }
    return text;
  }
}

class RTC_DS3231 {
  constructor(rt) { this.rt = rt; this.begun = false; }
  chip() {
    if (!this.begun) { this.rt.host.warn('rtc-begin', 'The clock was used before rtc.begin() was called, so it answers nothing.'); return null; }
    const c = this.rt.wire.chip(0x68, 'ds3231', 'the DS3231 clock', 'An MPU6050 on the same bus has to move to 0x69: wire its AD0 pin to 3V3.');
    this.rt.wire.cost(3);
    return c;
  }
  begin() {
    this.rt.wire.begin();
    this.begun = true;
    return !!this.chip();
  }
  adjust(dt) { const c = this.chip(); if (c && dt) { c.dev.setTime(dt.ms, c.t); c.dev.clock.lost = false; } }
  now() { const c = this.chip(); this.rt.wire.cost(7); return c ? DateTime.at(c.dev.now(c.t)) : new DateTime(null); }
  lostPower() { const c = this.chip(); return c ? c.dev.clock.lost : false; }
  getTemperature() { return this.chip() ? 25.25 : 0; }
  // the square wave is picked by two bits; with the bit next to them set, the pin is an interrupt for the alarms
  writeSqwPinMode(mode) { const c = this.chip(); if (c) c.dev.ctrl = (c.dev.ctrl & ~0x1C) | (Math.trunc(mode) & 0x1C); }
  readSqwPinMode() { const c = this.chip(); if (!c) return 0x1C; return c.dev.ctrl & 0x04 ? 0x1C : c.dev.ctrl & 0x18; }
  setAlarm1(dt, mode) {
    const c = this.chip();
    if (!c || !dt) return false;
    if (!(c.dev.ctrl & 0x04)) { this.rt.host.warn('rtc-alarm-sqw', 'rtc.setAlarm1() did nothing: the SQW pin is set to a square wave. An alarm needs rtc.writeSqwPinMode(DS3231_OFF) first.'); return false; }
    const bcd = (n) => (Math.floor(n / 10) << 4) | (n % 10), f = dt.f, day = mode & 0x10;
    c.dev.alarm.set([bcd(f.s) | ((mode & 1) << 7), bcd(f.mi) | ((mode & 2) << 6), bcd(f.h) | ((mode & 4) << 5), (day ? f.dow || 7 : bcd(f.d)) | ((mode & 8) << 4) | (day << 2)], 0);
    c.dev.ctrl |= 1;
    return true;
  }
  setAlarm2(dt, mode) {
    const c = this.chip();
    if (!c || !dt) return false;
    if (!(c.dev.ctrl & 0x04)) { this.rt.host.warn('rtc-alarm-sqw', 'rtc.setAlarm2() did nothing: the SQW pin is set to a square wave. An alarm needs rtc.writeSqwPinMode(DS3231_OFF) first.'); return false; }
    const bcd = (n) => (Math.floor(n / 10) << 4) | (n % 10), f = dt.f, day = mode & 8;
    c.dev.alarm.set([bcd(f.mi) | ((mode & 1) << 7), bcd(f.h) | ((mode & 2) << 6), (day ? f.dow || 7 : bcd(f.d)) | ((mode & 4) << 5) | (day << 3)], 4);
    c.dev.ctrl |= 2;
    return true;
  }
  disableAlarm(n) { const c = this.chip(); if (c) c.dev.ctrl &= ~((1 << (Math.trunc(n) - 1)) & 3); }
  clearAlarm(n) { const c = this.chip(); if (c) { c.dev.frame(c.t); c.dev.flags &= ~(1 << (Math.trunc(n) - 1)); this.rt.changed(true); } }
  alarmFired(n) { const c = this.chip(); if (!c) return false; c.dev.frame(c.t); return !!((c.dev.flags >> (Math.trunc(n) - 1)) & 1); }
  enable32K() { const c = this.chip(); if (c) c.dev.en32k = true; }
  disable32K() { const c = this.chip(); if (c) c.dev.en32k = false; }
  isEnabled32K() { const c = this.chip(); return c ? c.dev.en32k : false; }
}

/* ------------------------------------------------------------------ */
/* Keypad: rows and columns of keys                                   */
/* ------------------------------------------------------------------ */

const KEY_IDLE = 0, KEY_PRESSED = 1, KEY_HOLD = 2, KEY_RELEASED = 3;

// The Keypad library. It finds a key the way the real one does: every column in turn is
// pulled LOW for a moment while the rows, held HIGH by their pull-ups, are read. The key
// that joins a row to that column shows as LOW. The pins do this on the bench, so the
// Scope shows the scan and a sketch that scans by hand reads the same.
class Keypad {
  constructor(rt, map, rowPins, colPins, rows, cols) {
    this.rt = rt;
    this.nr = Math.max(0, Math.trunc(rows) || 0);
    this.nc = Math.max(0, Math.trunc(cols) || 0);
    this.map = map;
    const pins = (a, n) => (a && typeof a === 'object' && 'length' in a ? Array.from(a).slice(0, n).map((x) => Math.trunc(x)) : []);
    this.rowPins = pins(rowPins, this.nr);
    this.colPins = pins(colPins, this.nc);
    this.debounce = 10; this.holdTime = 500;         // milliseconds
    this.lastScan = -Infinity;
    this.key = 0; this.state = KEY_IDLE; this.changed = false; this.holdAt = 0;
    this.listener = null;
    this.ready = false;
  }
  // what is printed on the key in row r, column c: a list of rows, or one list for all
  charAt(r, c) {
    const m = this.map;
    if (!m || typeof m !== 'object') return 0;
    const row = m[r];
    const v = row !== null && typeof row === 'object' ? row[c] : m[r * this.nc + c];
    return typeof v === 'string' ? v.charCodeAt(0) || 0 : Math.trunc(v) || 0;
  }
  // One pass over the columns. Returns the first key that is down, or 0.
  scan() {
    const rt = this.rt, F = rt.f;
    if (!this.ready) {
      this.ready = true;
      if (this.rowPins.length < this.nr || this.colPins.length < this.nc) rt.host.warn('keypad-pins', `The keypad was made for ${this.nr} rows and ${this.nc} columns, but its pin arrays hold ${this.rowPins.length} and ${this.colPins.length} numbers.`);
    }
    for (const r of this.rowPins) if (!rt.pins[r] || rt.pins[r].mode !== 'pu') F.pinMode(r, 5);
    let found = 0;
    this.colPins.forEach((pin, c) => {
      F.pinMode(pin, 3);
      F.digitalWrite(pin, 0);
      this.rowPins.forEach((r, i) => { if (!found && rt.pins[r] && !F.digitalRead(r)) found = this.charAt(i, c); });
      F.digitalWrite(pin, 1);
      F.pinMode(pin, 1);
    });
    rt.t += 40;
    return found;
  }
  *to(state) {
    this.state = state;
    this.changed = true;
    if (this.listener) yield* this.listener(this.key);
  }
  // Looks at the keys, at most once in every debounce time, and moves the one key it
  // follows through IDLE, PRESSED, HOLD and RELEASED.
  *update() {
    const now = this.rt.t / 1000;
    if (now - this.lastScan < this.debounce) return false;
    this.lastScan = now;
    this.changed = false;
    const cur = this.scan();
    switch (this.state) {
      case KEY_IDLE: if (cur) { this.key = cur; this.holdAt = now + this.holdTime; yield* this.to(KEY_PRESSED); } break;
      case KEY_PRESSED:
        if (cur !== this.key) yield* this.to(KEY_RELEASED);
        else if (now >= this.holdAt) yield* this.to(KEY_HOLD);
        break;
      case KEY_HOLD: if (cur !== this.key) yield* this.to(KEY_RELEASED); break;
      default: yield* this.to(KEY_IDLE);
    }
    return this.changed;
  }
  *getKey() { return (yield* this.update()) && this.state === KEY_PRESSED ? this.key : 0; }
  *getKeys() { return yield* this.update(); }
  *waitForKey() {
    for (;;) {
      const k = yield* this.getKey();
      if (k) return k;
      yield* this.rt.sleepUntil(this.rt.t + 1000);
    }
  }
  getState() { return this.state; }
  keyStateChanged() { return this.changed; }
  isPressed(ch) { return this.changed && this.state === KEY_PRESSED && this.key === (typeof ch === 'string' ? ch.charCodeAt(0) : Math.trunc(ch)); }
  setDebounceTime(ms) { this.debounce = Math.max(1, Math.trunc(ms) || 0); }
  setHoldTime(ms) { this.holdTime = Math.max(0, Math.trunc(ms) || 0); }
  addEventListener(fn) { this.listener = typeof fn === 'function' ? fn : null; }
}

/* ------------------------------------------------------------------ */
/* TM1637: four 7-segment digits on two wires                         */
/* ------------------------------------------------------------------ */

// which segments make a digit: bit 0 is segment A, bit 6 is G
const TM_DIGITS = [0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07, 0x7F, 0x6F, 0x77, 0x7C, 0x39, 0x5E, 0x79, 0x71];

// The TM1637Display library. What it sends is kept as the picture in the chip: a byte of
// segments for every digit and a brightness. The part looks at the wiring and shows it.
class TM1637Display {
  constructor(rt, clk, dio, bitDelay) {
    this.rt = rt;
    this.clk = clk === undefined ? -1 : Math.trunc(clk);
    this.dio = dio === undefined ? -1 : Math.trunc(dio);
    this.bitDelay = bitDelay === undefined ? 100 : Math.max(1, Number(bitDelay) || 100);
    this.level = 7; this.lit = true;            // what setBrightness() last asked for
    this.m = { kind: 'tm1637', seg: new Uint8Array(6), bright: 7, on: false, seq: 0 };
    rt.tms.push(this);
    // both lines are let go: the resistors of the module hold them HIGH
    for (const n of [this.clk, this.dio]) { const p = rt.pins[n]; if (p) { if (!p.used) { p.used = true; rt.used.push(n); } p.mode = 'in'; p.pwm = null; } }
    rt.changed(true);
  }
  setBrightness(level, on) { this.level = Math.trunc(level) & 7; this.lit = on === undefined ? true : !!on; }
  encodeDigit(d) { return TM_DIGITS[Math.trunc(d) & 15]; }
  setSegments(data, length, pos) {
    const rt = this.rt, m = this.m;
    pos = pos === undefined ? 0 : Math.trunc(pos);
    const n = length === undefined ? 4 : Math.trunc(length);
    for (let i = 0; i < n; i++) if (pos + i >= 0 && pos + i < m.seg.length) m.seg[pos + i] = (data && data[i]) & 255;
    m.bright = this.level; m.on = this.lit;
    m.seq++;
    // three commands and the bytes of the digits, nine clock pulses each
    rt.t += (3 + Math.max(0, n)) * 9 * 2 * this.bitDelay + 6 * this.bitDelay;
    if (!rt.pins[this.clk] || !rt.pins[this.dio]) rt.host.warn(`tm-pins-${this.clk}-${this.dio}`, `TM1637Display display(${this.clk}, ${this.dio}) names a pin this board does not have.`);
    else if (!rt.host.partsOn('tm1637', 'CLK', this.clk).length) {
      rt.host.warn(`tm-missing-${this.clk}`, `The sketch sends digits to a display on GPIO${this.clk}, but no powered 4-digit display has its CLK pin there. Check VCC, GND, CLK to GPIO${this.clk} and DIO to GPIO${this.dio}.`);
    }
  }
  clear() { this.setSegments([0, 0, 0, 0]); }
  showNumberDec(num, zero, length, pos) { this.showNumberDecEx(num, 0, zero, length, pos); }
  showNumberDecEx(num, dots, zero, length, pos) { this.showBase(num < 0 ? -10 : 10, Math.abs(Math.trunc(num) || 0), dots, zero, length, pos); }
  showNumberHexEx(num, dots, zero, length, pos) { this.showBase(16, Math.trunc(num) & 0xFFFF, dots, zero, length, pos); }
  showBase(base, num, dots, zero, length, pos) {
    let negative = false;
    if (base < 0) { base = -base; negative = true; }
    length = length === undefined ? 4 : Math.max(0, Math.min(4, Math.trunc(length)));
    dots = Math.trunc(dots) || 0;
    const digits = [0, 0, 0, 0];
    if (num === 0 && !zero) digits[length - 1] = TM_DIGITS[0];
    else {
      for (let i = length - 1; i >= 0; i--) {
        const digit = num % base;
        digits[i] = digit === 0 && num === 0 && !zero ? 0 : TM_DIGITS[digit];
        if (digit === 0 && num === 0 && negative) { digits[i] = 0x40; negative = false; }
        num = Math.trunc(num / base);
      }
    }
    // a bit of `dots` for every digit, the highest for the first: 0x40 is the colon of a clock display
    if (dots) for (let i = 0; i < 4; i++) { digits[i] |= dots & 0x80; dots <<= 1; }
    this.setSegments(digits, length, pos);
  }
}

/* ------------------------------------------------------------------ */
/* Stepper: four coils, one after the other                           */
/* ------------------------------------------------------------------ */

const STEP_4 = [[1, 0, 1, 0], [0, 1, 1, 0], [0, 1, 0, 1], [1, 0, 0, 1]];
const STEP_2 = [[0, 1], [1, 1], [1, 0], [0, 0]];

// The Stepper library of Arduino. It only switches its pins in the right order and waits
// in between; whether a motor follows is up to the motor on the bench.
class Stepper {
  constructor(rt, steps, p1, p2, p3, p4) {
    this.rt = rt;
    this.steps = Math.max(1, Math.trunc(steps) || 1);
    this.pins = [p1, p2, p3, p4].filter((p) => p !== undefined).map((p) => Math.trunc(p));
    this.delayUs = 0;
    this.n = 0;
    this.last = 0;
    for (const p of this.pins) rt.f.pinMode(p, 3);
  }
  setSpeed(rpm) { rpm = Number(rpm); this.delayUs = rpm > 0 ? 60e6 / this.steps / rpm : 0; }
  version() { return 5; }
  *step(count) {
    const rt = this.rt;
    count = Math.trunc(count) || 0;
    if (!this.delayUs && count) rt.host.warn('stepper-speed', 'step() was called before setSpeed(), so the steps follow each other with no pause at all. No motor turns that fast: call setSpeed() first, for example motor.setSpeed(10) for ten turns a minute.');
    const table = this.pins.length === 2 ? STEP_2 : STEP_4;
    for (let left = Math.abs(count); left > 0; left--) {
      const due = this.last + this.delayUs;
      if (rt.t < due) yield* rt.sleepUntil(due);
      else if (rt.tick()) yield;
      this.last = rt.t;
      this.n = (this.n + (count > 0 ? 1 : this.steps - 1)) % this.steps;
      table[this.n % 4].forEach((v, i) => { if (this.pins[i] !== undefined) rt.f.digitalWrite(this.pins[i], v); });
    }
  }
}

// AccelStepper: a stepper that speeds up and slows down, and does not hold the sketch up.
// loop() calls run() as often as it can, and run() makes at most one step when one is due.
// The arithmetic is the library's own (an approximation by David Austin that needs no
// square root for every step), so speeds and step times are the ones of the real thing.
const ACCEL_STEP4 = [0b0101, 0b0110, 0b1010, 0b1001];
const ACCEL_STEP8 = [0b0001, 0b0101, 0b0100, 0b0110, 0b0010, 0b1010, 0b1000, 0b1001];
const ACCEL_STEP2 = [0b10, 0b11, 0b01, 0b00];
const ACCEL_STEP3 = [0b100, 0b001, 0b010];
const ACCEL_STEP6 = [0b100, 0b101, 0b001, 0b011, 0b010, 0b110];
class AccelStepper {
  constructor(rt, kind, p1, p2, p3, p4, enable) {
    this.rt = rt;
    this.kind = kind === undefined ? 4 : Math.trunc(kind);
    const count = { 1: 2, 2: 2, 3: 3, 4: 4, 6: 3, 8: 4 }[this.kind] || 0;
    this.pins = [p1 === undefined ? 2 : p1, p2 === undefined ? 3 : p2, p3 === undefined ? 4 : p3, p4 === undefined ? 5 : p4].slice(0, count).map((p) => Math.trunc(p));
    this.inverted = [false, false, false, false];
    this.enablePin = -1; this.enableInverted = false;
    this.pos = 0; this.target = 0;
    this.v = 0;                 // steps a second, negative: anticlockwise
    this.vmax = 0; this.a = 0;
    this.interval = 0;          // microseconds between two steps; 0: standing
    this.lastStep = 0;
    this.pulse = 1;
    this.n = 0; this.c0 = 0; this.cn = 0; this.cmin = 1;
    this.cw = false;
    if (!count) rt.host.warn('accel-kind', `AccelStepper(${this.kind}, ...) names no kind of motor this bench knows. For the 28BYJ-48 use AccelStepper::HALF4WIRE or AccelStepper::FULL4WIRE.`);
    if (enable === undefined || enable) this.enableOutputs();
    this.setAcceleration(1);
    this.setMaxSpeed(1);
  }
  write(mask) {
    this.pins.forEach((pin, i) => this.rt.f.digitalWrite(pin, ((mask >> i) & 1) ^ (this.inverted[i] ? 1 : 0)));
  }
  step(n) {
    const at = (table) => table[((n % table.length) + table.length) % table.length];
    switch (this.kind) {
      case 1: {
        // a driver with a step and a direction input: one short pulse for every step
        const dir = this.cw ? 0b10 : 0;
        this.write(dir); this.write(dir | 1);
        this.rt.t += this.pulse;
        this.write(dir);
        break;
      }
      case 2: this.write(at(ACCEL_STEP2)); break;
      case 3: this.write(at(ACCEL_STEP3)); break;
      case 4: this.write(at(ACCEL_STEP4)); break;
      case 6: this.write(at(ACCEL_STEP6)); break;
      case 8: this.write(at(ACCEL_STEP8)); break;
      default:
    }
  }
  distanceToGo() { return this.target - this.pos; }
  targetPosition() { return this.target; }
  currentPosition() { return this.pos; }
  setCurrentPosition(p) { this.target = this.pos = Math.trunc(p) || 0; this.n = 0; this.interval = 0; this.v = 0; }
  speed() { return this.v; }
  maxSpeed() { return this.vmax; }
  acceleration() { return this.a; }
  isRunning() { return !(this.v === 0 && this.target === this.pos); }
  moveTo(p) {
    p = Math.trunc(p) || 0;
    if (this.target !== p) { this.target = p; this.compute(); }
  }
  move(d) { this.moveTo(this.pos + (Math.trunc(d) || 0)); }
  // the time to the next step, from where the motor is on its ramp
  compute() {
    const dist = this.distanceToGo();
    const toStop = Math.trunc((this.v * this.v) / (2 * this.a));
    if (dist === 0 && toStop <= 1) { this.interval = 0; this.v = 0; this.n = 0; return; }
    if (dist > 0) {
      if (this.n > 0) { if (toStop >= dist || !this.cw) this.n = -toStop; }
      else if (this.n < 0) { if (toStop < dist && this.cw) this.n = -this.n; }
    } else if (dist < 0) {
      if (this.n > 0) { if (toStop >= -dist || this.cw) this.n = -toStop; }
      else if (this.n < 0) { if (toStop < -dist && !this.cw) this.n = -this.n; }
    }
    if (this.n === 0) { this.cn = this.c0; this.cw = dist > 0; }
    else { this.cn -= (2 * this.cn) / (4 * this.n + 1); this.cn = Math.max(this.cn, this.cmin); }
    this.n++;
    this.interval = this.cn;
    this.v = 1e6 / this.cn;
    if (!this.cw) this.v = -this.v;
  }
  setMaxSpeed(v) {
    v = Math.abs(Number(v) || 0);
    if (!v || this.vmax === v) return;
    this.vmax = v;
    this.cmin = 1e6 / v;
    if (this.n > 0) { this.n = Math.trunc((this.v * this.v) / (2 * this.a)); this.compute(); }
  }
  setAcceleration(a) {
    a = Math.abs(Number(a) || 0);
    if (!a || this.a === a) return;
    this.n = this.a ? this.n * (this.a / a) : this.n;
    this.c0 = 0.676 * Math.sqrt(2 / a) * 1e6;
    this.a = a;
    this.compute();
  }
  setSpeed(v) {
    v = Number(v) || 0;
    if (v === this.v) return;
    if (Math.abs(v) > this.vmax) this.rt.host.warn('accel-max', `setSpeed(${v}) is more than the ${this.vmax} steps a second that setMaxSpeed() allows, so the motor goes ${this.vmax}. Call setMaxSpeed() first, with the larger number.`);
    v = Math.max(-this.vmax, Math.min(this.vmax, v));
    if (v === 0) this.interval = 0;
    else { this.interval = Math.abs(1e6 / v); this.cw = v > 0; }
    this.v = v;
  }
  // one step if one is due, at the speed that is set
  runSpeed() {
    if (!this.interval) return false;
    const now = this.rt.t;
    if (now - this.lastStep < this.interval) return false;
    this.pos += this.cw ? 1 : -1;
    this.step(this.pos);
    this.lastStep = now;
    return true;
  }
  run() {
    if (this.runSpeed()) this.compute();
    return this.v !== 0 || this.distanceToGo() !== 0;
  }
  runSpeedToPosition() {
    if (this.target === this.pos) return false;
    this.cw = this.target > this.pos;
    return this.runSpeed();
  }
  // The two that wait. They sleep to the moment of the next step, where the library spins.
  *runToPosition() {
    const rt = this.rt;
    while (this.run()) {
      const due = this.lastStep + this.interval;
      if (this.interval && rt.t < due) yield* rt.sleepUntil(due);
      else if (rt.tick()) yield;
    }
  }
  *runToNewPosition(p) { this.moveTo(p); yield* this.runToPosition(); }
  stop() {
    if (this.v === 0) return;
    const toStop = Math.trunc((this.v * this.v) / (2 * this.a)) + 1;
    this.move(this.v > 0 ? toStop : -toStop);
  }
  enableOutputs() {
    for (const pin of this.pins) this.rt.f.pinMode(pin, 3);
    if (this.enablePin >= 0) { this.rt.f.pinMode(this.enablePin, 3); this.rt.f.digitalWrite(this.enablePin, this.enableInverted ? 0 : 1); }
  }
  disableOutputs() {
    this.write(0);
    if (this.enablePin >= 0) { this.rt.f.pinMode(this.enablePin, 3); this.rt.f.digitalWrite(this.enablePin, this.enableInverted ? 1 : 0); }
  }
  setMinPulseWidth(us) { this.pulse = Math.max(0, Math.trunc(us) || 0); }
  setEnablePin(pin) {
    this.enablePin = pin === undefined || pin === 0xff ? -1 : Math.trunc(pin);
    if (this.enablePin >= 0) { this.rt.f.pinMode(this.enablePin, 3); this.rt.f.digitalWrite(this.enablePin, this.enableInverted ? 0 : 1); }
  }
  // (direction, step, enable) for a driver, (pin1, pin2, pin3, pin4, enable) for coils
  setPinsInverted(a, b, c, d, e) {
    if (d === undefined && e === undefined) { this.inverted[0] = !!b; this.inverted[1] = !!a; this.enableInverted = !!c; }
    else { this.inverted = [!!a, !!b, !!c, !!d]; this.enableInverted = !!e; }
  }
}

/* ------------------------------------------------------------------ */
/* LedControl: MAX7219 LED matrices                                   */
/* ------------------------------------------------------------------ */

// The library clocks its 16 bits out through the three pins with digitalWrite(), as the
// real one does, and the MAX7219 on the bench takes them in edge by edge. Device 0 is the
// module wired to the board; the others follow it on its DOUT.
const LC_DIGITS = [0x7E, 0x30, 0x6D, 0x79, 0x33, 0x5B, 0x5F, 0x70, 0x7F, 0x7B, 0x77, 0x1F, 0x0D, 0x3D, 0x4F, 0x47];
const LC_CHARS = { '-': 0x01, ' ': 0x00, '_': 0x08, '.': 0x80, H: 0x37, h: 0x17, L: 0x0E, l: 0x0E, P: 0x67, p: 0x67, E: 0x4F, e: 0x4F, A: 0x77, a: 0x77, B: 0x1F, b: 0x1F, C: 0x4E, c: 0x0D, D: 0x3D, d: 0x3D, F: 0x47, f: 0x47 };

class LedControl {
  constructor(rt, data, clk, cs, count) {
    this.rt = rt;
    this.data = data === undefined ? -1 : Math.trunc(data);
    this.clk = clk === undefined ? -1 : Math.trunc(clk);
    this.cs = cs === undefined ? -1 : Math.trunc(cs);
    this.count = Math.max(1, Math.min(8, count === undefined ? 1 : Math.trunc(count) || 1));
    this.status = new Uint8Array(64);
    this.checked = false;
    if (![this.data, this.clk, this.cs].every((n) => rt.pins[n])) {
      rt.host.warn('lc-pins', `LedControl(${this.data}, ${this.clk}, ${this.cs}, ...) names a pin this board does not have. The three numbers are the GPIOs of DIN, CLK and CS.`);
      this.dead = true;
      return;
    }
    for (const n of [this.data, this.clk, this.cs]) rt.f.pinMode(n, 3);
    rt.f.digitalWrite(this.cs, 1);
    // every chip wakes up the same way: test off, all eight rows, no digit decoding, dark, asleep
    for (let i = 0; i < this.count; i++) {
      this.send(i, 15, 0);
      this.send(i, 11, 7);
      this.send(i, 9, 0);
      for (let r = 0; r < 8; r++) this.send(i, r + 1, 0);
      this.send(i, 12, 0);
    }
  }
  // One register of one device. The other devices of the chain get a "nothing" in passing.
  send(addr, op, value) {
    if (this.dead) return;
    const rt = this.rt, F = rt.f;
    F.digitalWrite(this.cs, 0);
    for (let i = this.count - 1; i >= 0; i--) {
      F.shiftOut(this.data, this.clk, 1, i === addr ? op : 0);
      F.shiftOut(this.data, this.clk, 1, i === addr ? value : 0);
    }
    F.digitalWrite(this.cs, 1);
    rt.t += 30 * this.count;
  }
  // called by what the sketch asks for, so that a missing display is told once
  ok(addr) {
    if (this.dead) return false;
    if (!this.checked) {
      this.checked = true;
      if (!this.rt.host.partsOn('max7219', 'CLK', this.clk).length) {
        this.rt.host.warn(`lc-missing-${this.clk}`, `The sketch sends to an LED matrix on GPIO${this.clk}, but no powered MAX7219 has its CLK pin there. Check VCC to VIN, GND, DIN to GPIO${this.data}, CLK to GPIO${this.clk} and CS to GPIO${this.cs}.`);
      }
    }
    addr = Math.trunc(addr);
    return addr >= 0 && addr < this.count;
  }
  getDeviceCount() { return this.count; }
  shutdown(addr, off) { if (this.ok(addr)) this.send(Math.trunc(addr), 12, off ? 0 : 1); }
  setScanLimit(addr, limit) { limit = Math.trunc(limit); if (this.ok(addr) && limit >= 0 && limit < 8) this.send(Math.trunc(addr), 11, limit); }
  setIntensity(addr, level) { level = Math.trunc(level); if (this.ok(addr) && level >= 0 && level < 16) this.send(Math.trunc(addr), 10, level); }
  clearDisplay(addr) {
    if (!this.ok(addr)) return;
    addr = Math.trunc(addr);
    for (let r = 0; r < 8; r++) { this.status[addr * 8 + r] = 0; this.send(addr, r + 1, 0); }
  }
  setLed(addr, row, col, on) {
    row = Math.trunc(row); col = Math.trunc(col);
    if (!this.ok(addr) || row < 0 || row > 7 || col < 0 || col > 7) return;
    addr = Math.trunc(addr);
    const at = addr * 8 + row, bit = 0x80 >> col;
    this.status[at] = on ? this.status[at] | bit : this.status[at] & ~bit;
    this.send(addr, row + 1, this.status[at]);
  }
  setRow(addr, row, value) {
    row = Math.trunc(row);
    if (!this.ok(addr) || row < 0 || row > 7) return;
    addr = Math.trunc(addr);
    this.status[addr * 8 + row] = value & 255;
    this.send(addr, row + 1, value & 255);
  }
  setColumn(addr, col, value) {
    col = Math.trunc(col);
    if (!this.ok(addr) || col < 0 || col > 7) return;
    for (let row = 0; row < 8; row++) this.setLed(addr, row, col, (value >> (7 - row)) & 1);
  }
  setDigit(addr, digit, value, dp) {
    value = Math.trunc(value);
    if (value < 0 || value > 15) return;
    this.setRow(addr, digit, LC_DIGITS[value] | (dp ? 0x80 : 0));
  }
  setChar(addr, digit, ch, dp) {
    const c = typeof ch === 'number' ? String.fromCharCode(ch) : String(ch)[0] || ' ';
    const seg = c >= '0' && c <= '9' ? LC_DIGITS[Number(c)] : LC_CHARS[c] || 0;
    this.setRow(addr, digit, seg | (dp ? 0x80 : 0));
  }
}

/* ------------------------------------------------------------------ */
/* IRremote: receiving and sending remote control codes                */
/* ------------------------------------------------------------------ */

// The receiver part pulls its OUT pin low while infrared light flashes, and it keeps the
// times of what it saw. The library reads a code out of those times (irCode in sensors.js),
// as the real one does out of what its timer measured: times that fit no protocol give
// UNKNOWN and a hash. Both ways of writing a sketch work: IRrecv with decode_results, and
// the IrReceiver object of version 3 and later.
// Sending is a GPIO that flashes at the carrier frequency for every mark; the bench hands
// that on to the IR LEDs it lights, and from there to every receiver.
const IR_UNKNOWN = 0;
const IR_REPEAT = 0xFFFFFFFF;        // what the old library reports while a key is held
const IR_FLAGS = { REPEAT: 1, AUTO_REPEAT: 2, PARITY_FAILED: 4, TOGGLE: 8, OVERFLOW: 0x40, MSB_FIRST: 0x80 };
const IR_SEND_PIN = 4;               // where the library sends when a sketch names no pin
const IR_TICK = 50;                  // rawbuf counts in steps of 50 µs
const irHex = (n) => '0x' + (Number(n) || 0).toString(16).toUpperCase();
const irById = (id) => Object.keys(PG.sensors.irCode.PROTOCOLS).find((k) => PG.sensors.irCode.PROTOCOLS[k].id === id) || null;
const irName = (id) => { const k = irById(id); return k ? PG.sensors.irCode.PROTOCOLS[k].name : 'UNKNOWN'; };

class IRrecv {
  constructor(rt, pin) {
    this.rt = rt;
    this.pin = pin === undefined ? -1 : Math.trunc(pin);
    this.on = false;
    this.since = 0;                  // bench time: frames that began before this are not for the sketch
    this.seen = new Map();           // receiver part -> the number of the last frame taken from it
    this.cur = null;                 // the frame decode() handed out and resume() has not let go
    this.again = 0;
    this.prev = null;                // the code before this one: a repeat is told by it
    this.decodedIRData = { protocol: 0, address: 0, command: 0, extra: 0, numberOfBits: 0, flags: 0, decodedRawData: 0 };
    this.results = LIB_STRUCTS.decode_results();
  }
  begin(pin) { if (pin !== undefined) this.pin = Math.trunc(pin); this.enableIRIn(); }
  enableIRIn() {
    const rt = this.rt;
    const p = rt.pin(this.pin, 'the IR receiver');
    if (!p) return;
    rt.f.pinMode(this.pin, 1);
    this.start();
  }
  start() { this.on = true; this.cur = null; this.since = this.rt.host.benchTime(); }
  stop() { this.on = false; }
  disableIRIn() { this.on = false; }
  end() { this.on = false; }
  blink13() {}
  isIdle() { return !this.reading(); }
  resume() { this.cur = null; this.again = 0; this.since = Math.max(this.since, this.rt.host.benchTime()); }
  receivers() { return this.rt.host.partsOn('irrecv', 'OUT', this.pin); }
  reading() { return this.receivers().some((part) => !!this.rt.host.stateOf(part).open); }
  // The next frame that is over by now, from any receiver whose OUT is on the pin.
  take() {
    const rt = this.rt, now = rt.host.benchTime();
    const parts = this.receivers();
    if (!parts.length) {
      rt.host.warn(`ir-missing-${this.pin}`, `The sketch listens for a remote control on GPIO${this.pin}, but no powered IR receiver has its OUT pin there. Check VCC to 3V3, GND, and OUT to GPIO${this.pin}.`);
      return null;
    }
    let best = null;
    for (const part of parts) {
      const s = rt.host.stateOf(part);
      PG.parts.DEFS.irrecv.close(s, now);
      for (const f of s.frames) {
        if (f.n <= (this.seen.get(part.id) || 0)) continue;
        // what came while the sketch was not listening is gone
        if (f.t0 < this.since) { this.seen.set(part.id, f.n); continue; }
        if (!best || f.t0 < best.f.t0) best = { f, part };
      }
    }
    if (!best) return null;
    this.seen.set(best.part.id, best.f.n);
    return best.f;
  }
  decode(results) {
    const rt = this.rt;
    if (!this.on) {
      rt.host.warn('ir-begin', 'decode() was called before the receiver was started. Call IrReceiver.begin(pin) or irrecv.enableIRIn() in setup().');
      return false;
    }
    if (this.cur) {
      // not let go with resume(): the receiver stands still and has the same frame again
      if (++this.again === 3) rt.host.warn('ir-resume', 'decode() gave a code, and resume() was never called after it. The receiver stops after every code until resume() lets it listen again, so the sketch gets the same code over and over.');
    } else {
      const fr = this.take();
      if (!fr) return false;
      this.cur = fr;
      this.read(fr);
    }
    const d = this.decodedIRData;
    const r = unbox(results) || this.results;
    const fr = this.cur, f = this.frame;
    r.decode_type = d.protocol;
    r.value = !f ? d.decodedRawData : f.short ? IR_REPEAT : PG.sensors.irCode.value(f);
    // the old library did not count the start bits of RC5 and RC6
    r.bits = d.numberOfBits - (!f ? 0 : f.protocol === 'rc5' ? 2 : f.protocol === 'rc6' ? 1 : 0);
    r.address = d.address; r.command = d.command;
    r.isRepeat = !!(d.flags & IR_FLAGS.REPEAT);
    r.rawlen = fr.raw.length + 1;
    r.rawbuf = Uint16Array.from([0, ...fr.raw.map((us) => Math.round(us / IR_TICK))]);
    r.overflow = !!fr.overflow;
    return true;
  }
  // Works out the code of a frame from its times, and whether it is the one before again.
  read(fr) {
    const C = PG.sensors.irCode, d = this.decodedIRData, prev = this.prev;
    const f = C.decode(fr.raw);
    this.frame = f;
    d.extra = 0;
    d.flags = fr.overflow ? IR_FLAGS.OVERFLOW : 0;
    if (!f) {
      d.protocol = IR_UNKNOWN; d.address = 0; d.command = 0;
      d.numberOfBits = (fr.raw.length + 1) >> 1;
      d.decodedRawData = C.hash(fr.raw);
      this.prev = null;
      return;
    }
    const gap = prev ? fr.t0 - prev.t1 : Infinity;
    if (f.short) {
      // "still down": it carries no code, so it stands for the one before
      const of = prev && gap < 200000 && (prev.protocol === 'nec' || prev.protocol === 'onkyo' || prev.protocol === 'lg') ? prev : { protocol: 'nec', address: 0, command: 0 };
      d.protocol = C.PROTOCOLS[of.protocol].id; d.address = of.address; d.command = of.command;
      d.numberOfBits = 0; d.decodedRawData = 0; d.flags |= IR_FLAGS.REPEAT;
      if (prev) prev.t1 = fr.t1;
      return;
    }
    d.protocol = C.PROTOCOLS[f.protocol].id;
    d.address = f.address; d.command = f.command; d.extra = f.extra || 0;
    d.numberOfBits = f.bits;
    d.decodedRawData = C.rawData(f);
    const same = prev && prev.protocol === f.protocol && prev.address === f.address && prev.command === f.command && prev.toggle === f.toggle;
    if (f.repeat || (same && gap < C.PROTOCOLS[f.protocol].period)) d.flags |= IR_FLAGS.REPEAT;
    if (f.parity) d.flags |= IR_FLAGS.PARITY_FAILED;
    if (f.toggle) d.flags |= IR_FLAGS.TOGGLE;
    if (f.msb) d.flags |= IR_FLAGS.MSB_FIRST;
    this.prev = { protocol: f.protocol, address: f.address, command: f.command, toggle: f.toggle, t1: fr.t1 };
  }
  getProtocolString() { return irName(this.decodedIRData.protocol); }
  line() {
    const d = this.decodedIRData;
    if (d.protocol === IR_UNKNOWN) return `Protocol=UNKNOWN Hash=${irHex(d.decodedRawData)} ${d.numberOfBits} bits (incl. gap and start) received`;
    let out = `Protocol=${irName(d.protocol)} Address=${irHex(d.address)}, Command=${irHex(d.command)}`;
    if (d.extra) out += `, Extra=${irHex(d.extra)}`;
    if (d.flags & IR_FLAGS.PARITY_FAILED) out += ', Parity fail';
    if (d.flags & IR_FLAGS.TOGGLE) out += ', Toggle=1';
    if (d.flags & IR_FLAGS.REPEAT) out += ', Repeat';
    if (d.numberOfBits) out += `, Raw-Data=${irHex(d.decodedRawData)}, ${d.numberOfBits} bits, ${d.flags & IR_FLAGS.MSB_FIRST ? 'MSB' : 'LSB'} first`;
    return out;
  }
  printIRResultShort() { this.rt.serial.println(this.line()); }
  printIRResultMinimal() { const d = this.decodedIRData; this.rt.serial.print(`P=${d.protocol} A=${irHex(d.address)} C=${irHex(d.command)}${d.flags & IR_FLAGS.REPEAT ? ' R' : ''}`); }
  // how a sketch would send the same code
  usage() {
    const d = this.decodedIRData, k = irById(d.protocol);
    if (!k) return `IrSender.sendRaw(rawData, ${this.cur ? this.cur.raw.length : 0}, 38);`;
    const fn = { nec: 'sendNEC', onkyo: 'sendOnkyo', samsung: 'sendSamsung', lg: 'sendLG', jvc: 'sendJVC', panasonic: 'sendPanasonic', kaseikyo: 'sendKaseikyo', sony: 'sendSony', rc5: 'sendRC5', rc6: 'sendRC6' }[k];
    const tail = k === 'sony' ? `, ${d.numberOfBits || 12}` : k === 'kaseikyo' ? `, ${irHex(d.extra)}` : '';
    return `IrSender.${fn}(${irHex(d.address)}, ${irHex(d.command)}, <numberOfRepeats>${tail});`;
  }
  printIRSendUsage() { this.rt.serial.println('Send with: ' + this.usage()); }
  // the times themselves, mark and space in turn
  printIRResultRawFormatted(out, micros) {
    const raw = this.cur ? this.cur.raw : [];
    const unit = micros === false || micros === 0 ? IR_TICK : 1;
    const ser = this.rt.serial;
    ser.println(`rawData[${raw.length + 1}]:`);
    for (let i = 0; i < raw.length; i += 2) {
      const cell = (v, sign) => (sign + Math.round(v / unit)).padStart(6, ' ');
      ser.print(cell(raw[i], '+') + (i + 1 < raw.length ? ',' + cell(raw[i + 1], '-') : ''));
      ser.print((i / 2) % 4 === 3 || i + 2 >= raw.length ? '\n' : '  ');
    }
  }
  compensateAndPrintIRResultAsCArray(out, micros) {
    const raw = this.cur ? this.cur.raw : [];
    const ticks = micros === false || micros === 0;
    this.rt.serial.println(`${ticks ? 'uint8_t rawTicks' : 'uint16_t rawData'}[${raw.length}] = {${raw.map((us) => (ticks ? Math.round(us / IR_TICK) : Math.round(us / 10) * 10)).join(',')}};  // ${this.line()}`);
  }
  printIRResultAsCVariables() {
    const d = this.decodedIRData;
    if (d.protocol === IR_UNKNOWN) return;
    const ser = this.rt.serial;
    ser.println(`uint16_t address = ${irHex(d.address)};`);
    ser.println(`uint16_t command = ${irHex(d.command)};`);
    ser.println(`uint64_t rawData = ${irHex(d.decodedRawData)};`);
  }
}

class IRsend {
  constructor(rt, pin) {
    this.rt = rt;
    this.pin = pin === undefined ? IR_SEND_PIN : Math.trunc(pin);
    this.khz = 38;
    this.ready = false;
    this.toggle = 0;
    this.checked = false;
  }
  // begin(), begin(pin) and begin(pin, ENABLE_LED_FEEDBACK, feedbackPin)
  begin(pin) { if (typeof pin === 'number') this.pin = Math.trunc(pin); this.setup(); }
  setSendPin(pin) { this.pin = Math.trunc(pin); this.ready = false; }
  setup() {
    const rt = this.rt;
    if (!rt.pin(this.pin, 'the IR LED')) return false;
    if (!this.ready) { rt.f.pinMode(this.pin, 3); rt.f.digitalWrite(this.pin, 0); this.ready = true; }
    return true;
  }
  enableIROut(khz) { this.khz = Math.max(1, Number(khz) || 38); this.setup(); }
  // The pin flashes at the carrier frequency, a third of the time on, or rests LOW.
  light(on) {
    const rt = this.rt, p = rt.pins[this.pin];
    if (on) {
      p.pwm = { freq: this.khz * 1000, res: 8, duty: 0.33, raw: 84, ir: true };
      p.mode = 'out'; p.dac = null;
      if (!rt.pwmPins.includes(this.pin)) rt.pwmPins.push(this.pin);
    } else { p.pwm = null; p.level = 0; }
    rt.changed(true);
  }
  *mark(us) {
    if (!this.setup()) return;
    this.light(true);
    yield* this.rt.sleepUntil(this.rt.t + Math.max(0, Number(us) || 0));
    this.light(false);
    if (!this.checked) {
      this.checked = true;
      if (!this.rt.host.irLeds(this.pin)) this.rt.host.warn(`ir-noled-${this.pin}`, `The sketch sends infrared on GPIO${this.pin}, but no IR LED lights up from that pin. Wire GPIO${this.pin} through a resistor (100 Ω) to the long leg of an IR LED, and its short leg to GND.`);
    }
  }
  *space(us) { yield* this.rt.sleepUntil(this.rt.t + Math.max(0, Number(us) || 0)); }
  *raw(list, khz) {
    this.enableIROut(khz);
    for (let i = 0; i < list.length; i++) { if (i % 2 === 0) yield* this.mark(list[i]); else yield* this.space(list[i]); }
  }
  // sendRaw(times, count, kHz): marks and spaces of the sketch's own making, in microseconds
  *sendRaw(buffer, count, khz) {
    const buf = unbox(buffer);
    if (!buf || buf.length === undefined) return;
    const n = Math.max(0, Math.min(buf.length, Math.trunc(count)));
    yield* this.raw(Array.from({ length: n }, (_, i) => Number(buf[i]) || 0), khz === undefined ? 38 : khz);
  }
  // One frame and then `repeats` more, each as far from the one before as the protocol says.
  *frames(f, repeats) {
    const C = PG.sensors.irCode, P = C.PROTOCOLS[f.protocol];
    const n = Math.max(0, Math.min(50, Math.trunc(Number(repeats) || 0)));
    for (let i = 0; i <= n; i++) {
      const t0 = this.rt.t;
      yield* this.raw(C.encode({ ...f, repeat: i > 0 }), P.khz);
      if (i < n) yield* this.rt.sleepUntil(Math.max(t0 + P.period, this.rt.t + C.GAP + 2000));
    }
  }
  // The old library took the bits as one number, first bit sent on the left: sendNEC(0xFFA25D, 32).
  *old(protocol, data, nbits, lead) {
    nbits = Math.max(1, Math.min(48, Math.trunc(nbits)));
    yield* this.frames({ protocol, sent: [...lead, ...PG.sensors.irCode.bits.msb((Number(data) >>> 0), nbits)] }, 0);
  }
  *sendNEC(address, command, repeats) {
    if (repeats === undefined) return yield* this.old('nec', address, command, []);
    yield* this.frames({ protocol: 'nec', address: address & 0xFFFF, command: command & 0xFF }, repeats);
  }
  *sendNECRaw(raw, repeats) { yield* this.frames({ protocol: 'nec', sent: PG.sensors.irCode.bits.lsb(Number(raw) >>> 0, 32) }, repeats); }
  *sendNECMSB(data, nbits) { yield* this.old('nec', data, nbits, []); }
  *sendNECRepeat() { yield* this.raw(PG.sensors.irCode.encode({ protocol: 'nec', repeat: true }), 38); }
  *sendOnkyo(address, command, repeats) { yield* this.frames({ protocol: 'onkyo', address: address & 0xFFFF, command: command & 0xFFFF }, repeats); }
  *sendSamsung(address, command, repeats) {
    if (repeats === undefined) return yield* this.old('samsung', address, command, []);
    yield* this.frames({ protocol: 'samsung', address: address & 0xFFFF, command: command & 0xFFFF }, repeats);
  }
  *sendLG(address, command, repeats) {
    if (repeats === undefined) return yield* this.old('lg', address, command, []);
    yield* this.frames({ protocol: 'lg', address: address & 0xFF, command: command & 0xFFFF }, repeats);
  }
  *sendJVC(address, command, repeats) { yield* this.frames({ protocol: 'jvc', address: address & 0xFF, command: command & 0xFF }, repeats); }
  *sendPanasonic(address, command, repeats) { yield* this.frames({ protocol: 'panasonic', address: address & 0xFFF, command: command & 0xFF }, repeats); }
  *sendKaseikyo(address, command, repeats, vendor) { yield* this.frames({ protocol: 'kaseikyo', address: address & 0xFFF, command: command & 0xFF, extra: vendor & 0xFFFF }, repeats); }
  *sendSony(address, command, repeats, bits) {
    if (repeats === undefined) return yield* this.old('sony', address, command, []);
    const n = bits === 15 || bits === 20 ? bits : 12;
    yield* this.frames({ protocol: 'sony', address: address & (2 ** (n - 7) - 1), command: command & 0x7F, bits: n }, repeats);
  }
  // RC5 and RC6 flip their toggle bit with every call, unless the sketch says not to.
  *sendRC5(address, command, repeats, autoToggle) {
    if (repeats === undefined) return yield* this.old('rc5', address, command, command <= 12 ? [1, 1] : [1]);
    if (autoToggle !== false && autoToggle !== 0) this.toggle ^= 1;
    yield* this.frames({ protocol: 'rc5', address: address & 0x1F, command: command & 0x7F, toggle: this.toggle }, repeats);
  }
  *sendRC6(address, command, repeats, autoToggle) {
    if (repeats === undefined) return yield* this.old('rc6', address, command, command <= 16 ? [1, 0, 0, 0, 0].slice(0, 21 - Math.trunc(command)) : [1]);
    if (autoToggle !== false && autoToggle !== 0) this.toggle ^= 1;
    yield* this.frames({ protocol: 'rc6', address: address & 0xFF, command: command & 0xFF, toggle: this.toggle }, repeats);
  }
  // write(&IrReceiver.decodedIRData, repeats) and write(protocol, address, command, repeats)
  *write(what, a, b, c) {
    const d = unbox(what);
    const o = d && typeof d === 'object' ? { id: d.protocol, address: d.address, command: d.command, extra: d.extra, bits: d.numberOfBits, repeats: a } : { id: what, address: a, command: b, repeats: c };
    const k = irById(Math.trunc(o.id));
    if (!k) { this.rt.host.warn('ir-write', 'IrSender.write() was given a protocol it cannot send. Codes that came in as UNKNOWN go out again with sendRaw().'); return 0; }
    if (k === 'rc5' || k === 'rc6') this.toggle ^= 1;
    yield* this.frames({ protocol: k, address: o.address, command: o.command, extra: o.extra || 0, bits: k === 'sony' ? o.bits || 12 : undefined, toggle: this.toggle }, o.repeats);
    return 1;
  }
}

/* ------------------------------------------------------------------ */
/* MFRC522: the RC522 RFID reader                                     */
/* ------------------------------------------------------------------ */

// As with the SD card, the bytes on the SPI wires are not modelled. The library looks for a
// powered reader whose pins are where it expects them, and then talks to the tag that lies
// on it (sensors.js). What a tag answers, and when it keeps silent, follows the real card:
// a tag that was read stays selected until it is halted, a halted tag does not answer the
// next request, and a block is only read or written after its sector was unlocked with a key.
const RFID_STATUS = { OK: 0, ERROR: 1, COLLISION: 2, TIMEOUT: 3, NO_ROOM: 4, INTERNAL_ERROR: 5, INVALID: 6, CRC_WRONG: 7, MIFARE_NACK: 0xFF };
const RFID_STATUS_NAMES = { 0: 'Success.', 1: 'Error in communication.', 2: 'Collission detected.', 3: 'Timeout in communication.', 4: 'A buffer is not big enough.', 5: 'Internal error in the code. Should not happen.', 6: 'Invalid argument.', 7: 'The CRC_A does not match.', 255: 'A MIFARE PICC responded with NAK.' };
const RFID_TYPES = { 0: 'Unknown type', 1: 'PICC compliant with ISO/IEC 14443-4', 2: 'PICC compliant with ISO/IEC 18092 (NFC)', 3: 'MIFARE Mini, 320 bytes', 4: 'MIFARE 1KB', 5: 'MIFARE 4KB', 6: 'MIFARE Ultralight or Ultralight C', 7: 'MIFARE Plus', 8: 'MIFARE DESFire', 9: 'MIFARE TNP3XXX', 255: 'SAK indicates UID is not complete.' };
const hex2 = (b) => (b & 255).toString(16).toUpperCase().padStart(2, '0');

class MFRC522 {
  constructor(rt, ss, rst) {
    this.rt = rt;
    this.ss = ss === undefined ? -1 : Math.trunc(ss);
    this.rst = rst === undefined ? -1 : Math.trunc(rst);
    this.begun = false;
    this.antenna = true;
    this.uid = { size: 0, uidByte: new Uint8Array(10), sak: 0 };
    // how far the talk with the tag on the reader has got: idle, ready (answered a request),
    // active (selected, its number read) or halt
    this.state = 'idle';
    this.tag = null;                 // the tag that state belongs to
    this.sector = -1;                // the sector that is unlocked; -1: none, the link is not encrypted
    rt.rfids.push(this);
  }
  bus() { const s = this.rt.spi; return { sck: s.sck, mosi: s.mosi, miso: s.miso }; }
  PCD_Init(ss, rst) {
    const rt = this.rt;
    if (ss !== undefined) this.ss = Math.trunc(ss);
    if (rst !== undefined) this.rst = Math.trunc(rst);
    const p = rt.pin(this.ss, 'MFRC522');
    if (!p) return;
    rt.f.pinMode(this.ss, 3); rt.f.digitalWrite(this.ss, 1);
    if (rt.pins[this.rst]) { rt.f.pinMode(this.rst, 3); rt.f.digitalWrite(this.rst, 1); }
    this.begun = true; this.antenna = true;
    this.state = 'idle'; this.tag = null; this.sector = -1;
    rt.t += 50000;
    rt.changed(true);
    if (!rt.spi.begun) rt.host.warn('rfid-spi', 'PCD_Init() was called before SPI.begin(). The MFRC522 library does not start the SPI bus itself, so the reader hears nothing. Call SPI.begin(); before PCD_Init().');
  }
  PCD_Reset() { this.state = 'idle'; this.sector = -1; this.rt.t += 50000; }
  PCD_AntennaOn() { this.antenna = true; }
  PCD_AntennaOff() { this.antenna = false; this.state = 'idle'; }
  PCD_GetAntennaGain() { return 0x40; }
  PCD_SetAntennaGain() {}
  PCD_PerformSelfTest() { return !!this.reader(); }
  PCD_ReadRegister(reg) { return this.reader() && (reg & 0x7E) === 0x6E ? 0x92 : 0; }
  PCD_WriteRegister() {}
  // The reader this object talks to: { part, s }, or null with a warning that says why not.
  reader(quiet) {
    const rt = this.rt;
    if (!this.begun) {
      if (!quiet) rt.host.warn('rfid-init', 'The reader was used before PCD_Init(). Call SPI.begin(); and then PCD_Init(); in setup().');
      return null;
    }
    if (!rt.spi.begun) return null;
    let told = false;                // the part says itself which wire is missing
    for (const part of rt.host.partsOn('rc522', 'SDA', this.ss)) {
      const s = rt.host.stateOf(part);
      if (s.lib === this && !s.why) return { part, s };
      if (s.lib === this) told = true;
    }
    if (!quiet && !told) {
      const bus = this.bus();
      rt.host.warn(`rfid-missing-${this.ss}`, `No RFID reader answers on GPIO${this.ss}. The module needs 3.3V and GND, SDA on GPIO${this.ss}, SCK on GPIO${bus.sck}, MOSI on GPIO${bus.mosi}, MISO on GPIO${bus.miso}${this.rst >= 0 ? ` and RST on GPIO${this.rst}` : ''}.`);
    }
    return null;
  }
  // The tag in the field of the reader. A tag that left the field forgets where it was.
  field() {
    const r = this.reader();
    const tag = r && this.antenna ? SENS.tagOn(r.part, r.s) : null;
    if (tag !== this.tag) { this.tag = tag; this.state = 'idle'; this.sector = -1; }
    return tag ? { tag, s: r.s } : null;
  }
  // A request: an idle tag answers it. A tag that is selected takes it as "start over" and
  // keeps silent this once; a halted tag only answers a wake-up.
  request(wake) {
    const rt = this.rt;
    const f = this.field();
    if (this.sector >= 0) {
      rt.host.warn('rfid-crypto', 'The reader still encrypts what it sends, because PCD_StopCrypto1() was not called after PCD_Authenticate(). No card answers that. Call PCD_StopCrypto1() when you are done with a card.');
      rt.t += 25000;
      return false;
    }
    if (!f) { rt.t += 25000; return false; }
    if (this.state === 'idle' || (wake && this.state === 'halt')) { this.state = 'ready'; rt.t += 1200; return true; }
    if (this.state !== 'halt') this.state = 'idle';
    rt.t += 25000;
    return false;
  }
  PICC_IsNewCardPresent() { return this.request(false); }
  PICC_RequestA(buffer, size) { return this.atqa(this.request(false), buffer, size); }
  PICC_WakeupA(buffer, size) { return this.atqa(this.request(true), buffer, size); }
  atqa(ok, buffer, size) {
    if (!ok) return RFID_STATUS.TIMEOUT;
    const b = unbox(buffer);
    if (b && b.length >= 2) { b[0] = 0x04; b[1] = 0x00; }
    if (isBox(size)) size.v = 2;
    return RFID_STATUS.OK;
  }
  PICC_ReadCardSerial() {
    const rt = this.rt;
    const f = this.field();
    if (!f || this.state !== 'ready') { rt.t += f ? 2000 : 25000; return false; }
    this.state = 'active';
    this.uid.size = 4;
    this.uid.uidByte.fill(0);
    this.uid.uidByte.set(f.tag.uid, 0);
    this.uid.sak = f.tag.sak;
    f.s.reads++;
    rt.t += 4500;
    return true;
  }
  PICC_Select() { return this.PICC_ReadCardSerial() ? RFID_STATUS.OK : RFID_STATUS.TIMEOUT; }
  PICC_HaltA() {
    const f = this.field();
    this.rt.t += 1500;
    if (!f || this.state !== 'active') return RFID_STATUS.TIMEOUT;
    this.state = 'halt';
    return RFID_STATUS.OK;
  }
  PCD_StopCrypto1() { this.sector = -1; }
  PCD_Authenticate(command, block, key, uid) {
    const rt = this.rt;
    block = Math.trunc(block);
    const k = unbox(key);
    const bytes = k && k.keyByte ? k.keyByte : k;
    const f = this.field();
    rt.t += 3000;
    if (!f || this.state !== 'active' || block < 0 || block >= SENS.TAG_BLOCKS || !bytes || bytes.length < 6) return RFID_STATUS.TIMEOUT;
    void uid;
    const useB = (command & 255) === 0x61;
    if (!f.tag.keyFits(block, bytes, useB)) {
      // a wrong key: the tag says nothing and has to be picked again
      this.state = 'idle'; this.sector = -1;
      return RFID_STATUS.TIMEOUT;
    }
    this.sector = block >> 2;
    this.useB = useB;
    return RFID_STATUS.OK;
  }
  // The tag said no: the access bits of the sector do not allow it. As after a wrong key,
  // the tag is gone until it is picked again.
  refused(block, what) {
    const tag = this.tag, sector = block >> 2;
    this.state = 'idle';
    if (!tag.bits(block).ok || !tag.bits(block | 3).ok) this.rt.host.warn(`rfid-locked-${sector}`, `Sector ${sector} of the tag is locked for good: the access bits in block ${sector * 4 + 3} do not agree with their inverted copies, and a tag answers that by refusing everything in the sector. "Reset the tag" in the Inspect tab of the reader puts a blank one on the bench.`);
    else this.rt.host.warn(`rfid-access-${block}-${what}`, `The tag refused to ${what} block ${block}: the access bits of sector ${sector} do not allow that with key ${this.useB ? 'B' : 'A'}. They are in bytes 6 to 8 of block ${sector * 4 + 3}; PICC_DumpToSerial() prints them for every block.`);
    return RFID_STATUS.MIFARE_NACK;
  }
  // The tag, when it is selected and `block` lies in the sector that is unlocked.
  open(block) {
    const f = this.field();
    if (!f || this.state !== 'active') return { status: RFID_STATUS.TIMEOUT };
    if (block < 0 || block >= SENS.TAG_BLOCKS || (block >> 2) !== this.sector) {
      // asking for a block without its key: the tag refuses, and is gone until picked again
      this.state = 'idle';
      return { status: this.sector < 0 ? RFID_STATUS.MIFARE_NACK : RFID_STATUS.TIMEOUT };
    }
    return { tag: f.tag, s: f.s };
  }
  MIFARE_Read(block, buffer, size) {
    const rt = this.rt;
    block = Math.trunc(block);
    const buf = unbox(buffer);
    const room = isBox(size) ? Number(size.v) : Number(size);
    if (!buf || buf.length === undefined || !(room >= 18) || buf.length < 18) return RFID_STATUS.NO_ROOM;
    rt.t += 5000;
    const o = this.open(block);
    if (!o.tag) return o.status;
    const data = o.tag.read(block, this.useB);
    if (!data) return this.refused(block, 'read');
    for (let i = 0; i < 16; i++) buf[i] = data[i];
    buf[16] = 0; buf[17] = 0;                     // the two checksum bytes
    if (isBox(size)) size.v = 18;
    return RFID_STATUS.OK;
  }
  MIFARE_Write(block, buffer, size) {
    const rt = this.rt;
    block = Math.trunc(block);
    const buf = typeof buffer === 'string' ? [...buffer].map((c) => c.charCodeAt(0)) : unbox(buffer);
    if (!buf || buf.length === undefined || !(Number(size) >= 16)) return RFID_STATUS.INVALID;
    rt.t += 9000;
    const o = this.open(block);
    if (!o.tag) return o.status;
    const data = new Uint8Array(16);
    for (let i = 0; i < 16; i++) data[i] = Number(buf[i]) || 0;
    const done = o.tag.write(block, data, this.useB);
    if (done === 'block0') {
      rt.host.warn('rfid-block0', 'MIFARE_Write() to block 0 was refused: that block holds the number of the tag and is read-only. Blocks 1 and 2, and 4, 5, 6 and so on, are for data; every fourth block (3, 7, 11, ...) holds the keys of its sector.');
      return RFID_STATUS.MIFARE_NACK;
    }
    if (done !== 'ok') return this.refused(block, 'write');
    o.s.stamp++;
    if ((block & 3) === 3 && !o.tag.bits(block).ok) this.refused(block, 'write');     // says why the sector is dead from now on
    return RFID_STATUS.OK;
  }
  // The numbers a tag keeps and counts itself: see MifareTag.load().
  count(block, op, delta) {
    const rt = this.rt;
    block = Math.trunc(block);
    rt.t += 6000;
    const o = this.open(block);
    if (!o.tag) return o.status;
    if ((block & 3) !== 3 && !o.tag.valueOf(block) && o.tag.may(block, op === 'inc' ? 'inc' : 'dec', this.useB)) {
      rt.host.warn(`rfid-value-${block}`, `Block ${block} is not a value block, so the tag does not count with it. MIFARE_SetValue(${block}, number) writes one: the number three times, one of them inverted.`);
      this.state = 'idle';
      return RFID_STATUS.MIFARE_NACK;
    }
    if (!o.tag.load(block, op, Math.trunc(Number(delta) || 0), this.useB)) return this.refused(block, op === 'inc' ? 'increment' : op === 'dec' ? 'decrement' : 'restore');
    return RFID_STATUS.OK;
  }
  MIFARE_Increment(block, delta) { return this.count(block, 'inc', delta); }
  MIFARE_Decrement(block, delta) { return this.count(block, 'dec', delta); }
  MIFARE_Restore(block) { return this.count(block, 'restore', 0); }
  MIFARE_Transfer(block) {
    const rt = this.rt;
    block = Math.trunc(block);
    rt.t += 9000;
    const o = this.open(block);
    if (!o.tag) return o.status;
    if (!o.tag.held) {
      rt.host.warn('rfid-transfer', 'MIFARE_Transfer() had nothing to store: it writes what MIFARE_Increment(), MIFARE_Decrement() or MIFARE_Restore() has just worked out, so one of them comes first.');
      this.state = 'idle';
      return RFID_STATUS.MIFARE_NACK;
    }
    if (!o.tag.transfer(block, this.useB)) return this.refused(block, 'transfer to');
    o.s.stamp++;
    return RFID_STATUS.OK;
  }
  MIFARE_GetValue(block, value) {
    const buf = new Uint8Array(18);
    const status = this.MIFARE_Read(block, buf, 18);
    if (status === RFID_STATUS.OK && isBox(value)) value.v = (buf[0] | (buf[1] << 8) | (buf[2] << 16) | (buf[3] << 24)) | 0;
    return status;
  }
  MIFARE_SetValue(block, value) {
    block = Math.trunc(block);
    return this.MIFARE_Write(block, SENS.MifareTag.valueBytes(Math.trunc(Number(value) || 0), block), 16);
  }
  // The three bytes that go between the keys, from the access bits of the four blocks of a
  // sector, each a number from 0 to 7 (C1 C2 C3).
  MIFARE_SetAccessBits(buffer, g0, g1, g2, g3) {
    const arr = isBox(buffer) ? buffer.a : buffer, at = isBox(buffer) ? Math.trunc(buffer.i) : 0;
    if (!arr || arr.length === undefined || at + 3 > arr.length) return;
    const g = [g0, g1, g2, g3].map((x) => Math.trunc(x) & 7);
    let c1 = 0, c2 = 0, c3 = 0;
    g.forEach((x, i) => { c1 |= ((x >> 2) & 1) << i; c2 |= ((x >> 1) & 1) << i; c3 |= (x & 1) << i; });
    arr[at] = ((~c2 & 15) << 4) | (~c1 & 15);
    arr[at + 1] = (c1 << 4) | (~c3 & 15);
    arr[at + 2] = (c3 << 4) | c2;
  }
  PICC_GetType(sak) {
    sak = sak & 0x7F;
    return { 0x04: 255, 0x09: 3, 0x08: 4, 0x18: 5, 0x00: 6, 0x10: 7, 0x11: 7, 0x01: 9, 0x20: 1, 0x40: 2 }[sak] || 0;
  }
  PICC_GetTypeName(type) { return RFID_TYPES[type] || RFID_TYPES[0]; }
  GetStatusCodeName(code) { return RFID_STATUS_NAMES[code] || 'Unknown error'; }
  PCD_DumpVersionToSerial() {
    const out = this.rt.serial;
    if (this.reader(true)) { out.println('Firmware Version: 0x92 = v2.0'); return; }
    out.println('Firmware Version: 0x0 = (unknown)');
    out.println('WARNING: Communication failure, is the MFRC522 properly connected?');
    this.reader();
  }
  PICC_DumpDetailsToSerial(uid) {
    const u = unbox(uid) || this.uid, out = this.rt.serial;
    let line = 'Card UID:';
    for (let i = 0; i < u.size; i++) line += ' ' + hex2(u.uidByte[i]);
    out.println(line);
    out.println('Card SAK: ' + hex2(u.sak));
    out.println('PICC type: ' + this.PICC_GetTypeName(this.PICC_GetType(u.sak)));
  }
  // Everything on the tag, sector by sector from the last one down, as the library prints
  // it. It tries the key of a new tag (FF FF FF FF FF FF) and halts the tag when done.
  PICC_DumpToSerial(uid) {
    const out = this.rt.serial;
    this.PICC_DumpDetailsToSerial(uid);
    out.println('Sector Block   0  1  2  3   4  5  6  7   8  9 10 11  12 13 14 15  AccessBits');
    const key = [255, 255, 255, 255, 255, 255];
    for (let sector = 15; sector >= 0; sector--) {
      const first = sector * 4;
      if (this.PCD_Authenticate(0x60, first, key, null) !== RFID_STATUS.OK) {
        out.println(`${String(sector).padStart(4)}   ${String(first + 3).padStart(4)}  PCD_Authenticate() failed: Timeout in communication.`);
        break;
      }
      for (let k = 3; k >= 0; k--) {
        const block = first + k, d = this.tag.read(block, false), c = this.tag.bits(block);
        let line = (k === 3 ? String(sector).padStart(4) : '    ') + '   ' + String(block).padStart(4) + '  ';
        if (!d) { out.println(line + ' MIFARE_Read() failed: A MIFARE PICC responded with NAK.'); continue; }
        for (let i = 0; i < 16; i++) line += ' ' + hex2(d[i]) + (i % 4 === 3 ? ' ' : '');
        line += ` [ ${(c.c >> 2) & 1} ${(c.c >> 1) & 1} ${c.c & 1} ] `;
        if (!c.ok) line += ' Inverted access bits did not match! ';
        const v = k < 3 && (c.c === 6 || c.c === 1) ? this.tag.valueOf(block) : null;
        if (v) line += ` Value=0x${(v.value >>> 0).toString(16).toUpperCase()} Adr=0x${v.addr.toString(16).toUpperCase()}`;
        out.println(line);
      }
      this.rt.t += 20000;
    }
    this.PICC_HaltA();
    this.PCD_StopCrypto1();
  }
}

/* ------------------------------------------------------------------ */
/* OneWire and the DS18B20 thermometers on it                         */
/* ------------------------------------------------------------------ */

// The 1-Wire line, byte by byte. A reset wakes every chip on the line, a ROM command picks
// one of them (or all), and the command after that is for the ones picked. The chips are
// in sensors.js; the single bits and their timing are not modelled, only how long they take.
class OneWire {
  constructor(rt, pin) {
    this.rt = rt;
    this.pinNo = pin === undefined ? -1 : Math.trunc(pin);
    this.sel = [];              // the chips the next command is for
    this.phase = 'idle';        // idle | rom | match | fn | config
    this.out = [];              // bytes waiting to be read
    this.inbuf = [];
    this.last = 0;              // the command that was sent last
    this.at = 0;                // how far search() has got
    this.ok = false;
  }
  now() { return (this.rt.host.t0 || 0) + this.rt.t; }
  // the chips of every powered sensor on this pin, in the order a search finds them
  devices() {
    const rt = this.rt;
    if (!rt.pins[this.pinNo]) return [];
    const bit = (rom, i) => (rom[i >> 3] >> (i & 7)) & 1;
    return rt.host.partsOn('ds18b20', 'DQ', this.pinNo).map((p) => rt.host.stateOf(p).dev).filter(Boolean)
      .sort((a, b) => { for (let i = 0; i < 64; i++) { const d = bit(a.rom, i) - bit(b.rom, i); if (d) return d; } return 0; });
  }
  // 1 when at least one chip answers
  reset() {
    const rt = this.rt, n = this.pinNo;
    this.phase = 'idle'; this.sel = []; this.out = []; this.ok = false;
    const p = rt.pin(n, 'OneWire');
    if (!p) return 0;
    // the pin lets go of the line: from here on only the resistor pulls it up
    if (p.mode !== 'in' || p.pwm) { p.mode = 'in'; p.pwm = null; p.dac = null; rt.changed(true); }
    rt.t += 960;
    const r = rt.host.readPin(n);
    if (r.floating) {
      rt.host.warn(`ow-pullup-${n}`, `The 1-Wire line on GPIO${n} floats: nothing pulls it HIGH, so no sensor can answer. Put a resistor of 4.7 kΩ between the data line and 3V3.`);
      return 0;
    }
    if (r.v < VDD * 0.6) {
      rt.host.warn(`ow-low-${n}`, `The 1-Wire line on GPIO${n} rests at ${r.v.toFixed(1)} V. It has to rest HIGH: check the 4.7 kΩ resistor from the data line to 3V3, and that nothing joins the line to GND.`);
      return 0;
    }
    const devs = this.devices();
    if (!devs.length) {
      rt.host.warn(`ow-none-${n}`, `No sensor answers on the 1-Wire line of GPIO${n}. Check that the middle leg of the DS18B20 (DQ) goes to GPIO${n}, VDD to 3V3 and GND to GND.`);
      return 0;
    }
    this.ok = true;
    this.phase = 'rom';
    return 1;
  }
  write(v) {
    const rt = this.rt, t = this.now();
    v = Math.trunc(v) & 255;
    rt.t += 560;
    if (!this.ok) return;
    switch (this.phase) {
      case 'rom':
        this.out = [];
        if (v === 0xCC) { this.sel = this.devices(); this.phase = 'fn'; }
        else if (v === 0x55) { this.inbuf = []; this.phase = 'match'; }
        else if (v === 0x33) { this.sel = this.devices(); this.out = this.wiredAnd(this.sel.map((d) => d.rom)); this.phase = 'fn'; }
        else {
          if (v === 0xF0 || v === 0xEC) rt.host.warn('ow-search-raw', 'The search command of the 1-Wire line (0xF0) works bit by bit, which this bench does not model. Use search(address) of the OneWire object: it finds every sensor on the line.');
          this.phase = 'idle';
        }
        break;
      case 'match':
        this.inbuf.push(v);
        if (this.inbuf.length === 8) { this.sel = this.devices().filter((d) => d.rom.every((b, i) => b === this.inbuf[i])); this.phase = 'fn'; }
        break;
      case 'fn':
        this.last = v;
        this.out = [];
        if (v === 0x44) for (const d of this.sel) d.convert(t);
        else if (v === 0xBE) this.out = this.wiredAnd(this.sel.map((d) => d.scratchpad(t)));
        else if (v === 0x4E) { this.inbuf = []; this.phase = 'config'; return; }
        else if (v === 0xB4) this.out = [0xFF];                   // every chip has a supply of its own
        this.phase = 'idle';
        break;
      case 'config':
        this.inbuf.push(v);
        if (this.inbuf.length === 3) { for (const d of this.sel) d.configure(...this.inbuf); this.phase = 'idle'; }
        break;
      default:
    }
  }
  // Several chips that talk at once: a bit stays HIGH only if every one of them leaves it HIGH.
  wiredAnd(lists) {
    if (!lists.length) return [];
    return Array.from(lists[0], (_, i) => lists.reduce((v, l) => v & l[i], 255));
  }
  // while a measurement runs the chips hold the line LOW; nobody talking reads as ones
  read() {
    this.rt.t += 560;
    if (this.out.length) return this.out.shift();
    return this.ok && this.last === 0x44 && this.sel.some((d) => d.busy(this.now())) ? 0 : 0xFF;
  }
  read_bit() {
    this.rt.t += 70;
    if (this.out.length) return this.out[0] & 1;
    return this.ok && this.last === 0x44 && this.sel.some((d) => d.busy(this.now())) ? 0 : 1;
  }
  write_bit() { this.rt.t += 70; }
  read_bytes(buf, count) { for (let i = 0; i < Math.trunc(count); i++) { const v = this.read(); if (buf && i < buf.length) buf[i] = v; } }
  write_bytes(buf, count) { for (let i = 0; i < Math.trunc(count); i++) this.write(buf ? buf[i] : 0); }
  select(rom) { this.write(0x55); for (let i = 0; i < 8; i++) this.write(rom ? rom[i] : 0); }
  skip() { this.write(0xCC); }
  depower() {}
  reset_search() { this.at = 0; }
  target_search() { this.at = 0; }
  // The address of the next chip on the line goes into the array; 0 when there is none left.
  search(addr) {
    if (!this.reset()) { this.at = 0; return 0; }
    this.rt.t += 13500;                  // 64 bits, three time slots each
    const devs = this.devices();
    this.phase = 'idle';
    if (this.at >= devs.length) { this.at = 0; return 0; }
    const rom = devs[this.at++].rom;
    if (addr && typeof addr === 'object') for (let i = 0; i < 8 && i < addr.length; i++) addr[i] = rom[i];
    return 1;
  }
  crc8(data, len) { return SENS.crc8(data || [], len === undefined ? (data ? data.length : 0) : Math.trunc(len)); }
}

// The DallasTemperature library, on top of a OneWire object.
class DallasTemperature {
  constructor(rt, wire) {
    this.rt = rt;
    this.wire = wire instanceof OneWire ? wire : null;
    this.roms = [];
    this.bits = 9;
    this.wait = true; this.check = true;
    this.begun = false;
  }
  setOneWire(wire) { this.wire = wire instanceof OneWire ? wire : null; }
  bus() {
    if (this.wire) return this.wire;
    this.rt.host.warn('dallas-wire', 'DallasTemperature needs the OneWire object of its data pin: OneWire oneWire(4); DallasTemperature sensors(&oneWire);');
    return null;
  }
  // looks who is on the line
  begin() {
    const w = this.bus();
    this.begun = true;
    this.roms = [];
    this.bits = 9;
    if (!w) return;
    w.reset_search();
    const rom = new Uint8Array(8);
    while (w.search(rom)) {
      this.roms.push(Uint8Array.from(rom));
      const pad = this.pad(rom);
      if (pad) this.bits = Math.max(this.bits, 9 + ((pad[4] >> 5) & 3));
    }
  }
  ready() {
    if (this.begun) return true;
    this.rt.host.warn('dallas-begin', 'The sensors were used before sensors.begin() was called, so the library knows of none.');
    return false;
  }
  getDeviceCount() { return this.roms.length; }
  getDS18Count() { return this.roms.length; }
  validAddress(addr) { return !!addr && SENS.crc8(addr, 7) === addr[7]; }
  validFamily(addr) { return !!addr && [0x10, 0x28, 0x22, 0x3B, 0x42].includes(addr[0]); }
  getAddress(addr, index) {
    index = Math.trunc(index) || 0;
    if (!this.ready() || index < 0 || index >= this.roms.length) return false;
    if (addr && typeof addr === 'object') for (let i = 0; i < 8 && i < addr.length; i++) addr[i] = this.roms[index][i];
    return true;
  }
  // the nine bytes of one sensor, or null when it does not answer or the checksum is wrong
  pad(addr) {
    const w = this.bus();
    if (!w || !addr || !w.reset()) return null;
    w.select(addr);
    w.write(0xBE);
    const pad = new Uint8Array(9);
    for (let i = 0; i < 9; i++) pad[i] = w.read();
    w.reset();
    return SENS.crc8(pad, 8) === pad[8] && pad.some((b) => b !== 0) ? pad : null;
  }
  isConnected(addr) { return !!this.pad(addr); }
  millisToWaitForConversion(bits) { return [94, 188, 375, 750][Math.max(9, Math.min(12, bits === undefined ? this.bits : Math.trunc(bits))) - 9]; }
  isConversionComplete() { const w = this.bus(); return !w || w.read_bit() === 1; }
  isParasitePowerMode() { return false; }
  setWaitForConversion(on) { this.wait = !!on; }
  getWaitForConversion() { return this.wait; }
  setCheckForConversion(on) { this.check = !!on; }
  getCheckForConversion() { return this.check; }
  // Tells the sensors to measure, and waits until they are done unless told not to.
  *started() {
    if (!this.wait) return;
    const rt = this.rt, w = this.wire, end = rt.t + this.millisToWaitForConversion() * 1000;
    while (rt.t < end && !(this.check && w.read_bit() === 1)) yield* rt.sleepUntil(Math.min(end, rt.t + 1000));
  }
  *requestTemperatures() {
    const w = this.bus();
    if (!this.ready() || !w || !w.reset()) return false;
    w.skip();
    w.write(0x44);
    yield* this.started();
    return true;
  }
  *requestTemperaturesByAddress(addr) {
    const w = this.bus();
    if (!this.ready() || !w || !addr || !w.reset()) return false;
    w.select(addr);
    w.write(0x44);
    yield* this.started();
    return true;
  }
  *requestTemperaturesByIndex(index) {
    index = Math.trunc(index) || 0;
    if (!this.ready() || index < 0 || index >= this.roms.length) return false;
    return yield* this.requestTemperaturesByAddress(this.roms[index]);
  }
  // in sixteenths of a degree times eight, the unit the library counts in
  getTemp(addr) {
    const pad = this.pad(addr);
    if (!pad) return -7040;
    return (((pad[1] << 8) | pad[0]) << 16 >> 16) * 8;
  }
  getTempC(addr) { const raw = this.getTemp(addr); return raw <= -7040 ? -127 : raw / 128; }
  getTempF(addr) { const raw = this.getTemp(addr); return raw <= -7040 ? -196.6 : (raw / 128) * 1.8 + 32; }
  byIndex(index) { index = Math.trunc(index) || 0; return this.ready() && index >= 0 && index < this.roms.length ? this.roms[index] : null; }
  getTempCByIndex(index) {
    const rom = this.byIndex(index);
    if (!rom && this.begun) this.rt.host.warn(`dallas-index-${Math.trunc(index) || 0}`, `getTempCByIndex(${Math.trunc(index) || 0}) has no sensor to ask: sensors.begin() found ${this.roms.length} on the line, so it returns -127 (DEVICE_DISCONNECTED_C).`);
    return rom ? this.getTempC(rom) : -127;
  }
  getTempFByIndex(index) { const rom = this.byIndex(index); return rom ? this.getTempF(rom) : -196.6; }
  toFahrenheit(c) { return c * 1.8 + 32; }
  toCelsius(f) { return (f - 32) / 1.8; }
  rawToCelsius(raw) { return raw / 128; }
  rawToFahrenheit(raw) { return (raw / 128) * 1.8 + 32; }
  // setResolution(bits) for every sensor, or setResolution(address, bits) for one
  setResolution(a, b) {
    const one = a !== null && typeof a === 'object';
    const bits = Math.max(9, Math.min(12, Math.trunc(one ? b : a) || 9));
    const w = this.bus();
    if (!w || !this.ready()) return false;
    let ok = true;
    for (const rom of one ? [a] : this.roms) {
      const pad = this.pad(rom);
      if (!pad || !w.reset()) { ok = false; continue; }
      w.select(rom);
      w.write(0x4E); w.write(pad[2]); w.write(pad[3]); w.write(((bits - 9) << 5) | 0x1F);
      w.reset();
    }
    if (!one) this.bits = bits;
    else this.bits = Math.max(bits, ...this.roms.map((rom) => { const pad = this.pad(rom); return pad ? 9 + ((pad[4] >> 5) & 3) : 9; }));
    return ok;
  }
  getResolution(addr) {
    if (addr === undefined || addr === null || typeof addr !== 'object') return this.bits;
    const pad = this.pad(addr);
    return pad ? 9 + ((pad[4] >> 5) & 3) : 0;
  }
}

/* ------------------------------------------------------------------ */
/* TinyGPS++: reading the sentences of a GPS receiver                  */
/* ------------------------------------------------------------------ */

// One value the library keeps, such as gps.location: what the last sentence said, whether
// anything was ever said, and whether it was said since the sketch last looked. A new value
// waits in `next` until the checksum of its sentence has proved right.
class TinyGPSValue {
  constructor(rt) { this.rt = rt; this.valid = false; this.updated = false; this.at = 0; this.v = 0; this.next = 0; }
  commit() { this.v = this.next; this.valid = true; this.updated = true; this.at = this.rt.t; }
  isValid() { return this.valid; }
  isUpdated() { return this.updated; }
  age() { return this.valid ? Math.floor((this.rt.t - this.at) / 1000) >>> 0 : 0xFFFFFFFF; }
  take() { this.updated = false; return this.v; }
  value() { return this.take(); }
}

// "4807.03800" is 48 degrees and 7.038 minutes
const gpsDegrees = (term) => {
  const n = parseFloat(term);
  if (!Number.isFinite(n)) return 0;
  const deg = Math.floor(n / 100);
  return deg + (n - deg * 100) / 60;
};
// a number with a point in it, in hundredths: "12.34" is 1234
const gpsHundredths = (term) => { const n = parseFloat(term); return Number.isFinite(n) ? Math.round(n * 100) : 0; };
const gpsWhole = (term) => { const n = parseInt(term, 10); return Number.isFinite(n) ? n : 0; };

class TinyGPSLocation extends TinyGPSValue {
  constructor(rt) { super(rt); this.v = [0, 0]; this.next = [0, 0]; }
  commit() { this.next = [this.next[0], this.next[1]]; super.commit(); }
  lat() { return this.take()[0]; }
  lng() { return this.take()[1]; }
}
class TinyGPSDate extends TinyGPSValue {
  year() { return 2000 + (this.take() % 100); }
  month() { return Math.floor(this.take() / 100) % 100; }
  day() { return Math.floor(this.take() / 10000); }
}
class TinyGPSTime extends TinyGPSValue {
  hour() { return Math.floor(this.take() / 1000000); }
  minute() { return Math.floor(this.take() / 10000) % 100; }
  second() { return Math.floor(this.take() / 100) % 100; }
  centisecond() { return this.take() % 100; }
}
class TinyGPSSpeed extends TinyGPSValue {
  knots() { return this.take() / 100; }
  mph() { return (this.take() / 100) * 1.15077945; }
  mps() { return (this.take() / 100) * 0.51444444; }
  kmph() { return (this.take() / 100) * 1.852; }
}
class TinyGPSCourse extends TinyGPSValue {
  deg() { return this.take() / 100; }
}
class TinyGPSAltitude extends TinyGPSValue {
  meters() { return this.take() / 100; }
  kilometers() { return this.take() / 100000; }
  miles() { return (this.take() / 100) * 0.00062137112; }
  feet() { return (this.take() / 100) * 3.2808399; }
}
class TinyGPSInteger extends TinyGPSValue {}
class TinyGPSHDOP extends TinyGPSValue {
  hdop() { return this.take() / 100; }
}

// The sketch hands it every character that comes from the receiver, and it picks the
// values out of the two sentences it knows, RMC and GGA, as the library does: term by
// term, and into the fields only once the checksum at the end of the sentence is right.
class TinyGPSPlus {
  constructor(rt) {
    this.rt = rt;
    this.location = new TinyGPSLocation(rt);
    this.date = new TinyGPSDate(rt);
    this.time = new TinyGPSTime(rt);
    this.speed = new TinyGPSSpeed(rt);
    this.course = new TinyGPSCourse(rt);
    this.altitude = new TinyGPSAltitude(rt);
    this.satellites = new TinyGPSInteger(rt);
    this.hdop = new TinyGPSHDOP(rt);
    this.term = ''; this.termNo = 0; this.parity = 0; this.kind = ''; this.sum = false; this.fix = false;
    this.chars = 0; this.withFix = 0; this.failed = 0; this.passed = 0;
  }
  // true when this character finished a sentence whose checksum is right
  encode(c) {
    const ch = typeof c === 'string' ? c.charAt(0) : String.fromCharCode(Math.trunc(c) & 255);
    this.chars++;
    this.rt.t += 1;
    switch (ch) {
      case ',':
        this.parity ^= 44;
      // falls through
      case '\r': case '\n': case '*': {
        const done = this.endOfTerm();
        this.termNo++;
        this.term = '';
        this.sum = ch === '*';
        return done;
      }
      case '$':
        this.termNo = 0; this.term = ''; this.parity = 0; this.kind = ''; this.sum = false; this.fix = false;
        return false;
      default:
        if (this.term.length < 14) this.term += ch;
        if (!this.sum) this.parity ^= ch.charCodeAt(0);
        return false;
    }
  }
  endOfTerm() {
    const t = this.term;
    if (this.sum) {
      if (parseInt(t.slice(0, 2), 16) !== this.parity || t.length < 2) { this.failed++; return false; }
      this.passed++;
      if (this.fix) this.withFix++;
      if (this.kind === 'RMC') {
        this.date.commit(); this.time.commit();
        if (this.fix) { this.location.commit(); this.speed.commit(); this.course.commit(); }
      } else if (this.kind === 'GGA') {
        this.time.commit();
        if (this.fix) { this.location.commit(); this.altitude.commit(); }
        this.satellites.commit(); this.hdop.commit();
      }
      return true;
    }
    if (this.termNo === 0) {
      this.kind = t === 'GPRMC' || t === 'GNRMC' ? 'RMC' : t === 'GPGGA' || t === 'GNGGA' ? 'GGA' : '';
      return false;
    }
    if (!this.kind) return false;
    // an empty term, as a receiver without a fix sends them, counts as zero
    const loc = this.location.next;
    if (this.kind === 'RMC') {
      switch (this.termNo) {
        case 1: this.time.next = gpsHundredths(t); break;
        case 2: this.fix = t === 'A'; break;
        case 3: loc[0] = gpsDegrees(t); break;
        case 4: if (t === 'S') loc[0] = -Math.abs(loc[0]); break;
        case 5: loc[1] = gpsDegrees(t); break;
        case 6: if (t === 'W') loc[1] = -Math.abs(loc[1]); break;
        case 7: this.speed.next = gpsHundredths(t); break;
        case 8: this.course.next = gpsHundredths(t); break;
        case 9: this.date.next = gpsWhole(t); break;
        default:
      }
    } else {
      switch (this.termNo) {
        case 1: this.time.next = gpsHundredths(t); break;
        case 2: loc[0] = gpsDegrees(t); break;
        case 3: if (t === 'S') loc[0] = -Math.abs(loc[0]); break;
        case 4: loc[1] = gpsDegrees(t); break;
        case 5: if (t === 'W') loc[1] = -Math.abs(loc[1]); break;
        case 6: this.fix = t > '0'; break;
        case 7: this.satellites.next = gpsWhole(t); break;
        case 8: this.hdop.next = gpsHundredths(t); break;
        case 9: this.altitude.next = gpsHundredths(t); break;
        default:
      }
    }
    return false;
  }
  charsProcessed() { return this.chars; }
  sentencesWithFix() { return this.withFix; }
  failedChecksum() { return this.failed; }
  passedChecksum() { return this.passed; }
  // The three below are written TinyGPSPlus::distanceBetween(...) as well, so they use nothing of the object.
  // metres between two places, along the surface of a ball of the size of the earth
  distanceBetween(lat1, long1, lat2, long2) {
    const rad = Math.PI / 180;
    const delta = (long1 - long2) * rad, sdlong = Math.sin(delta), cdlong = Math.cos(delta);
    const a = lat1 * rad, b = lat2 * rad;
    const slat1 = Math.sin(a), clat1 = Math.cos(a), slat2 = Math.sin(b), clat2 = Math.cos(b);
    const x = clat1 * slat2 - slat1 * clat2 * cdlong, y = clat2 * sdlong;
    const num = Math.sqrt(x * x + y * y), den = slat1 * slat2 + clat1 * clat2 * cdlong;
    return Math.atan2(num, den) * 6372795;
  }
  // the direction from the first place to the second, in degrees from north
  courseTo(lat1, long1, lat2, long2) {
    const rad = Math.PI / 180;
    const dlon = (long2 - long1) * rad, a = lat1 * rad, b = lat2 * rad;
    const y = Math.sin(dlon) * Math.cos(b);
    const x = Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(dlon);
    let deg = Math.atan2(y, x) / rad;
    if (deg < 0) deg += 360;
    return deg;
  }
  cardinal(course) {
    const names = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
    return names[Math.floor((Number(course) + 11.25) / 22.5) % 16] || 'N';
  }
}

/* ------------------------------------------------------------------ */
/* SD: files on a memory card                                         */
/* ------------------------------------------------------------------ */

const CARD_MAX = 16 * 1024 * 1024;      // what the simulated card takes before it says it is full

// What is on a card: every file and folder by its full path. A file is its bytes. The
// card of a part keeps one of these (parts.js), and it outlives the sketch.
class CardFs {
  constructor() {
    this.files = new Map([['/', { dir: true, data: null, at: 0 }]]);
    this.seq = 0;               // goes up with every change, for the drawing and the Inspect tab
    this.bytes = 0;
    this.last = null;           // the file that was written last
    this.lost = [];             // [path, bytes] of what cut() took away
  }
  static path(p) {
    let s = cstr(p).replace(/\/+/g, '/');
    if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
    return s;
  }
  static parent(path) { const i = path.lastIndexOf('/'); return i <= 0 ? '/' : path.slice(0, i); }
  // the names directly inside a folder, in the order they were made
  list(dir) {
    const pre = dir === '/' ? '/' : dir + '/';
    return [...this.files.keys()].filter((k) => k !== '/' && k.startsWith(pre) && !k.slice(pre.length).includes('/'));
  }
  // The card loses its supply, is pulled out, or the board starts again: what was written to
  // a file since its last flush() or close() is gone, because the length of a file only gets
  // onto the card then.
  cut() {
    for (const [path, e] of this.files) {
      if (e.safe === undefined) continue;
      const n = e.data.length - e.safe;
      if (n > 0) { e.data.length = e.safe; this.bytes -= n; this.lost.push([path, n]); this.seq++; }
      delete e.safe;
    }
  }
  // A file put on the card from outside the sketch, as on a computer: the folders on the way
  // to it are made, a file of that name is replaced. false if a file is where a folder must be.
  add(path, bytes) {
    const p = CardFs.path(path);
    let dir = '';
    for (const name of p.split('/').slice(1, -1)) {
      dir += '/' + name;
      const e = this.files.get(dir);
      if (e && !e.dir) return false;
      if (!e) this.files.set(dir, { dir: true, data: null, at: 0 });
    }
    const old = this.files.get(p);
    if (p === '/' || (old && old.dir)) return false;
    if (old) this.bytes -= old.data.length;
    this.files.set(p, { dir: false, data: Array.from(bytes), at: 0 });
    this.bytes += bytes.length;
    this.seq++;
    return true;
  }
  // takes a file away, or a folder with all that is in it
  drop(path) {
    const p = CardFs.path(path);
    for (const [k, e] of [...this.files]) {
      if (k === '/' || (k !== p && !k.startsWith(p + '/'))) continue;
      if (!e.dir) this.bytes -= e.data.length;
      this.files.delete(k);
      if (this.last === k) this.last = null;
    }
    this.seq++;
  }
  // What the card holds for good, in the order it was made: [[path, bytes or null for a folder], ...].
  // What a sketch has written but not yet closed or flushed is not among it.
  entries() {
    return [...this.files].filter(([k]) => k !== '/').map(([k, e]) => [k, e.dir ? null : e.safe === undefined ? e.data : e.data.slice(0, e.safe)]);
  }
  static from(entries) {
    const fs = new CardFs();
    for (const [path, bytes] of entries) {
      if (bytes === null) fs.files.set(CardFs.path(path), { dir: true, data: null, at: 0 });
      else fs.add(path, bytes);
    }
    fs.seq = 0;
    return fs;
  }
  // what cut() took away and nobody was told about yet, as a sentence; '' if nothing
  takeLost() {
    if (!this.lost.length) return '';
    const [path, n] = this.lost[0];
    this.lost = [];
    return `${path} lost its last ${n} byte${n === 1 ? '' : 's'}: the file was still open when the card went away or the board started again. What is written only gets onto the card for good with close() or flush().`;
  }
}

// The SD library of the ESP32 core. The card is not a stream of SPI bytes here: the library
// looks at the wiring of the module, and then reads and writes the files of its card.
class SDClass {
  constructor(rt) {
    this.rt = rt;
    this.cs = rt.board.consts.SS;
    this.tried = false;         // begin() was called: the part looks for this object from then on
    this.mounted = false;
    this.why = '';
  }
  bus() { const s = this.rt.spi; return { sck: s.sck, mosi: s.mosi, miso: s.miso }; }
  // The module whose card the wiring reaches, or null; this.why says what is missing.
  module() {
    const h = this.rt.host, bus = this.bus();
    const on = (pin, gpio) => (gpio >= 0 && this.rt.pins[gpio] ? h.partsOn('sdcard', pin, gpio) : []);
    this.why = `no powered card module has its CS pin on GPIO${this.cs}`;
    for (const part of on('CS', this.cs)) {
      const miss = [['SCK', bus.sck], ['MOSI', bus.mosi], ['MISO', bus.miso]].find(([pin, gpio]) => !on(pin, gpio).includes(part));
      if (miss) { this.why = `its ${miss[0]} pin is not on GPIO${miss[1]}`; continue; }
      if (part.props.card === false) { this.why = 'there is no card in the slot'; continue; }
      return part;
    }
    return null;
  }
  begin(cs) {
    const rt = this.rt;
    this.cs = cs === undefined || cs < 0 ? rt.board.consts.SS : Math.trunc(cs);
    const p = rt.pin(this.cs, 'SD.begin');
    if (p && !rt.board.GPIO[this.cs].inputOnly) { p.mode = 'out'; p.level = 1; p.pwm = null; }
    else if (p) rt.host.warn(`inonly-${this.cs}`, `GPIO${this.cs} is input only, so it cannot be the CS pin of the card.`);
    rt.spi.begin();
    this.tried = true;
    rt.changed(true);
    rt.t += 40000;                      // the card wakes up and says what it is
    const part = this.module();
    this.mounted = !!part;
    if (!part) {
      const bus = this.bus();
      rt.host.warn(`sd-missing-${this.cs}`, `SD.begin(${this.cs}) found no card: ${this.why}. The module needs VCC and GND, CS on GPIO${this.cs}, SCK on GPIO${bus.sck}, MOSI on GPIO${bus.mosi} and MISO on GPIO${bus.miso}.`);
      return false;
    }
    if (rt.host.unwarn) rt.host.unwarn(`sd-missing-${this.cs}`);
    // a file the sketch before this start left open
    const fs = this.fs();
    if (fs) { fs.cut(); const lost = fs.takeLost(); if (lost) rt.host.warn('sd-cut', `On the SD card, ${lost}`); }
    rt.changed(true);
    return true;
  }
  end() { this.mounted = false; this.rt.changed(true); }
  part() {
    if (!this.mounted) { this.rt.host.warn('sd-begin', this.tried ? 'The card is used although SD.begin() returned false, so nothing is read or written. Check what begin() returns before going on.' : 'The card was used before SD.begin() was called, so nothing is read or written.'); return null; }
    const part = this.module();
    if (!part) this.rt.host.warn('sd-gone', `The card no longer answers: ${this.why}. Until SD.begin() has run again, nothing is read or written.`);
    return part;
  }
  // the files of the card, or null when it cannot be reached
  fs() {
    const part = this.part();
    if (!part) return null;
    const s = this.rt.host.stateOf(part);
    if (!s.fs) s.fs = new CardFs();
    return s.fs;
  }
  checked(path, fn) {
    const p = CardFs.path(path);
    if (p.startsWith('/')) return p;
    this.rt.host.warn(`sd-path-${p}`, `${fn}("${p}") finds nothing: on an ESP32 the name of a file starts with a slash, as in "/${p}".`);
    return null;
  }
  open(path, mode) {
    const rt = this.rt;
    const m = (typeof mode === 'number' ? String.fromCharCode(mode) : cstr(mode === undefined ? 'r' : mode))[0] || 'r';
    const p = this.checked(path, 'SD.open'), fs = p === null ? null : this.fs();
    rt.t += 1500;
    if (!fs) return new File(rt);
    let e = fs.files.get(p);
    if (m === 'r') return e ? new File(rt, this, fs, p, 'r') : new File(rt);
    if (e && e.dir) return new File(rt);
    if (!e) {
      const up = fs.files.get(CardFs.parent(p));
      if (!up || !up.dir) { rt.host.warn(`sd-nodir-${p}`, `SD.open("${p}") cannot make the file: the folder ${CardFs.parent(p)} does not exist. Make it first with SD.mkdir("${CardFs.parent(p)}").`); return new File(rt); }
      e = { dir: false, data: [], at: rt.t };
      fs.files.set(p, e);
      fs.seq++;
    } else if (m === 'w') { fs.bytes -= e.data.length; e.data = []; fs.seq++; }
    return new File(rt, this, fs, p, m);
  }
  exists(path) { const p = this.checked(path, 'SD.exists'), fs = p === null ? null : this.fs(); return !!fs && fs.files.has(p); }
  remove(path) {
    const p = this.checked(path, 'SD.remove'), fs = p === null ? null : this.fs();
    const e = fs && fs.files.get(p);
    if (!e || e.dir) return false;
    fs.bytes -= e.data.length;
    fs.files.delete(p);
    fs.seq++;
    this.rt.t += 3000;
    return true;
  }
  rename(from, to) {
    const a = this.checked(from, 'SD.rename'), b = this.checked(to, 'SD.rename'), fs = a === null || b === null ? null : this.fs();
    if (!fs || !fs.files.has(a) || fs.files.has(b) || a === '/' || !fs.files.has(CardFs.parent(b))) return false;
    // a folder takes what is in it along
    for (const k of [...fs.files.keys()]) {
      if (k !== a && !k.startsWith(a + '/')) continue;
      fs.files.set(b + k.slice(a.length), fs.files.get(k));
      fs.files.delete(k);
    }
    fs.seq++;
    this.rt.t += 3000;
    return true;
  }
  mkdir(path) {
    const p = this.checked(path, 'SD.mkdir'), fs = p === null ? null : this.fs();
    if (!fs || fs.files.has(p)) return !!fs && !!fs.files.get(p) && fs.files.get(p).dir;
    const up = fs.files.get(CardFs.parent(p));
    if (!up || !up.dir) return false;
    fs.files.set(p, { dir: true, data: null, at: this.rt.t });
    fs.seq++;
    this.rt.t += 3000;
    return true;
  }
  rmdir(path) {
    const p = this.checked(path, 'SD.rmdir'), fs = p === null ? null : this.fs();
    const e = fs && fs.files.get(p);
    if (!e || !e.dir || p === '/' || fs.list(p).length) return false;
    fs.files.delete(p);
    fs.seq++;
    return true;
  }
  size() { const part = this.mounted ? this.module() : null; return part ? (Number(part.props.size) || 8) : 0; }
  cardType() { const gb = this.size(); return !gb ? 0 : gb <= 2 ? 2 : 3; }
  cardSize() { return Math.floor((this.size() * 1e9 * 0.992) / 512) * 512; }
  totalBytes() { return Math.floor((this.size() * 1e9 * 0.99) / 32768) * 32768; }
  usedBytes() {
    const fs = this.mounted ? this.fs() : null;
    let sum = 0;
    if (fs) for (const e of fs.files.values()) sum += e.dir ? 0 : Math.ceil(Math.max(1, e.data.length) / 32768) * 32768;
    return sum;
  }
  numSectors() { return this.cardSize() / 512; }
  sectorSize() { return this.size() ? 512 : 0; }
}

// A file or a folder that SD.open() handed out. One that could not be opened is empty and
// counts as false in an if.
class File extends Print {
  constructor(rt, sd, fs, path, mode) {
    super();
    this.rt = rt; this.sd = sd || null; this.fs = fs || null;
    this.p = path || ''; this.mode = mode || 'r';
    this.e = fs ? fs.files.get(path) || null : null;
    this.pos = this.e && !this.e.dir && this.mode === 'a' ? this.e.data.length : 0;
    this.at = 0;                // how far openNextFile() has got in a folder
    this.timeout = 1000;
  }
  // still open, and its card still there
  ok() { return !!this.e && !!this.fs && this.fs.files.get(this.p) === this.e; }
  data() { return this.ok() && !this.e.dir && this.sd.part() ? this.e.data : null; }
  put(bytes) {
    const d = this.data();
    if (!d) return 0;
    // lib and full(): the file systems in the flash of the board (flash.js) hand out files too
    const lib = this.sd.lib || 'SD';
    if (this.mode === 'r') { this.rt.host.warn(`${lib.toLowerCase()}-ro-${this.p}`, `${this.p} was opened for reading, so nothing can be written to it. Open it with ${lib}.open("${this.p}", FILE_WRITE) to start it afresh, or with FILE_APPEND to add to its end.`); return 0; }
    if (this.sd.full) { if (this.sd.full(this, bytes.length)) return 0; }
    else if (this.fs.bytes + bytes.length > CARD_MAX) { this.rt.host.warn('sd-full', 'The simulated card takes 16 MB of files, and they are full. Remove a file with SD.remove().'); return 0; }
    if (this.mode === 'a') this.pos = d.length;
    if (this.e.safe === undefined) this.e.safe = d.length;      // as long as the card knows it to be
    const grow = Math.max(0, this.pos + bytes.length - d.length);
    for (let i = 0; i < bytes.length; i++) d[this.pos++] = bytes[i] & 255;
    this.fs.bytes += grow;
    this.fs.seq++;
    this.fs.last = this.p;
    this.e.at = this.rt.t;
    this.rt.t += 30 + bytes.length * 2;
    return bytes.length;
  }
  writeText(s) { const b = new Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 255; this.put(b); }
  println(v, fmt, isFloat) {
    const n = v === undefined ? 0 : this.print(v, fmt, isFloat);
    this.writeText('\r\n');
    return n + 2;
  }
  // write(byte), write(text) or write(buffer, length)
  write(v, n) {
    if (typeof v === 'number') return this.put([v]);
    if (n !== undefined && v && typeof v === 'object') return this.put(Array.from(v).slice(0, Math.max(0, Math.trunc(n))));
    const s = cstr(v);
    this.writeText(s);
    return s.length;
  }
  available() { const d = this.data(); return d ? Math.max(0, d.length - this.pos) : 0; }
  // read() gives one byte, read(buffer, length) fills an array
  read(buf, n) {
    const d = this.data();
    if (buf !== undefined && buf !== null && typeof buf === 'object') {
      let i = 0;
      for (; d && i < Math.trunc(n) && i < buf.length && this.pos < d.length; i++) buf[i] = d[this.pos++];
      this.rt.t += 30 + i * 2;
      return i;
    }
    this.rt.t += 3;
    return d && this.pos < d.length ? d[this.pos++] : -1;
  }
  readBytes(buf, n) { return this.read(buf, n); }
  peek() { const d = this.data(); return d && this.pos < d.length ? d[this.pos] : -1; }
  text(stop) {
    const d = this.data();
    let s = '';
    while (d && this.pos < d.length) {
      const c = d[this.pos++];
      if (c === stop) break;
      s += String.fromCharCode(c);
    }
    this.rt.t += 30 + s.length * 2;
    return s;
  }
  readString() { return this.text(-1); }
  readStringUntil(term) { return this.text(typeof term === 'string' ? term.charCodeAt(0) : Math.trunc(term)); }
  number(dot) {
    const d = this.data();
    if (!d) return 0;
    const isDigit = (c) => c >= 48 && c <= 57;
    while (this.pos < d.length && !isDigit(d[this.pos]) && d[this.pos] !== 45) this.pos++;
    let s = '';
    if (d[this.pos] === 45) { s = '-'; this.pos++; }
    while (this.pos < d.length && (isDigit(d[this.pos]) || (dot && d[this.pos] === 46 && !s.includes('.')))) s += String.fromCharCode(d[this.pos++]);
    return Number(s) || 0;
  }
  parseInt() { return Math.trunc(this.number(false)); }
  parseFloat() { return this.number(true); }
  setTimeout(ms) { this.timeout = ms; }
  seek(pos) { const d = this.data(); if (!d || pos < 0 || pos > d.length) return false; this.pos = Math.trunc(pos); return true; }
  position() { return this.pos; }
  size() { return this.ok() && !this.e.dir ? this.e.data.length : 0; }
  flush() { if (this.ok() && this.mode !== 'r') { delete this.e.safe; this.rt.t += 4000; } }
  close() { this.flush(); this.e = null; }
  name() { return this.ok() ? (this.p === '/' ? '/' : this.p.slice(this.p.lastIndexOf('/') + 1)) : ''; }
  path() { return this.ok() ? this.p : ''; }
  isDirectory() { return this.ok() && !!this.e.dir; }
  // the next entry of a folder, an empty File after the last one
  openNextFile(mode) {
    if (!this.ok() || !this.e.dir || !this.sd.part()) return new File(this.rt);
    const names = this.fs.list(this.p);
    this.rt.t += 500;
    if (this.at >= names.length) return new File(this.rt);
    const m = (typeof mode === 'number' ? String.fromCharCode(mode) : cstr(mode === undefined ? 'r' : mode))[0] || 'r';
    return new File(this.rt, this.sd, this.fs, names[this.at++], m);
  }
  rewindDirectory() { this.at = 0; }
}

PG.runtime = { CardFs, File, CARD_MAX, TICK_US, LOOP_US, FRAME_BUDGET, isBox, Print, SketchCrash, RestartSignal, SleepSignal, CStr, cstr, fmtValue, sprintf, describeValue, Runtime };
})(globalThis.PG = globalThis.PG || {});
