// art.js
// How each part looks. render() returns static SVG for a part, in the part's own
// coordinate system (origin at its first pin, 20 units per breadboard hole).
// update() touches only the few elements that change while the simulation runs.

(function (PG) {
'use strict';

const { BOARDS, LIST: BOARD_LIST } = PG.board;
const { DEFS, LED_COLORS, BB_ROWS, BB_COLS, PITCH, BATTERIES, CAPS, resistorBands, formatOhms, formatFarads, capCode, canSize, heatLevel } = PG.parts;
const { glyph } = PG.font;

const METAL = '#b9bfc6';
const LEG = `stroke="${METAL}" stroke-width="2.4" stroke-linecap="round" fill="none"`;

// Gradients and filters shared by all parts. Inserted once into the bench <svg>.
const SVG_DEFS = `
  <linearGradient id="gCan" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#e3e6ea"/><stop offset="0.45" stop-color="#b4bac2"/><stop offset="1" stop-color="#8e959e"/>
  </linearGradient>
  <linearGradient id="gCopper" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#eab079"/><stop offset="1" stop-color="#b96a2f"/>
  </linearGradient>
  <linearGradient id="gGold" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#f1d37a"/><stop offset="1" stop-color="#b8922f"/>
  </linearGradient>
  <radialGradient id="gDome" cx="0.35" cy="0.3" r="0.8">
    <stop offset="0" stop-color="#ffffff" stop-opacity="0.75"/><stop offset="0.5" stop-color="#ffffff" stop-opacity="0.12"/><stop offset="1" stop-color="#000000" stop-opacity="0.18"/>
  </radialGradient>
  <filter id="fGlow" x="-150%" y="-150%" width="400%" height="400%"><feGaussianBlur stdDeviation="7"/></filter>
  <filter id="fGlowS" x="-150%" y="-150%" width="400%" height="400%"><feGaussianBlur stdDeviation="3.2"/></filter>
  <filter id="fShadow" x="-20%" y="-20%" width="140%" height="150%">
    <feGaussianBlur in="SourceAlpha" stdDeviation="3"/><feOffset dy="2.5"/>
    <feComponentTransfer><feFuncA type="linear" slope="0.32"/></feComponentTransfer>
    <feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge>
  </filter>
  <pattern id="pMesh" width="4" height="4" patternUnits="userSpaceOnUse">
    <rect width="4" height="4" fill="#23262b"/><circle cx="2" cy="2" r="1.1" fill="#0c0d0f"/>
  </pattern>
`;

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const legs = (pins, toY) => pins.map((p) => `<path d="M${p.x},${p.y} V${toY}" ${LEG}/>`).join('');

function mix(a, b, t) {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const ch = (sh) => Math.round(((pa >> sh) & 255) + ((((pb >> sh) & 255) - ((pa >> sh) & 255)) * t));
  return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
}

function setAttr(el, name, value) {
  if (el && el.getAttribute(name) !== String(value)) el.setAttribute(name, value);
}

/* ------------------------------------------------------------------ */
/* Dot-matrix displays are painted on an offscreen canvas             */
/* ------------------------------------------------------------------ */

// Both painters take an optional canvas to reuse; the 3D bench uses them as textures.
function lcdCanvas(model, powered, target) {
  const cols = 16, rows = 2, dot = 3, gap = 1, cell = dot + gap;
  const cw = cols * 6 * cell, ch = rows * 9 * cell;
  const cv = target || document.createElement('canvas');
  if (cv.width !== cw || cv.height !== ch) { cv.width = cw; cv.height = ch; }
  const g = cv.getContext('2d');
  const lit = powered && model && model.backlight;
  const bg = !powered ? '#15203f' : lit ? '#1f49d8' : '#16255a';
  g.fillStyle = bg;
  g.fillRect(0, 0, cw, ch);
  const offDot = !powered ? '#18244a' : lit ? '#2a56e2' : '#1a2b66';
  const onDot = lit ? '#f4f8ff' : '#3a4f9c';
  const blinkOn = Math.floor(performance.now() / 450) % 2 === 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let code = 32, custom = null, block = false;
      if (powered && !model) block = r === 0;                 // an LCD that was never initialised shows a row of blocks
      else if (model && model.on) {
        code = model.mem[r * 40 + ((c + model.shift) % 40)];
        if (code < 8 && model.custom[code]) custom = model.custom[code];
      }
      const g5 = custom ? null : glyph(code);
      const atCursor = model && model.on && r === model.row && c === model.col - model.shift;
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 5; x++) {
          let on;
          if (block) on = true;
          else if (custom) on = (custom[y] >> (4 - x)) & 1;
          else on = y < 7 ? (g5[x] >> y) & 1 : 0;
          if (atCursor && model.cursor && y === 7) on = 1;
          if (atCursor && model.blink && blinkOn) on = 1;
          g.fillStyle = on ? (block ? (lit ? '#dfe8ff' : '#33468f') : onDot) : offDot;
          g.fillRect((c * 6 + x) * cell + 2, (r * 9 + y) * cell + 2, dot, dot);
        }
      }
    }
  }
  return cv;
}

const lcdImage = (model, powered) => lcdCanvas(model, powered).toDataURL();

function oledCanvas(model, target) {
  const cv = target || document.createElement('canvas');
  if (cv.width !== 128 || cv.height !== 64) { cv.width = 128; cv.height = 64; }
  const g = cv.getContext('2d');
  const img = g.createImageData(128, 64);
  const d = img.data;
  const a = model.dim ? 150 : 255;
  for (let i = 0; i < 128 * 64; i++) {
    const on = model.shown[i] ^ (model.inverted ? 1 : 0);
    d[i * 4] = on ? 190 : 4; d[i * 4 + 1] = on ? 234 : 6; d[i * 4 + 2] = on ? 255 : 10; d[i * 4 + 3] = on ? a : 255;
  }
  g.putImageData(img, 0, 0);
  return cv;
}

const oledImage = (model) => oledCanvas(model).toDataURL();

/* ------------------------------------------------------------------ */
/* Parts                                                              */
/* ------------------------------------------------------------------ */

// Colour of a header label on the silkscreen, by what the pin is.
const silkTint = (p) => (p.kind === 'gnd' ? '#9aa3ad' : p.kind === '3v3' || p.kind === 'vin' ? '#ff9b8a' : p.kind === 'nc' ? '#6a727c' : '#eef1f4');

// The gold pads of a board's two header rows, with their labels on the inside.
function headerPads(b, size) {
  const W = b.rowGap;
  return b.HEADER.map((p) => {
    const x = p.side === 'L' ? 0 : W, y = p.index * PITCH;
    const lx = p.side === 'L' ? (size ? 10 : 11) : W - (size ? 10 : 11);
    return `<rect x="${x - 7.5}" y="${y - 7.5}" width="15" height="15" rx="2" fill="#0b0c0e"/>
      <circle cx="${x}" cy="${y}" r="4.4" fill="url(#gGold)"${p.kind === 'nc' ? ' opacity="0.55"' : ''}/><circle cx="${x - 1.2}" cy="${y - 1.2}" r="1.3" fill="#fff6d0" opacity="0.8"/>
      <text class="silk" x="${lx}" y="${y + 3}" text-anchor="${p.side === 'L' ? 'start' : 'end'}" fill="${silkTint(p)}"${size ? ` font-size="${size}"` : ''}>${p.label}</text>`;
  }).join('');
}

// How an addressable LED looks for a colour given as three numbers from 0 to 1. Even a
// small value is bright on a real WS2812, so the glow grows quickly and then levels off.
function rgbLook(rgb) {
  const m = Math.max(rgb[0], rgb[1], rgb[2]);
  if (m <= 0) return { on: 0, css: '#cfd3d0', hex: 0 };
  const ch = rgb.map((v) => Math.round((v / m) * 255));
  return { on: Math.min(1, 0.35 + 0.65 * Math.sqrt(m)), css: `rgb(${ch[0]},${ch[1]},${ch[2]})`, hex: (ch[0] << 16) | (ch[1] << 8) | ch[2] };
}

// The corners of a zigzag antenna trace inside a box, as on the Espressif modules.
function antennaPoints(x0, y0, x1, y1) {
  const n = 5, step = (x1 - x0 - 26) / n, dip = y0 + (y1 - y0) * 0.62;
  const pts = [[x0, y1], [x0, y0]];
  for (let i = 0; i < n; i++) {
    const x = x0 + step * (i + 0.5);
    pts.push([x, y0], [x, dip], [x + step / 2, dip], [x + step / 2, y0]);
  }
  pts.push([x1, y0], [x1, y1 - 4]);
  return pts;
}
const antennaPath = (...box) => antennaPoints(...box).map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

