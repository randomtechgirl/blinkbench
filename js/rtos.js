// rtos.js
// FreeRTOS for sketches, and the hardware timers of the chip.
//
// A sketch is the loop task. xTaskCreate() adds more, and each of them is a generator like
// every other function of a sketch. The board still has one clock (rt.t): the scheduler
// here decides whose code runs next on it.
//
//   scheduler(rt, body)   the program of a board: runs the loop task and the tasks it makes
//   functions(rt)         xTaskCreate(), queues, semaphores, notifications, timers
//   list(rt)              the tasks of a board, for the Inspect tab
//
// How a task gives way. A bare `yield` from the code of a sketch means "the frame is over"
// and goes up to the simulator. With rt.resched set in front of it, it means "switch tasks"
// and ends here: the task waits (delay(), a queue, a semaphore), its time slice is over, or
// a task with a higher priority became ready. rt.tick() looks at rt.switchAt for the last
// two, so a sketch that makes no task pays one comparison for all of this.
//
// The cores decide who may run, not how fast. The two that got a core (one on a chip with
// one core) take turns in slices of one tick, a millisecond. So an empty loop() on an ESP32
// leaves core 0 to the other tasks, and on a C3 it leaves them nothing but the five ticks
// the core gives away every two seconds, as on the chips.

