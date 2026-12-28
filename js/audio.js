// audio.js
// Buzzer sound through WebAudio. Browsers only allow sound after a click, so the
// audio context is created by enable(), which must be called from a click handler.

(function (PG) {
'use strict';

class BuzzerAudio {
  constructor() {
    this.ctx = null;
    this.voices = new Map();   // part id -> { osc, gain }
    this.enabled = false;
  }

  enable() {
    try {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return false;
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.gain.value = 0.16;
        this.master.connect(this.ctx.destination);
      }
      if (this.ctx.state === 'suspended') this.ctx.resume();
      this.enabled = true;
      return true;
    } catch (_) {
      return false;
    }
  }

  disable() {
    this.enabled = false;
    this.silence();
  }

  silence() {
    if (!this.ctx) return;
    for (const v of this.voices.values()) v.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.008);
  }

  // Called every frame with [{ id, freq, vol }] for all buzzers on the bench.
  update(list) {
    if (!this.ctx || !this.enabled) return;
    const now = this.ctx.currentTime;
    const seen = new Set();
    for (const b of list) {
      seen.add(b.id);
      let v = this.voices.get(b.id);
      const on = b.freq > 30 && b.freq < 16000 && b.vol > 0.02;
      if (!v) {
        if (!on) continue;
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'square';
        gain.gain.value = 0;
        osc.connect(gain);
        gain.connect(this.master);
        osc.start();
        v = { osc, gain };
        this.voices.set(b.id, v);
      }
      if (on) {
        v.osc.frequency.setTargetAtTime(b.freq, now, 0.002);
        v.gain.gain.setTargetAtTime(Math.min(1, b.vol), now, 0.004);
      } else {
        v.gain.gain.setTargetAtTime(0, now, 0.006);
      }
    }
    for (const [id, v] of this.voices) {
      if (!seen.has(id)) {
        v.gain.gain.setTargetAtTime(0, now, 0.006);
        try { v.osc.stop(now + 0.1); } catch (_) { /* already stopped */ }
        this.voices.delete(id);
      }
    }
  }
}

PG.audio = { BuzzerAudio };
})(globalThis.PG = globalThis.PG || {});