// The flat drawing of a DevKitC-style board: module at the top, sockets at the bottom.
function devkitCArt(b) {
  const G = b.geo, W = G.W, M = G.mod;
  const mini = b.look.mod === 'mini';
  return {
    label: { x: G.cx, y: G.L - 110 },
    render() {
      let castell = '';
      for (let y = M.can + 6; y <= M.y1 - 8; y += 9.7) castell += `<rect x="${M.x0}" y="${y.toFixed(1)}" width="4.4" height="5.4" fill="url(#gGold)"/><rect x="${M.x1 - 4.4}" y="${y.toFixed(1)}" width="4.4" height="5.4" fill="url(#gGold)"/>`;
      const canX = M.x0 + 8, canW = M.x1 - M.x0 - 16, canY = M.can + 3, canH = M.y1 - M.can - 9;
      const ty = canY + canH * (mini ? 0.36 : 0.34);
      const C = G.chip, R = G.reg, cy = (C.y0 + C.y1) / 2;
      let chipPins = '';
      for (let x = C.x0 + 5; x <= C.x1 - 4; x += 7) chipPins += `M${x},${C.y0 - 3} v3 M${x},${C.y1} v3 `;
      const button = (act, at, title, label) => `
        <g data-act="${act}" class="act"><title>${title}</title>
          <rect x="${at.x - 15}" y="${at.y - 15}" width="30" height="30" rx="3" fill="url(#gCan)" stroke="#6f767f"/>
          <circle cx="${at.x}" cy="${at.y}" r="8.5" fill="#15171a" class="cap"/>
        </g>
        <text class="silk" x="${at.x}" y="${at.y + 26}" text-anchor="middle" fill="#eef1f4" font-size="6.6">${label}</text>`;
      const usb = G.usb.map((u) => {
        const w = u.x1 - u.x0, c = u.kind === 'c';
        return `<text class="silk" x="${(u.x0 + u.x1) / 2}" y="${u.y0 - 5}" text-anchor="middle" fill="#aeb5bd" font-size="6">${u.label}</text>
          <rect x="${u.x0}" y="${u.y0}" width="${w}" height="${u.y1 - u.y0}" rx="${c ? 9 : 3}" fill="url(#gCan)" stroke="#6f767f"/>
          <rect x="${u.x0 + 8}" y="${u.y1 - 13}" width="${w - 16}" height="7" rx="${c ? 3.5 : 2}" fill="#15171a"/>`;
      }).join('');
      return `
        <g filter="url(#fShadow)">
          <rect x="${G.pcb.x0}" y="${G.pcb.y0}" width="${G.pcb.x1 - G.pcb.x0}" height="${G.pcb.y1 - G.pcb.y0}" rx="7" fill="#15171b" stroke="#08090a" stroke-width="1.2"/>
        </g>
        <g fill="none" stroke="#262b33" stroke-width="1.1" opacity="0.9">
          <path d="M22,${M.y1 + 6} H${W - 22} M${G.cx},${C.y1} V${G.usb[0].y0 - 12} M26,${C.y1 + 14} H${W - 26}"/>
        </g>
        <rect x="${M.x0}" y="${M.y0}" width="${M.x1 - M.x0}" height="${M.y1 - M.y0}" rx="3" fill="#121418" stroke="#2c3038" stroke-width="1"/>
        <path d="${antennaPath(M.x0 + 12, M.y0 + 9, M.x1 - 12, M.can - 3)}" fill="none" stroke="url(#gGold)" stroke-width="${mini ? 2.6 : 3.2}" stroke-linejoin="round"/>
        ${castell}
        <rect x="${canX}" y="${canY}" width="${canW}" height="${canH}" rx="5" fill="url(#gCan)" stroke="#7b828b" stroke-width="1"/>
        <rect x="${canX + 5}" y="${canY + 5}" width="${canW - 10}" height="${canH - 10}" rx="3" fill="none" stroke="#9aa1a9" stroke-width="0.7"/>
        <text class="can" x="${G.cx}" y="${ty.toFixed(1)}" text-anchor="middle" font-size="${mini ? 8.4 : 9.6}">${esc(b.module)}</text>
        ${b.look.lines.map((t, i) => `<text class="can" x="${G.cx}" y="${(ty + 16 + i * (mini ? 11 : 12)).toFixed(1)}" text-anchor="middle" font-size="${mini ? 5 : 6.1}" opacity="${i ? 0.62 : 0.78}">${esc(t)}</text>`).join('')}
        <rect x="${C.x0}" y="${C.y0}" width="${C.x1 - C.x0}" height="${C.y1 - C.y0}" rx="2" fill="#0d0e10" stroke="#30343b"/>
        <text class="silk" x="${G.cx}" y="${cy + 2.4}" text-anchor="middle" fill="#7d858f" font-size="5.8">USB-UART</text>
        <path d="${chipPins}" stroke="${METAL}" stroke-width="2"/>
        <rect x="${R.x0}" y="${R.y0}" width="${R.x1 - R.x0}" height="${R.y1 - R.y0}" rx="2" fill="#0d0e10" stroke="#30343b"/>
        <rect x="${R.x0 + 4}" y="${R.y1}" width="${R.x1 - R.x0 - 8}" height="5" fill="${METAL}"/>
        ${[[W - 62, C.y1 + 5], [W - 46, C.y1 + 5]].map(([x, y]) => `<rect x="${x}" y="${y}" width="12" height="7" rx="1" fill="#b79a6a"/><rect x="${x}" y="${y}" width="3" height="7" fill="${METAL}"/><rect x="${x + 9}" y="${y}" width="3" height="7" fill="${METAL}"/>`).join('')}
        <rect x="${G.pwr.x - 5.5}" y="${G.pwr.y - 3.2}" width="11" height="6.5" rx="1" class="led-pwr" fill="#5a1f1c"/>
        <circle cx="${G.pwr.x}" cy="${G.pwr.y}" r="9" fill="#ff5548" filter="url(#fGlowS)" class="glow-pwr" opacity="0"/>
        <text class="silk" x="${G.pwr.x}" y="${G.pwr.y + 14}" text-anchor="middle" fill="#aeb5bd" font-size="6">PWR</text>
        <rect x="${G.rgb.x - 9}" y="${G.rgb.y - 9}" width="18" height="18" rx="2.5" fill="#ecebe5" stroke="#9c9a90" stroke-width="0.8"/>
        <circle cx="${G.rgb.x}" cy="${G.rgb.y}" r="6.2" class="led-rgb" fill="#cfd3d0" stroke="#b5b8b3" stroke-width="0.6"/>
        <circle cx="${G.rgb.x}" cy="${G.rgb.y}" r="17" fill="#ffffff" filter="url(#fGlowS)" class="glow-rgb" opacity="0"/>
        <text class="silk" x="${G.rgb.x}" y="${G.rgb.y + 19}" text-anchor="middle" fill="#aeb5bd" font-size="6">RGB · ${b.led.gpio}</text>
        ${button('en', G.btn.rst, `${b.enLabel} button: resets the board`, b.enLabel)}
        ${button('boot', G.btn.boot, `BOOT button: pulls GPIO${b.boot} LOW`, 'BOOT')}
        ${usb}
        ${headerPads(b, 7)}`;
    },
    update(part, g, s) {
      setAttr(g.querySelector('.glow-pwr'), 'opacity', s.power ? 0.75 : 0);
      setAttr(g.querySelector('.led-pwr'), 'fill', s.power ? '#ff6b5e' : '#5a1f1c');
      const look = rgbLook(s.power && s.rgb ? s.rgb : [0, 0, 0]);
      setAttr(g.querySelector('.glow-rgb'), 'opacity', (look.on * 0.9).toFixed(2));
      setAttr(g.querySelector('.glow-rgb'), 'fill', look.on ? look.css : '#ffffff');
      setAttr(g.querySelector('.led-rgb'), 'fill', look.css);
      g.querySelector('[data-act="en"]').classList.toggle('down', !!s.en);
      g.querySelector('[data-act="boot"]').classList.toggle('down', !!s.boot);
    },
  };
}