(function (PG) {
'use strict';

const { SketchCrash, isBox } = PG.runtime;

const TICK_US = 1000;              // configTICK_RATE_HZ is 1000
const MAX_DELAY = 0xFFFFFFFF;      // portMAX_DELAY: wait for ever
const NO_AFFINITY = 0x7FFFFFFF;    // tskNO_AFFINITY
const LOOK_US = 1e6;               // the scheduler looks after the watchdog at least this often
const WDT_US = 5e6;                // how long the idle task may go without a turn
const LOOP_STACK = 8192;           // the stack of the loop task
const MAX_PRIO = 24;               // configMAX_PRIORITIES - 1
const IRQ_MIN_US = 20;             // a timer alarm that comes faster than this is slowed down

const int = (x) => Math.trunc(Number(x) || 0);
const u32 = (x) => int(x) >>> 0;

class Task {
  constructor(name, prio, core, stack) {
    this.name = name;
    this.prio = prio;            // what the scheduler goes by: raised while it holds a mutex a higher task wants
    this.base = prio;            // what the sketch gave it
    this.core = core;            // 0 or 1, or -1 for any
    this.at = core < 0 ? 0 : core;   // the core it last ran on
    this.stack = stack;
    this.gen = null;
    this.state = 'ready';        // ready, blocked, suspended, deleted
    this.wake = Infinity;        // when a blocked task stops waiting at the latest
    this.on = null;              // the list of waiting tasks it stands in
    this.woken = false;          // whether it was woken, or its time ran out
    this.L = 0; this.d = 0; this.hookL = 0; this.hookD = 0;      // rt.L and the like while it is not running
    this.ran = 0;                // a counter value from its last turn: the smallest goes first
    this.hog = null;             // since when it has been running without ever waiting
    this.told = false;
    this.deep = 0;               // how deep its calls went, for the stack figure
    this.nv = 0;                 // task notification: the value and whether one is pending
    this.np = false;
    this.nwait = false;          // it waits for a notification
    this.wdt = null;             // when it last fed the task watchdog, if it is watched
    this.isMain = false;
  }
  toString() { return `task "${this.name}"`; }
}

class Queue {
  constructor(len, size) { this.len = len; this.size = size; this.items = []; this.recv = []; this.send = []; }
  toString() { return `queue (${this.items.length} of ${this.len})`; }
}

class Sem {
  constructor(kind, max, count) {
    this.kind = kind;            // binary, counting, mutex, recursive
    this.mutex = kind === 'mutex' || kind === 'recursive';
    this.max = max;
    this.count = count;
    this.holder = null;          // the task that has a mutex
    this.depth = 0;
    this.wait = [];
  }
  toString() { return this.mutex ? `mutex (${this.holder ? 'held by ' + this.holder.name : 'free'})` : `semaphore (${this.count} of ${this.max})`; }
}

class SwTimer {
  constructor(name, us, reload, id, fn) { this.name = name; this.us = us; this.reload = reload; this.id = id; this.fn = fn; this.ev = null; }
  toString() { return `timer "${this.name}"`; }
}

// One of the timers of the chip: a counter that runs at a frequency, and an alarm.
class HwTimer {
  constructor(rt, freq) {
    this.rt = rt;
    this.freq = freq;
    this.base = 0;               // the count at `since`
    this.since = rt.t;
    this.running = true;
    this.fn = null;
    this.arg = undefined;
    this.alarm = { value: 0, reload: false, limit: 0, fires: 0, on: false };
    this.ev = null;
    this.dead = false;
  }
  toString() { return `timer (${this.freq} Hz)`; }
  count() { return this.running ? this.base + Math.floor((this.rt.t - this.since) * this.freq / 1e6) : this.base; }
  set(v) { this.base = Math.max(0, Math.trunc(Number(v) || 0)); this.since = this.rt.t; this.arm(); }
  // Puts the alarm into the list of events of the board, or takes it out.
  arm() {
    const rt = this.rt, a = this.alarm;
    if (this.ev) { rt.cancel(this.ev); this.ev = null; }
    if (this.dead || !this.running || !a.on) return;
    const left = a.value - this.count();
    if (left <= 0) return;                         // the counter is past it already
    let us = left * 1e6 / this.freq;
    if (a.reload && a.value * 1e6 / this.freq < IRQ_MIN_US) {
      rt.host.warn('timer-fast', `A timer alarm every ${(a.value * 1e6 / this.freq).toFixed(1)} µs leaves the chip no time for anything but the handler. The simulator calls it every ${IRQ_MIN_US} µs instead.`);
      us = IRQ_MIN_US;
    }
    const due = rt.t + us;
    this.ev = rt.schedule(due, () => {
      this.ev = null;
      if (a.reload) {
        this.base = 0;
        this.since = due;
        if (a.limit && ++a.fires >= a.limit) a.on = false;
      } else a.on = false;
      this.arm();
      if (typeof this.fn === 'function') irq(rt, () => rt.runISR(this.fn, undefined, this.arg));
    });
  }
}

// An interrupt that comes while another handler runs, or while interrupts are held back,
// is taken as soon as that is over.
function irq(rt, run) {
  if (rt.inISR || rt.irqOff) rt.schedule(rt.t + 50, () => irq(rt, run));
  else run();
}

/* ------------------------------------------------------------------ */
/* The scheduler                                                      */
/* ------------------------------------------------------------------ */

class Sched {
  constructor(rt) {
    this.rt = rt;
    this.cores = rt.board.cpu.cores;
    this.seq = 0;
    this.main = new Task('loopTask', 1, this.cores > 1 ? 1 : 0, LOOP_STACK);
    this.main.isMain = true;
    this.tasks = [this.main];
    this.cur = this.main;          // the task whose code runs, null while all of them wait
    this.ready = 1;                // how many could run at the last look
    this.lastTurn = 0;             // when the loop task last made room on a chip with one core
    this.crit = 0;                 // how deep in portENTER_CRITICAL()
    this.hw = [];                  // the hardware timers that are in use
    this.wdt = { us: WDT_US, panic: true, idle0: true, loop: false, ev: null };
  }

  save(t) {
    const rt = this.rt;
    t.L = rt.L; t.d = rt.d; t.hookL = rt.hookL; t.hookD = rt.hookD;
    if (rt.d > t.deep) t.deep = rt.d;
  }

  // Hands the board to a task until rt.switchAt.
  enter(t) {
    const rt = this.rt;
    t.ran = ++this.seq;
    if (t.hog === null) t.hog = rt.t;
    this.cur = t;
    rt.task = t;
    rt.L = t.L; rt.d = t.d; rt.hookL = t.hookL; rt.hookD = t.hookD;
    if (!rt.multi) { rt.switchAt = Infinity; return; }
    let at = Math.min(this.nextWake(), rt.t + LOOK_US);
    if (this.ready > 1) at = Math.min(at, rt.t + TICK_US);
    rt.switchAt = at;
  }

  nextWake() {
    let at = Infinity;
    for (const t of this.tasks) if (t.state === 'blocked' && t.wake < at) at = t.wake;
    return at;
  }

  // The tasks that run now: the ready ones with the highest priority, one for each core,
  // where a task that is pinned to a core takes only that one. Tasks of one priority come
  // in the order of their last turn, so they go round.
  runSet() {
    const ready = this.tasks.filter((t) => t.state === 'ready');
    this.ready = ready.length;
    if (ready.length < 2) {
      if (ready.length && ready[0].core >= 0) ready[0].at = ready[0].core;
      return ready;
    }
    ready.sort((a, b) => b.prio - a.prio || a.ran - b.ran);
    if (this.cores === 1) return [ready[0]];
    const on = [null, null];
    for (const t of ready) {
      if (t.core >= 0) {
        const c = t.core, o = 1 - c;
        if (!on[c]) on[c] = t;
        else if (on[c].core < 0 && !on[o]) { on[o] = on[c]; on[c] = t; }      // a task that may run anywhere moves over
      } else if (!on[0]) on[0] = t;
      else if (!on[1]) on[1] = t;
      if (on[0] && on[1]) break;
    }
    if (on[0]) on[0].at = 0;
    if (on[1]) on[1].at = 1;
    return on.filter(Boolean);
  }

  // Ends the waiting of a task. woken: something it waited for happened; false: time is up.
  wake(t, woken) {
    if (t.state !== 'blocked') return false;
    t.state = 'ready';
    t.wake = Infinity;
    t.woken = woken;
    this.leave(t);
    if (t !== this.cur) this.rt.switchAt = -1;       // tick() hands over at once
    return true;
  }

  leave(t) {
    if (!t.on) return;
    const i = t.on.indexOf(t);
    if (i >= 0) t.on.splice(i, 1);
    t.on = null;
  }

  // Wakes the task that has waited longest among those with the highest priority.
  wakeOne(list) {
    if (!list.length) return null;
    let best = list[0];
    for (const t of list) if (t.prio > best.prio) best = t;
    this.wake(best, true);
    return best;
  }

  // The running task waits: until `until` at the latest, in `list` if something can wake it
  // earlier. Comes back with true when it was woken and false when the time ran out.
  *block(until, list) {
    const task = this.cur;
    task.state = 'blocked';
    task.wake = until;
    task.woken = false;
    task.hog = null;
    if (list) { list.push(task); task.on = list; }
    this.rt.resched = true;
    yield;
    return task.woken;
  }

  *sleep(end) {
    const rt = this.rt;
    while (rt.t < end) yield* this.block(end, null);
  }

  // The running task steps aside for one that has just become ready and ranks above it.
  *yieldTo(t) {
    const rt = this.rt;
    if (t && this.cur && !rt.inISR && t.state === 'ready' && t.prio > this.cur.prio) { rt.resched = true; yield; }
  }

  // The loop task of a chip with one core lets the others in for five ticks every two
  // seconds, which is what the core does there between two rounds of loop().
  *loopTurn() {
    const rt = this.rt;
    if (this.wdt.loop) this.main.wdt = rt.t;
    if (this.cores > 1 || rt.t - this.lastTurn <= 2e6) return;
    this.lastTurn = rt.t;
    yield* this.sleep(rt.t + 5 * TICK_US);
  }

  // Removes a task for good.
  kill(t) {
    const rt = this.rt;
    t.state = 'deleted';
    t.wake = Infinity;
    t.wdt = null;
    this.leave(t);
    const i = this.tasks.indexOf(t);
    if (i >= 0) this.tasks.splice(i, 1);
    if (rt.stepMode && rt.stepMode.task === t) { rt.stepMode = null; rt.bp = !!rt.breaks; }
    rt.switchAt = -1;
  }

  // A task that never waits keeps the idle task of its core from running. Where that one
  // is watched (core 0, and the only core of a small chip), the chip restarts after five
  // seconds; elsewhere the tasks below it simply never get a turn.
  watch() {
    const rt = this.rt;
    for (const t of this.tasks) {
      if (t.isMain || t.hog === null || t.state !== 'ready' || rt.t - t.hog < this.wdt.us) continue;
      const fatal = this.wdt.idle0 && (this.cores === 1 || t.core === 0);
      if (fatal) {
        rt.L = t.L; rt.d = t.d;
        throw new SketchCrash('Task watchdog got triggered', `The task "${t.name}" ran for ${Math.round(this.wdt.us / 1e6)} seconds without waiting once, so the idle task of ${this.cores === 1 ? 'the chip' : 'core 0'} never got a turn, and the task watchdog restarts the chip for that. Give the loop of the task a vTaskDelay(), even a short one.`);
      }
      if (!t.told) {
        t.told = true;
        const keep = rt.L;
        rt.L = t.L;
        rt.host.warn('task-hog-' + t.name, `The task "${t.name}" has been running for ${Math.round(this.wdt.us / 1e6)} seconds without waiting once. It keeps a core to itself: tasks with a lower priority get no turn there, and on core 0 the task watchdog would restart the chip. Give its loop a vTaskDelay().`);
        rt.L = keep;
      }
    }
  }

  // Chooses the task that runs next. While none can, time passes: up to the next thing
  // that is due, and at the end of the frame the simulator gets its turn.
  *pick() {
    const rt = this.rt;
    if (this.cur) this.save(this.cur);
    for (;;) {
      // a pin the sketch has just changed may call a handler, and that may wake a task
      if (rt.irqCheck) rt.pollInterrupts();
      for (const t of this.tasks) if (t.state === 'blocked' && t.wake <= rt.t) this.wake(t, false);
      const run = this.runSet();
      if (run.length) {
        let next = run[0];
        for (const t of run) if (t.ran < next.ran) next = t;
        if (rt.multi) this.watch();
        this.enter(next);
        return;
      }
      this.cur = null;
      rt.task = null;
      rt.switchAt = Infinity;
      const due = rt.events.length ? rt.events[0].t : Infinity;
      if (due > rt.t && rt.t >= rt.frameTarget) { yield; continue; }
      rt.advanceTo(Math.max(rt.t, Math.min(this.nextWake(), due, rt.frameTarget)));
      if (rt.irqCheck) rt.pollInterrupts();
    }
  }
}

// The program of a board that runs a sketch. body: setup() once, then loop() for ever.
function* scheduler(rt, body) {
  const S = new Sched(rt);
  rt.rtos = S;
  rt.task = S.main;
  S.main.gen = body;
  for (;;) {
    const task = S.cur;
    const r = task.gen.next();
    if (r.done) {
      if (task === S.main) return;
      throw new SketchCrash(`FreeRTOS Task "${task.name}" should not return, Aborting now!`, `The function of the task "${task.name}" came to its end. A task must never return: it loops for ever, or it removes itself with vTaskDelete(NULL) as its last line.`);
    }
    if (rt.broke) {
      // a breakpoint or the end of a step: the whole board stops, whoever's turn it is
      yield;
      if (!rt.resched) continue;
    } else if (!rt.resched) { yield; continue; }
    rt.resched = false;
    yield* S.pick();
  }
}

/* ------------------------------------------------------------------ */
/* What a sketch calls                                                */
/* ------------------------------------------------------------------ */

function functions(rt) {
  const host = rt.host;
  const { bytesOf, putBytes } = PG.netlib;
  const sched = () => rt.rtos || (rt.rtos = new Sched(rt));
  const until = (ticks) => { ticks = Number(ticks) || 0; return ticks >= MAX_DELAY ? Infinity : rt.t + Math.max(0, ticks) * TICK_US; };
  const inHandler = () => rt.inISR && rt.isrWhat === 'an interrupt handler';

  // A function that is not for interrupt handlers was called in one.
  function notInIsr(name, isrForm) {
    if (inHandler()) host.warn('rtos-isr-' + name, `${name}() was called inside an interrupt handler. ${isrForm ? `There it has to be ${isrForm}(). ` : ''}On a real ESP32 the plain form can crash the chip.`);
  }
  // May the caller wait for `ticks`? Not inside a handler or a callback, which run in one go.
  function canWait(name, ticks) {
    if (!(Number(ticks) > 0)) return false;
    if (!rt.inISR) return true;
    if (!inHandler()) host.warn('rtos-cb-wait', `${name}() was asked to wait inside ${rt.isrWhat}. The simulator runs such a function in one go, so the call came back at once. Give it 0 as its waiting time there.`);
    return false;
  }
  const noHandle = (name, what) => new SketchCrash('LoadProhibited', `${name}() was given a handle that is not ${what}. A handle is NULL until the function that creates it has run: check that it was called, in setup() and before the first task uses it.`);
  const aQueue = (q, name) => { if (q instanceof Queue) return q; throw noHandle(name, 'a queue'); };
  const aSem = (s, name) => { if (s instanceof Sem) return s; throw noHandle(name, 'a semaphore or a mutex'); };
  const aTimer = (t, name) => { if (t instanceof SwTimer) return t; throw noHandle(name, 'a timer'); };
  // NULL stands for the task that calls
  function aTask(h, name) {
    if (h instanceof Task) return h;
    if (!h || (isBox(h) && !h.v)) return sched().cur;
    throw noHandle(name, 'a task');
  }
  // tells a handler that it woke a task which ranks above the one it interrupted
  function setWoken(box, t) {
    const S = sched();
    if (isBox(box) && t && t.state === 'ready' && (!S.cur || t.prio > S.cur.prio)) box.v = 1;
  }

  /* ---- tasks ---- */

  function* create(name, fn, label, stack, arg, prio, handle, core) {
    const S = sched();
    if (typeof fn !== 'function') return 0;
    stack = int(stack);
    if (stack < 768) host.warn('task-stack-' + label, `The task "${label}" gets a stack of ${stack} bytes. That is less than the 768 a task needs at the very least on an ESP32, and a task that prints to Serial wants 2048 or more. A stack that is too small overwrites other memory and crashes the chip.`);
    core = core === undefined || int(core) === NO_AFFINITY ? -1 : int(core);
    if (core > 1 || core < -1) core = -1;
    if (core === 1 && S.cores === 1) {
      host.warn('task-core', `${name}() asks for core 1, and the ${rt.board.chip} has only core 0. The simulator runs the task there. Ask for core 0, or use xTaskCreate(), so that the sketch does not depend on what the chip makes of it.`);
      core = 0;
    }
    const t = new Task(String(label), Math.min(MAX_PRIO, Math.max(0, int(prio))), core, stack);
    t.gen = fn(arg);
    S.tasks.push(t);
    rt.multi = true;
    rt.switchAt = -1;
    if (isBox(handle)) handle.v = t;
    yield* S.yieldTo(t);
    return 1;
  }

  function stackLeft(t) {
    const S = sched();
    const deep = Math.max(t.deep, t === S.cur ? rt.d : 0);
    return Math.max(96, t.stack - 560 - 112 * deep);
  }

  function taskState(t) {
    const S = sched();
    if (t === S.cur) return 0;
    return { ready: 1, blocked: 2, suspended: 3, deleted: 4 }[t.state];
  }

  /* ---- queues ---- */

  function put(q, ref, where) {
    const item = bytesOf(ref, q.size);
    if (where === 'over' && q.items.length >= q.len) q.items[q.items.length - 1] = item;
    else if (where === 'front') q.items.unshift(item);
    else q.items.push(item);
  }

  function* send(name, q, ref, ticks, where) {
    const S = sched();
    q = aQueue(q, name);
    notInIsr(name, name + 'FromISR');
    const end = until(ticks);
    for (;;) {
      if (q.items.length < q.len || where === 'over') {
        put(q, ref, where);
        yield* S.yieldTo(S.wakeOne(q.recv));
        return 1;
      }
      if (!canWait(name, ticks) || rt.t >= end) return 0;
      yield* S.block(end, q.send);
    }
  }

  function* receive(name, q, ref, ticks, peek) {
    const S = sched();
    q = aQueue(q, name);
    notInIsr(name, name + 'FromISR');
    const end = until(ticks);
    for (;;) {
      if (q.items.length) {
        putBytes(ref, peek ? q.items[0] : q.items.shift());
        if (!peek) yield* S.yieldTo(S.wakeOne(q.send));
        return 1;
      }
      if (!canWait(name, ticks) || rt.t >= end) return 0;
      yield* S.block(end, q.recv);
    }
  }

  function sendIsr(name, q, ref, woken, where) {
    const S = sched();
    q = aQueue(q, name);
    if (q.items.length >= q.len && where !== 'over') return 0;
    put(q, ref, where);
    setWoken(woken, S.wakeOne(q.recv));
    return 1;
  }

  /* ---- semaphores ---- */

  function* take(name, s, ticks) {
    const S = sched();
    s = aSem(s, name);
    notInIsr(name, s.mutex ? '' : 'xSemaphoreTakeFromISR');
    const me = S.cur;
    const end = until(ticks);
    for (;;) {
      if (s.mutex) {
        if (!s.holder) { s.holder = me; s.depth = 1; return 1; }
        if (s.holder === me && s.kind === 'recursive') { s.depth++; return 1; }
        if (s.holder === me && Number(ticks) >= MAX_DELAY) host.warn('mutex-self', `The task "${me.name}" takes a mutex that it holds already, and waits for ever for itself to give it back. Give a mutex back before taking it again, or make it with xSemaphoreCreateRecursiveMutex().`);
      } else if (s.count > 0) { s.count--; return 1; }
      if (!canWait(name, ticks) || rt.t >= end) return 0;
      // the task that holds a mutex runs with the priority of the highest one that waits for it
      if (s.mutex && s.holder && me && s.holder.prio < me.prio) { s.holder.prio = me.prio; rt.switchAt = -1; }
      yield* S.block(end, s.wait);
    }
  }

  function* give(name, s) {
    const S = sched();
    s = aSem(s, name);
    notInIsr(name, s.mutex ? '' : 'xSemaphoreGiveFromISR');
    if (s.mutex) {
      const me = S.cur;
      if (!s.holder) return 0;
      if (s.holder !== me) {
        throw new SketchCrash('assert failed: xQueueGenericSend queue.c', `${name}() gives back a mutex that the task "${s.holder.name}" holds, ${me ? `from the task "${me.name}"` : 'from a handler'}. Only the task that took a mutex may give it back. For a signal from one task to another use a binary semaphore: xSemaphoreCreateBinary().`);
      }
      if (s.kind === 'recursive' && --s.depth > 0) return 1;
      s.holder = null;
      me.prio = me.base;
      const t = S.wakeOne(s.wait);
      if (t && t.prio > me.prio) { rt.resched = true; yield; }
      return 1;
    }
    if (s.count >= s.max) return 0;
    s.count++;
    yield* S.yieldTo(S.wakeOne(s.wait));
    return 1;
  }

  /* ---- task notifications ---- */

  // action: eNoAction 0, eSetBits 1, eIncrement 2, eSetValueWithOverwrite 3, eSetValueWithoutOverwrite 4
  function notify(t, value, action) {
    const S = sched();
    if (!t || t.state === 'deleted') return 0;
    action = int(action);
    if (action === 4 && t.np) return 0;
    if (action === 1) t.nv |= u32(value);
    else if (action === 2) t.nv++;
    else if (action === 3 || action === 4) t.nv = u32(value);
    t.nv >>>= 0;
    t.np = true;
    if (t.state === 'blocked' && t.nwait) S.wake(t, true);
    return 1;
  }

  /* ---- software timers ---- */

  function startTimer(t) {
    if (t.ev) rt.cancel(t.ev);
    let due = rt.t + t.us;
    const fire = () => {
      due += t.us;
      t.ev = t.reload ? rt.schedule(due, fire) : null;
      rt.runISR(t.fn, 'a timer callback', undefined, [t]);
    };
    t.ev = rt.schedule(due, fire);
    return 1;
  }
  function stopTimer(t) {
    if (t.ev) { rt.cancel(t.ev); t.ev = null; }
    return 1;
  }

  /* ---- the task watchdog ---- */

  function watchdog() {
    const S = sched();
    const w = S.wdt;
    if (w.ev) return;
    const look = () => {
      w.ev = null;
      let any = false;
      for (const t of S.tasks) {
        if (t.wdt === null) continue;
        any = true;
        if (rt.t - t.wdt <= w.us) continue;
        const text = `The task "${t.name}" is watched by the task watchdog and did not call esp_task_wdt_reset() for ${(w.us / 1e6).toFixed(1).replace(/\.0$/, '')} seconds.`;
        if (w.panic) throw new SketchCrash('Task watchdog got triggered', text + ' The watchdog restarts the chip for that.');
        host.warn('task-wdt-' + t.name, text + ' The watchdog only reports it, because it was set up without trigger_panic.');
        t.wdt = rt.t;
      }
      if (any) w.ev = rt.schedule(rt.t + 100000, look);
    };
    w.ev = rt.schedule(rt.t + 100000, look);
  }

  function wdtSetup(a, b) {
    const w = sched().wdt;
    if (a !== null && typeof a === 'object') {
      if (Number(a.timeout_ms) > 0) w.us = Number(a.timeout_ms) * 1000;
      w.panic = !!a.trigger_panic;
      w.idle0 = (int(a.idle_core_mask) & 1) !== 0;
    } else {
      if (Number(a) > 0) w.us = Number(a) * 1e6;
      w.panic = b === undefined ? true : !!b;
    }
    return 0;
  }

  /* ---- hardware timers ---- */

  const aHw = (t) => (t instanceof HwTimer && !t.dead ? t : null);

  function timerBegin(a, b) {
    const S = sched();
    let freq;
    if (b !== undefined) {
      // core 2.x: timerBegin(number, divider, countUp) divides the 80 MHz of the bus
      freq = 80e6 / Math.min(65536, Math.max(2, int(b)));
    } else {
      freq = Number(a) || 0;
      if (freq < 1221 || freq > 40e6) {
        host.warn('timer-freq', `timerBegin(${freq}) cannot be done: a timer counts the 80 MHz of the chip divided by 2 to 65536, which is 1221 Hz to 40 MHz. The call returns NULL. The usual choice is timerBegin(1000000), one count for every microsecond.`);
        return 0;
      }
    }
    const most = S.cores > 1 ? 4 : 2;
    if (S.hw.length >= most) {
      host.warn('timer-count', `The ${rt.board.chip} has ${most} hardware timers, and all of them are in use. timerBegin() returns NULL. timerEnd() gives one back.`);
      return 0;
    }
    const t = new HwTimer(rt, freq);
    S.hw.push(t);
    return t;
  }

  function timerEnd(t) {
    const S = sched();
    t = aHw(t);
    if (!t) return;
    t.dead = true;
    t.arm();
    S.hw.splice(S.hw.indexOf(t), 1);
  }

  const F = {
    /* ---- tasks ---- */
    *xTaskCreate(fn, name, stack, arg, prio, handle) { return yield* create('xTaskCreate', fn, name, stack, arg, prio, handle, undefined); },
    *xTaskCreatePinnedToCore(fn, name, stack, arg, prio, handle, core) { return yield* create('xTaskCreatePinnedToCore', fn, name, stack, arg, prio, handle, core); },
    *vTaskDelete(h) {
      const S = sched();
      const t = aTask(h, 'vTaskDelete');
      if (!t || t.state === 'deleted') return;
      const self = t === S.cur && !rt.inISR;
      S.kill(t);
      if (self) { rt.multi = true; rt.resched = true; yield; }
    },
    *vTaskDelay(ticks) { yield* rt.sleepUntil(rt.t + Math.max(0, Number(ticks) || 0) * TICK_US); },
    // vTaskDelayUntil(&last, ticks): waits until `ticks` after the tick in `last`, and notes that one
    *xTaskDelayUntil(last, ticks) {
      const from = isBox(last) ? u32(last.v) : Math.floor(rt.t / TICK_US);
      const to = from + Math.max(0, int(ticks));
      if (isBox(last)) last.v = to >>> 0;
      if (to * TICK_US <= rt.t) return 0;
      yield* rt.sleepUntil(to * TICK_US);
      return 1;
    },
    *vTaskDelayUntil(last, ticks) { yield* F.xTaskDelayUntil(last, ticks); },
    pdMS_TO_TICKS(ms) { return u32(ms); },
    pdTICKS_TO_MS(ticks) { return u32(ticks); },
    xTaskGetTickCount() { return Math.floor(rt.t / TICK_US) >>> 0; },
    xTaskGetTickCountFromISR() { return Math.floor(rt.t / TICK_US) >>> 0; },
    *vTaskSuspend(h) {
      const S = sched();
      const t = aTask(h, 'vTaskSuspend');
      if (!t || t.state === 'deleted' || t.state === 'suspended') return;
      S.leave(t);
      t.state = 'suspended';
      t.wake = Infinity;
      t.hog = null;
      if (t === S.cur && !rt.inISR) { rt.multi = true; rt.resched = true; yield; }
    },
    *vTaskResume(h) {
      const S = sched();
      if (!(h instanceof Task) || h.state !== 'suspended') return;
      h.state = 'ready';
      rt.switchAt = -1;
      yield* S.yieldTo(h);
    },
    xTaskResumeFromISR(h) {
      const S = sched();
      if (!(h instanceof Task) || h.state !== 'suspended') return 0;
      h.state = 'ready';
      rt.switchAt = -1;
      return !S.cur || h.prio > S.cur.prio ? 1 : 0;
    },
    uxTaskPriorityGet(h) { const t = aTask(h, 'uxTaskPriorityGet'); return t ? t.base : 0; },
    *vTaskPrioritySet(h, prio) {
      const S = sched();
      const t = aTask(h, 'vTaskPrioritySet');
      if (!t) return;
      t.base = Math.min(MAX_PRIO, Math.max(0, int(prio)));
      t.prio = t.base;
      // the order of the tasks may have changed: the scheduler looks again
      if (rt.multi && !rt.inISR && S.cur) { rt.resched = true; yield; }
    },
    xTaskGetCurrentTaskHandle() { return sched().cur || 0; },
    pcTaskGetName(h) { const t = aTask(h, 'pcTaskGetName'); return t ? t.name : ''; },
    xTaskGetHandle(name) { return sched().tasks.find((t) => t.name === String(name)) || 0; },
    eTaskGetState(h) { const t = aTask(h, 'eTaskGetState'); return t ? taskState(t) : 4; },
    uxTaskGetNumberOfTasks() { const S = sched(); return S.tasks.length + 2 + 2 * S.cores; },       // with the idle tasks and those of the system
    uxTaskGetStackHighWaterMark(h) { const t = aTask(h, 'uxTaskGetStackHighWaterMark'); return t ? stackLeft(t) : 0; },
    xPortGetCoreID() { const S = sched(); return S.cur ? S.cur.at : S.main.at; },
    xPortInIsrContext() { return inHandler() ? 1 : 0; },
    *taskYIELD() { if (rt.multi && !rt.inISR) { rt.resched = true; yield; } },
    portYIELD_FROM_ISR() {},           // the switch happens as soon as the handler is over anyway

    /* ---- critical sections ---- */
    portENTER_CRITICAL() { sched().crit++; rt.irqOff = true; },
    portEXIT_CRITICAL() {
      const S = sched();
      if (S.crit > 0 && --S.crit === 0) { rt.irqOff = false; rt.irqCheck = rt.isrCount > 0; }
    },

    /* ---- queues ---- */
    xQueueCreate(len, size) { return int(len) > 0 ? new Queue(int(len), Math.max(0, int(size))) : 0; },
    *xQueueSend(q, ref, ticks) { return yield* send('xQueueSend', q, ref, ticks, 'back'); },
    *xQueueSendToBack(q, ref, ticks) { return yield* send('xQueueSendToBack', q, ref, ticks, 'back'); },
    *xQueueSendToFront(q, ref, ticks) { return yield* send('xQueueSendToFront', q, ref, ticks, 'front'); },
    *xQueueOverwrite(q, ref) { return yield* send('xQueueOverwrite', q, ref, 0, 'over'); },
    *xQueueReceive(q, ref, ticks) { return yield* receive('xQueueReceive', q, ref, ticks, false); },
    *xQueuePeek(q, ref, ticks) { return yield* receive('xQueuePeek', q, ref, ticks, true); },
    xQueueSendFromISR(q, ref, woken) { return sendIsr('xQueueSendFromISR', q, ref, woken, 'back'); },
    xQueueSendToBackFromISR(q, ref, woken) { return sendIsr('xQueueSendToBackFromISR', q, ref, woken, 'back'); },
    xQueueSendToFrontFromISR(q, ref, woken) { return sendIsr('xQueueSendToFrontFromISR', q, ref, woken, 'front'); },
    xQueueOverwriteFromISR(q, ref, woken) { return sendIsr('xQueueOverwriteFromISR', q, ref, woken, 'over'); },
    xQueueReceiveFromISR(q, ref, woken) {
      const S = sched();
      q = aQueue(q, 'xQueueReceiveFromISR');
      if (!q.items.length) return 0;
      putBytes(ref, q.items.shift());
      setWoken(woken, S.wakeOne(q.send));
      return 1;
    },
    uxQueueMessagesWaiting(q) { return aQueue(q, 'uxQueueMessagesWaiting').items.length; },
    uxQueueMessagesWaitingFromISR(q) { return aQueue(q, 'uxQueueMessagesWaitingFromISR').items.length; },
    uxQueueSpacesAvailable(q) { q = aQueue(q, 'uxQueueSpacesAvailable'); return q.len - q.items.length; },
    xQueueIsQueueEmptyFromISR(q) { return aQueue(q, 'xQueueIsQueueEmptyFromISR').items.length ? 0 : 1; },
    xQueueIsQueueFullFromISR(q) { q = aQueue(q, 'xQueueIsQueueFullFromISR'); return q.items.length >= q.len ? 1 : 0; },
    xQueueReset(q) {
      const S = sched();
      q = aQueue(q, 'xQueueReset');
      q.items.length = 0;
      while (q.send.length) S.wakeOne(q.send);
      return 1;
    },
    vQueueDelete(q) {
      const S = sched();
      if (!(q instanceof Queue)) return;
      q.items.length = 0;
      for (const list of [q.send, q.recv]) while (list.length) S.wake(list[0], false);
    },

    /* ---- semaphores ---- */
    xSemaphoreCreateBinary() { return new Sem('binary', 1, 0); },
    xSemaphoreCreateCounting(max, initial) { max = Math.max(1, int(max)); return new Sem('counting', max, Math.min(max, Math.max(0, int(initial)))); },
    xSemaphoreCreateMutex() { return new Sem('mutex', 1, 1); },
    xSemaphoreCreateRecursiveMutex() { return new Sem('recursive', 1, 1); },
    *xSemaphoreTake(s, ticks) { return yield* take('xSemaphoreTake', s, ticks); },
    *xSemaphoreGive(s) { return yield* give('xSemaphoreGive', s); },
    *xSemaphoreTakeRecursive(s, ticks) { return yield* take('xSemaphoreTakeRecursive', s, ticks); },
    *xSemaphoreGiveRecursive(s) { return yield* give('xSemaphoreGiveRecursive', s); },
    xSemaphoreGiveFromISR(s, woken) {
      const S = sched();
      s = aSem(s, 'xSemaphoreGiveFromISR');
      if (s.mutex) { host.warn('mutex-isr', 'xSemaphoreGiveFromISR() was called with a mutex. A mutex belongs to the task that took it and cannot be given from an interrupt handler: use a binary semaphore for that.'); return 0; }
      if (s.count >= s.max) return 0;
      s.count++;
      setWoken(woken, S.wakeOne(s.wait));
      return 1;
    },
    xSemaphoreTakeFromISR(s) {
      s = aSem(s, 'xSemaphoreTakeFromISR');
      if (s.mutex || s.count < 1) return 0;
      s.count--;
      return 1;
    },
    uxSemaphoreGetCount(s) { s = aSem(s, 'uxSemaphoreGetCount'); return s.mutex ? (s.holder ? 0 : 1) : s.count; },
    xSemaphoreGetMutexHolder(s) { return aSem(s, 'xSemaphoreGetMutexHolder').holder || 0; },
    vSemaphoreDelete(s) {
      const S = sched();
      if (s instanceof Sem) while (s.wait.length) S.wake(s.wait[0], false);
    },

    /* ---- task notifications ---- */
    *xTaskNotifyGive(h) {
      const S = sched();
      notInIsr('xTaskNotifyGive', 'vTaskNotifyGiveFromISR');
      const t = aTask(h, 'xTaskNotifyGive');
      notify(t, 0, 2);
      yield* S.yieldTo(t);
      return 1;
    },
    *xTaskNotify(h, value, action) {
      const S = sched();
      notInIsr('xTaskNotify', 'xTaskNotifyFromISR');
      const t = aTask(h, 'xTaskNotify');
      const ok = notify(t, value, action);
      yield* S.yieldTo(t);
      return ok;
    },
    vTaskNotifyGiveFromISR(h, woken) { const t = aTask(h, 'vTaskNotifyGiveFromISR'); notify(t, 0, 2); setWoken(woken, t); },
    xTaskNotifyFromISR(h, value, action, woken) { const t = aTask(h, 'xTaskNotifyFromISR'); const ok = notify(t, value, action); setWoken(woken, t); return ok; },
    *ulTaskNotifyTake(clear, ticks) {
      const S = sched();
      const t = S.cur;
      if (!t) return 0;
      if (!t.nv && canWait('ulTaskNotifyTake', ticks)) {
        const end = until(ticks);
        t.nwait = true;
        while (!t.nv && rt.t < end) yield* S.block(end, null);
        t.nwait = false;
      }
      const v = t.nv;
      if (v) t.nv = clear ? 0 : v - 1;
      t.np = false;
      return v;
    },
    *xTaskNotifyWait(clearIn, clearOut, value, ticks) {
      const S = sched();
      const t = S.cur;
      if (!t) return 0;
      if (!t.np) {
        t.nv = (t.nv & ~u32(clearIn)) >>> 0;
        if (canWait('xTaskNotifyWait', ticks)) {
          const end = until(ticks);
          t.nwait = true;
          while (!t.np && rt.t < end) yield* S.block(end, null);
          t.nwait = false;
        }
      }
      if (isBox(value)) value.v = t.nv;
      if (!t.np) return 0;
      t.nv = (t.nv & ~u32(clearOut)) >>> 0;
      t.np = false;
      return 1;
    },
    xTaskNotifyStateClear(h) { const t = aTask(h, 'xTaskNotifyStateClear'); if (!t) return 0; const was = t.np; t.np = false; return was ? 1 : 0; },
    ulTaskNotifyValueClear(h, bits) { const t = aTask(h, 'ulTaskNotifyValueClear'); if (!t) return 0; const was = t.nv; t.nv = (t.nv & ~u32(bits)) >>> 0; return was; },

    /* ---- software timers ---- */
    xTimerCreate(name, ticks, reload, id, fn) {
      if (typeof fn !== 'function' || !(Number(ticks) > 0)) return 0;
      return new SwTimer(String(name), Number(ticks) * TICK_US, !!reload, id, fn);
    },
    xTimerStart(t) { return startTimer(aTimer(t, 'xTimerStart')); },
    xTimerReset(t) { return startTimer(aTimer(t, 'xTimerReset')); },
    xTimerStop(t) { return stopTimer(aTimer(t, 'xTimerStop')); },
    xTimerChangePeriod(t, ticks) {
      t = aTimer(t, 'xTimerChangePeriod');
      if (!(Number(ticks) > 0)) return 0;
      t.us = Number(ticks) * TICK_US;
      return startTimer(t);
    },
    xTimerDelete(t) { return t instanceof SwTimer ? stopTimer(t) : 0; },
    xTimerIsTimerActive(t) { return aTimer(t, 'xTimerIsTimerActive').ev ? 1 : 0; },
    pvTimerGetTimerID(t) { return aTimer(t, 'pvTimerGetTimerID').id; },
    vTimerSetTimerID(t, id) { aTimer(t, 'vTimerSetTimerID').id = id; },
    pcTimerGetName(t) { return aTimer(t, 'pcTimerGetName').name; },
    xTimerGetPeriod(t) { return Math.round(aTimer(t, 'xTimerGetPeriod').us / TICK_US); },

    /* ---- the task watchdog ---- */
    esp_task_wdt_init(a, b) { return wdtSetup(a, b); },
    esp_task_wdt_reconfigure(a) { return wdtSetup(a); },
    esp_task_wdt_deinit() { const S = sched(); for (const t of S.tasks) t.wdt = null; S.wdt.loop = false; return 0; },
    esp_task_wdt_add(h) {
      const t = aTask(h, 'esp_task_wdt_add');
      if (!t) return -1;
      t.wdt = rt.t;
      watchdog();
      return 0;
    },
    esp_task_wdt_delete(h) { const t = aTask(h, 'esp_task_wdt_delete'); if (t) t.wdt = null; return 0; },
    esp_task_wdt_reset() {
      const t = sched().cur;
      if (!t || t.wdt === null) return 0x105;           // ESP_ERR_NOT_FOUND: this task is not watched
      t.wdt = rt.t;
      return 0;
    },
    enableLoopWDT() { const S = sched(); S.wdt.loop = true; S.main.wdt = rt.t; rt.multi = true; rt.switchAt = -1; watchdog(); },
    disableLoopWDT() { const S = sched(); S.wdt.loop = false; S.main.wdt = null; },
    feedLoopWDT() { const S = sched(); if (S.main.wdt !== null) S.main.wdt = rt.t; },
    enableCore0WDT() { sched().wdt.idle0 = true; },
    disableCore0WDT() { sched().wdt.idle0 = false; },
    enableCore1WDT() {},
    disableCore1WDT() {},

    /* ---- hardware timers ---- */
    timerBegin,
    timerEnd,
    timerAttachInterrupt(t, fn) { t = aHw(t); if (t && typeof fn === 'function') { t.fn = fn; t.arg = undefined; } },
    timerAttachInterruptArg(t, fn, arg) { t = aHw(t); if (t && typeof fn === 'function') { t.fn = fn; t.arg = arg; } },
    timerDetachInterrupt(t) { t = aHw(t); if (t) t.fn = null; },
    // core 3.x: the alarm with all its settings in one call
    timerAlarm(t, value, reload, count) {
      t = aHw(t);
      if (!t) return;
      t.alarm = { value: Math.max(0, Math.trunc(Number(value) || 0)), reload: !!reload, limit: Math.max(0, int(count)), fires: 0, on: true };
      t.arm();
    },
    // core 2.x: the value first, then switched on
    timerAlarmWrite(t, value, reload) {
      t = aHw(t);
      if (!t) return;
      t.alarm.value = Math.max(0, Math.trunc(Number(value) || 0));
      t.alarm.reload = !!reload;
      t.alarm.limit = 0;
      t.arm();
    },
    timerAlarmEnable(t) { t = aHw(t); if (t) { t.alarm.on = true; t.arm(); } },
    timerAlarmDisable(t) { t = aHw(t); if (t) { t.alarm.on = false; t.arm(); } },
    timerAlarmEnabled(t) { t = aHw(t); return !!(t && t.alarm.on); },
    timerStart(t) { t = aHw(t); if (t && !t.running) { t.since = rt.t; t.running = true; t.arm(); } },
    timerStop(t) { t = aHw(t); if (t && t.running) { t.base = t.count(); t.running = false; t.arm(); } },
    timerRestart(t) { t = aHw(t); if (t) t.set(0); },
    timerStarted(t) { t = aHw(t); return !!(t && t.running); },
    timerRead(t) { t = aHw(t); return t ? t.count() : 0; },
    timerWrite(t, value) { t = aHw(t); if (t) t.set(value); },
    timerReadMicros(t) { t = aHw(t); return t ? Math.floor(t.count() * 1e6 / t.freq) : 0; },
    timerReadMillis(t) { t = aHw(t); return t ? Math.floor(t.count() * 1000 / t.freq) : 0; },
    timerReadSeconds(t) { t = aHw(t); return t ? t.count() / t.freq : 0; },
    timerGetFrequency(t) { t = aHw(t); return t ? Math.round(t.freq) : 0; },

    /* ---- the core ---- */
    // yield() of the core: tasks of the same priority get their turn
    *yield() { if (rt.multi && !rt.inISR) { rt.resched = true; yield; } },
  };
  F.portENTER_CRITICAL_ISR = F.portENTER_CRITICAL;
  F.portEXIT_CRITICAL_ISR = F.portEXIT_CRITICAL;
  F.taskENTER_CRITICAL = F.portENTER_CRITICAL;
  F.taskEXIT_CRITICAL = F.portEXIT_CRITICAL;
  F.portENTER_CRITICAL_SAFE = F.portENTER_CRITICAL;
  F.portEXIT_CRITICAL_SAFE = F.portEXIT_CRITICAL;
  F.portYIELD = F.taskYIELD;
  F.pcTaskGetTaskName = F.pcTaskGetName;
  F.timerReadMilis = F.timerReadMillis;             // the spelling of core 2.x
  F.xTimerStartFromISR = F.xTimerStart;
  F.xTimerStopFromISR = F.xTimerStop;
  F.xTimerResetFromISR = F.xTimerReset;
  F.xTimerChangePeriodFromISR = F.xTimerChangePeriod;
  return F;
}

// esp_task_wdt_config_t config;  then config.timeout_ms = 3000; and so on
const STRUCTS = {
  esp_task_wdt_config_t: () => ({ timeout_ms: 5000, idle_core_mask: 1, trigger_panic: true }),
};

// The tasks of a board while its sketch has some of its own:
// [{ name, prio, core, state, line, current }]. line: the place in the sketch where the
// task stands; current: it is the one whose code was running when the board was last looked at.
function list(rt) {
  const S = rt.rtos;
  if (!S || !rt.multi) return [];
  const run = S.runSet();
  // tasks of one priority share a core in turns: all of them count as running
  const shares = (t) => run.some((r) => r.prio === t.prio && (r.core < 0 || t.core < 0 || r.core === t.core || S.cores === 1));
  return S.tasks.map((t) => ({
    name: t.name,
    prio: t.base,
    core: S.cores === 1 ? 0 : t.core < 0 ? 'any' : t.core,
    state: t.state === 'blocked' ? 'waiting' : t.state === 'suspended' ? 'suspended' : run.includes(t) || shares(t) ? 'running' : 'ready',
    line: t === rt.task ? rt.L : t.L,
    current: t === rt.task,
  }));
}

PG.rtos = { scheduler, functions, STRUCTS, list, TICK_US };
})(globalThis.PG = globalThis.PG || {});
