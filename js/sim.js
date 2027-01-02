// sim.js
// Ties the pieces together: the bench model (parts and wires), the circuit solver, and
// for every board on the bench its compiled sketch and its runtime. No DOM in here;
// main.js feeds it animation frames and reads state back out for drawing.
//
// The bench is one circuit with one clock. Each board is a Chip: it has its own sketch,
// runtime, serial port, flash memory and pin history, and it can crash, sleep or be reset
// on its own. Compile and Stop act on the whole bench, and so does a pause: when one
// board waits at a breakpoint, simulated time stands still for all of them.
//
// The bench is also one room for radio waves (radio.js: Medium). The WiFi chips of the
// boards, the routers from the parts shelf, the computer of the Network tab and the
// nRF24L01 modules are radios in it, placed where their parts lie; the air runs on the
// same clock as everything else.

(function (PG) {
'use strict';

const { compile, CompileError, locate, FILE_STEP, MAIN_FILE } = PG.compiler;
const { Runtime, SketchCrash, RestartSignal, SleepSignal, FRAME_BUDGET, LOOP_US, describeValue } = PG.runtime;
const { Circuit } = PG.circuit;
const { Recorder } = PG.trace;
const { DEFS, pinKey, pinPos, toLocal, partBounds, designators, isBoardPart, routerPassOk } = PG.parts;
const { Medium, M_PER_UNIT, overlapDb } = PG.radio;
const { RATES, mhzOf, bwOf, NOISE_DBM: WIFI_NOISE } = PG.wifi;
const { ChipNet, Router, Laptop } = PG.devices;
const { isIp, sameNet } = PG.ip;

// With several boards running they take turns, each going this much simulated time ahead
// (microseconds). A pin one board changes is seen by the others at the latest this much later.
const SLICE_US = 100;
const SCALES = [1, 10, 100, 1000];     // what one centimetre on the bench can stand for, for the radios
const hex2 = (n) => (n & 255).toString(16).toUpperCase().padStart(2, '0');

// Capacitors. The circuit is solved for single moments; in between, their charge moves on.
const CAP_REST = 1e-7;      // volts: less change than this, and the circuit is at rest
const CAP_SKIP = 5e-4;      // volts: a change too small for an analog input to notice
const CAP_DV = 0.25;        // volts a capacitor may move before diodes and transistors are looked at again
const CAP_STEPS = 48;       // such stretches at most for one span of time
const SETTLE_US = 2;        // pin changes closer together than this count as one, and with
const LIGHT_US = 100;        // a circuit a sketch leaves alone for this long counts for the light it gives,
const LIGHT_MAX = 32;       // up to this many times a frame
const SETTLE_RUN = 16;      // every so many of them within a frame that gap doubles
const BOOT_US = 300000;     // from reset to the first line of setup(): the ROM, the bootloader, the start of the core
const NO_PINS = new Set();

// Turns generated JavaScript into the sketch factory. `new Function` is the direct way;
// where a content security policy forbids it, an inline script element does the same job.
function instantiate(js) {
  try {
    return new Function(js)();
  } catch (e) {
    if (typeof document === 'undefined' || e instanceof SyntaxError) throw e;
  }
  const slot = '__sketch_' + Math.random().toString(36).slice(2);
  const el = document.createElement('script');
  el.textContent = `window[${JSON.stringify(slot)}]=(function(){${js}\n})();`;
  document.head.appendChild(el);
  el.remove();
  const factory = window[slot];
  delete window[slot];
  if (typeof factory !== 'function') throw new Error('This browser blocked the compiled sketch from running.');
  return factory;
}

// One GPIO of one of the boards.
class PinRef {
  constructor(chip, gpio) { this.chip = chip; this.gpio = gpio; }
  get rt() { return this.chip.rt; }
  // "GPIO4", or "GPIO4 of ESP2" when the bench holds more than one board
  get name() { return `GPIO${this.gpio}${this.chip.sim.chipList.length > 1 ? ' of ' + this.chip.label : ''}`; }
}

// One board on the bench and everything that belongs to it alone. It is also what its
// runtime talks to (the `host` of runtime.js).
class Chip {
  constructor(sim, id, board) {
    this.sim = sim;
    this.id = id;                     // the id of the board's part
    this.board = board;
    this.index = 0;                   // position among the boards: decides its hardware address
    this.netDev = null;               // its WiFi chip (devices.js), once the sketch uses WiFi
    this.code = '';                   // the sketch that is running: its text, or its files [{ name, code }]
    this.files = [MAIN_FILE];         // the names of those files; a place in the sketch counts from them (compiler.js)
    this.compileInfo = null;
    this.factory = null;
    this.image = null;                // the firmware that is running in place of a sketch (firmware.js), or null
    this.rt = null;
    this.main = null;
    this.run = 'off';                 // off | running | crashed | sleeping
    this.t0 = 0;                      // bench time at which this chip last booted
    this.trace = new Recorder();      // pin and serial history for the Scope and the Plotter
    this.breakList = [];              // the breakpoints, as [file name, line]
    this.breakLines = new Set();      // the same as places in the running sketch
    this.stopped = null;              // { line, fn } while the sketch waits at a statement
    this.flashMem = new Map();        // Preferences: group name -> Map(key -> { kind, v }); survives every reset
    this.nvm = null;                  // the EEPROM block and the files in the flash (flash.js: Store), made on first use
    this.flashSeq = 0;
    this.rtcMem = null;               // RTC_DATA_ATTR values, kept only through deep sleep
    this.sleep = null;                // { leftUs, ext0, slept } while the chip is in deep sleep
    this.crashLine = 0;
    this.heldInReset = false;
    this.refs = new Map();
    this.ctx = sim.makeCtx(this);
  }

  // What the board is doing, as the page shows it: stopped | running | paused | crashed | sleeping
  get state() {
    const s = this.sim.state;
    if (s === 'stopped' || this.run === 'off') return 'stopped';
    return this.run === 'running' ? s : this.run;
  }

  get label() { return this.sim.labels[this.id] || this.board.short; }
  // A place in the running sketch -> { file: its name, line }
  where(pos) { const at = locate(pos); return { file: this.files[at.file] || this.files[0], line: at.line }; }
  // "line 12", and with the file where the sketch has more than one: "line 12 of motor.cpp"
  lineText(pos) { const at = this.where(pos); return `line ${at.line}${this.files.length > 1 ? ' of ' + at.file : ''}`; }
  get mac() { return '24:6F:28:A1:B2:' + hex2(0xC4 + this.index * 4); }
  get hostname() { return 'esp32-' + this.mac.replace(/:/g, '').slice(6); }
  // The address the board has as a station, or null while it is not joined to a network.
  get ip() { const n = this.netDev; return n && n.connected ? n.staNet.ip : null; }
  // the solver's name for one of this board's GPIOs
  key(gpio) { return this.id + ':' + this.board.PIN_ID_BY_GPIO[gpio]; }
  ref(gpio) {
    let r = this.refs.get(gpio);
    if (!r) { r = new PinRef(this, gpio); this.refs.set(gpio, r); }
    return r;
  }

  /* ---- what the runtime asks of its host ---- */

  warn(key, message, level) { this.sim.addSticky(this.id + '/' + key, level || 'warn', message, null, this.rt ? this.rt.L : undefined, this.id); }
  dirty(structural) { this.sim.dirty(structural, this); }
  settle() { return this.sim.settle(this); }
  carrier(gpio, on) { this.sim.carrier(this, gpio, on); }
  pwmChange(gpio, pwm) { this.sim.pwmChange(this, gpio, pwm); }
  irLeds(gpio) { return (this.sim.irLinks.get(this.id + '/' + gpio) || []).length; }
  benchTime() { return this.t0 + (this.rt ? this.rt.t : 0); }
  readPin(gpio) { return this.sim.readPin(this, gpio); }
  // the resistance of what is wired to a pin, for the analog input
  pinOhms(gpio) { this.sim.ensureSolved(); return this.sim.circuit.resistanceAt(this.key(gpio)); }
  gpioEdge(gpio, level) { return this.sim.gpioEdge(this, gpio, level); }
  partsOn(type, pinName, gpio) { return this.sim.partsOn(this, type, pinName, gpio); }
  i2cAddresses(sda, scl) { return this.sim.i2cAddresses(this, sda, scl); }
  i2cTalk(sda, scl, addr) { return this.sim.i2cTalk(this, sda, scl, addr); }
  stateOf(part) { return this.sim.simOf(part); }
  touched(gpio) { return this.sim.touched(this, gpio); }
  uartSend(port, text) { this.sim.uartSend(this, port, text); }
  radioPlace(dev, part) { this.sim.radioPlace(this, dev, part); }
  net(notify) {
    if (!this.netDev) this.netDev = this.sim.makeNet(this, notify);
    return this.netDev;
  }
  // The sketch is a little ahead of the events on the air: what it does there happens at its own time.
  netCall(fn) { return this.sim.air.as(this.t0 + (this.rt ? this.rt.t : 0), fn); }
  accessPoints() { return this.sim.accessPoints(this); }
  unwarn(prefix) { this.sim.dropSticky(this.id + '/' + prefix); }

  serialWrite(text) {
    this.trace.serial(text, this.rt ? this.rt.t : 0);
    if (this.sim.hooks.serial) this.sim.hooks.serial(text, 'out', this);
  }

  /* ---- flash memory (Preferences) ---- */

  flash(name) {
    if (!this.flashMem.has(name)) this.flashMem.set(name, new Map());
    return this.flashMem.get(name);
  }
  flashChanged() { this.flashSeq++; }
  clearFlash() { this.flashMem = new Map(); this.nvm = null; this.flashSeq++; }
  // What is stored, for display: [{ group, key, kind, value }]
  flashEntries() {
    const out = [];
    for (const [group, m] of this.flashMem) for (const [key, e] of m) out.push({ group, key, kind: e.kind, value: e.v });
    return out;
  }
}

class Simulator {
  constructor(hooks = {}) {
    this.hooks = hooks;               // { serial(text, kind, chip), state() }
    this.parts = [];
    this.wires = [];
    this.byId = new Map();
    this.ps = new Map();              // part id -> transient simulation state
    this.circuit = new Circuit();
    this.chips = new Map();           // board part id -> Chip
    this.chipList = [];               // the same, in the order the boards were put on the bench
    this.state = 'stopped';           // of the whole bench: stopped | running | paused
    this.now = 0;                     // bench time in microseconds since Compile
    this.speed = 1;
    this.structDirty = true;
    this.dutyDirty = false;
    this.topoDirty = true;            // parts, wires or switches changed since the nets were last worked out
    this.hasCaps = false;             // a capacitor is on the bench
    this.capT = 0;                    // bench time the charge of the capacitors belongs to
    this.capStale = false;            // that charge has moved since the circuit was last solved
    this.afterDue = false;            // the parts have not looked at the latest solution yet
    this.settles = 0;                 // how often a sketch made the capacitors catch up in this frame
    this.slices = 0;                  // how often it had the circuit solved for the light of its LEDs
    this.sliceParts = [];             // the parts that add up their light over a frame (def.slice)
    this.lightAt = 0;                 // bench time up to which they have done so
    this.sticky = new Map();          // problems that stay until the next start
    this.irEyes = [];                 // the IR receivers on the bench
    this.irLeds = [];                 // and the IR LEDs
    this.irLinks = new Map();         // "board/gpio" -> the IR LEDs that pin flashes, once it is known
    this.irOn = new Map();            // "board/gpio" -> the sources of light it has flashing now
    this.live = new Map();            // problems recomputed with every solve
    this.track = new Map();           // the same, smoothed: key -> { p, first, gone, shown }
    this.clock = 0;                   // milliseconds of frame time, for that smoothing
    this.visibleKey = '';
    this.liveNext = null;
    this.wireCurrent = new Map();     // wire id -> { avg, peak } amps, from -> to
    this.gpioNets = new Map();        // signal net -> [PinRef] of every GPIO on it
    this.labels = {};
    this.realSpeed = 1;
    this.solveCount = 0;
    this.air = new Medium();          // the room the radio waves are in
    this.air.capture.hide.add('beacon');
    this.routers = new Map();         // router part id -> Router
    this.laptop = new Laptop(this.air);   // the computer whose browser the Network tab is
    this.inet = this.makeOutside();   // what the uplink of a router leads to: a time server and an MQTT broker (inet.js)
    this.posCache = new Map();
    this.net = { log: [], pending: [], seq: 0 };   // the requests of the Network tab
    this.timers = [];                 // what is due at a bench time: [{ t, run }] (see at())
    this.turn = null;                 // the board whose sketch is running right now
    this.wiredPins = new Map();       // part id -> the ids of its pins that have a wire
    this.ctx = this.makeCtx(null);
  }

  /* ---- time on the bench ---- */

  // The bench time of this moment. While the sketch of a board has its turn, that is the
  // clock of that board, which runs ahead of the bench until the turn is over.
  clockNow() {
    const c = this.turn;
    return c && c.rt ? Math.max(this.now, c.t0 + c.rt.t) : this.now;
  }

  // Runs fn once at bench time t: a contact that bounces, a relay that needs a moment.
  // Every running board gets it on its own clock, so that the sketch which is ahead meets
  // it at the right time; whoever reaches it first runs it. With no board running, the
  // end of the frame does.
  at(t, fn) {
    const ev = { t, done: false };
    ev.run = () => { if (ev.done) return; ev.done = true; fn(); };
    for (const chip of this.chipList) {
      if (chip.rt && chip.run === 'running' && chip.t0 <= t) chip.rt.schedule(Math.max(chip.rt.t, t - chip.t0), ev.run);
    }
    this.timers.push(ev);
  }

  runTimers() {
    if (!this.timers.length) return;
    for (const ev of this.timers) if (!ev.done && ev.t <= this.now) ev.run();
    this.timers = this.timers.filter((ev) => !ev.done);
  }

  /* ---- model ---- */

  setModel(parts, wires) {
    this.parts = parts;
    this.wires = wires;
    this.byId = new Map(parts.map((p) => [p.id, p]));
    this.labels = designators(parts);
    this.hasCaps = parts.some((p) => DEFS[p.type].farads);
    // one Chip per board. A board of another kind in the same place is a new chip: a sketch
    // that was running ran on the old one.
    const next = new Map();
    let swapped = false;
    for (const part of parts.filter(isBoardPart)) {
      const board = DEFS[part.type].board;
      let chip = this.chips.get(part.id);
      if (chip && chip.board !== board) {
        if (chip.rt) swapped = true;
        this.ps.delete(part.id);
        this.retire(chip);
        chip = null;
      }
      if (!chip) chip = new Chip(this, part.id, board);
      chip.index = next.size;
      next.set(part.id, chip);
    }
    for (const [id, chip] of this.chips) if (next.get(id) !== chip && !chip.gone) this.retire(chip);
    this.chips = next;
    this.chipList = [...next.values()];
    if (swapped && this.state !== 'stopped') this.stop();
    for (const id of [...this.ps.keys()]) if (!this.byId.has(id)) this.ps.delete(id);
    this.touch();
  }

  // A board has left the bench, or was swapped for another kind.
  retire(chip) {
    for (const r of [...this.net.pending]) if (r.chip === chip) this.failRequest(r, 'The board was taken off the bench before it answered.');
    this.dropNet(chip);
    this.irQuiet(chip);
    for (const [k, p] of this.sticky) if (p.chip === chip.id) { this.sticky.delete(k); this.problemsChanged = true; }
    chip.rt = null;
    chip.main = null;
    chip.run = 'off';
    chip.gone = true;
  }

  chip(id) { return this.chips.get(id) || null; }

  // Call after any change to parts, wires, properties or switch positions.
  touch() { this.structDirty = true; this.topoDirty = true; }

  simOf(part) {
    let s = this.ps.get(part.id);
    if (!s) {
      const def = DEFS[part.type];
      s = def.initSim ? def.initSim() : {};
      this.ps.set(part.id, s);
    }
    return s;
  }

  label(part) { return isBoardPart(part) ? this.labels[part.id] || DEFS[part.type].name : `${DEFS[part.type].name} ${this.labels[part.id] || ''}`.trim(); }

  // What a part sees of the simulator. A board gets the one of its own chip, where rt is
  // its runtime; every other part gets the shared one and asks for pins instead.
  makeCtx(chip) {
    const sim = this;
    return {
      chip,
      get rt() { return chip ? chip.rt : null; },
      get live() { return sim.state !== 'stopped'; },
      get now() { return sim.now; },
      get several() { return sim.chipList.length > 1; },
      // the bench time of this moment, and a way to have something happen a little later
      get clock() { return sim.clockNow(); },
      at(delayUs, fn) { sim.at(sim.clockNow() + delayUs, fn); },
      // a contact inside a part has moved: the nets are no longer what they were
      touch() { sim.touch(); sim.wakeInterrupts(null); },
      // work the circuit out now instead of at the end of the frame
      solve() { sim.ensureSolved(); },
      // the pins of a part that have a wire on them
      wired(id) { return sim.wiredPins.get(id) || NO_PINS; },
      again() { sim.structDirty = true; },
      dirty() { sim.structDirty = true; sim.wakeInterrupts(null); },
      problem(key, level, message, partId) { (sim.liveNext || sim.live).set(key, { key, level, message, partId }); },
      sticky(key, level, message, partId) { sim.addSticky(key, level, message, partId); },
      label(part) { return sim.label(part); },
      // every GPIO, of any board, that shares a signal net with this pin
      pinsOn(key) { return sim.gpioNets.get(sim.circuit.signalNet(key)) || []; },
      // the parts of one kind that have this pin of theirs on the same signal net: the
      // chip before this one in a chain, whose data output feeds this data input
      partsOn(key, type, pinName) {
        const net = sim.circuit.signalNet(key);
        return sim.parts.filter((p) => p.type === type && sim.circuit.signalNet(pinKey(p, pinName)) === net);
      },
      stateOf(part) { return sim.simOf(part); },
      // Infrared light on the bench: what a remote control sends, every receiver sees.
      // A frame is { address, command, repeat }; t is bench time.
      // a remote sends: marks and spaces in turn, the first mark at bench time t
      irBurst(raw, t, src) {
        raw.forEach((us, i) => { sim.irLight(t, i % 2 === 0, src); t += us; });
        sim.irLight(t, false, src);
      },
      // the one GPIO that feeds this pin: the one `prefer` picks, else one that drives the
      // net, else the first one wired to it
      gpioOf(key, prefer) {
        const list = sim.gpioNets.get(sim.circuit.signalNet(key));
        if (!list || !list.length) return null;
        if (list.length === 1) return list[0];
        const strong = (r) => { const d = r.rt && r.rt.drive(r.gpio); return !!d && d.r <= 1000; };
        return (prefer && list.find((r) => r.rt && prefer(r.rt, r.gpio))) || list.find(strong) || list[0];
      },
    };
  }

  ctxOf(part) {
    const chip = this.chips.get(part.id);
    return chip ? chip.ctx : this.ctx;
  }

  // chip: the id of the board whose sketch the problem is about, when `line` is given
  addSticky(key, level, message, partId, line, chip) {
    const prev = this.sticky.get(key);
    if (prev) { prev.count++; return; }
    this.sticky.set(key, { key, level, message, partId, line, chip, count: 1 });
    this.problemsChanged = true;
  }

  dropSticky(prefix) {
    for (const k of [...this.sticky.keys()]) if (k.startsWith(prefix)) { this.sticky.delete(k); this.problemsChanged = true; }
  }

  // Another project came onto the bench: what was said about the old one no longer holds.
  forgetProblems() {
    this.sticky = new Map();
    this.problemsChanged = true;
  }

  // A reset of one board: what its sketch and the parts complained about starts afresh.
  clearSticky(chip) {
    for (const [k, p] of this.sticky) if (!p.chip || p.chip === chip.id) this.sticky.delete(k);
    this.problemsChanged = true;
  }

  // Live problems come and go with every change in the circuit. A warning that only
  // holds while a blinking pin is HIGH would flicker, and one that holds for a single
  // frame during boot is noise. So a problem must persist for a moment before it is
  // shown, and stays for a few seconds after it was last seen.
  visibleLive() {
    const out = [];
    for (const [k, e] of this.track) {
      if (e.gone === null) {
        if (e.shown || this.clock - e.first >= 250) { e.shown = true; out.push(e.p); }
      } else if (e.shown && this.clock - e.gone < 2500) out.push(e.p);
      else this.track.delete(k);
    }
    return out;
  }

  problems() {
    const order = { error: 0, warn: 1, info: 2 };
    return [...this.sticky.values(), ...this.visibleLive()].sort((a, b) => order[a.level] - order[b.level]);
  }

  /* ---- circuit ---- */

  build() {
    const c = new Circuit();
    const breadboards = this.parts.filter((p) => DEFS[p.type].isBoard);
    this.plugs = [];                  // every pin that sits in a breadboard hole: { part, pin, bb, hole }

    for (const part of this.parts) {
      const def = DEFS[part.type];
      for (const [a, b] of def.links) c.join(pinKey(part, a), pinKey(part, b));
      if (def.isBoard) continue;
      // a pin sitting exactly on a breadboard hole is plugged into it
      for (const bb of breadboards) {
        const bdef = DEFS[bb.type];
        for (const pin of def.pins) {
          const w = pinPos(part, pin);
          const l = toLocal(bb, w.x, w.y);
          const hole = bdef.holeAt(l.x, l.y);
          if (hole) { c.join(pinKey(part, pin.id), pinKey(bb, hole)); this.plugs.push({ part, pin: pin.id, bb, hole }); }
        }
      }
    }

    this.wireEls = new Map();
    this.wiredPins = new Map();
    const wired = (end) => {
      if (!this.wiredPins.has(end.part)) this.wiredPins.set(end.part, new Set());
      this.wiredPins.get(end.part).add(end.pin);
    };
    for (const w of this.wires) {
      const pa = this.byId.get(w.from.part), pb = this.byId.get(w.to.part);
      if (!pa || !pb) continue;
      wired(w.from); wired(w.to);
      this.wireEls.set(w.id, c.addWire(pinKey(pa, w.from.pin), pinKey(pb, w.to.pin), w));
    }

    if (this.state !== 'stopped') {
      for (const part of this.parts) {
        const def = DEFS[part.type];
        if (def.circuit) def.circuit(part, c, (pin) => pinKey(part, pin), this.simOf(part), this.ctxOf(part));
      }
    }
    // Every board is powered over USB, and the USB sockets of one computer share their
    // ground: so the GND of every board is 0 V, wired together or not.
    const grounds = this.chipList.map((chip) => chip.id + ':' + chip.board.gnd);
    c.finish(grounds.length ? grounds : 'none:GND');
    this.edgeParts = this.parts.filter((p) => DEFS[p.type].onEdge);
    this.sliceParts = this.parts.filter((p) => DEFS[p.type].slice);
    this.irEyes = this.parts.filter((p) => p.type === 'irrecv');
    this.irLeds = this.parts.filter((p) => p.type === 'irled');
    this.buzzers = this.parts.filter((p) => p.type === 'buzzer');
    if (this.topoDirty) this.irLinks.clear();

    // which GPIOs sit on which signal net
    this.gpioNets = new Map();
    for (const chip of this.chipList) {
      for (const n of Object.keys(chip.board.GPIO)) {
        const root = c.signalNet(chip.key(Number(n)));
        if (!this.gpioNets.has(root)) this.gpioNets.set(root, []);
        this.gpioNets.get(root).push(chip.ref(Number(n)));
      }
    }
    this.circuit = c;
    this.topoDirty = false;
  }

  // quiet: the caller only wants the voltages. When nothing but the charge of a capacitor
  // has moved, the parts then look at the new solution later, with the next full call.
  ensureSolved(quiet) {
    if (this.solving) return;
    if (!this.structDirty && !this.dutyDirty && !this.capStale && (quiet || !this.afterDue)) return;
    this.solving = true;
    try {
      let rounds = 0;
      if (this.structDirty) {
        while (this.structDirty && rounds++ < 6) {
          this.structDirty = false;
          this.dutyDirty = false;
          this.capStale = false;
          this.afterDue = false;
          this.build();
          this.circuit.solve();
          this.solveCount++;
          this.afterSolve();
        }
        return;
      }
      const duty = this.dutyDirty;
      if (duty) {
        this.dutyDirty = false;
        this.syncDuty();
      }
      if (this.capStale) {
        this.capStale = false;
        this.circuit.solve();
        this.solveCount++;
      } else if (duty) { this.circuit.blend(); this.flowCache = null; }    // the currents changed, the solutions did not
      if (quiet && !duty) {
        this.afterDue = true;
        this.sampleTrace();
      } else {
        this.afterDue = false;
        this.afterSolve();
      }
    } finally {
      this.solving = false;
    }
  }

  // The duty cycle of every PWM pin, as its sketch has it now.
  syncDuty() {
    for (const e of this.circuit.pwm) {
      const chip = this.chips.get(e.pwm.part);
      const d = chip && chip.rt ? chip.rt.drive(e.pwm.gpio) : null;
      if (d && d.pwm) e.pwm.duty = d.duty;
    }
  }

  /* ---- capacitors ---- */

  // Lets the capacitors charge and discharge up to bench time t (microseconds), in the
  // circuit as it stands. lazy: the caller only reads a pin, so a change too small for a
  // pin to notice waits and is taken together with the next one.
  //
  // Only the solver is asked on the way, not the parts: what is out of date stays marked
  // so, and the next ensureSolved() does its full round with the new charge.
  advanceCaps(t, lazy) {
    if (!this.hasCaps || this.solving || this.state === 'stopped' || t <= this.capT) return;
    let solved = !this.capStale;
    if (this.structDirty) {
      this.build();
      solved = false;
    } else if (this.dutyDirty) {
      this.syncDuty();
      if (solved) { this.circuit.blend(); this.flowCache = null; }
    }
    const c = this.circuit;
    for (let n = 0; n < CAP_STEPS; n++) {
      if (!solved) {
        c.solve();
        this.solveCount++;
        solved = true;
        if (!this.structDirty) { this.capStale = false; this.afterDue = true; }
      }
      const h = (t - this.capT) / 1e6;
      const drift = c.capDrift(h);
      if (drift < CAP_REST) break;
      if (lazy && drift < CAP_SKIP) return;
      // a circuit with diodes or transistors is taken in stretches; the last one gets the rest
      const step = c.capStep(h, n < CAP_STEPS - 1 ? CAP_DV : Infinity);
      if (!step) break;
      c.caps.forEach((e, k) => {
        const s = this.simOf(e.ref);
        s.vc += step.dv[k];
        e.v = s.vc;
      });
      this.capStale = true;
      solved = false;
      if (step.dt >= h) break;
      this.capT += step.dt * 1e6;
    }
    this.capT = t;
  }

  // A sketch is about to touch a pin again. If time has passed since it last changed one,
  // the capacitors live through that time first, in the circuit that change left behind.
  // A sketch that flips pins thousands of times a frame gets this less and less often:
  // the pulses it makes are then lumped together, and the bench stays fast.
  settle(chip) {
    const t = chip.t0 + chip.rt.t;
    if (this.hasCaps && t - this.capT >= SETTLE_US * Math.pow(2, Math.floor(this.settles / (SETTLE_RUN * Math.max(1, this.speed))))) {
      this.settles++;
      this.advanceCaps(t);
    }
    // The same for light. A sketch that switches LEDs faster than the bench is drawn, to
    // multiplex a display, leaves each state standing for a while. That state is solved
    // here, before the next change, and lightTo() then counts it for as long as it lasted.
    if (!this.sliceParts.length || !this.structDirty) return false;
    if (t - this.lightAt >= LIGHT_US && this.slices < LIGHT_MAX) {
      this.slices++;
      this.ensureSolved();
      return false;
    }
    // too early: the sketch is still in the middle of its change. Ask again at the next pin call.
    return this.slices < LIGHT_MAX;
  }

  // The LEDs add up the light they gave up to bench time t, in the circuit as it is solved
  // now. What is drawn is the average over the frame, which is what an eye makes of it.
  lightTo(t) {
    const dt = t - this.lightAt;
    if (dt <= 0) return;
    this.lightAt = t;
    if (this.state !== 'running') return;
    for (const part of this.sliceParts) DEFS[part.type].slice(part, this.simOf(part), dt);
  }

  afterSolve() {
    const c = this.circuit;
    this.liveNext = new Map();
    if (this.state !== 'stopped') {
      for (const part of this.parts) {
        const def = DEFS[part.type];
        if (def.after) def.after(part, c, (pin) => pinKey(part, pin), this.simOf(part), this.ctxOf(part));
      }
      // a module that is wired up but has no supply is a common slip, so say it plainly
      for (const part of this.parts) {
        const s = this.simOf(part);
        if (!s || s.powered !== false) continue;
        const next = this.liveNext || this.live;
        if ([...next.keys()].some((k) => k.endsWith('-v-' + part.id))) continue;
        const wired = this.wires.some((w) => w.from.part === part.id || w.to.part === part.id)
          || DEFS[part.type].pins.some((pin) => c.voltage(pinKey(part, pin.id)) !== null);
        if (wired) this.ctx.problem('nopwr-' + part.id, 'info', `${this.label(part)} has no power yet. It needs both a supply wire and a ground wire before it does anything.`, part.id);
      }
      this.checkAddresses(c);
      if (this.chipList.length > 1) this.checkGrounds(c);
    }
    this.wireCurrent = new Map();
    for (const [id, el] of this.wireEls) this.wireCurrent.set(id, c.current(el));
    this.sampleTrace();
    // only report a change when the set of problems really differs
    const before = [...this.live.keys()].join('|'), after = [...this.liveNext.keys()].join('|');
    if (before !== after) this.problemsChanged = true;
    else for (const [k, v] of this.liveNext) if (this.live.get(k).message !== v.message) { this.problemsChanged = true; break; }
    this.live = this.liveNext;
    this.liveNext = null;
    for (const [k, p] of this.live) {
      const e = this.track.get(k);
      if (e) { e.p = p; e.gone = null; } else this.track.set(k, { p, first: this.clock, gone: null, shown: false });
    }
    for (const [k, e] of this.track) if (!this.live.has(k) && e.gone === null) e.gone = this.clock;
  }

  // Two boards that share a signal wire but no ground wire. That works on this bench, and
  // on a real one only while both hang on the same computer.
  // Two parts on one I2C bus that answer at the same address talk over each other.
  checkAddresses(c) {
    const seen = new Map();
    for (const part of this.parts) {
      const def = DEFS[part.type];
      if (!def.i2c) continue;
      const s = this.simOf(part);
      if (!s.powered || !s.sda || !s.sda.length || !s.scl.length) continue;
      const addr = def.i2c(part, s);
      const key = `${c.signalNet(pinKey(part, 'SDA'))}|${c.signalNet(pinKey(part, 'SCL'))}|${addr}`;
      const other = seen.get(key);
      if (!other) { seen.set(key, part); continue; }
      const mpu = [other, part].find((p) => p.type === 'mpu6050');
      const way = mpu ? `Wire the AD0 pin of ${this.label(mpu)} to 3V3 to move it to 0x69.`
        : def.props.addr || DEFS[other.type].props.addr ? 'Give one of them the other address.' : 'They cannot share a bus: put one on other pins with a bus of its own.';
      this.ctx.problem(`i2c-clash-${part.id}`, 'warn', `${this.label(other)} and ${this.label(part)} are on the same I2C bus and both answer at address 0x${addr.toString(16).toUpperCase()}, so neither can be read. ${way}`, part.id);
    }
  }

  checkGrounds(c) {
    const gnd = (chip) => chip.id + ':' + chip.board.gnd;
    const seen = new Set();
    for (const refs of this.gpioNets.values()) {
      if (refs.length < 2) continue;
      const first = refs[0].chip;
      for (const r of refs) {
        const other = r.chip;
        if (other === first || !first.rt || !other.rt) continue;
        const key = `gnd-${first.id}-${other.id}`;
        if (seen.has(key) || c.sameSignal(gnd(first), gnd(other))) continue;
        seen.add(key);
        this.ctx.problem(key, 'info', `${first.label} and ${other.label} are wired pin to pin, but not ground to ground. Here that works, because every board gets its power over USB from the same computer. On separate supplies (batteries, two chargers) the signal means nothing until a wire joins GND to GND.`, other.id);
      }
    }
  }

  // Called once per frame: advances the smoothing clock and notes visible changes.
  tickProblems(dtMs) {
    this.clock += dtMs;
    if (!this.track.size && !this.visibleKey) return;
    const key = this.visibleLive().map((p) => p.key + p.message).join('|');
    if (key !== this.visibleKey) { this.visibleKey = key; this.problemsChanged = true; }
  }

  /* ---- what the chips ask ---- */

  // What an input pin sees right now, for the trace: { v, floating } or null.
  tracePin(chip, gpio) {
    const c = this.circuit;
    const key = chip.key(gpio);
    if (c.node(key) === null) {
      const d = chip.rt.drive(gpio);
      return d ? { v: d.v, floating: false } : { v: 0, floating: true };
    }
    return { v: c.voltage(key), floating: c.isFloating(key) };
  }

  sampleTrace() {
    if (this.state === 'stopped') return;
    for (const chip of this.chipList) if (chip.rt) chip.trace.sample(chip.rt, (n) => this.tracePin(chip, n));
  }

  // A pin of some board changed: the other boards look at their interrupt pins again.
  /* ---- infrared light ---- */

  // Light from `src` starts or stops flashing at bench time t. There is one room, and
  // every receiver in it sees every light.
  irLight(t, on, src) {
    for (const part of this.irEyes) DEFS.irrecv.light(part, this.simOf(part), this.ctx, t, on, src);
  }

  // A pin starts or stops a PWM fast enough to be the carrier of a remote control. Which
  // IR LEDs it flashes, through whatever is between them, is read from the solved circuit
  // the first time and kept until the wiring changes.
  carrier(chip, gpio, on) {
    if (!this.irLeds.length) return;
    const key = chip.id + '/' + gpio, t = chip.t0 + chip.rt.t;
    if (!on) {
      for (const src of this.irOn.get(key) || []) this.irLight(t, false, src);
      this.irOn.delete(key);
      return;
    }
    if (this.topoDirty || !this.irLinks.has(key)) {
      this.ensureSolved();
      this.irLinks.set(key, this.irLeds.filter((p) => this.simOf(p).lines.some((l) => l.part === chip.id && Number(l.gpio) === gpio)));
    }
    const lit = [];
    for (const part of this.irLinks.get(key)) {
      const s = this.simOf(part);
      if (s.burned) continue;
      s.marks++; s.sentAt = t;
      lit.push('led:' + part.id + ':' + key);
      this.irLight(t, true, lit[lit.length - 1]);
    }
    if (lit.length) this.irOn.set(key, lit);
  }

  // The PWM of a pin started, changed or stopped: a buzzer on it changes its tone at that
  // moment, which is what keeps a melody in time.
  pwmChange(chip, gpio, pwm) {
    if (!this.buzzers || !this.buzzers.length) return;
    const t = chip.t0 + chip.rt.t;
    for (const part of this.buzzers) DEFS.buzzer.pwm(part, this.simOf(part), chip.id + '/' + gpio, pwm, t);
  }

  // A board that restarts or goes to sleep stops sending.
  irQuiet(chip) {
    for (const [key, lit] of this.irOn) {
      if (!key.startsWith(chip.id + '/')) continue;
      for (const src of lit) this.irLight(this.now, false, src);
      this.irOn.delete(key);
    }
  }

  wakeInterrupts(except) {
    for (const chip of this.chipList) if (chip !== except && chip.rt && chip.rt.isrCount) chip.rt.irqCheck = true;
  }

  dirty(structural, chip) {
    if (this.hasCaps && chip && chip.rt) {
      // up to this moment the capacitors saw the circuit as it was before the change
      if (!this.structDirty && !this.dutyDirty) this.advanceCaps(chip.t0 + chip.rt.t);
      chip.rt.unsettled = true;
    }
    if (this.sliceParts.length && chip && chip.rt) {
      // and the LEDs shone as that circuit made them
      if (!this.structDirty && !this.dutyDirty) {
        if (this.afterDue) this.ensureSolved();
        this.lightTo(chip.t0 + chip.rt.t);
      }
      chip.rt.unsettled = true;
    }
    if (structural) this.structDirty = true; else this.dutyDirty = true;
    if (chip && chip.rt) chip.trace.mark(chip.rt);
    if (structural && this.chipList.length > 1) this.wakeInterrupts(chip);
  }

  readPin(chip, gpio) {
    const rt = chip.rt;
    if (chip.dead && chip.dead[gpio]) return { v: 0, floating: false };
    this.advanceCaps(chip.t0 + rt.t, true);
    this.ensureSolved(true);
    const key = chip.key(gpio);
    const c = this.circuit;
    const v = c.instantVoltage(key, rt.t);
    if (v === null) {
      const d = rt.drive(gpio);
      if (!d) return { v: 0, floating: true };
      if (d.pwm) {
        const phase = (rt.t * d.freq) / 1e6;
        return { v: phase - Math.floor(phase) < d.duty ? d.v : 0, floating: false };
      }
      return { v: d.v, floating: false };
    }
    return { v, floating: c.isFloating(key) };
  }

  // Returns how many parts took the edge as one of theirs.
  gpioEdge(chip, gpio, level) {
    if (!this.edgeParts) return 0;
    let heard = 0;
    for (const part of this.edgeParts) {
      const def = DEFS[part.type];
      // Make sure wiring info is current before the part reacts. A logic chip (edgeFast)
      // takes thousands of edges a second and only needs to know which pin is which, and
      // that changes with the wiring, not with the levels.
      // (ready: the part has looked at its wiring since the sketch started).
      const s = this.simOf(part);
      if (!def.edgeFast || this.topoDirty || !s.ready) this.ensureSolved();
      if (def.onEdge(part, s, chip.rt, gpio, level, this.ctx)) heard++;
    }
    return heard;
  }

  partsOn(chip, type, pinName, gpio) {
    this.ensureSolved();
    const c = this.circuit;
    const net = c.signalNet(chip.key(gpio));
    return this.parts.filter((p) => p.type === type && this.simOf(p).powered && c.signalNet(pinKey(p, pinName)) === net);
  }

  i2cAddresses(chip, sda, scl) {
    this.ensureSolved();
    const on = (list, gpio) => !!list && list.some((r) => r.chip === chip && r.gpio === gpio);
    const out = [];
    for (const p of this.parts) {
      const def = DEFS[p.type];
      if (!def.i2c) continue;
      const s = this.simOf(p);
      if (s.powered && on(s.sda, sda) && on(s.scl, scl)) out.push(def.i2c(p, s));
    }
    return out;
  }

  // The part that answers at an I2C address on the bus of these two GPIOs: { part, s, t }
  // with its state and the time on the bench, or null. A sensor has its chip in s.dev.
  // Two parts with the same address both answer: every write reaches both, and of what
  // they send back only the bits survive that both leave HIGH (clash is the second part).
  i2cTalk(chip, sda, scl, addr) {
    this.ensureSolved();
    const on = (list, gpio) => !!list && list.some((r) => r.chip === chip && r.gpio === gpio);
    const hits = [];
    for (const p of this.parts) {
      const def = DEFS[p.type];
      if (!def.i2c) continue;
      const s = this.simOf(p);
      if (s.powered && on(s.sda, sda) && on(s.scl, scl) && def.i2c(p, s) === addr) hits.push({ part: p, s });
    }
    if (!hits.length) return null;
    const t = chip.t0 + (chip.rt ? chip.rt.t : 0);
    if (hits.length === 1) return { ...hits[0], t };
    const devs = hits.map((h) => h.s.dev).filter(Boolean);
    const dev = devs.length ? {
      kind: 'clash',
      write(bytes, at) { for (const d of devs) d.write(bytes, at); },
      read(n, at) {
        const out = new Array(n).fill(255);
        for (const d of devs) d.read(n, at).forEach((v, i) => { out[i] &= v; });
        return out;
      },
    } : null;
    return { part: hits[0].part, s: { dev }, t, clash: hits[1].part };
  }

  touched(chip, gpio) {
    this.ensureSolved();
    const c = this.circuit;
    const net = c.signalNet(chip.key(gpio));
    return this.parts.some((p) => p.type === 'touch' && this.simOf(p).touching && c.signalNet(pinKey(p, 'PAD')) === net);
  }

  // A serial port sent text out of its TX pin: every port with its RX pin on that wire gets it.
  uartSend(chip, port, text) {
    if (this.topoDirty) this.ensureSolved();
    const refs = this.gpioNets.get(this.circuit.signalNet(chip.key(port.txPin)));
    if (!refs || refs.length < 2) {
      if (port.port) chip.warn(`uart-open-${port.port}`, `${port.name} sends on GPIO${port.txPin}, but that pin is not wired to any other pin. Connect it to the RX pin of the port that should receive.`);
      return;
    }
    // The port sends what it was given by itself, character after character: the other
    // side has it when the last of them has left.
    const arrive = () => {
      for (const r of refs) {
        const rt = r.rt;
        if (!rt) continue;
        for (const u of rt.uarts) {
          if (!u.begun || u.rxPin !== r.gpio) continue;
          if (u.baud !== port.baud) {
            r.chip.warn(`uart-baud-${u.port}`, `${u.name} listens at ${u.baud} baud, but ${chip === r.chip ? '' : chip.label + ' '}${port.name} sends at ${port.baud}. At different speeds only rubbish arrives: give both begin() calls the same number.`);
          }
          u.receive(text, port.baud);
        }
      }
    };
    const when = chip.t0 + (port.txEnd || 0);
    if (when > this.clockNow() + 1) this.at(when, arrive);
    else arrive();
  }

  /* ---- flash memory ---- */

  clearFlash() { for (const chip of this.chipList) chip.clearFlash(); }

  /* ---- the air ---- */

  // Where a part is, for the radios: the middle of it, in bench units.
  posOf(id) {
    let p = this.posCache.get(id);
    if (!p) {
      const part = this.byId.get(id);
      if (part) { const b = partBounds(part); p = { x: b.x + b.w / 2, y: b.y + b.h / 2 }; } else p = { x: 0, y: 0 };
      this.posCache.set(id, p);
    }
    return p;
  }

  // One centimetre on the bench is this many centimetres for the radios.
  get radioScale() { return this.air.scale; }
  setRadioScale(n) { this.air.scale = SCALES.includes(Number(n)) ? Number(n) : 100; }

  makeNet(chip, notify) {
    return new ChipNet(this.air, { id: chip.id, label: chip.label, mac: chip.mac, pos: () => this.posOf(chip.id), bands: chip.board.radio.bands, hostname: chip.hostname, notify });
  }

  // The transceiver of an nRF24L01 goes into the air where its module lies, or with
  // part null out of it: the sketch began on it, or the wiring no longer reaches it.
  radioPlace(chip, dev, part) {
    if (!part) { dev.leave(); return; }
    dev.join(this.air, { id: part.id, label: `${this.labels[part.id] || 'nRF24L01+'} on ${chip.label}`, pos: () => this.posOf(part.id) });
  }

  // The radios of a board lose power: no goodbye, the others notice by the silence.
  dropNet(chip) {
    if (chip.rt) for (const r of chip.rt.radios) { r.part = null; r.dev.leave(); }
    const dev = chip.netDev;
    if (!dev) return;
    chip.netDev = null;
    this.air.as(this.now, () => { this.laptop.leave(dev); dev.destroy(); });
  }

  // A fresh room: nobody sends, nothing is in flight.
  resetAir() {
    for (const chip of this.chipList) chip.netDev = null;
    this.air.reset();
    this.routers = new Map();
    this.laptop = new Laptop(this.air);
    this.inet = this.makeOutside();
    this.syncRouters();
  }

  /* ---- the outside: what a router's uplink leads to ---- */

  makeOutside() {
    const out = new PG.inet.Outside(this.air);
    out.onRefuse = (r) => this.outsideSilent(r);
    return out;
  }

  // The board behind an address on the network of a router, or null.
  chipOn(router, ip) {
    return this.chipList.find((c) => c.netDev && c.netDev.staNet.up && c.netDev.staNet.ip === ip && (router.aps[2].stations.has(c.netDev.sta.mac) || router.aps[5].stations.has(c.netDev.sta.mac))) || null;
  }

  // A packet went out through a router and met nothing that answers: say so once, on the
  // board that sent it.
  outsideSilent(r) {
    const e = r.router.inner(r.proto, r.sport);
    const chip = e ? this.chipOn(r.router, e.ip) : null;
    if (!chip) return;
    const only = 'Out there this simulator has a time server (NTP, UDP port 123) and an MQTT broker (TCP port 1883), under any host name, and nothing else';
    let text;
    if (r.kind === 'nohost') text = `${r.dst} does not exist: nothing answers at that address. ${only}; their addresses start with 203.0.113.`;
    else if (r.kind === 'udp') text = `The UDP packet to port ${r.dport} of ${r.dst} got no answer: nothing listens there. ${only}.`;
    else text = `The connection to port ${r.dport} of ${r.dst} was refused: nothing listens there. ${only}: no web servers${r.dport === 443 || r.dport === 8883 ? ', and no encryption, so neither HTTPS nor MQTT over TLS (port 8883). Use port 1883 for MQTT' : r.dport === 80 ? ', so an HTTP request only works between the boards on the bench' : ''}.`;
    this.addSticky(`${chip.id}/inet-${r.kind}-${r.kind === 'nohost' ? r.dst : r.dport}`, 'warn', text, null, chip.rt ? chip.rt.L : undefined, chip.id);
  }

  // A packet for the outside reached a router whose uplink is off.
  outsideOff(router, pkt) {
    const chip = this.chipOn(router, pkt.src);
    if (!chip) return;
    this.addSticky(`${chip.id}/inet-off`, 'warn', `${router.label} has no way out: its uplink is switched off, so a packet for ${pkt.dst} ends there. Switch "Uplink" on in the settings of the router to reach the time server and the MQTT broker.`, null, chip.rt ? chip.rt.L : undefined, chip.id);
  }

  // The state of the MQTT broker, for the Network tab:
  // { clients: [{ id, label, online, keep, subs, will }], retained: [{ topic, payload, from }], log, seq }
  mqtt() {
    const b = this.inet.broker;
    const who = (addr, port) => {
      for (const r of this.routers.values()) {
        if (r.wanIp !== addr) continue;
        const e = r.inner('tcp', port);
        const chip = e ? this.chipOn(r, e.ip) : null;
        return chip ? chip.label : r.label;
      }
      return '';
    };
    return { clients: b.clients().map((c) => ({ ...c, label: c.online ? who(c.addr, c.port) : '' })), retained: [...b.retained.values()], log: b.log, seq: b.seq };
  }

  // A message from the form of the Network tab: it enters the broker as if a client had sent it.
  mqttPublish(topic, text, retain) {
    topic = String(topic);
    if (this.state === 'stopped') return 'The broker runs with the simulation: press Compile first.';
    if (!PG.inet.validTopic(topic)) return topic ? 'A topic to publish on has no + and no #.' : 'Name a topic, for example bench/led.';
    this.air.as(this.now, () => this.inet.broker.publish({ from: 'Network tab', topic, payload: PG.ip.toBytes(String(text)), qos: 0, retain: !!retain }));
    return '';
  }

  // The routers on the bench, with the settings of their parts.
  syncRouters() {
    const parts = this.parts.filter((p) => DEFS[p.type].router);
    if (!parts.length && !this.routers.size) return;
    this.air.as(this.now, () => {
      for (const [id, r] of this.routers) {
        if (this.byId.has(id)) continue;
        this.laptop.unplug(r);
        r.destroy();
        this.routers.delete(id);
      }
      for (const part of parts) {
        let r = this.routers.get(part.id);
        if (!r) {
          // 192.168.1.x for the first one, and never the 192.168.4.x of a board's own network
          const used = new Set([...this.routers.values()].map((x) => x.o.subnet));
          let subnet = 1;
          while (used.has(subnet) || subnet === 4) subnet++;
          r = new Router(this.air, { id: part.id, label: this.labels[part.id] || 'Router', mac: `D8:47:32:5C:${hex2(subnet * 16)}:00`, pos: () => this.posOf(part.id), subnet,
            outside: this.inet, noWay: (pkt) => this.outsideOff(r, pkt) });
          this.routers.set(part.id, r);
          this.laptop.plug(r);
        }
        const q = part.props;
        // a router without a name, or with a password WPA2 does not take, stays off the air
        const ok = q.power !== false && String(q.ssid || '') !== '' && routerPassOk(q.pass);
        r.apply({ power: ok, ssid: String(q.ssid || ''), pass: String(q.pass || ''), band: String(q.band || 'both'), ch2: Number(q.ch2) || 6, ch5: Number(q.ch5) || 36, uplink: q.uplink !== false });
        const s = this.simOf(part);
        s.on = q.power !== false;
        s.bands = r.bands();
        s.stations = r.stations().length;
        s.uplink = r.online;
        s.stamp = r.radios[2].stamp + r.radios[5].stamp;
      }
    });
  }

  // Every access point on the bench, as one board hears it (or, without a board, as it is).
  accessPoints(chip) {
    const me = chip && chip.netDev ? chip.netDev.radio : null;
    const out = [];
    const add = (ap, radio, label, owner) => {
      if (!ap.up || !radio.on) return;
      const mhz = mhzOf(radio.ch);
      out.push({ ssid: ap.ssid, bssid: ap.mac, band: radio.band, ch: radio.ch, secure: ap.secure, hidden: ap.hidden, label, owner,
        metres: me ? this.air.metres(radio, me) : 0, level: me ? this.air.level(radio, me, radio.power(RATES[radio.band === 5 ? 3 : 0]), mhz) : 0, stations: ap.count() });
    };
    for (const r of this.routers.values()) for (const b of [2, 5]) add(r.aps[b], r.radios[b], r.label, r);
    for (const c of this.chipList) if (c.netDev && c !== chip) add(c.netDev.ap, c.netDev.radio, c.label, c);
    return out;
  }

  // The networks the computer of the Network tab can reach: one for every router (by
  // cable) and one for every board that has opened a network of its own (over WiFi).
  // [{ key, kind: 'router' | 'board', label, ssid, ip, mask, hosts: [{ ip, mac, label, name }] }]
  networks() {
    const out = [];
    if (this.state === 'stopped') return out;
    const who = (mac) => {
      for (const c of this.chipList) if (c.netDev && (c.netDev.sta.mac === mac || c.netDev.ap.mac === mac)) return c.label;
      return mac.startsWith(this.laptop.mac.slice(0, 11)) ? 'This computer' : '';
    };
    for (const [id, r] of this.routers) {
      if (!r.cfg || !r.cfg.power) continue;
      const hosts = [{ ip: r.ip, mac: r.o.mac, label: r.label, name: 'router' }, { ip: this.laptop.wired.get(r).ip, mac: '', label: 'This computer', name: '' }];
      const joined = new Set(r.stations().map((x) => x.mac));
      for (const [mac, l] of r.server.leases) if (joined.has(mac)) hosts.push({ ip: l.ip, mac, label: who(mac), name: l.name });
      // a board with a fixed address has no lease
      for (const c of this.chipList) if (c.netDev && c.netDev.connected && joined.has(c.netDev.sta.mac) && !hosts.some((h) => h.mac === c.netDev.sta.mac)) hosts.push({ ip: c.netDev.staNet.ip, mac: c.netDev.sta.mac, label: c.label, name: '' });
      out.push({ key: id, kind: 'router', dev: r, label: r.label, ssid: r.cfg.ssid, ip: r.ip, mask: '255.255.255.0', bands: r.bands(), hosts });
    }
    for (const c of this.chipList) {
      const n = c.netDev;
      if (!n || !n.ap.up) continue;
      const hosts = [{ ip: n.apNet.ip, mac: n.ap.mac, label: c.label, name: '' }];
      for (const [mac, s] of n.ap.stations) {
        if (s.state !== 'ok') continue;
        const l = n.apServer && n.apServer.leases.get(mac);
        const other = this.chipList.find((x) => x.netDev && x.netDev.sta.mac === mac);
        hosts.push({ ip: l ? l.ip : other && other.netDev.staNet.up ? other.netDev.staNet.ip : '', mac, label: who(mac), name: l ? l.name : '' });
      }
      out.push({ key: c.id, kind: 'board', dev: n, chip: c, label: c.label, ssid: n.ap.ssid, ip: n.apNet.ip, mask: n.apNet.mask, bands: [n.radio.band], hosts });
    }
    return out;
  }

  // Who has a hardware address: the label of a board, a router or the computer, or ''.
  nameOf(mac) {
    if (!mac) return '';
    for (const c of this.chipList) {
      if (c.mac === mac) return c.label;
      if (c.netDev && c.netDev.ap.mac === mac) return c.label;
    }
    for (const r of this.routers.values()) if (mac === r.o.mac || mac === r.aps[2].mac || mac === r.aps[5].mac) return r.label;
    return mac.startsWith(this.laptop.mac.slice(0, 11)) ? 'Computer' : '';
  }

  // Every radio that is on, for the tables in the Network tab:
  // [{ id, label, sys, band, ch, mhz, bw, dbm, floor, count, stamp, roles: [{ text }],
  //    hears: [{ id, label, sys, ch, metres, dbm, ov }] }]
  // floor: the level in dBm from which another sender gets in its way; hears: every
  // other radio on its band, with the level it arrives at and how many dB of that fall
  // into this radio's own slice of the band (ov, -Infinity: none).
  radios() {
    const air = this.air, out = [];
    if (this.state === 'stopped') return out;
    const list = [];
    for (const r of air.nodes) {
      if (r.sys === 'wifi') { if (r.on) list.push({ r, band: r.band, ch: r.ch, mhz: mhzOf(r.ch), bw: bwOf(r.band), tx: r.power(RATES[r.band === 5 ? 3 : 0]), floor: WIFI_NOISE }); }
      else if (r.sys === 'nrf24') { if (r.ready) list.push({ r, band: 2, ch: r.channel, mhz: r.mhz, bw: r.spec.bw, tx: r.dbm, floor: r.spec.sens - r.spec.ci }); }
    }
    for (const me of list) {
      const r = me.r, roles = [];
      if (r.sys === 'wifi') {
        for (const i of r.ifs) {
          if (!i.enabled) continue;
          if (i.kind === 'ap' && i.up) roles.push({ text: `access point "${i.ssid}"`, stations: i.count() });
          if (i.kind === 'sta') roles.push({ text: i.state === 'run' ? `station on "${i.ap.ssid}"` : i.state === 'idle' ? 'station, not joined' : `station, joining "${i.ssid}"`, rssi: i.state === 'run' ? i.rssi : null });
        }
      } else roles.push({ text: r.listening ? 'listening' : 'ready to send' });
      const hears = list.filter((x) => x !== me && x.band === me.band).map((x) => ({
        label: x.r.label, id: x.r.id, sys: x.r.sys, ch: x.ch, metres: air.metres(x.r, r), dbm: air.level(x.r, r, x.tx, x.mhz), ov: overlapDb(x.mhz, x.bw, me.mhz, me.bw),
      }));
      out.push({ id: r.id, label: r.label, sys: r.sys, band: me.band, ch: me.ch, mhz: me.mhz, bw: me.bw, dbm: r.dbm, floor: me.floor, count: r.count, stamp: r.stamp, roles, hears,
        rate: r.sys === 'nrf24' ? r.spec.name : '', need: r.sys === 'nrf24' ? r.spec.sens : null });
    }
    return out;
  }

  // What the Inspect tab shows about the WiFi of a board, or null while its radio is off.
  wifiState(chip) {
    const n = chip && chip.netDev;
    if (!n || !n.radio.on || this.state === 'stopped') return null;
    const sta = n.sta, ap = n.ap;
    return {
      mode: n.mode, band: n.radio.band, channel: n.radio.ch, power: n.radio.dbm, mac: sta.mac,
      sta: !(n.mode & 1) ? null : { state: sta.state, status: n.status, reason: n.reason, ssid: sta.ap ? sta.ap.ssid : sta.ssid, bssid: sta.ap ? sta.ap.bssid : '', rssi: sta.state === 'run' ? sta.rssi : null,
        ip: n.staNet.up ? n.staNet.ip : null, gw: n.staNet.up ? n.staNet.gw : null },
      ap: !ap.up ? null : { ssid: ap.ssid, secure: ap.secure, ip: n.apNet.ip, mac: ap.mac,
        stations: [...ap.stations].filter(([, s]) => s.state === 'ok').map(([mac, s]) => ({ mac, rssi: (n.radio.peers.get(mac) || {}).rssi, ip: n.apServer && n.apServer.leases.get(mac) ? n.apServer.leases.get(mac).ip : '' })) },
      now: n.now.on ? { peers: n.now.peers.size, sent: n.now.sent, failed: n.now.failed, got: n.now.got } : null,
      frames: n.radio.count,
    };
  }

  // The address a browser would use for this board, or null while it has none.
  boardAddress(chip) {
    if (!chip || !chip.rt || chip.run !== 'running' || this.state === 'stopped' || !chip.netDev) return null;
    const n = chip.netDev;
    return n.connected ? n.staNet.ip : n.ap.up ? n.apNet.ip : null;
  }

  /* ---- the browser of the Network tab ---- */

  // The board that has an address, on one network or on any.
  chipAt(ip, network) {
    return this.chipList.find((c) => {
      const n = c.netDev;
      if (!n) return false;
      if (network && network.kind === 'board') return network.chip === c ? n.apNet.ip === ip : n.staNet.up && n.staNet.ip === ip && n.sta.ap && n.sta.ap.bssid === network.dev.ap.mac;
      if (network && network.kind === 'router') return n.staNet.up && n.staNet.ip === ip && n.sta.ap && [2, 5].some((b) => network.dev.aps[b].mac === n.sta.ap.bssid);
      return (n.staNet.up && n.staNet.ip === ip) || (n.apNet.up && n.apNet.ip === ip);
    }) || null;
  }

  // Sends one request to a sketch, the way a browser does: the computer opens a TCP
  // connection over the network (by cable to a router, or over WiFi to the network of a
  // board), sends the request and reads the answer. Returns a record that fills in as
  // things happen: state goes from 'waiting' to 'done' or 'failed'.
  // via: the key of the network to use, where the address alone does not say which.
  http(method, url, body, via) {
    const net = this.net;
    const rec = { id: ++net.seq, method: method === 'POST' ? 'POST' : 'GET', url, host: '', port: 80, path: '/', query: '', body: body || '',
      state: 'waiting', status: 0, type: '', text: '', headers: [], error: '', t0: this.now, ms: 0, chip: null, network: '', give: null };
    net.log.push(rec);
    if (net.log.length > 60) net.log.shift();
    let u = null;
    try { u = new URL(url); } catch (_) { /* handled below */ }
    if (!u || u.protocol !== 'http:') {
      return this.failRequest(rec, u && u.protocol === 'https:'
        ? 'The boards speak plain HTTP only. Start the address with http:// instead of https://.'
        : 'That is not an address. It looks like http://192.168.4.1/');
    }
    rec.host = u.hostname;
    rec.port = u.port ? Number(u.port) : 80;
    rec.path = decodeURIComponent(u.pathname) || '/';
    rec.query = u.search.slice(1);
    if (this.state === 'stopped') return this.failRequest(rec, 'The simulation is not running, so there is no board to ask. Press Compile first.');
    const nets = this.networks();
    if (!nets.length) {
      return this.failRequest(rec, this.routers.size
        ? 'This computer is on no network: the router on the bench is switched off or has no valid settings, and no board has opened a network of its own.'
        : 'This computer is on no network. Put a WiFi router on the bench (it is connected to this computer by cable), or let a sketch open a network with WiFi.softAP(): the computer joins it like a phone would.');
    }
    net.pending.push(rec);
    this.air.as(this.now, () => this.dial(rec, nets, via, u.pathname + u.search));
    return rec;
  }

  dial(rec, nets, via, target) {
    const air = this.air, laptop = this.laptop;
    const list = (n) => n.hosts.filter((h) => h.label !== 'This computer' && h.ip).map((h) => `${h.label} at ${h.ip}`).join(', ');
    const everyone = () => nets.map((n) => `"${n.ssid}": ${list(n) || 'nobody'}`).join('; ');

    const go = (host, network) => {
      if (rec.state !== 'waiting') return;
      rec.network = network.ssid;
      rec.chip = this.chipAt(host, network);
      const fetch = (iface) => {
        if (rec.state !== 'waiting') return;
        rec.give = laptop.fetch({ method: rec.method, host, port: rec.port, path: target, body: rec.body, via: iface }, (err, res) => {
          rec.give = null;
          if (!err) {
            const i = this.net.pending.indexOf(rec);
            if (i >= 0) this.net.pending.splice(i, 1);
            if (rec.state !== 'waiting') return;
            rec.state = 'done';
            rec.status = res.status;
            rec.type = res.type.split(';')[0].trim();
            rec.text = res.text;
            rec.headers = res.headers.filter(([k]) => !/^(content-type|content-length|connection)$/i.test(k));
            rec.ms = (air.t - rec.t0) / 1000;
            return;
          }
          rec.ms = (air.t - rec.t0) / 1000;
          this.failRequest(rec, this.explainFetch(err, rec, host, network, list));
        });
      };
      if (network.kind === 'router') { fetch(laptop.wired.get(network.dev)); return; }
      // the network of a board: the computer has to be a station on it first
      const w = laptop.join(network.dev);
      const t0 = air.t;
      const wait = () => {
        if (rec.state !== 'waiting') return;
        if (w.iface.up) { fetch(w.iface); return; }
        if (air.t - t0 > 8e6 || !network.dev.ap.up) {
          this.failRequest(rec, `This computer could not join "${network.ssid}", the network of ${network.label}${network.dev.ap.count() >= network.dev.ap.max ? `: it takes ${network.dev.ap.max} stations and is full` : ''}.`);
          return;
        }
        air.after(20000, wait);
      };
      wait();
    };

    // which network is meant
    const chosen = via && via !== 'auto' ? nets.find((n) => n.key === via) : null;
    if (isIp(rec.host)) {
      const fits = (chosen ? [chosen] : nets).filter((n) => sameNet(rec.host, n.ip, n.mask));
      if (!fits.length) {
        this.failRequest(rec, chosen
          ? `${rec.host} is not an address on "${chosen.ssid}", whose addresses start with ${chosen.ip.slice(0, chosen.ip.lastIndexOf('.') + 1)}. On it: ${list(chosen) || 'nobody yet'}.`
          : `No network of this computer leads to ${rec.host}. It can reach ${everyone()}. There are no web sites behind the routers: out there this simulator has a time server and an MQTT broker only.`);
        return;
      }
      // two boards may each have opened a network with the same addresses: take the one that has this address in use
      go(rec.host, fits.find((n) => n.hosts.some((h) => h.ip === rec.host)) || fits[0]);
      return;
    }
    // a name: the name server of a router knows the boards that asked it for an address
    const name = rec.host.toLowerCase().replace(/\.(local|lan|home)$/, '');
    for (const n of chosen ? [chosen] : nets) {
      const h = n.hosts.find((x) => x.name && x.name.toLowerCase() === name);
      if (h) { go(h.ip, n); return; }
    }
    this.failRequest(rec, `The name "${rec.host}" is not known on ${chosen ? `"${chosen.ssid}"` : 'any network of this computer'}. A router knows the boards that joined it under their host name (WiFi.setHostname(), or esp32- and the end of the MAC address); the network of a board has no name server, so use the address there. There are no web sites behind the routers: out there this simulator has a time server and an MQTT broker only. Reachable: ${everyone()}.`);
  }

  // Why a request of the Network tab failed, in words.
  explainFetch(err, rec, host, network, list) {
    const chip = rec.chip;
    const rt = chip && chip.rt;
    const the = chip ? chip.label : 'The board';
    const on = `"${network.ssid}"`;
    if (err === 'gone') return 'The request was given up.';
    if (err === 'noroute') return `This computer has lost its way to ${host}: it is no longer on ${on}.`;
    if (err === 'connect-timeout') {
      if (!chip) return `Nothing answers at ${host}. On ${on} are: ${list(network) || 'no boards yet'}.`;
      if (chip.run === 'crashed') return `The sketch of ${the} has crashed, so it does not answer. Look at the Problems tab, then press Compile.`;
      if (chip.run === 'sleeping') return `${the} is in deep sleep. Its radio is off, so it cannot hear the request.`;
      return `${the} at ${host} did not answer the connection request within 8 seconds. The packets may be getting lost on the way: look at the signal strength and the lost frames in the capture below.`;
    }
    if (err === 'refused') {
      const servers = rt ? [...rt.servers, ...rt.tcpServers] : [];
      const any = servers.find((s) => s.port === rec.port);
      return any
        ? `Connection refused on port ${rec.port}: the sketch of ${the} has a server for it but has not called server.begin() yet.`
        : servers.length
          ? `Connection refused: the sketch of ${the} listens on port ${servers[0].port}, not ${rec.port}.`
          : `Connection refused: nothing at ${host} is listening on port ${rec.port}. The sketch needs a WebServer and server.begin().`;
    }
    if (err === 'timeout') {
      const s = rt && rt.servers.find((x) => x.port === rec.port);
      const why = !s ? 'The sketch took the connection but never sent an answer.'
        : !s.polls ? 'The sketch never calls server.handleClient(). Put it into loop(): that call is what answers a waiting request.'
          : `loop() last called server.handleClient() ${((rt.t - s.lastPoll) / 1e6).toFixed(1)} s ago. A long delay() or a loop that never ends keeps the browser waiting.`;
      if (chip && rt) this.addSticky(chip.id + '/web-timeout', 'warn', 'A request from the Network tab got no answer for 8 seconds. ' + why, null, rt.L, chip.id);
      return `${the} did not answer within 8 seconds. ${why}`;
    }
    if (err === 'reset') return `${the} closed the connection in the middle of the answer: the board restarted, left the network, or the sketch stopped its server.`;
    if (err === 'empty') return `${the} closed the connection without sending anything.`;
    if (err === 'garbled') return `What came back from ${host} is not an HTTP answer. A sketch that answers by hand with a WiFiServer has to start with a line such as "HTTP/1.1 200 OK", then the headers, then an empty line.`;
    return `The request failed (${err}).`;
  }

  failRequest(rec, error) {
    const i = this.net.pending.indexOf(rec);
    if (i >= 0) this.net.pending.splice(i, 1);
    if (rec.state === 'waiting') {
      rec.state = 'failed'; rec.error = error;
      if (!rec.ms) rec.ms = (this.now - rec.t0) / 1000;
      if (rec.give) { const give = rec.give; rec.give = null; this.air.as(this.now, give); }
    }
    return rec;
  }

  // The requests one board has not answered yet end like this.
  failPending(chip, error) {
    for (const r of [...this.net.pending]) if (!chip || r.chip === chip) this.failRequest(r, error);
  }

  // The computer of the Network tab leaves a network that is gone.
  serviceNet() {
    for (const [dev] of [...this.laptop.wifi]) {
      if (dev.ap.up && this.chipList.some((c) => c.netDev === dev)) continue;
      this.air.as(this.now, () => this.laptop.leave(dev));
    }
  }

  /* ---- running ---- */

  // Compiles a sketch for a board without starting it. code: its text, or its files as
  // [{ name, code }] with the sketch itself first. Returns { ok, error?, warnings }; an
  // error and a warning say which file they are in.
  check(code, board) {
    try {
      const res = compile(code, board);
      return { ok: true, warnings: res.warnings, res };
    } catch (e) {
      if (e instanceof CompileError) return { ok: false, error: { message: e.message, line: e.line, col: e.col, file: e.file } };
      return { ok: false, error: { message: 'The simulator could not read this sketch: ' + e.message, line: 1, col: 1, file: MAIN_FILE } };
    }
  }

  // Compiles the sketch of every board and starts them all together. `codes` maps the id
  // of a board to its sketch (text, or files as for check()). Returns
  // { ok, errors: [{ chip, message, line, col, file }] }; when one sketch does not compile,
  // nothing starts.
  // images: for a board that runs firmware in place of its sketch, its id -> the loaded
  // file (firmware.js), or -> a text that says why there is none.
  start(codes, images = {}) {
    const built = [], errors = [];
    for (const chip of this.chipList) {
      const image = images[chip.id];
      if (image !== undefined && image !== null) {
        if (typeof image === 'string') errors.push({ chip: chip.id, message: image, line: 0, col: 0, firmware: true });
        else built.push([chip, '', null, { ok: true, warnings: [] }, image]);
        continue;
      }
      const code = codes[chip.id] || '';
      const checked = this.check(code, chip.board);
      chip.compileInfo = checked;
      let factory = null, error = checked.ok ? null : checked.error;
      if (checked.ok) {
        try { factory = instantiate(checked.res.js); } catch (e) { error = { message: 'Internal error while preparing the sketch: ' + e.message, line: 1, col: 1, file: MAIN_FILE }; }
      }
      if (error) errors.push({ chip: chip.id, ...error });
      else built.push([chip, code, factory, checked]);
    }
    if (errors.length) {
      this.stop();
      return { ok: false, errors };
    }
    this.sticky = new Map();
    this.live = new Map();
    this.track = new Map();
    this.net.log = [];
    this.failPending(null, 'The boards restarted before the answer came.');
    this.now = 0;
    this.timers = [];
    this.resetAir();
    this.capT = 0;
    this.lightAt = 0;
    this.state = 'running';
    this.resetParts(true);
    for (const [chip, code, factory, checked, image] of built) {
      chip.code = code;
      chip.files = checked.res ? checked.res.files : [MAIN_FILE];
      chip.macros = checked.res ? checked.res.macros : null;
      chip.watchCache = null;
      chip.breakConds = null;          // read again: the #define names may have changed
      this.placeBreaks(chip);
      chip.factory = factory;
      chip.image = image || null;
      chip.heldInReset = false;
      for (const w of checked.warnings) this.addSticky(`${chip.id}/cw-${w.pos}-${w.message.slice(0, 30)}`, 'warn', w.message, null, w.pos, chip.id);
      this.boot(chip, 'POWERON_RESET');
    }
    return { ok: true, errors };
  }

  // What there is to say about a firmware file before it has run a single instruction.
  firmwareNotes(chip, image) {
    image.notes.forEach((n, i) => this.addSticky(`${chip.id}/fw-note-${i}`, n.level, n.message, chip.id, 0, chip.id));
    if (image.board && image.board !== chip.board.type) {
      const made = PG.board.BOARDS[image.board];
      this.addSticky(`${chip.id}/fw-board`, 'warn', `${image.name} was built for the ${made.name}, and ${chip.label} is ${/^[AEIOU]/i.test(chip.board.name) ? 'an' : 'a'} ${chip.board.name}. Pin names such as LED_BUILTIN, SDA or A0 were turned into numbers when it was built, so here they mean other pins. Build it again with --board ${chip.board.type}.`, chip.id, 0, chip.id);
    }
    if (image.cpuTime) {
      this.addSticky(`${chip.id}/fw-cpu`, 'info', `${image.name} was built with --cpu-time: its own calculations take simulated time too, at an estimated ${PG.firmware.BLOCK_CYCLES} processor cycles for every basic block of code.`, chip.id, 0, chip.id);
    }
  }

  // fresh part state: new LEDs, released buttons keep their UI state. A capacitor is empty
  // again only when the whole bench starts afresh: the reset of a board does not drain it.
  resetParts(fresh) {
    for (const part of this.parts) {
      const def = DEFS[part.type];
      const old = this.ps.get(part.id) || {};
      const s = def.initSim ? def.initSim() : {};
      for (const keep of ['pressed', 'touching', 'boot', 'en', 'angle', 'jx', 'jy']) if (keep in old) s[keep] = old[keep];
      if (def.carry) def.carry(part, old, s, fresh);
      if (!fresh && def.farads && 'vc' in old) s.vc = old.vc;
      this.ps.set(part.id, s);
    }
  }

  // One board restarts. Alone on the bench it takes the parts with it, as a power cycle
  // would; next to other boards it leaves them be, since they may belong to another sketch.
  resetOthers() { if (this.chipList.length < 2) this.resetParts(); }

  // Starts one board's sketch from the top.
  // reason: POWERON_RESET, SW_CPU_RESET or DEEPSLEEP_RESET; cause: what woke the chip
  boot(chip, reason, cause) {
    this.resetOthers();
    this.failPending(chip, 'The board restarted before it answered.');
    this.dropNet(chip);
    this.irQuiet(chip);
    const rt = new Runtime(chip);
    chip.rt = rt;
    // the sketch starts a moment after the reset: until then the pins are let go
    chip.t0 = this.now + BOOT_US;
    // only a wake-up from deep sleep finds the RTC memory as it was left
    if (reason !== 'DEEPSLEEP_RESET') chip.rtcMem = null;
    // the clock of the chip (timelib.js) runs on through a restart and through deep sleep
    if (reason === 'POWERON_RESET') chip.sysTime = null;
    rt.rtcMem = chip.rtcMem;
    rt.wakeCause = reason === 'DEEPSLEEP_RESET' ? cause || 0 : 0;
    chip.sleep = null;
    rt.setBreaks(chip.breakLines, chip.breakConds);
    chip.stopped = null;
    chip.trace.reset();
    const factory = chip.factory;
    if (chip.image) this.firmwareNotes(chip, chip.image);
    // A sketch is the loop task of FreeRTOS, and the scheduler of rtos.js runs it. While the
    // sketch makes no task of its own, that is the same as running it directly.
    chip.main = chip.image ? PG.firmware.program(chip.image, rt, chip) : PG.rtos.scheduler(rt, (function* () {
      const prog = yield* factory(rt);
      yield* prog.setup();
      rt.returned();
      for (;;) {
        yield* prog.loop();
        rt.returned();
        if (rt.tick(LOOP_US)) yield;
        if (rt.multi) yield* rt.rtos.loopTurn();
      }
    })());
    chip.run = 'running';
    this.structDirty = true;
    // A chip that is held in reset, by EN or by a supply that is too low, says nothing
    // and reads its strapping pins only when it is let go: frame() does that.
    chip.quiet = reason === 'POWERON_RESET' && this.held(chip);
    if (!chip.quiet) this.announce(chip, reason);
    this.problemsChanged = true;
    if (this.hooks.state) this.hooks.state();
  }

  // Is the chip kept in reset: EN pulled LOW, or too little voltage to run on?
  held(chip) {
    this.ensureSolved();
    const part = this.byId.get(chip.id);
    const ps = part ? this.simOf(part) : null;
    return !!ps && !!(ps.enLow || ps.brown);
  }

  // The chip comes out of reset: the line its ROM prints, and the strapping pins, which
  // may keep the sketch from starting.
  announce(chip, reason) {
    const rt = chip.rt;
    const code = { SW_CPU_RESET: '0xc', DEEPSLEEP_RESET: '0x5' }[reason] || '0x1';
    const strap = reason === 'POWERON_RESET' ? this.strapped(chip) : null;
    if (strap) {
      chip.main = (function* () { for (;;) yield* rt.sleepUntil(rt.t + 1e6); })();
      this.addSticky(chip.id + '/strap', strap.level, strap.message, chip.id, 0, chip.id);
      if (this.hooks.serial) this.hooks.serial(strap.serial, 'sys', chip);
    } else if (this.hooks.serial) this.hooks.serial(`rst:${code} (${reason}),boot:0x13 (SPI_FAST_FLASH_BOOT)\n`, 'sys', chip);
  }

  // The strapping pins, as the chip reads them when it comes out of reset with every pin
  // let go. Null when it starts the sketch; otherwise { level, message, serial }.
  strapped(chip) {
    this.ensureSolved();
    const c = this.circuit, b = chip.board;
    const read = (gpio) => {
      if (b.PIN_ID_BY_GPIO[gpio] === undefined) return null;
      const key = chip.key(gpio);
      return c.node(key) === null || c.isFloating(key) ? null : c.voltage(key);
    };
    const boot = read(b.boot);
    if (boot !== null && boot < 1) {
      return { level: 'warn', serial: 'rst:0x1 (POWERON_RESET),boot:0x3 (DOWNLOAD_BOOT(UART0/UART1/SDIO_REI_REO_V2))\nwaiting for download\n',
        message: `${chip.label} started in download mode: GPIO${b.boot} was LOW when the chip came out of reset (the BOOT button, or a circuit that pulls the pin down). It waits for an upload and does not run the sketch. Let go of the pin and press EN.` };
    }
    // the classic ESP32 takes the voltage of its flash memory from GPIO12, the S3 from GPIO45
    const vsel = { esp32: 12, esp32s3: 45 }[b.type];
    const mtdi = vsel === undefined ? null : read(vsel);
    if (mtdi !== null && mtdi > 2) {
      return { level: 'error', serial: 'rst:0x10 (RTCWDT_RTC_RESET),boot:0x33 (SPI_FAST_FLASH_BOOT)\nflash read err, 1000\nets_main.c 371\n',
        message: `${chip.label} does not start: GPIO${vsel} was HIGH when the chip came out of reset. It is a strapping pin that picks the voltage of the flash memory, and HIGH picks 1.8 V, which the flash of this module does not run on. Keep GPIO${vsel} LOW or unconnected during reset: move what pulls it up to another pin.` };
    }
    return null;
  }

  // esp_deep_sleep_start(): the sketch is over. Everything it drove goes dark, the pins
  // let go, and only the wake-up sources it asked for can start the chip again.
  enterSleep(chip) {
    const old = chip.rt;
    const cfg = old.sleepCfg;
    let mem = {};
    try { if (old.rtcSave) mem = old.rtcSave(); } catch (_) { mem = {}; }
    chip.rtcMem = mem;
    if (cfg.timerUs === null && !cfg.ext0) {
      this.addSticky(chip.id + '/sleep-forever', 'info', 'The board went into deep sleep with nothing set up to wake it. Only the EN button or Compile brings it back. Call esp_sleep_enable_timer_wakeup() or esp_sleep_enable_ext0_wakeup() before esp_deep_sleep_start().', null, old.L, chip.id);
    }
    this.failPending(chip, 'The board went into deep sleep before it answered.');
    this.dropNet(chip);
    this.irQuiet(chip);
    this.resetOthers();
    const rt = new Runtime(chip);          // an idle chip: every pin lets go
    for (const [n, pull] of Object.entries(cfg.pulls)) if (rt.pins[n]) rt.pins[n].mode = pull;
    chip.rt = rt;
    chip.main = null;
    chip.stopped = null;
    chip.sleep = { leftUs: cfg.timerUs, timerUs: cfg.timerUs, ext0: cfg.ext0, slept: 0, line: old.L, upUs: old.t };
    chip.run = 'sleeping';
    this.structDirty = true;
    this.problemsChanged = true;
    if (this.hooks.state) this.hooks.state();
  }

  // One animation frame of a board's deep sleep: the clock runs, and the wake-up sources are watched.
  sleepFrame(chip, span) {
    const sl = chip.sleep;
    sl.slept += span;
    if (sl.ext0) {
      const pin = this.tracePin(chip, sl.ext0.pin);
      if (pin.floating) {
        this.addSticky(`${chip.id}/sleep-float-${sl.ext0.pin}`, 'warn', `GPIO${sl.ext0.pin} should wake the board, but during deep sleep nothing holds it at a level: the pull resistors of pinMode() are off while the chip sleeps. Add an external resistor (10 kΩ to ${sl.ext0.level ? 'GND' : '3V3'}), or call rtc_gpio_${sl.ext0.level ? 'pulldown' : 'pullup'}_en(GPIO_NUM_${sl.ext0.pin}) before sleeping.`, null, sl.line, chip.id);
      } else if (sl.ext0.level ? pin.v > 2 : pin.v < 1) {
        this.boot(chip, 'DEEPSLEEP_RESET', 2);
        return;
      }
    }
    if (sl.leftUs !== null) {
      sl.leftUs -= span;
      if (sl.leftUs <= 0) this.boot(chip, 'DEEPSLEEP_RESET', 4);
    }
  }

  stop() {
    this.failPending(null, 'The simulation was stopped before the board answered.');
    for (const chip of this.chipList) {
      this.dropNet(chip);
      this.irQuiet(chip);
      if (chip.rt) PG.flash.powerOff(chip);      // what the EEPROM library had not committed is gone
      chip.rt = null;
      chip.main = null;
      chip.image = null;
      chip.sleep = null;
      chip.rtcMem = null;
      chip.stopped = null;
      chip.run = 'off';
    }
    this.state = 'stopped';
    this.timers = [];
    this.live = new Map();
    this.track = new Map();
    this.structDirty = true;
    this.resetParts(true);
    this.ensureSolved();
    this.problemsChanged = true;
    if (this.hooks.state) this.hooks.state();
  }

  pause() { if (this.state === 'running') { this.state = 'paused'; if (this.hooks.state) this.hooks.state(); } }

  resume() {
    if (this.state !== 'paused') return;
    for (const chip of this.chipList) {
      chip.stopped = null;
      if (chip.rt) chip.rt.frameVars = null;
    }
    this.state = 'running';
    if (this.hooks.state) this.hooks.state();
  }

  /* ---- debugger ---- */

  // list: the breakpoints of a board as [file name, line]; a plain line means the sketch itself.
  // A third entry { cond, hits } gives a breakpoint a condition, an expression in the
  // language of the sketch, and says at which time round it first stops.
  setBreakpoints(chip, list) {
    chip.breakList = [...list].map((b) => (Array.isArray(b) ? b : [chip.files[0], b]));
    this.placeBreaks(chip);
  }

  // The running sketch knows its files by their position: a breakpoint in a file it does
  // not have (one that was added since Compile) waits for the next start.
  placeBreaks(chip) {
    const before = chip.breakConds || new Map();
    chip.breakLines = new Set();
    chip.breakConds = new Map();
    for (const [name, line, extra] of chip.breakList) {
      const i = chip.files.indexOf(name);
      if (i < 0) continue;
      const place = i * FILE_STEP + line;
      chip.breakLines.add(place);
      const text = extra && extra.cond ? String(extra.cond).trim() : '';
      const hits = extra && extra.hits > 1 ? Math.floor(extra.hits) : 1;
      const old = before.get(place);
      if (old && old.text === text && old.hits === hits) { if (text || hits > 1) chip.breakConds.set(place, old); continue; }
      // a new or changed condition counts from the start, and what was said about the old one is gone
      if (chip.rt && chip.rt.bpHits) chip.rt.bpHits.delete(place);
      this.dropSticky(`${chip.id}/bp-${place}/`);
      if (!text && hits < 2) continue;
      const read = text && PG.debug ? PG.debug.parse(text, chip.macros) : {};
      chip.breakConds.set(place, { text, hits, tree: read.tree || null, error: read.error ? read.error.replace(/\.$/, '') : null });
    }
    for (const place of before.keys()) if (!chip.breakConds.has(place)) this.dropSticky(`${chip.id}/bp-${place}/`);
    if (chip.rt) chip.rt.setBreaks(chip.breakLines, chip.breakConds);
  }

  // The watch list of a board, as the page keeps it: [text] -> [{ text, type, value, state }]
  // with state 'ok', 'scope' (a name that is not there where the sketch stands) or 'error'.
  // While the sketch runs an expression sees the global variables; at a stop the local ones too.
  watches(chip, texts) {
    const rt = chip && chip.rt;
    if (!rt || !PG.debug || chip.image) return texts.map((text) => ({ text, type: '', value: '', state: 'off' }));
    if (!chip.watchCache) chip.watchCache = new Map();
    const list = texts.map((text) => {
      let w = chip.watchCache.get(text);
      if (!w) { w = { text, ...PG.debug.parse(text, chip.macros) }; chip.watchCache.set(text, w); }
      return w;
    });
    if (chip.watchCache.size > 200) chip.watchCache = new Map();
    const at = chip.stopped && rt.frameVars;
    return PG.debug.watch(rt, list, at ? rt.frameVars : null, at ? rt.frameFn : null);
  }

  // Can this be the condition of a breakpoint or an entry of the watch list? '' or what is wrong.
  checkExpression(chip, text) {
    if (!PG.debug) return '';
    const r = PG.debug.parse(text, chip ? chip.macros : null);
    return r.error || '';
  }

  // The tasks of a board, for the debugger: [{ name, prio, core, state, line, current }]
  // with line as a place in the sketch. Empty while the sketch has made no task of its own.
  tasks(chip) {
    const rt = chip && chip.rt;
    return rt && PG.rtos ? PG.rtos.list(rt) : [];
  }

  // Runs one board on to its next line; the others run along for the same time. 'over'
  // treats a call to one of the sketch's own functions as one step, 'into' goes inside it,
  // 'out' runs until the current function returns.
  step(chip, kind) {
    if (this.state !== 'paused' || !chip || !chip.rt || chip.run !== 'running') return;
    chip.rt.step(kind || 'over');
    this.resume();
  }

  // What the Variables list shows for a board: { globals, locals, fn } with rows
  // { name, type, value }. locals is null unless the sketch is waiting at a statement.
  variables(chip) {
    const rt = chip && chip.rt;
    if (!rt) return { globals: [], locals: null, fn: null };
    // type: as the sketch wrote it, where the compiler knows ("uint32_t", "TaskHandle_t", "char *")
    const read = (rows) => rows.map(([name, get, type, written]) => {
      let value;
      try { value = describeValue(get(), type); } catch (_) { value = 'not set yet'; }
      // a pointer or a handle that points at nothing reads as the sketch wrote it
      if (value === '0' && written && /(\*|Handle_t)$/.test(written)) value = 'NULL';
      return { name, type: written || type, value };
    });
    let globals = [], locals = null;
    try { if (rt.vars) globals = read(rt.vars()); } catch (_) { globals = []; }
    if (chip.stopped && rt.frameVars) {
      try { locals = read(rt.frameVars()); } catch (_) { locals = null; }
    }
    return { globals, locals, fn: chip.stopped ? rt.frameFn : null, task: chip.stopped ? chip.stopped.task : null };
  }

  serialInput(chip, text) { if (chip && chip.rt) chip.rt.serialInput(text); }

  crash(chip, e) {
    this.failPending(chip, 'The sketch crashed before the board answered.');
    this.dropNet(chip);
    this.irQuiet(chip);
    const rt = chip.rt;
    const line = rt ? rt.L : 0;
    let serial, message;
    if (chip.image) {
      ({ serial, message } = PG.firmware.explain(e));
      if (this.hooks.serial) this.hooks.serial('\n' + serial, 'err', chip);
      this.addSticky(chip.id + '/crash', 'error', `The firmware crashed. ${message}`, chip.id, 0, chip.id);
      chip.run = 'crashed';
      chip.crashLine = 0;
      if (this.hooks.state) this.hooks.state();
      return;
    }
    if (e instanceof SketchCrash) {
      serial = `Guru Meditation Error: Core  1 panic'ed (${e.reason}). Exception was unhandled.\n`;
      message = e.message;
    } else if (e instanceof RangeError) {
      serial = '***ERROR*** A stack overflow in task loopTask has been detected.\n';
      message = 'Stack overflow: a function keeps calling itself and never returns. Check for a function that calls itself without a stopping condition.';
    } else {
      serial = "Guru Meditation Error: Core  1 panic'ed (LoadProhibited). Exception was unhandled.\n";
      message = `The sketch used a value that does not exist, for example an array index out of range or an object that was never set up. (${e.message})`;
    }
    if (this.hooks.serial) this.hooks.serial('\n' + serial, 'err', chip);
    this.addSticky(chip.id + '/crash', 'error', `The sketch crashed on ${chip.lineText(line)}. ${message}`, null, line, chip.id);
    chip.run = 'crashed';
    chip.crashLine = line;
    if (this.hooks.state) this.hooks.state();
  }

  // Lets one board run until its clock reaches `target` (bench time).
  runChip(chip, target, poll) {
    const rt = chip.rt;
    const local = target - chip.t0;
    if (rt.t >= local) return;
    rt.frameTarget = local;
    this.turn = chip;
    try {
      if (rt.isrCount && (poll || rt.irqCheck)) rt.pollInterrupts();
      const r = chip.main.next();
      if (r.done) chip.run = 'off';
      else if (rt.broke) {
        // the sketch reached a breakpoint, or finished a step
        rt.broke = false;
        chip.stopped = { line: rt.L, fn: rt.frameFn, task: rt.multi && rt.task ? rt.task.name : null, note: rt.bpNote || null };
        if (rt.bpNote) {
          this.addSticky(`${chip.id}/bp-${rt.L}/`, 'warn', `The breakpoint on ${chip.lineText(rt.L)} stopped the sketch because its condition cannot be worked out: ${rt.bpNote.why}. The condition is "${rt.bpNote.text}". Until it is corrected the sketch stops there every time.`, null, rt.L, chip.id);
        }
        this.state = 'paused';
        if (this.hooks.state) this.hooks.state();
      }
    } catch (e) {
      if (e instanceof RestartSignal) {
        if (this.hooks.serial) this.hooks.serial('\n', 'sys', chip);
        this.boot(chip, 'SW_CPU_RESET');
      } else if (e instanceof SleepSignal) {
        chip.trace.sample(rt, (n) => this.tracePin(chip, n));
        this.enterSleep(chip);
      } else this.crash(chip, e);
    } finally {
      this.turn = null;
    }
  }

  // Advances the simulation by one animation frame. dtMs is real elapsed time.
  frame(dtMs) {
    this.tickProblems(dtMs);
    if (this.state !== 'running') {
      this.ensureSolved();
      this.runFrameHooks(0);
      return;
    }
    dtMs = Math.min(dtMs, 100);
    this.settles = 0;
    this.slices = 0;
    this.posCache.clear();
    this.syncRouters();
    const span = dtMs * 1000 * this.speed;
    const start = this.now, end = start + span;
    this.ensureSolved();

    const awake = [], held = [];
    for (const chip of this.chipList) {
      if (chip.run === 'off') continue;
      const part = this.byId.get(chip.id);
      const ps = part ? this.simOf(part) : null;
      if (ps && (ps.enLow || ps.brown)) {
        // EN held LOW keeps the chip in reset, and so does a supply that is too low for it
        if (!chip.heldInReset) {
          chip.heldInReset = true;
          chip.heldAt = this.now;
          chip.brownSaid = false;
          if (ps.enLow) this.clearSticky(chip);
          else if (this.now > chip.t0) {
            // a chip that was running notices at once
            chip.brownSaid = true;
            if (this.hooks.serial) this.hooks.serial('\nBrownout detector was triggered\n\n', 'err', chip);
            this.addSticky(chip.id + '/brownout', 'error', `${chip.label} reset itself: its supply fell to ${ps.vdd.toFixed(1)} V, and below about 2.6 V the brownout detector of the chip restarts it. Something draws more current than the board can give. It starts again when the voltage is back.`, chip.id, undefined, chip.id);
          }
          this.boot(chip, 'POWERON_RESET');
        }
        // One that is only just getting its supply, which a large capacitor holds down for
        // a moment, waits for it quietly. If it does not come, that is worth a word.
        if (ps.brown && !chip.brownSaid && this.now - chip.heldAt > 50000) {
          chip.brownSaid = true;
          this.addSticky(chip.id + '/brownout', 'error', `${chip.label} does not start: its supply is at ${ps.vdd.toFixed(1)} V, and the chip needs about 2.6 V. Something draws more current than the board can give.`, chip.id, undefined, chip.id);
        }
        held.push(chip);
        continue;
      }
      chip.heldInReset = false;
      if (chip.quiet) { chip.quiet = false; this.announce(chip, 'POWERON_RESET'); }
      if (chip.run === 'sleeping') this.sleepFrame(chip, span);
      if (chip.run !== 'running') continue;
      chip.rt.budget = FRAME_BUDGET * Math.max(1, this.speed);
      if (chip.image) PG.firmware.frameStart(chip.rt);
      awake.push(chip);
    }

    // One board runs the whole frame in one go. Several take turns in short slices, so
    // that what one of them does to a wire reaches the others in time. A board whose radio
    // is on does the same with the air: a frame takes a few hundred microseconds.
    let rf = false;
    for (const chip of awake) for (const r of chip.rt.radios) { if (r.begun) { r.link(); rf = true; } }     // has a module come or gone?
    const onAir = rf || this.laptop.wifi.size > 0 || this.net.pending.length > 0 || awake.some((c) => c.netDev && c.netDev.radio.on);
    const slice = awake.length > 1 || onAir ? SLICE_US : span;
    let t = start, first = true;
    run: while (t < end) {
      t = Math.min(end, t + slice);
      for (const chip of awake) {
        if (chip.run !== 'running') continue;
        this.runChip(chip, t, first);
        if (this.state !== 'running') break run;
      }
      first = false;
      this.now = t;
      this.air.run(t);
    }
    // a board held in reset starts counting when it is let go
    for (const chip of held) chip.t0 = this.now + BOOT_US;
    this.runTimers();

    this.serviceNet();
    this.advanceCaps(this.now);
    this.ensureSolved();
    this.lightTo(this.now);
    this.runFrameHooks(this.now - start);
    this.sampleTrace();
    this.realSpeed = dtMs > 0 ? (this.now - start) / (dtMs * 1000) : 1;
  }

  runFrameHooks(dtUs) {
    for (const part of this.parts) {
      const def = DEFS[part.type];
      if (def.frame) def.frame(part, this.simOf(part), this.ctxOf(part), dtUs);
    }
    if (this.structDirty) this.ensureSolved();
  }

  /* ---- read-outs for the UI ---- */

  // Where current flows besides the wires, for the moving dots: through the parts with two
  // legs, and along the strips of a breadboard between the holes that are in use.
  //   { parts:  [{ id, from, to, avg }]       amperes from pin `from` to pin `to` of part id
  //     strips: [{ bb, a, b, avg }] }         amperes from hole a to hole b of breadboard bb
  // Worked out once for every solution of the circuit and every change of a duty cycle;
  // the same object comes back until then, so a caller can tell by it that nothing changed.
  flows() {
    if (this.flowAt === this.solveCount && this.flowCache) return this.flowCache;
    const out = { parts: [], strips: [] };
    this.flowAt = this.solveCount;
    this.flowCache = out;
    const c = this.circuit;
    if (this.state === 'stopped' || !c.solved) return out;
    // what the elements push into the net at each of their pins
    const into = new Map();
    const add = (key, amps) => { if (amps) into.set(key, (into.get(key) || 0) + amps); };
    for (const e of c.elements) {
      if (e.wire) continue;
      if (e.t === 'Q') {
        const ic = c.current(e).avg, ib = c.current(e, 'b').avg;
        add(e.c, -ic); add(e.a, -ib); add(e.b, ic + ib);
      } else {
        const i = c.current(e).avg;
        add(e.a, -i); add(e.b, i);
      }
    }
    for (const part of this.parts) {
      const def = DEFS[part.type];
      if (def.isBoard || def.board || def.pins.length !== 2) continue;
      const i = -(into.get(pinKey(part, def.pins[0].id)) || 0);
      if (Math.abs(i) > 1e-6) out.parts.push({ id: part.id, from: def.pins[0].id, to: def.pins[1].id, avg: i });
    }
    // a strip: everything that feeds it or draws from it, in the order it sits along the strip
    const strips = new Map();
    const term = (bb, hole, amps) => {
      const key = pinKey(bb, hole);
      if (!strips.has(key)) strips.set(key, { bb, list: [] });
      strips.get(key).list.push({ hole, amps });
    };
    for (const w of this.wires) {
      const cur = this.wireCurrent.get(w.id);
      if (!cur) continue;
      const pa = this.byId.get(w.from.part), pb = this.byId.get(w.to.part);
      if (pa && DEFS[pa.type].isBoard) term(pa, w.from.pin, -cur.avg);
      if (pb && DEFS[pb.type].isBoard) term(pb, w.to.pin, cur.avg);
    }
    for (const g of this.plugs || []) term(g.bb, g.hole, into.get(pinKey(g.part, g.pin)) || 0);
    for (const { bb, list } of strips.values()) {
      if (list.length < 2) continue;
      const pins = DEFS[bb.type].pinMap;
      const along = (t) => { const h = pins[t.hole]; return h.row.length === 2 ? h.x : h.y; };
      list.sort((p, q) => along(p) - along(q));
      let run = 0;
      for (let k = 0; k < list.length - 1; k++) {
        run += list[k].amps;
        if (Math.abs(run) > 1e-6 && list[k].hole !== list[k + 1].hole) out.strips.push({ bb: bb.id, a: list[k].hole, b: list[k + 1].hole, avg: run });
      }
    }
    return out;
  }

  pinVoltage(part, pinId) {
    if (this.state === 'stopped') return null;
    this.ensureSolved();
    const key = pinKey(part, pinId);
    const c = this.circuit;
    if (c.node(key) === null) return null;
    return { v: c.voltage(key), floating: c.isFloating(key) };
  }

  // Everything the Pins table shows for one GPIO of a board.
  gpioState(chip, gpio) {
    const rt = chip && chip.rt;
    if (!rt) return null;
    const p = rt.pins[gpio];
    const d = rt.drive(gpio);
    let mode = 'unused';
    if (p.servo) mode = 'servo';
    else if (p.dac !== null) mode = 'DAC';
    else if (p.pwm) mode = `PWM ${Math.round(p.pwm.duty * 100)} %`;
    else if (p.mode === 'out') mode = 'OUTPUT';
    else if (p.mode === 'pu') mode = 'INPUT_PULLUP';
    else if (p.mode === 'pd') mode = 'INPUT_PULLDOWN';
    else if (p.mode === 'in') mode = 'INPUT';
    const key = chip.key(gpio);
    const c = this.circuit;
    let v = c.node(key) === null ? (d && !d.pwm ? d.v : d ? d.v * d.duty : null) : c.voltage(key);
    const floating = c.node(key) === null ? !d : c.isFloating(key);
    return { mode, v, floating, freq: p.pwm ? p.pwm.freq : p.servo ? 50 : 0, isr: !!p.isr };
  }
}

PG.sim = { Simulator, Chip, SLICE_US, SCALES };
})(globalThis.PG = globalThis.PG || {});