const ART = {
  esp32: {
    label: { x: 100, y: 248 },
    render() {
      const pads = headerPads(BOARDS.esp32);
      let castell = '';
      for (let y = -2; y <= 134; y += 9.7) castell += `<rect x="29" y="${y}" width="5" height="5.4" fill="url(#gGold)"/><rect x="166" y="${y}" width="5" height="5.4" fill="url(#gGold)"/>`;
      return `
        <g filter="url(#fShadow)">
          <rect x="-14" y="-52" width="228" height="404" rx="7" fill="#1b1e23" stroke="#08090a" stroke-width="1.2"/>
        </g>
        <g fill="none" stroke="#2a2f37" stroke-width="1.1" opacity="0.9">
          <path d="M20,150 H180 M20,150 V260 M180,150 V282 M52,214 H148 M100,206 V318"/>
        </g>
        ${[[-2, -40], [202, -40], [-2, 340], [202, 340]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="6.2" fill="#c9b36a"/><circle cx="${x}" cy="${y}" r="3.6" class="thru"/>`).join('')}
        <rect x="29" y="-60" width="142" height="202" rx="3" fill="#121418" stroke="#2c3038" stroke-width="1"/>
        <path d="M42,-18 V-50 H58 V-28 H72 V-50 H88 V-28 H102 V-50 H118 V-28 H132 V-50 H160 V-22" fill="none" stroke="url(#gGold)" stroke-width="3.2" stroke-linejoin="round"/>
        ${castell}
        <rect x="38" y="-10" width="124" height="146" rx="5" fill="url(#gCan)" stroke="#7b828b" stroke-width="1"/>
        <rect x="44" y="-4" width="112" height="134" rx="3" fill="none" stroke="#9aa1a9" stroke-width="0.7"/>
        <text class="can" x="100" y="46" text-anchor="middle" font-size="12.5">ESP-WROOM-32</text>
        <text class="can" x="100" y="64" text-anchor="middle" font-size="7.5" opacity="0.75">Wi-Fi + Bluetooth · 4 MB flash</text>
        <text class="can" x="100" y="110" text-anchor="middle" font-size="6.5" opacity="0.6">240 MHz dual core · 3.3 V logic</text>
        <rect x="80" y="166" width="40" height="40" rx="2" fill="#0d0e10" stroke="#30343b"/>
        <text class="silk" x="100" y="189" text-anchor="middle" fill="#7d858f" font-size="6.5">CP2102</text>
        <path d="M82,163 v3 M90,163 v3 M98,163 v3 M106,163 v3 M114,163 v3 M82,206 v3 M90,206 v3 M98,206 v3 M106,206 v3 M114,206 v3" stroke="${METAL}" stroke-width="2"/>
        <rect x="126" y="226" width="36" height="24" rx="2" fill="#0d0e10" stroke="#30343b"/>
        <rect x="132" y="250" width="24" height="7" fill="${METAL}"/>
        <text class="silk" x="144" y="241" text-anchor="middle" fill="#7d858f" font-size="6">3V3 REG</text>
        ${[[40, 232], [40, 246], [62, 232], [62, 246], [136, 196], [150, 196]].map(([x, y]) => `<rect x="${x}" y="${y}" width="12" height="7" rx="1" fill="#b79a6a"/><rect x="${x}" y="${y}" width="3" height="7" fill="${METAL}"/><rect x="${x + 9}" y="${y}" width="3" height="7" fill="${METAL}"/>`).join('')}
        <rect x="50" y="168" width="11" height="6.5" rx="1" class="led-pwr" fill="#5a1f1c"/>
        <circle cx="55.5" cy="171.2" r="9" fill="#ff5548" filter="url(#fGlowS)" class="glow-pwr" opacity="0"/>
        <text class="silk" x="55.5" y="185" text-anchor="middle" fill="#aeb5bd" font-size="6">PWR</text>
        <rect x="139" y="168" width="11" height="6.5" rx="1" class="led-d2" fill="#16305c"/>
        <circle cx="144.5" cy="171.2" r="11" fill="#4d9bff" filter="url(#fGlowS)" class="glow-d2" opacity="0"/>
        <text class="silk" x="144.5" y="185" text-anchor="middle" fill="#aeb5bd" font-size="6">D2</text>
        <g data-act="en" class="act"><title>EN button: resets the board</title>
          <rect x="34" y="286" width="30" height="30" rx="3" fill="url(#gCan)" stroke="#6f767f"/>
          <circle cx="49" cy="301" r="8.5" fill="#15171a" class="cap"/>
        </g>
        <text class="silk" x="49" y="328" text-anchor="middle" fill="#eef1f4">EN</text>
        <g data-act="boot" class="act"><title>BOOT button: pulls GPIO0 LOW</title>
          <rect x="136" y="286" width="30" height="30" rx="3" fill="url(#gCan)" stroke="#6f767f"/>
          <circle cx="151" cy="301" r="8.5" fill="#15171a" class="cap"/>
        </g>
        <text class="silk" x="151" y="328" text-anchor="middle" fill="#eef1f4">BOOT</text>
        <rect x="76" y="318" width="48" height="44" rx="3" fill="url(#gCan)" stroke="#6f767f"/>
        <rect x="84" y="350" width="32" height="8" rx="2" fill="#15171a"/>
        <text class="silk" x="100" y="338" text-anchor="middle" fill="#4a5058" font-size="6.5">USB</text>
        ${pads}`;
    },
    update(part, g, s) {
      setAttr(g.querySelector('.glow-pwr'), 'opacity', s.power ? 0.75 : 0);
      setAttr(g.querySelector('.led-pwr'), 'fill', s.power ? '#ff6b5e' : '#5a1f1c');
      const b = s.power ? s.led : 0;
      setAttr(g.querySelector('.glow-d2'), 'opacity', (b * 0.9).toFixed(2));
      setAttr(g.querySelector('.led-d2'), 'fill', mix('#16305c', '#9cc8ff', b));
      g.querySelector('[data-act="en"]').classList.toggle('down', !!s.en);
      g.querySelector('[data-act="boot"]').classList.toggle('down', !!s.boot);
    },
  },

  breadboard: {
    label: { x: 300, y: 172 },
    render() {
      let holes = '';
      for (const p of DEFS.breadboard.pins) holes += `M${p.x - 3.3},${p.y - 3.3}h6.6v6.6h-6.6z`;
      let nums = '';
      for (let c = 0; c < BB_COLS; c++) {
        if (c === 0 || (c + 1) % 5 === 0) {
          nums += `<text x="${c * PITCH}" y="${BB_ROWS.a - 11}" text-anchor="middle">${c + 1}</text><text x="${c * PITCH}" y="${BB_ROWS.j + 17}" text-anchor="middle">${c + 1}</text>`;
        }
      }
      let letters = '';
      for (const r of 'abcdefghij') letters += `<text x="-14" y="${BB_ROWS[r] + 3}" text-anchor="middle">${r}</text><text x="594" y="${BB_ROWS[r] + 3}" text-anchor="middle">${r}</text>`;
      const rail = (y, color, sign) => `<path d="M-6,${y} H586" stroke="${color}" stroke-width="1.6" opacity="0.85"/>
        <text x="-15" y="${y + 3.5}" text-anchor="middle" fill="${color}" font-size="11" font-weight="700">${sign}</text>
        <text x="595" y="${y + 3.5}" text-anchor="middle" fill="${color}" font-size="11" font-weight="700">${sign}</text>`;
      return `
        <g filter="url(#fShadow)"><rect x="-24" y="-28" width="628" height="396" rx="9" fill="#efeadd" stroke="#cdc6b4" stroke-width="1.2"/></g>
        <rect x="-24" y="42" width="628" height="1.2" fill="#d6cfbd"/><rect x="-24" y="298" width="628" height="1.2" fill="#d6cfbd"/>
        <rect x="-24" y="161" width="628" height="18" fill="#dcd5c3"/>
        <rect x="-24" y="161" width="628" height="1.5" fill="#c4bca8"/><rect x="-24" y="177.5" width="628" height="1.5" fill="#f7f3e8"/>
        ${rail(-12, '#d8362b', '+')}${rail(32, '#2b63c9', '−')}${rail(308, '#d8362b', '+')}${rail(352, '#2b63c9', '−')}
        <g class="bb-text">${nums}${letters}</g>
        <path d="${holes}" fill="#37342e"/>`;
    },
  },

  led: {
    label: { x: 32, y: -40 },
    render(part) {
      const col = LED_COLORS[part.props.color] || LED_COLORS.red;
      return `
        <circle class="glow" cx="10" cy="-44" r="24" fill="${col.glow}" filter="url(#fGlow)" opacity="0"/>
        <path d="M0,0 V-17 L5,-27 V-33" ${LEG}/><path d="M20,0 V-17 L15,-27 V-33" ${LEG}/>
        <text class="mark" x="-7" y="-6">+</text>
        <path class="lens" d="M-3,-32 H21 V-28 H23 V-33.5 H21 V-45 A11,11 0 0 0 -1,-45 V-33.5 H-3 Z" fill="${col.dark}" stroke="#0006" stroke-width="0.8"/>
        <path d="M-1,-45 A11,11 0 0 1 21,-45 V-34 H-1 Z" fill="url(#gDome)" pointer-events="none"/>
        <g class="burn" display="none"><path d="M2,-50 L8,-42 L4,-38 L12,-34 M14,-52 L11,-44 L17,-40" stroke="#111" stroke-width="1.6" fill="none"/><circle cx="10" cy="-44" r="9" fill="#000" opacity="0.45"/></g>`;
    },
    update(part, g, s) {
      const col = LED_COLORS[part.props.color] || LED_COLORS.red;
      const b = s.burned ? 0 : s.bright || 0;
      setAttr(g.querySelector('.glow'), 'opacity', (b * 0.85).toFixed(2));
      setAttr(g.querySelector('.lens'), 'fill', s.burned ? '#3b3b3b' : mix(col.dark, col.lens, Math.min(1, 0.25 + b * 0.9)));
      setAttr(g.querySelector('.burn'), 'display', s.burned ? 'inline' : 'none');
    },
  },

  rgbled: {
    label: { x: 52, y: -44 },
    render() {
      return `
        <circle class="glow" cx="30" cy="-48" r="27" fill="#fff" filter="url(#fGlow)" opacity="0"/>
        <path d="M0,0 V-14 L24,-28 V-36" ${LEG}/><path d="M20,0 V-14 L28,-28 V-36" ${LEG}/>
        <path d="M40,0 V-14 L32,-28 V-36" ${LEG}/><path d="M60,0 V-14 L36,-28 V-36" ${LEG}/>
        <text class="mark" x="14" y="-4" font-size="6">−</text>
        <path class="lens" d="M15,-35 H45 V-31 H47 V-36.5 H45 V-50 A13.5,13.5 0 0 0 17,-50 V-36.5 H15 Z" fill="#cfd6dc" stroke="#0005" stroke-width="0.8"/>
        <path d="M17,-50 A13.5,13.5 0 0 1 45,-50 V-37 H17 Z" fill="url(#gDome)" pointer-events="none"/>
        <g class="burn" display="none"><circle cx="31" cy="-48" r="10" fill="#000" opacity="0.5"/></g>`;
    },
    update(part, g, s) {
      const r = s.burned ? 0 : s.r || 0, gr = s.burned ? 0 : s.g || 0, b = s.burned ? 0 : s.b || 0;
      const m = Math.max(r, gr, b);
      const glow = g.querySelector('.glow'), lens = g.querySelector('.lens');
      if (m < 0.01) {
        setAttr(glow, 'opacity', 0);
        setAttr(lens, 'fill', s.burned ? '#444' : '#cfd6dc');
      } else {
        // normalise so the hue stays true while the overall level sets the opacity
        const c = `rgb(${Math.round((r / m) * 255)},${Math.round((gr / m) * 255)},${Math.round((b / m) * 255)})`;
        setAttr(glow, 'fill', c);
        setAttr(glow, 'opacity', (m * 0.85).toFixed(2));
        const k = Math.min(1, 0.35 + m * 0.65);
        setAttr(lens, 'fill', `rgb(${Math.round(207 + ((r / m) * 255 - 207) * k)},${Math.round(214 + ((gr / m) * 255 - 214) * k)},${Math.round(220 + ((b / m) * 255 - 220) * k)})`);
      }
      setAttr(g.querySelector('.burn'), 'display', s.burned ? 'inline' : 'none');
    },
  },

  resistor: {
    label: { x: 40, y: -13 },
    render(part) {
      const ohms = Number(part.props.ohms) || 220;
      const bands = resistorBands(ohms).colors;
      return `
        <rect class="heat" x="17" y="-9.5" width="46" height="19" rx="8" fill="#ff4a12" filter="url(#fGlowS)" opacity="0"/>
        <path d="M0,0 H80" ${LEG}/>
        <rect class="body" x="19" y="-7.5" width="42" height="15" rx="6.5" fill="#dcc79c" stroke="#9c8a62" stroke-width="0.9"/>
        <rect x="19" y="-7.5" width="42" height="6" rx="6" fill="#fff" opacity="0.22"/>
        <rect x="26" y="-7.2" width="3.8" height="14.4" fill="${bands[0]}"/>
        <rect x="32.5" y="-7.2" width="3.8" height="14.4" fill="${bands[1]}"/>
        <rect x="39" y="-7.2" width="3.8" height="14.4" fill="${bands[2]}"/>
        <rect x="51" y="-7.2" width="3.8" height="14.4" fill="${bands[3]}"/>
        <rect class="char" x="19" y="-7.5" width="42" height="15" rx="6.5" fill="#1a1512" opacity="0" pointer-events="none"/>
        <text class="value" x="40" y="19" text-anchor="middle">${esc(formatOhms(ohms))}</text>`;
    },
    update(part, g, s) {
      const h = s.burned ? 0 : heatLevel('resistor', s);
      setAttr(g.querySelector('.heat'), 'opacity', (h * 0.9).toFixed(2));
      // the lacquer browns as it gets hot and is black once it has burned
      setAttr(g.querySelector('.char'), 'opacity', s.burned ? 0.86 : (h * 0.45).toFixed(2));
    },
  },

  // a ceramic disc, dipped in lacquer
  capacitor: {
    label: { x: 28, y: -34 },
    render(part) {
      const nf = Number(part.props.nf) || CAPS.capacitor.def;
      return `
        <path d="M0,0 V-10 L5,-18 V-24" ${LEG}/><path d="M20,0 V-10 L15,-18 V-24" ${LEG}/>
        <path d="M3.5,-22 q1.5,5 1.5,9 M16.5,-22 q-1.5,5 -1.5,9" stroke="#c9802f" stroke-width="3.4" stroke-linecap="round" fill="none"/>
        <ellipse class="body" cx="10" cy="-30" rx="12.5" ry="11.5" fill="#dc9440" stroke="#a9671f" stroke-width="0.9"/>
        <ellipse cx="6.5" cy="-34.5" rx="5.5" ry="3.6" fill="#fff" opacity="0.2" pointer-events="none"/>
        <text x="10" y="-27.6" text-anchor="middle" fill="#5a2f0b" font-size="7" font-weight="700">${capCode(nf)}</text>
        <g class="burn" display="none"><ellipse cx="10" cy="-30" rx="12.5" ry="11.5" fill="#1a1512" opacity="0.7"/><path d="M2,-36 L9,-30 L6,-26 L15,-21" stroke="#000" stroke-width="1.4" fill="none"/></g>`;
    },
    value: (part) => esc(formatFarads(Number(part.props.nf) || CAPS.capacitor.def)),
    update(part, g, s) { setAttr(g.querySelector('.burn'), 'display', s.burst ? 'inline' : 'none'); },
  },

  // an electrolytic can: the stripe with the minus signs runs down the side of the minus leg
  elcap: {
    label: { x: 34, y: -44 },
    render(part) {
      const nf = Number(part.props.nf) || CAPS.elcap.def;
      const { w, h } = canSize(nf);
      const x0 = 10 - w / 2, x1 = 10 + w / 2, y1 = -14, y0 = y1 - h, mid = (y0 + y1) / 2;
      let minus = '';
      for (let y = y0 + 8; y <= y1 - 6; y += 9) minus += `<rect x="${x1 - 6.6}" y="${y}" width="3.6" height="1.3" fill="#27324d"/>`;
      return `
        <path d="M0,0 V${y1}" ${LEG}/><path d="M20,0 V${y1}" ${LEG}/>
        <text class="mark" x="-8" y="-3">+</text>
        <rect x="${x0 + 2}" y="${y1 - 1}" width="${w - 4}" height="2.6" rx="1" fill="#16181c"/>
        <g filter="url(#fShadow)"><rect class="body" x="${x0}" y="${y0}" width="${w}" height="${h}" rx="3.2" fill="#22345f" stroke="#0d1730" stroke-width="0.9"/></g>
        <rect x="${x1 - 8.4}" y="${y0 + 3}" width="7.2" height="${h - 6}" fill="#c2cbdc"/>${minus}
        <rect x="${x0}" y="${y0}" width="${w}" height="4" rx="2.6" fill="url(#gCan)"/>
        <rect x="${x0 + 2.2}" y="${y0 + 5}" width="2.6" height="${h - 9}" rx="1.3" fill="#fff" opacity="0.16" pointer-events="none"/>
        <text transform="rotate(-90 ${x0 + 10.4} ${mid})" x="${x0 + 10.4}" y="${mid}" text-anchor="middle" fill="#e4eaf6" font-size="6.2" font-weight="700">${esc(formatFarads(nf).replace(' ', ''))}</text>
        <g class="burn" display="none">
          <path d="M${x0},${y0 + 3} L${x0 + w * 0.2},${y0 - 5} L${x0 + w * 0.42},${y0 + 1} L${x0 + w * 0.6},${y0 - 7} L${x0 + w * 0.8},${y0 - 1} L${x1},${y0 + 3} Z" fill="#5d4a3a" stroke="#2a1f17" stroke-width="0.8"/>
          <rect x="${x0}" y="${y0}" width="${w}" height="${h}" rx="3.2" fill="#1a1512" opacity="0.5"/>
        </g>`;
    },
    value: (part) => esc(formatFarads(Number(part.props.nf) || CAPS.elcap.def)),
    update(part, g, s) { setAttr(g.querySelector('.burn'), 'display', s.burst ? 'inline' : 'none'); },
  },

  button: {
    label: { x: 56, y: 32 },
    render(part) {
      const caps = { red: '#d63a30', blue: '#2d6fd8', green: '#2f9e4d', yellow: '#e2b318', black: '#2a2d32' };
      const cap = caps[part.props.color] || caps.red;
      return `
        <path d="M0,0 V9 M40,0 V9 M0,60 V51 M40,60 V51" stroke="${METAL}" stroke-width="3.4" stroke-linecap="round"/>
        <g filter="url(#fShadow)"><rect x="-6" y="6" width="52" height="48" rx="5" fill="#2a2d32" stroke="#101113"/></g>
        <circle cx="1" cy="13" r="2" fill="#4a4e55"/><circle cx="39" cy="13" r="2" fill="#4a4e55"/><circle cx="1" cy="47" r="2" fill="#4a4e55"/><circle cx="39" cy="47" r="2" fill="#4a4e55"/>
        <g data-act="press" class="act"><title>Press and hold</title>
          <circle cx="20" cy="30" r="15" fill="#0007"/>
          <circle class="cap" cx="20" cy="30" r="13.5" fill="${cap}" stroke="#0006"/>
          <circle cx="16" cy="26" r="5" fill="#fff" opacity="0.22" pointer-events="none"/>
        </g>`;
    },
    update(part, g, s) { g.querySelector('[data-act="press"]').classList.toggle('down', !!s.pressed); },
  },

  slide: {
    label: { x: 56, y: -18 },
    render(part) {
      const right = Number(part.props.pos) === 1;
      return `
        ${legs(DEFS.slide.pins, -10)}
        <g data-act="toggle" class="act"><title>Click to slide</title>
          <rect x="-10" y="-32" width="60" height="22" rx="3" fill="url(#gCan)" stroke="#6f767f"/>
          <rect x="0" y="-27" width="40" height="12" rx="2" fill="#15171a"/>
          <rect x="${right ? 22 : 2}" y="-26" width="16" height="10" rx="1.5" fill="#e9ecef" stroke="#8d949c" stroke-width="0.8"/>
        </g>`;
    },
  },

  pot: {
    label: { x: 56, y: -40 },
    render(part) {
      const a = -135 + (Number(part.props.value) / 100) * 270;
      let ticks = '';
      for (let i = 0; i <= 10; i++) {
        const t = ((-135 + i * 27) * Math.PI) / 180;
        ticks += `<path d="M${20 + Math.sin(t) * 22.5},${-38 - Math.cos(t) * 22.5} L${20 + Math.sin(t) * 25.5},${-38 - Math.cos(t) * 25.5}" stroke="#dfe7f5" stroke-width="1" opacity="0.7"/>`;
      }
      return `
        ${legs(DEFS.pot.pins, -12)}
        <rect class="heat" x="-12" y="-68" width="64" height="60" rx="8" fill="#ff4a12" filter="url(#fGlow)" opacity="0"/>
        <g filter="url(#fShadow)"><rect x="-10" y="-66" width="60" height="56" rx="6" fill="#2a5db3" stroke="#18407f"/></g>
        <rect class="char" x="-10" y="-66" width="60" height="56" rx="6" fill="#1a1512" opacity="0" pointer-events="none"/>
        ${ticks}
        <g data-act="knob" class="act"><title>Drag to turn</title>
          <circle cx="20" cy="-38" r="19" fill="#eceff2" stroke="#8d949c"/>
          <circle cx="20" cy="-38" r="14" fill="#fafbfc" stroke="#c4c9cf" stroke-width="0.8"/>
          <path class="pointer" d="M20,-38 V-55" stroke="#d8452f" stroke-width="3.4" stroke-linecap="round" transform="rotate(${a} 20 -38)"/>
        </g>`;
    },
    update(part, g, s) {
      const h = s.burned ? 0 : heatLevel('pot', s);
      setAttr(g.querySelector('.heat'), 'opacity', (h * 0.9).toFixed(2));
      setAttr(g.querySelector('.char'), 'opacity', s.burned ? 0.7 : (h * 0.3).toFixed(2));
    },
  },

  ldr: {
    label: { x: 30, y: -30 },
    render(part) {
      const light = Number(part.props.light) / 100;
      return `
        <circle cx="10" cy="-30" r="20" fill="#ffe27a" filter="url(#fGlow)" opacity="${(light * 0.55).toFixed(2)}"/>
        <path d="M0,0 V-18 L4,-22" ${LEG}/><path d="M20,0 V-18 L16,-22" ${LEG}/>
        <circle cx="10" cy="-30" r="13.5" fill="#e4dfd2" stroke="#8d8778"/>
        <path d="M1,-36 H19 V-33 H1 V-30 H19 V-27 H1 V-24 H19" fill="none" stroke="#c44a2d" stroke-width="1.7" stroke-linejoin="round"/>
        <circle cx="10" cy="-30" r="13.5" fill="url(#gDome)" opacity="0.6"/>`;
    },
  },

  buzzer: {
    label: { x: 50, y: -30 },
    render() {
      return `
        <g class="waves" opacity="0" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <path d="M50,-44 A22,22 0 0 1 50,-16"/><path d="M57,-52 A32,32 0 0 1 57,-8"/>
          <path d="M-10,-44 A22,22 0 0 0 -10,-16"/><path d="M-17,-52 A32,32 0 0 0 -17,-8"/>
        </g>
        <path d="M0,0 V-12" ${LEG}/><path d="M40,0 V-12" ${LEG}/>
        <g filter="url(#fShadow)"><circle cx="20" cy="-30" r="25" fill="#1d1f23" stroke="#090a0b"/></g>
        <circle cx="20" cy="-30" r="20" fill="none" stroke="#33373d" stroke-width="1.2"/>
        <circle cx="20" cy="-30" r="4.5" fill="#050506"/>
        <text x="3" y="-40" fill="#cfd4da" font-size="10" font-weight="700" text-anchor="middle">+</text>`;
    },
    update(part, g, s) { setAttr(g.querySelector('.waves'), 'opacity', s.vol > 0.02 ? 0.9 : 0); },
  },

  servo: {
    label: { x: 86, y: -118 },
    render() {
      return `
        <path d="M0,-12 C0,-50 14,-60 14,-96" stroke="#6b4423" stroke-width="3.2" fill="none"/>
        <path d="M20,-12 C20,-50 20,-60 20,-96" stroke="#d12c2c" stroke-width="3.2" fill="none"/>
        <path d="M40,-12 C40,-50 26,-60 26,-96" stroke="#f08a1c" stroke-width="3.2" fill="none"/>
        <rect x="-8" y="-14" width="56" height="12" rx="2" fill="#17181b"/>
        ${legs(DEFS.servo.pins, -4)}
        <g filter="url(#fShadow)">
          <rect x="-38" y="-128" width="116" height="20" rx="3" fill="#2a62c4" stroke="#1b4690"/>
          <rect x="-24" y="-140" width="88" height="46" rx="5" fill="#3276e0" stroke="#1b4690"/>
        </g>
        <circle cx="-30" cy="-118" r="3.6" class="thru"/><circle cx="70" cy="-118" r="3.6" class="thru"/>
        <circle cx="42" cy="-117" r="15" fill="#2a62c4" stroke="#1b4690"/>
        <text x="2" y="-113" fill="#dbe7fb" font-size="8" font-weight="700" text-anchor="middle">SG90</text>
        <g class="horn" transform="rotate(0 42 -117)">
          <path d="M37,-117 L39.5,-158 A2.6,2.6 0 0 1 44.5,-158 L47,-117 L44.5,-92 A2.6,2.6 0 0 1 39.5,-92 Z" fill="#f4f5f6" stroke="#9aa0a6"/>
          <circle cx="42" cy="-150" r="1.4" fill="#9aa0a6"/><circle cx="42" cy="-140" r="1.4" fill="#9aa0a6"/><circle cx="42" cy="-130" r="1.4" fill="#9aa0a6"/>
        </g>
        <circle cx="42" cy="-117" r="5" fill="#cfd4da" stroke="#7b828b"/>
        <path d="M39.5,-117 H44.5 M42,-119.5 V-114.5" stroke="#555b63" stroke-width="1.2"/>
        <text class="value angle" x="20" y="-166" text-anchor="middle"></text>`;
    },
    update(part, g, s) {
      const a = Math.round((s.angle === undefined ? 90 : s.angle) * 2) / 2;
      setAttr(g.querySelector('.horn'), 'transform', `rotate(${a - 90} 42 -117)`);
      const t = g.querySelector('.angle');
      const text = Math.round(a) + '°';
      if (t.textContent !== text) t.textContent = text;
    },
  },

  dht22: {
    label: { x: 76, y: -52 },
    render(part) {
      let slots = '';
      for (let r = 0; r < 5; r++) for (let c = 0; c < 6; c++) slots += `<rect x="${-3 + c * 11.4}" y="${-84 + r * 9}" width="7.5" height="4.6" rx="1" fill="#c3c7cc"/>`;
      return `
        ${legs(DEFS.dht22.pins, -16)}
        <g filter="url(#fShadow)"><rect x="-10" y="-90" width="80" height="74" rx="4" fill="#f6f7f8" stroke="#c2c6cb"/></g>
        ${slots}
        <text x="30" y="-27" text-anchor="middle" fill="#5a616a" font-size="8" font-weight="700">DHT22</text>
        <text class="value" x="30" y="-96" text-anchor="middle">${Number(part.props.temperature).toFixed(1)} °C · ${Math.round(part.props.humidity)} %</text>`;
    },
  },

  hcsr04: {
    label: { x: 124, y: -60 },
    render(part) {
      const eye = (cx) => `<circle cx="${cx}" cy="-64" r="31" fill="url(#gCan)" stroke="#7b828b"/><circle cx="${cx}" cy="-64" r="24" fill="url(#pMesh)" stroke="#0c0d0f"/>`;
      return `
        <g class="ping" opacity="0" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <path d="M-36,-108 A40,40 0 0 1 8,-108"/><path d="M-46,-118 A58,58 0 0 1 18,-118"/>
        </g>
        ${legs(DEFS.hcsr04.pins, -18)}
        <g filter="url(#fShadow)"><rect x="-58" y="-104" width="176" height="86" rx="4" fill="#1f5fa8" stroke="#164a85"/></g>
        ${eye(-14)}${eye(74)}
        <rect x="18" y="-100" width="24" height="10" rx="5" fill="url(#gCan)" stroke="#7b828b"/>
        <text x="-14" y="-24" text-anchor="middle" fill="#d6e4f7" font-size="7" font-weight="700">T</text>
        <text x="74" y="-24" text-anchor="middle" fill="#d6e4f7" font-size="7" font-weight="700">R</text>
        <g fill="#d6e4f7" font-size="5.6" font-weight="600" text-anchor="middle">
          <text x="0" y="-21">Vcc</text><text x="20" y="-21">Trig</text><text x="40" y="-21">Echo</text><text x="60" y="-21">Gnd</text>
        </g>
        <text class="value" x="30" y="-112" text-anchor="middle">${Math.round(part.props.distance)} cm</text>`;
    },
    update(part, g, s) { setAttr(g.querySelector('.ping'), 'opacity', s.busy || (s.pingShow || 0) > performance.now() ? 0.9 : 0); if (s.busy) s.pingShow = performance.now() + 120; },
  },

  pir: {
    label: { x: 74, y: -52 },
    render(part) {
      let facets = '';
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI) / 3;
        facets += `<path d="M20,-56 L${20 + Math.cos(a) * 30},${-56 + Math.sin(a) * 30}" stroke="#c9ced4" stroke-width="0.9"/>`;
      }
      return `
        ${legs(DEFS.pir.pins, -16)}
        <g filter="url(#fShadow)"><rect x="-28" y="-94" width="96" height="78" rx="5" fill="#1f7a4d" stroke="#155a38"/></g>
        <g data-act="motion" class="act"><title>Hold to simulate motion</title>
          <circle class="dome" cx="20" cy="-56" r="30" fill="${part.props.motion ? '#ffd9d2' : '#f4f5f6'}" stroke="#b5bac0"/>
          ${facets}
          <circle cx="20" cy="-56" r="19" fill="none" stroke="#c9ced4" stroke-width="0.9"/><circle cx="20" cy="-56" r="9" fill="none" stroke="#c9ced4" stroke-width="0.9"/>
          <circle cx="20" cy="-56" r="30" fill="url(#gDome)" opacity="0.7"/>
        </g>
        <circle class="glow" cx="20" cy="-56" r="30" fill="#ff5a48" filter="url(#fGlow)" opacity="0" pointer-events="none"/>`;
    },
    update(part, g, s) { setAttr(g.querySelector('.glow'), 'opacity', s.out ? 0.45 : 0); },
  },

  touch: {
    label: { x: 32, y: -40 },
    render() {
      return `
        <path d="M0,0 V-20" stroke="url(#gCopper)" stroke-width="4" stroke-linecap="round"/>
        <g data-act="touch" class="act"><title>Press and hold to touch</title>
          <g filter="url(#fShadow)"><rect class="pad" x="-26" y="-70" width="52" height="52" rx="11" fill="url(#gCopper)" stroke="#8a4f22"/></g>
          <g fill="none" stroke="#8a4f22" stroke-width="1.6" stroke-linecap="round" opacity="0.75">
            <path d="M-9,-36 A10,12 0 0 1 9,-40"/><path d="M-13,-42 A15,16 0 0 1 13,-46"/><path d="M-5,-32 A5,7 0 0 1 5,-36"/><path d="M0,-34 V-28"/>
          </g>
          <rect class="ring" x="-29" y="-73" width="58" height="58" rx="13" fill="none" stroke="currentColor" stroke-width="2.4" opacity="0"/>
        </g>`;
    },
    update(part, g, s) { setAttr(g.querySelector('.ring'), 'opacity', s.touching ? 1 : 0); },
  },

  neopixel: {
    label: { x: 90, y: -82 },
    render(part) {
      const n = Number(part.props.pixels) || 12;
      const size = n > 16 ? 6.5 : 9;
      let px = '', glows = '';
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 - Math.PI / 2;
        const x = 20 + Math.cos(a) * 51, y = -80 + Math.sin(a) * 51;
        const deg = (a * 180) / Math.PI + 90;
        glows += `<circle class="pg" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${size + 3}" fill="#000" filter="url(#fGlowS)" opacity="0"/>`;
        px += `<g transform="rotate(${deg.toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)})"><rect x="${(x - size / 2).toFixed(1)}" y="${(y - size / 2).toFixed(1)}" width="${size}" height="${size}" rx="1.2" fill="#f1f3f5" stroke="#8d949c" stroke-width="0.6"/><circle class="px" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(size * 0.33).toFixed(1)}" fill="#2a2d31"/></g>`;
      }
      return `
        <path d="M0,0 V-22 M20,0 V-22 M40,0 V-22" ${LEG}/>
        <g filter="url(#fShadow)"><path fill-rule="evenodd" d="M20,-142 a62,62 0 1 0 0.01,0 Z M20,-120 a40,40 0 1 1 -0.01,0 Z" fill="#15171a" stroke="#000"/></g>
        ${glows}${px}
        <g fill="#aeb5bd" font-size="5.4" font-weight="600" text-anchor="middle"><text x="0" y="-25">G</text><text x="20" y="-25">5V</text><text x="40" y="-25">DI</text></g>`;
    },
    update(part, g, s) {
      if (g._stamp === s.stamp) return;
      g._stamp = s.stamp;
      const px = g.querySelectorAll('.px'), pg = g.querySelectorAll('.pg');
      for (let i = 0; i < px.length; i++) {
        const c = s.colors && i < s.colors.length ? s.colors[i] : 0;
        const r = (c >> 16) & 255, gr = (c >> 8) & 255, b = c & 255;
        const m = Math.max(r, gr, b);
        if (!m) { px[i].setAttribute('fill', '#2a2d31'); pg[i].setAttribute('opacity', 0); continue; }
        // LEDs look bright long before the number reaches 255
        const lvl = Math.pow(m / 255, 0.45);
        const col = `rgb(${Math.round((r / m) * 255)},${Math.round((gr / m) * 255)},${Math.round((b / m) * 255)})`;
        px[i].setAttribute('fill', col);
        pg[i].setAttribute('fill', col);
        pg[i].setAttribute('opacity', (0.25 + lvl * 0.7).toFixed(2));
      }
    },
  },

  lcd1602: {
    label: { x: 338, y: -50 },
    render(part) {
      const addr = '0x' + (Number(part.props.addr) || 39).toString(16).toUpperCase();
      return `
        ${DEFS.lcd1602.pins.map((p) => `<path d="M0,${p.y} H20" ${LEG}/>`).join('')}
        <g filter="url(#fShadow)"><rect x="16" y="-44" width="336" height="150" rx="5" fill="#1d6b45" stroke="#124a2f"/></g>
        ${[[26, -34], [342, -34], [26, 96], [342, 96]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="5" fill="#c9b36a"/><circle cx="${x}" cy="${y}" r="3" class="thru"/>`).join('')}
        <rect x="40" y="-26" width="290" height="104" rx="4" fill="#111316" stroke="#000"/>
        <rect class="screen" x="49" y="-14" width="272" height="80" rx="2" fill="#15203f"/>
        <image class="dots" x="55" y="2.7" width="260" height="46.6" preserveAspectRatio="none" style="image-rendering:pixelated"/>
        <g fill="#d5ecd9" font-size="5.6" font-weight="600"><text x="21" y="2">GND</text><text x="21" y="22">VCC</text><text x="21" y="42">SDA</text><text x="21" y="62">SCL</text></g>
        <text x="184" y="97" text-anchor="middle" fill="#d5ecd9" font-size="6.5" font-weight="600">LCD 1602 · I2C ${addr}</text>`;
    },
    update(part, g, s) {
      const blink = s.model && s.model.blink ? Math.floor(performance.now() / 450) : 0;
      const key = s.stamp + ':' + blink;
      if (g._stamp === key) return;
      g._stamp = key;
      const lit = s.powered && s.model && s.model.backlight;
      setAttr(g.querySelector('.screen'), 'fill', !s.powered ? '#15203f' : lit ? '#1f49d8' : '#16255a');
      g.querySelector('.dots').setAttribute('href', lcdImage(s.model, s.powered));
    },
  },

  oled: {
    label: { x: 92, y: 60 },
    render(part) {
      const addr = '0x' + (Number(part.props.addr) || 60).toString(16).toUpperCase();
      return `
        ${legs(DEFS.oled.pins, 16)}
        <g filter="url(#fShadow)"><rect x="-26" y="12" width="112" height="106" rx="5" fill="#17325c" stroke="#0e2244"/></g>
        ${[[-18, 20], [78, 20], [-18, 110], [78, 110]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="4" fill="#c9b36a"/><circle cx="${x}" cy="${y}" r="2.4" class="thru"/>`).join('')}
        <g fill="#cfdcf2" font-size="5.6" font-weight="600" text-anchor="middle"><text x="0" y="27">GND</text><text x="20" y="27">VCC</text><text x="40" y="27">SCL</text><text x="60" y="27">SDA</text></g>
        <rect x="-22" y="33" width="104" height="62" rx="2" fill="#030406" stroke="#000"/>
        <image class="dots" x="-18" y="40" width="96" height="48" preserveAspectRatio="none" style="image-rendering:pixelated"/>
        <text x="30" y="108" text-anchor="middle" fill="#8ea6cf" font-size="5.6" font-weight="600">SSD1306 · ${addr}</text>`;
    },
    update(part, g, s) {
      if (g._stamp === s.stamp) return;
      g._stamp = s.stamp;
      const img = g.querySelector('.dots');
      if (s.model && s.powered) img.setAttribute('href', oledImage(s.model));
      else img.removeAttribute('href');
    },
  },

  joystick: {
    label: { x: 106, y: -80 },
    render() {
      return `
        ${legs(DEFS.joystick.pins, -14)}
        <g filter="url(#fShadow)"><rect x="-20" y="-148" width="120" height="134" rx="5" fill="#22262d" stroke="#0c0d0f"/></g>
        ${[[-11, -139], [91, -139], [-11, -34], [91, -34]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="4.6" fill="#c9b36a"/><circle cx="${x}" cy="${y}" r="2.8" class="thru"/>`).join('')}
        <g fill="#dfe4ea" font-size="5.6" font-weight="600" text-anchor="middle"><text x="0" y="-19">GND</text><text x="20" y="-19">+5V</text><text x="40" y="-19">VRx</text><text x="60" y="-19">VRy</text><text x="80" y="-19">SW</text></g>
        <rect x="72" y="-104" width="16" height="34" rx="2" fill="#2a5db3" stroke="#18407f"/>
        <rect x="23" y="-54" width="34" height="16" rx="2" fill="#2a5db3" stroke="#18407f"/>
        <rect x="6" y="-122" width="68" height="68" rx="4" fill="url(#gCan)" stroke="#7b828b"/>
        <circle cx="40" cy="-88" r="24" fill="#0c0d0f" opacity="0.55"/>
        <g class="stick">
          <g data-act="stick" class="act"><title>Drag to tilt the stick</title>
            <circle cx="40" cy="-88" r="27" fill="#17181b" stroke="#000"/>
            <circle cx="40" cy="-88" r="22" fill="#2b2d33"/>
            <circle cx="40" cy="-88" r="27" fill="url(#gDome)" opacity="0.5"/>
            <g data-act="press" class="act"><title>Hold to press the stick down</title>
              <circle cx="40" cy="-88" r="10" fill="#17181b" stroke="#3d4047"/>
            </g>
          </g>
          <circle class="ring" cx="40" cy="-88" r="30" fill="none" stroke="currentColor" stroke-width="2.4" opacity="0" pointer-events="none"/>
        </g>`;
    },
    update(part, g, s) {
      setAttr(g.querySelector('.stick'), 'transform', `translate(${((s.jx || 0) * 13).toFixed(1)} ${((s.jy || 0) * 13).toFixed(1)})`);
      setAttr(g.querySelector('.ring'), 'opacity', s.pressed ? 1 : 0);
    },
  },

  nmos: {
    label: { x: 68, y: -60 },
    render() {
      return `
        <rect class="heat" x="-20" y="-112" width="80" height="98" rx="6" fill="#ff4a12" filter="url(#fGlow)" opacity="0"/>
        ${DEFS.nmos.pins.map((p) => `<path d="M${p.x},0 V-18" stroke="${METAL}" stroke-width="3.6" stroke-linecap="round"/>`).join('')}
        <g filter="url(#fShadow)">
          <rect x="-16" y="-108" width="72" height="44" rx="2" fill="url(#gCan)" stroke="#7b828b"/>
          <rect x="-16" y="-72" width="72" height="56" rx="2" fill="#1c1d20" stroke="#000"/>
        </g>
        <circle cx="20" cy="-91" r="7.5" class="thru" stroke="#7b828b"/>
        <rect x="-14" y="-70" width="68" height="5" fill="#fff" opacity="0.08"/>
        <text x="20" y="-46" text-anchor="middle" fill="#cfd4da" font-size="8" font-weight="700">${DEFS.nmos.fet.model}</text>
        <g fill="#9aa3ad" font-size="6.4" font-weight="700" text-anchor="middle"><text x="0" y="-21">G</text><text x="20" y="-21">D</text><text x="40" y="-21">S</text></g>
        <rect class="char" x="-16" y="-72" width="72" height="56" rx="2" fill="#3a2a22" opacity="0" pointer-events="none"/>`;
    },
    update(part, g, s) {
      const h = s.burned ? 0 : heatLevel('nmos', s);
      setAttr(g.querySelector('.heat'), 'opacity', (h * 0.9).toFixed(2));
      setAttr(g.querySelector('.char'), 'opacity', s.burned ? 0.8 : 0);
    },
  },

  diode: {
    label: { x: 40, y: -13 },
    render() {
      return `
        <rect class="heat" x="17" y="-10" width="46" height="20" rx="6" fill="#ff4a12" filter="url(#fGlowS)" opacity="0"/>
        <path d="M0,0 H80" ${LEG}/>
        <rect class="body" x="20" y="-7.5" width="40" height="15" rx="2.6" fill="#1b1c1f" stroke="#000" stroke-width="0.8"/>
        <rect x="50" y="-7.5" width="6" height="15" fill="#cdd2d8"/>
        <rect x="20" y="-7.5" width="40" height="5" rx="2.6" fill="#fff" opacity="0.1"/>
        <rect class="char" x="20" y="-7.5" width="40" height="15" rx="2.6" fill="#4a362c" opacity="0" pointer-events="none"/>`;
    },
    update(part, g, s) {
      const h = s.burned ? 0 : heatLevel('diode', s);
      setAttr(g.querySelector('.heat'), 'opacity', (h * 0.9).toFixed(2));
      setAttr(g.querySelector('.char'), 'opacity', s.burned ? 0.8 : 0);
    },
  },

  motor: {
    label: { x: 68, y: -64 },
    render() {
      const blade = 'M10,-64 C20,-80 46,-78 58,-66 C48,-58 22,-58 10,-64 Z';
      return `
        <path d="M0,-4 C0,-16 -8,-18 -6,-34" stroke="#d12c2c" stroke-width="3.2" fill="none" stroke-linecap="round"/>
        <path d="M20,-4 C20,-16 28,-18 26,-34" stroke="#17181b" stroke-width="3.2" fill="none" stroke-linecap="round"/>
        ${legs(DEFS.motor.pins, -6)}
        <g filter="url(#fShadow)"><path d="M-24,-85.1 A40,40 0 0 1 44,-85.1 V-42.9 A40,40 0 0 1 -24,-42.9 Z" fill="url(#gCan)" stroke="#7b828b"/></g>
        <circle cx="10" cy="-64" r="15" fill="#efe9d6" stroke="#b9b29a"/>
        <rect x="-16" y="-68" width="7" height="8" rx="1.5" fill="#55595f"/><rect x="29" y="-68" width="7" height="8" rx="1.5" fill="#55595f"/>
        <circle class="blur" cx="10" cy="-64" r="48" fill="#f2b233" opacity="0" pointer-events="none"/>
        <g class="prop" transform="rotate(0 10 -64)">
          <path d="${blade}" fill="#f2b233" stroke="#b07a12" stroke-width="0.9"/>
          <path d="${blade}" fill="#f2b233" stroke="#b07a12" stroke-width="0.9" transform="rotate(180 10 -64)"/>
          <circle cx="10" cy="-64" r="6.5" fill="#d99a1e" stroke="#b07a12"/>
        </g>
        <circle cx="10" cy="-64" r="2.4" fill="#cfd4da" stroke="#7b828b" stroke-width="0.8"/>
        <text class="value rpm" x="10" y="-119" text-anchor="middle"></text>`;
    },
    update(part, g, s) {
      const rpm = Math.abs(s.rpm || 0), fast = Math.min(1, rpm / 9000);
      const prop = g.querySelector('.prop');
      setAttr(prop, 'transform', `rotate(${(((s.spin || 0) * 360) % 360).toFixed(1)} 10 -64)`);
      setAttr(prop, 'opacity', (1 - fast * 0.55).toFixed(2));
      setAttr(g.querySelector('.blur'), 'opacity', (fast * 0.3).toFixed(2));
      const t = g.querySelector('.rpm'), text = rpm < 5 ? '' : Math.round(rpm / 10) * 10 + ' rpm';
      if (t.textContent !== text) t.textContent = text;
    },
  },

  relay: {
    label: { x: 78, y: -80 },
    render() {
      const screws = DEFS.relay.pins.filter((p) => p.screw);
      return `
        ${legs(DEFS.relay.pins.slice(0, 3), -14)}
        <g filter="url(#fShadow)"><rect x="-32" y="-164" width="104" height="152" rx="5" fill="#262a31" stroke="#0c0d0f"/></g>
        <g fill="#dfe4ea" font-size="5.6" font-weight="600" text-anchor="middle"><text x="0" y="-18">GND</text><text x="20" y="-18">VCC</text><text x="40" y="-18">IN</text></g>
        <rect x="-30" y="-158" width="100" height="36" rx="2" fill="#2f8a4e" stroke="#1f6336"/>
        ${screws.map((p) => `<circle cx="${p.x}" cy="${p.y}" r="8" fill="url(#gCan)" stroke="#7b828b"/><path d="M${p.x - 5.5},${p.y} H${p.x + 5.5}" stroke="#555b63" stroke-width="1.8"/>`).join('')}
        <g fill="#dfe4ea" font-size="5.6" font-weight="600" text-anchor="middle"><text x="-20" y="-114">NO</text><text x="20" y="-114">COM</text><text x="60" y="-114">NC</text></g>
        <rect x="-12" y="-108" width="64" height="58" rx="3" fill="#2c6fd6" stroke="#1b4690"/>
        <rect x="-12" y="-108" width="64" height="7" rx="3" fill="#fff" opacity="0.14"/>
        <g stroke="#e8f0ff" stroke-width="1.6" stroke-linecap="round" fill="#e8f0ff">
          <circle cx="4" cy="-92" r="2.2"/><circle cx="20" cy="-62" r="2.2"/><circle cx="36" cy="-92" r="2.2"/>
          <path class="arm" d="M20,-62 L34,-88"/>
        </g>
        <rect x="-26" y="-44" width="14" height="9" rx="1.5" fill="#0c0d0f"/><rect x="-4" y="-42" width="20" height="6" rx="1" fill="#0c0d0f"/><rect x="11" y="-42" width="3" height="6" fill="#cdd2d8"/>
        <circle class="glow" cx="58" cy="-38" r="7" fill="#ff4a3a" filter="url(#fGlowS)" opacity="0"/>
        <circle class="lamp" cx="58" cy="-38" r="3.4" fill="#5a1f1a" stroke="#0006" stroke-width="0.6"/>`;
    },
    update(part, g, s) {
      setAttr(g.querySelector('.arm'), 'd', s.on ? 'M20,-62 L6,-88' : 'M20,-62 L34,-88');
      setAttr(g.querySelector('.lamp'), 'fill', s.on ? '#ff5a48' : '#5a1f1a');
      setAttr(g.querySelector('.glow'), 'opacity', s.on ? 0.8 : 0);
    },
  },

  battery: {
    label: { x: 74, y: -78 },
    render(part) {
      const b = BATTERIES[part.props.volts] || BATTERIES[6];
      const rows = b.cells > 4 ? 2 : 1, cols = b.cells / rows;
      const w = 104 / cols, h = 104 / rows;
      let cells = '';
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const x = -42 + c * w + 3, y = -130 + r * h + 4, cw = w - 6, ch = h - 8, up = (r + c) % 2 === 0;
          cells += `<rect x="${x + cw / 2 - 4}" y="${up ? y - 2.5 : y + ch - 1.5}" width="8" height="4" rx="1" fill="#cdd2d8"/>
            <rect x="${x}" y="${y}" width="${cw}" height="${ch}" rx="4" fill="#23262b" stroke="#000"/>
            <rect x="${x}" y="${up ? y : y + ch * 0.72}" width="${cw}" height="${ch * 0.28}" rx="4" fill="#c98a2b"/>
            <rect x="${x + 2}" y="${y + 2}" width="${cw * 0.22}" height="${ch - 4}" rx="2" fill="#fff" opacity="0.12"/>
            <text x="${x + cw / 2}" y="${y + ch / 2 + (up ? 8 : -2)}" text-anchor="middle" fill="#dfe4ea" font-size="8" font-weight="700">${up ? '+' : '−'}</text>`;
        }
      }
      return `
        <path d="M0,-4 C0,-14 -12,-12 -14,-24" stroke="#d12c2c" stroke-width="3.2" fill="none" stroke-linecap="round"/>
        <path d="M20,-4 C20,-14 32,-12 34,-24" stroke="#17181b" stroke-width="3.2" fill="none" stroke-linecap="round"/>
        ${legs(DEFS.battery.pins, -6)}
        <g filter="url(#fShadow)"><rect x="-48" y="-136" width="116" height="116" rx="7" fill="#17181b" stroke="#000"/></g>
        <rect x="-44" y="-132" width="108" height="108" rx="5" fill="#0c0d0f"/>
        ${cells}
        <text class="value" x="10" y="-141" text-anchor="middle">${esc(String(part.props.volts))} V</text>`;
    },
  },

  nrf24: {
    label: { x: 16, y: -70 },
    render() {
      const pads = DEFS.nrf24.pins.map((p, i) => `<rect x="${p.x - 6.5}" y="${p.y - 6.5}" width="13" height="13" rx="${i ? 6.5 : 1.2}" fill="url(#gGold)"/><rect x="${p.x - 2.6}" y="${p.y - 2.6}" width="5.2" height="5.2" fill="#3a3d43"/>`).join('');
      const names = DEFS.nrf24.pins.map((p) => `<text x="${p.x}" y="${p.y ? -30 : 12.5}">${p.id}</text>`).join('');
      return `
        <g class="ping" opacity="0" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <path d="M-44,-142 A16,16 0 0 1 -16,-142"/><path d="M-54,-146 A27,27 0 0 1 -6,-146"/>
        </g>
        <g filter="url(#fShadow)"><rect x="-70" y="-138" width="80" height="154" rx="3" fill="#15171b" stroke="#000"/></g>
        <path d="${antennaPath(-63, -131, 3, -104)}" fill="none" stroke="#d8b24a" stroke-width="2.6" stroke-linejoin="round"/>
        <rect x="-46" y="-84" width="26" height="26" rx="1.5" fill="#0a0b0d" stroke="#3d4047" stroke-width="0.8"/><circle cx="-41.5" cy="-79.5" r="1.3" fill="#3d4047"/>
        <rect x="-10" y="-90" width="13" height="34" rx="5" fill="url(#gCan)" stroke="#7b828b"/>
        <g fill="#8a6a3c"><rect x="-62" y="-92" width="8" height="4.6" rx="1"/><rect x="-62" y="-80" width="8" height="4.6" rx="1"/><rect x="-36" y="-96" width="4.6" height="8" rx="1"/><rect x="-26" y="-50" width="8" height="4.6" rx="1"/><rect x="-60" y="-52" width="4.6" height="8" rx="1"/></g>
        <g fill="#cfd4da" font-size="4.7" font-weight="600" text-anchor="middle">${names}</g>
        ${pads}`;
    },
    update(part, g, s) {
      const stamp = s.radio ? s.radio.stamp : 0;
      if (stamp !== (g._stamp || 0)) { if (stamp > (g._stamp || 0)) g._show = performance.now() + 160; g._stamp = stamp; }
      setAttr(g.querySelector('.ping'), 'opacity', (g._show || 0) > performance.now() ? 0.9 : 0);
    },
  },

  router: {
    label: { x: 0, y: 52 },
    value: (part) => esc(String(part.props.ssid || '').slice(0, 18)),
    render() {
      const led = (x, cls, name) => `<circle class="${cls}" cx="${x}" cy="12" r="3.6" fill="#2b3036"/><text x="${x}" y="25" font-size="5.6" fill="#7c858f" text-anchor="middle">${name}</text>`;
      return `
        <g class="ping" opacity="0" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
          <path d="M-88,-146 A16,16 0 0 1 -60,-146"/><path d="M60,-146 A16,16 0 0 1 88,-146"/>
        </g>
        <g fill="#1d2025" stroke="#000" stroke-width="0.8">
          <rect x="-79" y="-142" width="10" height="92" rx="4"/><rect x="69" y="-142" width="10" height="92" rx="4"/>
          <rect x="-82" y="-58" width="16" height="16" rx="3"/><rect x="66" y="-58" width="16" height="16" rx="3"/>
        </g>
        <g filter="url(#fShadow)"><rect x="-106" y="-50" width="212" height="86" rx="12" fill="#eef0f2" stroke="#aeb4bb"/></g>
        <rect x="-98" y="-42" width="196" height="38" rx="7" fill="#e2e5e9"/>
        <g stroke="#c3c8ce" stroke-width="2" stroke-linecap="round">${[-80, -64, -48, -32, -16, 0, 16, 32, 48, 64, 80].map((x) => `<path d="M${x},-34 V-12"/>`).join('')}</g>
        ${led(-70, 'led-power', 'PWR')}${led(-42, 'led-2g', '2.4G')}${led(-14, 'led-5g', '5G')}${led(14, 'led-lan', 'LAN')}
        <text x="96" y="16" font-size="8" font-weight="700" fill="#8a929b" text-anchor="end">WiFi</text>`;
    },
    update(part, g, s) {
      const now = performance.now();
      if (s.stamp !== (g._stamp || 0)) { if (s.stamp > (g._stamp || 0)) g._show = now + 140; g._stamp = s.stamp; }
      const busy = (g._show || 0) > now;
      setAttr(g.querySelector('.ping'), 'opacity', busy ? 0.9 : 0);
      setAttr(g.querySelector('.led-power'), 'fill', s.on ? '#3ddc84' : '#2b3036');
      // the band lights flicker while frames go out
      const lit = (b) => (s.on && s.bands.includes(b) ? (busy && Math.floor(now / 70) % 2 ? '#1f7a4a' : '#3ddc84') : '#2b3036');
      setAttr(g.querySelector('.led-2g'), 'fill', lit(2));
      setAttr(g.querySelector('.led-5g'), 'fill', lit(5));
      setAttr(g.querySelector('.led-lan'), 'fill', s.on ? '#ffb454' : '#2b3036');
    },
  },
};

// Both small transistors: a TO-92 case seen from its flat side.
for (const type of ['npn', 'pnp']) {
  const o = DEFS[type].bjt;
  ART[type] = {
    label: { x: 50, y: -34 },
    render() {
      return `
        <rect class="heat" x="-4" y="-54" width="48" height="36" rx="8" fill="#ff4a12" filter="url(#fGlowS)" opacity="0"/>
        <path d="M0,0 V-9 L11,-19 V-24" ${LEG}/><path d="M20,0 V-24" ${LEG}/><path d="M40,0 V-9 L29,-19 V-24" ${LEG}/>
        <path class="body" d="M1,-22 V-44 A6,6 0 0 1 7,-50 H33 A6,6 0 0 1 39,-44 V-22 Z" fill="#1c1d20" stroke="#000" stroke-width="0.8"/>
        <rect x="3" y="-48" width="34" height="4" rx="2" fill="#fff" opacity="0.1"/>
        <text x="20" y="-36" text-anchor="middle" fill="#cfd4da" font-size="6.6" font-weight="700">${o.model}</text>
        <text x="20" y="-26.5" text-anchor="middle" fill="#9aa3ad" font-size="6" font-weight="700">${o.pnp ? 'PNP' : 'NPN'}</text>
        <g class="mark" style="font-size:6.5px" text-anchor="middle"><text x="-7" y="-3">E</text><text x="13.5" y="-3">B</text><text x="47" y="-3">C</text></g>
        <path class="char" d="M1,-22 V-44 A6,6 0 0 1 7,-50 H33 A6,6 0 0 1 39,-44 V-22 Z" fill="#4a362c" opacity="0" pointer-events="none"/>`;
    },
    update(part, g, s) {
      const h = s.burned ? 0 : heatLevel(type, s);
      setAttr(g.querySelector('.heat'), 'opacity', (h * 0.9).toFixed(2));
      setAttr(g.querySelector('.char'), 'opacity', s.burned ? 0.8 : 0);
    },
  };
}

for (const b of BOARD_LIST) if (b.geo) ART[b.type] = devkitCArt(b);

// Small picture of a part for the palette.
function thumbnail(type) {
  const def = DEFS[type];
  const b = def.box;
  const part = { id: 'thumb', type, x: 0, y: 0, rot: 0, props: Object.fromEntries(Object.entries(def.props).map(([k, v]) => [k, v.def])) };
  const body = ART[type].render(part).replace(/filter="url\(#fShadow\)"/g, '');
  return `<svg viewBox="${b.x - 4} ${b.y - 4} ${b.w + 8} ${b.h + 8}" aria-hidden="true">${body}</svg>`;
}

PG.art = { SVG_DEFS, lcdCanvas, oledCanvas, ART, thumbnail, silkTint, rgbLook, antennaPoints };
})(globalThis.PG = globalThis.PG || {});
