// audio.js
// The sounds of the bench through WebAudio: the piezo buzzer, the click of a relay, the hum
// of a DC motor, the whirr of a servo and the buzz of a stepper. Browsers only allow sound
// after a click, so the audio context is created by enable(), which must be called from a
// click handler.

(function (PG) {
'use strict';

const MASTER = 0.16;         // how loud the whole bench is
const LEAD = 0.045;          // seconds a sound is planned ahead, at least: a little more than one frame
const SLACK = 0.02;          // how far bench time and the audio clock may drift apart before they are tied anew
const MAX_NOTES = 400;       // what one buzzer may change in one frame; the oldest are left out beyond that

// How loud each kind of part is next to the others. The buzzer is the loud one.
const LEVEL = { buzzer: 0.5, relay: 0.8, motor: 0.42, servo: 0.4, stepper: 0.22 };

class BenchAudio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.enabled = false;
    this.voices = new Map();   // part id -> what sounds for that part: { kind, out, sources, ... }
    this.live = false;         // the last frame was one with sound
    this.lastNow = 0;          // bench time at the end of the last frame
    // bench time t, in microseconds, is heard at a0 + (t - t0) / rate on the audio clock
    this.t0 = 0;
    this.a0 = 0;
    this.rate = 1e6;
    this.frameLen = 1 / 60;    // seconds from one frame to the next, smoothed
    this.lastCur = 0;
    this.noiseBuf = null;
    this.clickBuf = null;
    this.clickOut = null;
    // a page in the background gets no frames, and a note that was on would never end
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.silence(); });
  }

  enable() {
    try {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return false;
        this.attach(new AC());
      }
      if (this.ctx.state === 'suspended') this.ctx.resume();
      this.enabled = true;
      return true;
    } catch (_) {
      return false;
    }
  }

  attach(ctx) {
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = MASTER;
    this.master.connect(ctx.destination);
  }

  disable() {
    this.enabled = false;
    this.silence();
  }

  // Everything goes quiet now, and what was planned ahead is dropped.
  silence() {
    this.live = false;
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    for (const v of this.voices.values()) {
      if (!v.out) continue;
      v.out.gain.cancelScheduledValues(now);
      v.out.gain.setTargetAtTime(0, now, 0.008);
      if (v.kind === 'buzzer') { v.osc.frequency.cancelScheduledValues(now); v.freq = 0; }
      v.vol = 0;
      v.on = false;
    }
  }

  // Called once per animation frame, sound on or off, with the simulator and the parts on
  // the bench. A buzzer's state holds `notes`, what it did during the frame: [{ t, freq, vol }],
  // t in bench time. They are emptied here in any case, so that they never pile up.
  update(sim, parts) {
    const live = this.enabled && !!this.ctx && this.ctx.state === 'running' && sim.state === 'running' && !document.hidden;
    // the first frame with sound after a start, a pause or the mute button
    const fresh = live && (!this.live || sim.now < this.lastNow);
    if (fresh || (!live && this.live)) this.silence();
    if (live) this.sync(sim, fresh);
    const seen = this.voices.size || live ? new Set() : null;
    for (const p of parts) {
      if (!SOUNDS.has(p.type)) continue;
      const s = sim.simOf(p);
      if (seen) seen.add(p.id);
      if (live) this[p.type](p.id, s, this.at(sim.now), fresh);
      if (s.notes && s.notes.length) s.notes.length = 0;
    }
    // a part that left the bench takes its sound along
    if (seen) for (const [id, v] of this.voices) if (!seen.has(id)) { this.release(v); this.voices.delete(id); }
    this.live = live;
    this.lastNow = sim.now;
  }

  // Ties bench time to the audio clock. The tie holds from frame to frame, so that two
  // notes keep the distance they have in the sketch whichever frames they fall into. It is
  // made anew when the speed changes or the two clocks have drifted apart.
  sync(sim, fresh) {
    const cur = this.ctx.currentTime;
    if (!fresh) this.frameLen += (Math.min(0.1, cur - this.lastCur) - this.frameLen) * 0.1;
    this.lastCur = cur;
    const lead = Math.min(0.2, Math.max(LEAD, this.frameLen * 1.5 + 0.02));
    const rate = 1e6 * (sim.speed > 0 ? sim.speed : 1);
    if (fresh || rate !== this.rate || Math.abs(this.a0 + (sim.now - this.t0) / this.rate - (cur + lead)) > SLACK) {
      this.rate = rate;
      this.t0 = sim.now;
      this.a0 = cur + lead;
    }
  }

  // When a moment of bench time is heard.
  at(t) { return Math.max(this.ctx.currentTime, this.a0 + (t - this.t0) / this.rate); }

  /* ---- the parts ---- */

  // A piezo disc: thin and nasal. It gives little below 500 Hz and rings around 3 kHz.
  buzzer(id, s, end) {
    let v = this.voices.get(id);
    const notes = s.notes, n = notes ? notes.length : 0;
    for (let i = Math.max(0, n - MAX_NOTES); i < n; i++) v = this.tone(id, v, this.at(notes[i].t), notes[i].freq, notes[i].vol);
    // what holds at the end of the frame, in case no note said so
    this.tone(id, v, end, s.freq || 0, s.vol || 0);
  }

  tone(id, v, t, freq, vol) {
    const on = freq > 30 && freq < 16000 && vol > 0.02;
    if (!v) {
      if (!on) return null;
      const c = this.ctx, osc = c.createOscillator();
      osc.type = 'square';
      const out = this.chain(osc, this.filter('highpass', 700, 0.7), this.filter('peaking', 3100, 2.2, 11), this.filter('lowpass', 7500, 0.6), this.gain(0));
      out.connect(this.master);
      osc.start();
      v = { kind: 'buzzer', out, sources: [osc], osc, freq: 0, vol: 0 };
      this.voices.set(id, v);
    }
    if (!on) {
      if (v.vol) { v.out.gain.setTargetAtTime(0, t, 0.003); v.vol = 0; }
      return v;
    }
    vol = Math.min(1, vol);
    if (freq !== v.freq) { v.osc.frequency.setValueAtTime(freq, t); v.freq = freq; }
    if (vol !== v.vol) { v.out.gain.setTargetAtTime(vol * LEVEL.buzzer, t, 0.002); v.vol = vol; }
    return v;
  }

  // The armature of a relay hitting its stop. `clicks` counts how often it switched.
  relay(id, s, end, fresh) {
    let v = this.voices.get(id);
    if (!v) { v = { kind: 'relay', clicks: s.clicks }; this.voices.set(id, v); }
    const n = fresh ? 0 : Math.min(3, (s.clicks || 0) - (v.clicks || 0));
    v.clicks = s.clicks;
    // several in one frame: a relay that chatters. The last one is the way it stands now.
    for (let i = 0; i < n; i++) this.click(end + i * 0.006, (n - 1 - i) % 2 ? !s.on : !!s.on);
  }

  click(t, on) {
    const c = this.ctx;
    if (!this.clickOut) {
      this.clickBuf = this.clickSound();
      this.clickOut = [this.gain(LEVEL.relay * 0.7), this.gain(LEVEL.relay)];
      for (const g of this.clickOut) g.connect(this.master);
    }
    const src = c.createBufferSource();
    src.buffer = this.clickBuf;
    // letting go sounds a little duller than pulling in
    src.playbackRate.value = on ? 1 : 0.8;
    src.connect(this.clickOut[on ? 1 : 0]);
    src.start(t);
  }

  // One click, worked out once: the snap of the contact, a short ring of the metal, the
  // thud of the case, and a small bounce a few milliseconds later.
  clickSound() {
    const rate = this.ctx.sampleRate, len = Math.round(rate * 0.07);
    const buf = this.ctx.createBuffer(1, len, rate), d = buf.getChannelData(0);
    let seed = 12345;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x3fffffff - 1; };
    for (let i = 0; i < len; i++) {
      const t = i / rate, b = t - 0.007, r = rnd();
      d[i] = r * 0.55 * Math.exp(-t / 0.0025)
        + Math.sin(2 * Math.PI * 2100 * t) * 0.3 * Math.exp(-t / 0.005)
        + Math.sin(2 * Math.PI * 330 * t) * 0.45 * Math.exp(-t / 0.014)
        + (b > 0 ? r * 0.22 * Math.exp(-b / 0.002) : 0);
    }
    return buf;
  }

  // A small DC motor: a hum that rises with the speed, and the hiss of the brushes.
  motor(id, s, end) {
    const r = Math.min(1.2, Math.abs(s.rpm || 0) / 8000);
    let v = this.voices.get(id);
    if (!v) {
      if (r < 0.004) return;
      const osc = this.ctx.createOscillator(), noise = this.noise();
      osc.type = 'sawtooth';
      const lp = this.filter('lowpass', 300, 1), bp = this.filter('bandpass', 2000, 0.8), hiss = this.gain(0), out = this.gain(0);
      this.chain(osc, lp, out);
      this.chain(noise, bp, hiss, out);
      out.connect(this.master);
      osc.start();
      v = { kind: 'motor', out, sources: [osc, noise], osc, lp, bp, hiss, on: false, r: 0 };
      this.voices.set(id, v);
    }
    if (r < 0.004) {
      if (v.on) { v.out.gain.setTargetAtTime(0, end, 0.03); v.on = false; }
      return;
    }
    if (v.on && Math.abs(r - v.r) < 0.002) return;      // as it was
    v.r = r;
    // the hum sits at three times the turns per second, as the three poles of the rotor pass
    const f = Math.max(18, (r * 8000 / 60) * 3);
    v.osc.frequency.setTargetAtTime(f, end, 0.04);
    v.lp.frequency.setTargetAtTime(220 + f * 3, end, 0.04);
    v.bp.frequency.setTargetAtTime(1400 + 2600 * r, end, 0.04);
    v.hiss.gain.setTargetAtTime(0.5 * r, end, 0.04);
    v.out.gain.setTargetAtTime(LEVEL.motor * Math.pow(r, 0.7), end, 0.04);
    v.on = true;
  }

  // A hobby servo: a small motor behind a plastic gearbox, heard only while it turns.
  servo(id, s, end) {
    let v = this.voices.get(id);
    const moving = !!s.moving;
    if (!v) {
      if (!moving) return;
      const osc = this.ctx.createOscillator(), noise = this.noise();
      osc.type = 'sawtooth';
      const out = this.gain(0);
      this.chain(osc, this.filter('bandpass', 1100, 1.2), this.gain(0.8), out);
      this.chain(noise, this.filter('bandpass', 2600, 1.6), this.gain(1.1), out);
      out.connect(this.master);
      osc.start();
      v = { kind: 'servo', out, sources: [osc, noise], osc, on: false };
      this.voices.set(id, v);
    }
    if (moving === v.on) return;
    v.on = moving;
    if (moving) {
      // the motor runs up
      v.osc.frequency.cancelScheduledValues(end);
      v.osc.frequency.setValueAtTime(260, end);
      v.osc.frequency.setTargetAtTime(430, end, 0.05);
      v.out.gain.setTargetAtTime(LEVEL.servo, end, 0.012);
    } else {
      v.out.gain.setTargetAtTime(0, end, 0.025);
    }
  }

  // A geared stepper: one tick for every full step, a buzz when they come quickly.
  stepper(id, s, end) {
    const rpm = Math.abs(s.rpm || 0);
    let v = this.voices.get(id);
    if (!v) {
      if (rpm < 0.05) return;
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      const out = this.chain(osc, this.filter('highpass', 500, 0.7), this.filter('lowpass', 2600, 0.8), this.gain(0));
      out.connect(this.master);
      osc.start();
      v = { kind: 'stepper', out, sources: [osc], osc, on: false, rpm: 0 };
      this.voices.set(id, v);
    }
    if (rpm < 0.05) {
      if (v.on) { v.out.gain.setTargetAtTime(0, end, 0.03); v.on = false; }
      return;
    }
    // 2048 full steps turn the shaft once
    if (!v.on || Math.abs(rpm - v.rpm) > 0.02) { v.osc.frequency.setTargetAtTime((rpm / 60) * 2048, end, 0.03); v.rpm = rpm; }
    if (!v.on) { v.out.gain.setTargetAtTime(LEVEL.stepper, end, 0.02); v.on = true; }
  }

  /* ---- helpers ---- */

  gain(value) {
    const g = this.ctx.createGain();
    g.gain.value = value;
    return g;
  }

  filter(type, freq, q, db) {
    const f = this.ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    if (db !== undefined) f.gain.value = db;
    return f;
  }

  // Connects the nodes one after the other and gives back the last.
  chain(...nodes) {
    for (let i = 1; i < nodes.length; i++) nodes[i - 1].connect(nodes[i]);
    return nodes[nodes.length - 1];
  }

  // Hiss without end, each user starting at another place of the same two seconds.
  noise() {
    const c = this.ctx;
    if (!this.noiseBuf) {
      this.noiseBuf = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    const src = c.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    src.start(0, Math.random() * 2);
    return src;
  }

  // Fades a voice out and lets its nodes go.
  release(v) {
    if (!v.out) return;
    const now = this.ctx.currentTime;
    v.out.gain.cancelScheduledValues(now);
    v.out.gain.setTargetAtTime(0, now, 0.01);
    for (const src of v.sources) { try { src.stop(now + 0.1); } catch (_) { /* already stopped */ } }
    v.sources[0].onended = () => v.out.disconnect();
  }
}

// the parts that make a sound; the method of that name makes it
const SOUNDS = new Set(['buzzer', 'relay', 'motor', 'servo', 'stepper']);

PG.audio = { BenchAudio };
})(globalThis.PG = globalThis.PG || {});
