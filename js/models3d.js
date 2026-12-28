// models3d.js
// A 3D model for every part on the bench.
//
// Coordinates: a part's own frame is the same one the 2D drawing uses (x to the right,
// "y" towards the front of the bench, 20 units per breadboard hole), plus height. In
// three.js terms that is (x, height, y). Each builder returns the group to draw, where a
// wire meets each pin, and an update function for whatever changes while the sketch runs.

(function (PG) {
'use strict';

const THREE = globalThis.THREE;
const { BOARDS, LIST: BOARD_LIST } = PG.board;
const { DEFS, LED_COLORS, BB_ROWS, BB_COLS, PITCH, BATTERIES, CAPS, resistorBands, formatFarads, capCode, canSize, heatLevel } = PG.parts;
const { lcdCanvas, oledCanvas, silkTint, rgbLook, antennaPoints } = PG.art;

const BOARD_TOP = 30;      // height of a breadboard's surface above the mat

const FONT = '"IBM Plex Mono", ui-monospace, Menlo, Consolas, monospace';
const DEG = Math.PI / 180;

/* ------------------------------------------------------------------ */
/* Shared materials and textures                                      */
/* ------------------------------------------------------------------ */

const matCache = new Map();

// A cached standard material. clearcoat adds the lacquered look of solder mask or glass.
function mat(color, o = {}) {
  const key = color + '|' + JSON.stringify(o);
  let m = matCache.get(key);
  if (!m) {
    const base = { color, roughness: o.rough === undefined ? 0.5 : o.rough, metalness: o.metal || 0, flatShading: !!o.flat };
    m = o.clearcoat !== undefined
      ? new THREE.MeshPhysicalMaterial({ ...base, clearcoat: o.clearcoat, clearcoatRoughness: o.ccRough === undefined ? 0.15 : o.ccRough })
      : new THREE.MeshStandardMaterial(base);
    m.userData.shared = true;
    matCache.set(key, m);
  }
  return m;
}

const steel = () => mat('#cfd4da', { metal: 1, rough: 0.2 });
const tin = () => mat('#c3c8ce', { metal: 1, rough: 0.38 });
const gold = () => mat('#e8bd62', { metal: 1, rough: 0.22 });
const copper = () => mat('#e08e54', { metal: 1, rough: 0.18 });
const blackPlastic = () => mat('#17181b', { rough: 0.42 });
const chip = () => mat('#0f1012', { rough: 0.32 });

let glowTex = null;
function glowTexture() {
  if (glowTex) return glowTex;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 128;
  const g = cv.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.22, 'rgba(255,255,255,0.55)');
  grad.addColorStop(0.55, 'rgba(255,255,255,0.14)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  glowTex = new THREE.CanvasTexture(cv);
  glowTex.colorSpace = THREE.SRGBColorSpace;
  return glowTex;
}

function roundedRect(x0, z0, x1, z1, r) {
  const s = new THREE.Shape();
  r = Math.max(0.01, Math.min(r, (x1 - x0) / 2, (z1 - z0) / 2));
  s.moveTo(x0 + r, z0);
  s.lineTo(x1 - r, z0); s.absarc(x1 - r, z0 + r, r, -Math.PI / 2, 0, false);
  s.lineTo(x1, z1 - r); s.absarc(x1 - r, z1 - r, r, 0, Math.PI / 2, false);
  s.lineTo(x0 + r, z1); s.absarc(x0 + r, z1 - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(x0, z0 + r); s.absarc(x0 + r, z0 + r, r, Math.PI, Math.PI * 1.5, false);
  return s;
}

function text(g, str, x, y, o = {}) {
  g.font = `${o.weight || 600} ${o.size || 6.4}px ${FONT}`;
  g.fillStyle = o.color || '#eef1f4';
  g.textAlign = o.align || 'center';
  g.textBaseline = 'alphabetic';
  g.fillText(str, x, y);
}

/* ------------------------------------------------------------------ */
/* The builder kit                                                    */
/* ------------------------------------------------------------------ */

class Kit {
  constructor(type) {
    this.type = type;
    this.group = new THREE.Group();
    this.cur = this.group;
    this.owned = [];          // materials and textures that belong to this one part
    this.pins = {};
    this.pinFn = null;
    this.update = null;
    this.acts = {};
  }

  own(x) { this.owned.push(x); return x; }
  put(mesh) { this.cur.add(mesh); return mesh; }

  // Runs fn with a sub-group as the target; act marks it as a control you can press.
  sub(act, fn, at) {
    const g = new THREE.Group();
    if (act) g.userData.act = act;
    if (at) g.position.set(at[0], at[1], at[2]);
    this.cur.add(g);
    const prev = this.cur;
    this.cur = g;
    fn(g);
    this.cur = prev;
    return g;
  }

  // An upright extrusion of a flat outline, from height y0 to y1, with softened edges.
  extrude(m, shape, y0, y1, bevel = 0.6) {
    const b = Math.min(bevel, (y1 - y0) / 2 - 0.01);
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: y1 - y0 - 2 * b, bevelEnabled: b > 0.02, bevelThickness: b, bevelSize: b, bevelOffset: -b, bevelSegments: 2, curveSegments: 8,
    });
    geo.rotateX(Math.PI / 2);
    geo.translate(0, y1 - b, 0);
    return this.put(new THREE.Mesh(geo, m));
  }

  slab(m, x0, z0, x1, z1, y0, y1, r = 2, bevel = 0.6) {
    return this.extrude(m, roundedRect(x0, z0, x1, z1, r), y0, y1, bevel);
  }

  box(m, x0, x1, y0, y1, z0, z1) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0), m);
    mesh.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    return this.put(mesh);
  }

  cyl(m, x, z, r, y0, y1, seg = 24, rTop = r) {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(rTop, r, y1 - y0, seg), m);
    mesh.position.set(x, (y0 + y1) / 2, z);
    return this.put(mesh);
  }

  // A cylinder lying along the front-to-back axis.
  cylZ(m, x, y, r, z0, z1, seg = 28) {
    const geo = new THREE.CylinderGeometry(r, r, z1 - z0, seg);
    geo.rotateX(Math.PI / 2);
    const mesh = new THREE.Mesh(geo, m);
    mesh.position.set(x, y, (z0 + z1) / 2);
    return this.put(mesh);
  }

  // A shape turned on a lathe around a vertical axis. profile is [[radius, height], ...] bottom to top.
  lathe(m, x, z, profile, seg = 32) {
    const geo = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), seg);
    const mesh = new THREE.Mesh(geo, m);
    mesh.position.set(x, 0, z);
    return this.put(mesh);
  }

  tube(m, pts, r = 1.2, seg = 20) {
    const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(p[0], p[1], p[2])), false, 'catmullrom', 0.2);
    return this.put(new THREE.Mesh(new THREE.TubeGeometry(curve, seg, r, 7, false), m));
  }

  legs(pins, y1, y0 = -5, r = 1.25, m = tin()) {
    for (const p of pins) this.cyl(m, p.x, p.y, r, y0, y1, 8);
  }

  // A canvas to paint on in part units; s is pixels per unit.
  tex(w, h, s, draw) {
    const cv = document.createElement('canvas');
    cv.width = Math.round(w * s); cv.height = Math.round(h * s);
    const g = cv.getContext('2d');
    g.scale(s, s);
    draw(g, w, h);
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    return this.own(t);
  }

  flatMat(map, o = {}) {
    return this.own(new THREE.MeshStandardMaterial({
      map, transparent: !o.opaque, roughness: o.rough === undefined ? 0.6 : o.rough, metalness: o.metal || 0,
      depthWrite: !!o.opaque, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }));
  }

  // Printing on a horizontal surface, seen from above.
  decal(map, x0, z0, x1, z1, y, o = {}) {
    const geo = new THREE.PlaneGeometry(x1 - x0, z1 - z0);
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, o.material || this.flatMat(map, o));
    mesh.position.set((x0 + x1) / 2, y, (z0 + z1) / 2);
    mesh.userData.flat = true;
    return this.put(mesh);
  }

  // Printing on an upright face that looks towards the front of the bench.
  decalV(map, x0, y0, x1, y1, z, o = {}) {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, y1 - y0), o.material || this.flatMat(map, o));
    mesh.position.set((x0 + x1) / 2, (y0 + y1) / 2, z);
    mesh.userData.flat = true;
    return this.put(mesh);
  }

  // A soft halo that always faces the viewer. Scale and opacity are set by update().
  glow(color, x, y, z, size) {
    const m = this.own(new THREE.SpriteMaterial({ map: glowTexture(), color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0 }));
    const s = new THREE.Sprite(m);
    s.position.set(x, y, z);
    s.scale.set(size, size, 1);
    s.userData.ghost = true;
    s.raycast = () => {};
    return this.put(s);
  }

  // Light spilling onto the surface below.
  pool(color, x, z, r, y = 0.4) {
    const geo = new THREE.PlaneGeometry(r * 2, r * 2);
    geo.rotateX(-Math.PI / 2);
    const m = this.own(new THREE.MeshBasicMaterial({ map: glowTexture(), color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
    const mesh = new THREE.Mesh(geo, m);
    mesh.position.set(x, y, z);
    mesh.userData.ghost = true;
    mesh.raycast = () => {};
    return this.put(mesh);
  }

  pin(id, x, y, z, style = 'leg') { this.pins[id] = { x, y, z, style }; }
}

// The dome of a 5 mm LED: a collar, a straight barrel and a rounded top.
function lensProfile(r, y0, barrel) {
  const pts = [[0, y0], [r + 1.5, y0], [r + 1.5, y0 + 3], [r, y0 + 3], [r, y0 + 3 + barrel]];
  for (let a = 15; a <= 90; a += 15) pts.push([r * Math.cos(a * DEG), y0 + 3 + barrel + r * Math.sin(a * DEG)]);
  return pts;
}

function emissive(k, color, o = {}) {
  return k.own(new THREE.MeshPhysicalMaterial({
    color, roughness: o.rough === undefined ? 0.14 : o.rough, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.08,
    emissive: new THREE.Color(o.emissive || color), emissiveIntensity: 0,
  }));
}

const rgbOf = (c) => [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255];

/* ------------------------------------------------------------------ */
/* Parts                                                              */
/* ------------------------------------------------------------------ */

// A DevKitC-style board: the module at the top, the USB sockets at the bottom, laid out
// by the same numbers as its flat drawing (board.geo).
function devkitC(b) {
  return (k) => {
    const G = b.geo, W = G.W, L = G.L, M = G.mod, P = G.pcb;
    const mini = b.look.mod === 'mini';
    const pcb = mat('#15171b', { rough: 0.46, metal: 0.1, clearcoat: 0.8, ccRough: 0.16 });
    const can = mat('#d6dbe0', { metal: 1, rough: 0.17 });
    for (const [x, z] of [[12, -40], [W - 12, -40], [12, L + 4], [W - 12, L + 4]]) k.cyl(blackPlastic(), x, z, 5, 0, 8, 16);
    k.slab(pcb, P.x0, P.y0, P.x1, P.y1, 8, 12, 7, 0.5);

    const C = G.chip, R = G.reg;
    const silk = k.tex(P.x1 - P.x0, P.y1 - P.y0, 4, (g) => {
      g.translate(-P.x0, -P.y0);
      g.strokeStyle = '#272c34'; g.lineWidth = 1.1;
      g.beginPath();
      g.moveTo(22, M.y1 + 6); g.lineTo(W - 22, M.y1 + 6);
      g.moveTo(G.cx, C.y1); g.lineTo(G.cx, G.usb[0].y0 - 12);
      g.moveTo(26, C.y1 + 14); g.lineTo(W - 26, C.y1 + 14);
      g.stroke();
      g.fillStyle = '#aab0b8';
      for (let x = C.x0 + 5; x <= C.x1 - 4; x += 7) { g.fillRect(x - 1, C.y0 - 4, 2, 4); g.fillRect(x - 1, C.y1, 2, 4); }
      for (const p of b.HEADER) {
        text(g, p.label, p.side === 'L' ? 10 : W - 10, p.index * PITCH + 2.4, { align: p.side === 'L' ? 'left' : 'right', color: silkTint(p), size: 6.4 });
      }
      text(g, 'PWR', G.pwr.x, G.pwr.y + 14, { color: '#aeb5bd', size: 6 });
      text(g, `RGB · ${b.led.gpio}`, G.rgb.x, G.rgb.y + 19, { color: '#aeb5bd', size: 6 });
      text(g, b.enLabel, G.btn.rst.x, G.btn.rst.y + 26, { size: 6.6 });
      text(g, 'BOOT', G.btn.boot.x, G.btn.boot.y + 26, { size: 6.6 });
      for (const u of G.usb) text(g, u.label, (u.x0 + u.x1) / 2, u.y0 - 5, { color: '#aeb5bd', size: 6 });
    });
    k.decal(silk, P.x0, P.y0, P.x1, P.y1, 12.05, { rough: 0.5 });

    // the radio module: its own little board with the antenna, under a metal can
    k.slab(mat('#101216', { rough: 0.5, clearcoat: 0.5 }), M.x0, M.y0, M.x1, M.y1, 12, 14.4, 3, 0.3);
    const ant = k.tex(M.x1 - M.x0, M.y1 - M.y0, 4, (g) => {
      g.translate(-M.x0, -M.y0);
      g.strokeStyle = '#e3b85c'; g.lineWidth = mini ? 2.6 : 3.2; g.lineJoin = 'round';
      g.beginPath();
      antennaPoints(M.x0 + 12, M.y0 + 9, M.x1 - 12, M.can - 3).forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.stroke();
      g.fillStyle = '#e3b85c';
      for (let y = M.can + 6; y <= M.y1 - 8; y += 9.7) { g.fillRect(M.x0, y, 4.4, 5.4); g.fillRect(M.x1 - 4.4, y, 4.4, 5.4); }
    });
    k.decal(ant, M.x0, M.y0, M.x1, M.y1, 14.45, { rough: 0.3, metal: 0.9 });
    const cx0 = M.x0 + 8, cx1 = M.x1 - 8, cz0 = M.can + 3, cz1 = M.y1 - 6;
    k.slab(can, cx0, cz0, cx1, cz1, 14.4, 26, 5, 1.4);
    const canText = k.tex(cx1 - cx0, cz1 - cz0, 4, (g, w, h) => {
      g.strokeStyle = 'rgba(70,78,88,0.5)'; g.lineWidth = 0.7;
      g.strokeRect(5, 5, w - 10, h - 10);
      const ty = h * (mini ? 0.36 : 0.34);
      text(g, b.module, w / 2, ty, { color: '#2e343b', size: mini ? 8.4 : 9.6 });
      b.look.lines.forEach((t, i) => text(g, t, w / 2, ty + 16 + i * (mini ? 11 : 12), { color: i ? '#59616a' : '#4a525b', size: mini ? 5 : 6.1, weight: 500 }));
    });
    k.decal(canText, cx0, cz0, cx1, cz1, 26.05, { rough: 0.7 });

    // chips and small parts
    k.slab(chip(), C.x0, C.y0, C.x1, C.y1, 12, 16.5, 1.5, 0.3);
    k.slab(chip(), R.x0, R.y0, R.x1, R.y1, 12, 17, 1.5, 0.3);
    k.box(tin(), R.x0 + 4, R.x1 - 4, 12, 13.6, R.y1, R.y1 + 5);
    for (const [x, z] of [[W - 62, C.y1 + 5], [W - 46, C.y1 + 5]]) {
      k.box(mat('#b79a6a', { rough: 0.6 }), x + 2.5, x + 9.5, 12, 16.4, z, z + 7);
      k.box(tin(), x, x + 2.5, 12, 16.6, z, z + 7); k.box(tin(), x + 9.5, x + 12, 12, 16.6, z, z + 7);
    }
    const pwr = emissive(k, '#5a1f1c', { emissive: '#ff4a3d', rough: 0.3 });
    k.box(pwr, G.pwr.x - 5.5, G.pwr.x + 5.5, 12, 15, G.pwr.y - 3.2, G.pwr.y + 3.3);
    const gPwr = k.glow('#ff5548', G.pwr.x, 17, G.pwr.y, 34);

    // the addressable LED: a white package with a clear window
    k.slab(mat('#ecebe5', { rough: 0.5 }), G.rgb.x - 9, G.rgb.y - 9, G.rgb.x + 9, G.rgb.y + 9, 12, 16.4, 2.5, 0.4);
    const lens = emissive(k, '#cfd3d0', { emissive: '#ffffff', rough: 0.2 });
    k.cyl(lens, G.rgb.x, G.rgb.y, 6.2, 16.4, 17.2, 24);
    const gRgb = k.glow('#ffffff', G.rgb.x, 20, G.rgb.y, 76);

    // reset and BOOT
    const capMat = mat('#131518', { rough: 0.35 });
    const btn = (act, at) => {
      let cap;
      k.sub(act, () => {
        k.slab(tin(), at.x - 15, at.y - 15, at.x + 15, at.y + 15, 12, 19, 3, 0.8);
        cap = k.cyl(capMat, at.x, at.y, 8.5, 19, 24, 24);
      });
      return cap;
    };
    const capEn = btn('en', G.btn.rst), capBoot = btn('boot', G.btn.boot);

    // USB sockets
    for (const u of G.usb) {
      const top = u.kind === 'c' ? 25 : 23.5;
      k.slab(steel(), u.x0, u.y0, u.x1, u.y1, 12, top, u.kind === 'c' ? 5 : 3, 1);
      k.box(mat('#0a0b0c', { rough: 0.6 }), u.x0 + 8, u.x1 - 8, 15.5, top - 3, u.y1 - 2, u.y1 + 0.3);
    }

    // pin headers: a plastic strip and a gold post for every pin
    k.box(blackPlastic(), -7.5, 7.5, 12, 18, -7.5, L + 7.5);
    k.box(blackPlastic(), W - 7.5, W + 7.5, 12, 18, -7.5, L + 7.5);
    const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(4.2, 17, 4.2), gold(), b.HEADER.length);
    const m4 = new THREE.Matrix4();
    b.HEADER.forEach((p, i) => {
      const x = p.side === 'L' ? 0 : W, z = p.index * PITCH;
      posts.setMatrixAt(i, m4.makeTranslation(x, 26.5, z));
      k.pin(p.id, x, 18, z, 'post');
    });
    k.put(posts);

    k.update = (part, s) => {
      const on = !!s.power;
      pwr.emissiveIntensity = on ? 2.4 : 0;
      gPwr.material.opacity = on ? 0.75 : 0;
      const look = rgbLook(on && s.rgb ? s.rgb : [0, 0, 0]);
      if (look.on) { lens.emissive.setHex(look.hex); gRgb.material.color.setHex(look.hex); }
      lens.color.setHex(look.on ? look.hex : 0xcfd3d0);
      lens.emissiveIntensity = look.on * 4;
      gRgb.material.opacity = look.on * 0.9;
      capEn.position.y = s.en ? 19 : 21.5;
      capBoot.position.y = s.boot ? 19 : 21.5;
    };
  };
}

const BUILD = {
  esp32(k) {
    const HEADER = BOARDS.esp32.HEADER;
    const pcb = mat('#191c21', { rough: 0.46, metal: 0.1, clearcoat: 0.8, ccRough: 0.16 });
    const can = mat('#d6dbe0', { metal: 1, rough: 0.17 });
    for (const [x, z] of [[-2, -40], [202, -40], [-2, 340], [202, 340]]) k.cyl(steel(), x, z, 5, 0, 8, 16);
    k.slab(pcb, -14, -52, 214, 352, 8, 12, 7, 0.5);

    // silkscreen, copper traces and solder pads printed on the board
    const silk = k.tex(228, 404, 4, (g) => {
      g.translate(14, 52);
      g.strokeStyle = '#2b3038'; g.lineWidth = 1.1;
      g.beginPath();
      g.moveTo(20, 150); g.lineTo(180, 150); g.moveTo(20, 150); g.lineTo(20, 260); g.moveTo(180, 150); g.lineTo(180, 282);
      g.moveTo(52, 214); g.lineTo(148, 214); g.moveTo(100, 206); g.lineTo(100, 318);
      g.stroke();
      for (const [x, y] of [[-2, -40], [202, -40], [-2, 340], [202, 340]]) {
        g.fillStyle = '#c9b36a'; g.beginPath(); g.arc(x, y, 6.4, 0, 7); g.fill();
        g.fillStyle = '#0a0b0d'; g.beginPath(); g.arc(x, y, 3.4, 0, 7); g.fill();
      }
      g.fillStyle = '#aab0b8';
      for (let x = 82; x <= 114; x += 8) { g.fillRect(x - 1, 162, 2, 4); g.fillRect(x - 1, 206, 2, 4); }
      for (const p of HEADER) {
        const y = p.index * PITCH;
        const tint = p.kind === 'gnd' ? '#9aa3ad' : p.kind === '3v3' || p.kind === 'vin' ? '#ff9b8a' : '#eef1f4';
        text(g, p.label, p.side === 'L' ? 11 : 189, y + 2.4, { align: p.side === 'L' ? 'left' : 'right', color: tint, size: 6.6 });
      }
      text(g, 'PWR', 55.5, 185, { color: '#aeb5bd', size: 6 });
      text(g, 'D2', 144.5, 185, { color: '#aeb5bd', size: 6 });
      text(g, 'EN', 49, 328);
      text(g, 'BOOT', 151, 328);
    });
    k.decal(silk, -14, -52, 214, 352, 12.05, { rough: 0.5 });

    // the radio module: its own little board with the antenna, under a metal can
    k.slab(mat('#101216', { rough: 0.5, clearcoat: 0.5 }), 29, -60, 171, 142, 12, 14.4, 3, 0.3);
    const ant = k.tex(142, 202, 4, (g) => {
      g.translate(-29, 60);
      g.strokeStyle = '#e3b85c'; g.lineWidth = 3.2; g.lineJoin = 'round';
      g.beginPath();
      g.moveTo(42, -18);
      for (const [x, y] of [[42, -50], [58, -50], [58, -28], [72, -28], [72, -50], [88, -50], [88, -28], [102, -28], [102, -50], [118, -50], [118, -28], [132, -28], [132, -50], [160, -50], [160, -22]]) g.lineTo(x, y);
      g.stroke();
      g.fillStyle = '#e3b85c';
      for (let y = -2; y <= 134; y += 9.7) { g.fillRect(29, y, 5, 5.4); g.fillRect(166, y, 5, 5.4); }
    });
    k.decal(ant, 29, -60, 171, 142, 14.45, { rough: 0.3, metal: 0.9 });
    k.slab(can, 38, -10, 162, 136, 14.4, 26, 5, 1.4);
    const canText = k.tex(124, 146, 4, (g) => {
      g.strokeStyle = 'rgba(70,78,88,0.5)'; g.lineWidth = 0.7;
      g.strokeRect(6, 6, 112, 134);
      text(g, 'ESP-WROOM-32', 62, 56, { color: '#2e343b', size: 12.5 });
      text(g, 'Wi-Fi + Bluetooth · 4 MB flash', 62, 74, { color: '#4a525b', size: 6.6, weight: 500 });
      text(g, '240 MHz dual core · 3.3 V logic', 62, 120, { color: '#59616a', size: 6, weight: 500 });
    });
    k.decal(canText, 38, -10, 162, 136, 26.05, { rough: 0.7 });

    // chips and small parts
    k.slab(chip(), 80, 166, 120, 206, 12, 16.5, 1.5, 0.3);
    k.slab(chip(), 126, 226, 162, 250, 12, 18, 1.5, 0.3);
    k.box(tin(), 132, 156, 12, 14, 250, 257);
    for (const [x, z] of [[40, 232], [40, 246], [62, 232], [62, 246], [136, 196], [150, 196]]) {
      k.box(mat('#b79a6a', { rough: 0.6 }), x + 2.5, x + 9.5, 12, 16.4, z, z + 7);
      k.box(tin(), x, x + 2.5, 12, 16.6, z, z + 7); k.box(tin(), x + 9.5, x + 12, 12, 16.6, z, z + 7);
    }
    const pwr = emissive(k, '#5a1f1c', { emissive: '#ff4a3d', rough: 0.3 });
    const d2 = emissive(k, '#16305c', { emissive: '#5aa2ff', rough: 0.3 });
    k.box(pwr, 50, 61, 12, 15, 168, 174.5);
    k.box(d2, 139, 150, 12, 15, 168, 174.5);
    const gPwr = k.glow('#ff5548', 55.5, 17, 171.2, 34);
    const gD2 = k.glow('#4d9bff', 144.5, 17, 171.2, 40);

    // EN and BOOT
    const capMat = mat('#131518', { rough: 0.35 });
    const btn = (act, x) => {
      let cap;
      k.sub(act, () => {
        k.slab(tin(), x - 15, 286, x + 15, 316, 12, 19, 3, 0.8);
        cap = k.cyl(capMat, x, 301, 8.5, 19, 24, 24);
      });
      return cap;
    };
    const capEn = btn('en', 49), capBoot = btn('boot', 151);

    // USB socket
    k.slab(steel(), 76, 318, 124, 362, 12, 27, 3, 1);
    k.box(mat('#0a0b0c', { rough: 0.6 }), 84, 116, 15.5, 23.5, 360, 362.3);

    // pin headers: a plastic strip and a gold post for every pin
    k.box(blackPlastic(), -7.5, 7.5, 12, 18, -7.5, 287.5);
    k.box(blackPlastic(), 192.5, 207.5, 12, 18, -7.5, 287.5);
    const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(4.2, 17, 4.2), gold(), HEADER.length);
    const m4 = new THREE.Matrix4();
    HEADER.forEach((p, i) => {
      const x = p.side === 'L' ? 0 : 200, z = p.index * PITCH;
      posts.setMatrixAt(i, m4.makeTranslation(x, 26.5, z));
      k.pin(p.id, x, 18, z, 'post');
    });
    k.put(posts);

    k.update = (part, s) => {
      const on = !!s.power;
      pwr.emissiveIntensity = on ? 2.4 : 0;
      gPwr.material.opacity = on ? 0.75 : 0;
      const b = on ? s.led || 0 : 0;
      d2.emissiveIntensity = b * 3;
      gD2.material.opacity = b * 0.9;
      capEn.position.y = s.en ? 19 : 21.5;
      capBoot.position.y = s.boot ? 19 : 21.5;
    };
  },

  breadboard(k) {
    k.slab(mat('#ebe6d9', { rough: 0.58 }), -24, -28, 604, 368, 0, BOARD_TOP, 8, 1.2);
    const top = k.tex(620, 388, 3, (g) => {
      g.translate(20, 24);
      g.fillStyle = '#efeadd'; g.fillRect(-20, -24, 620, 388);
      g.fillStyle = '#d6cfbd'; g.fillRect(-20, 42, 620, 1.2); g.fillRect(-20, 298, 620, 1.2);
      // the groove down the middle
      const groove = g.createLinearGradient(0, 161, 0, 179);
      groove.addColorStop(0, '#b9b19c'); groove.addColorStop(0.25, '#cbc4b1'); groove.addColorStop(0.8, '#d9d2c0'); groove.addColorStop(1, '#f7f3e8');
      g.fillStyle = groove; g.fillRect(-20, 161, 620, 18);
      const rail = (y, color, sign) => {
        g.fillStyle = color; g.globalAlpha = 0.85; g.fillRect(-6, y - 0.8, 592, 1.6); g.globalAlpha = 1;
        text(g, sign, -15, y + 3.6, { color, size: 11, weight: 700 });
        text(g, sign, 595, y + 3.6, { color, size: 11, weight: 700 });
      };
      rail(-12, '#d8362b', '+'); rail(32, '#2b63c9', '−'); rail(308, '#d8362b', '+'); rail(352, '#2b63c9', '−');
      for (let c = 0; c < BB_COLS; c++) {
        if (c === 0 || (c + 1) % 5 === 0) {
          text(g, String(c + 1), c * PITCH, BB_ROWS.a - 11, { color: '#8d8674', size: 7, weight: 500 });
          text(g, String(c + 1), c * PITCH, BB_ROWS.j + 17, { color: '#8d8674', size: 7, weight: 500 });
        }
      }
      for (const r of 'abcdefghij') {
        text(g, r, -14, BB_ROWS[r] + 2.6, { color: '#8d8674', size: 7, weight: 500 });
        text(g, r, 594, BB_ROWS[r] + 2.6, { color: '#8d8674', size: 7, weight: 500 });
      }
      // holes: a chamfered rim around a dark square
      for (const p of DEFS.breadboard.pins) {
        g.fillStyle = '#d2cab7'; g.fillRect(p.x - 4.3, p.y - 4.3, 8.6, 8.6);
        g.fillStyle = '#f8f5ec'; g.fillRect(p.x - 4.3, p.y + 3.5, 8.6, 0.8);
        g.fillStyle = '#2c2a25'; g.fillRect(p.x - 3.2, p.y - 3.2, 6.4, 6.4);
        g.fillStyle = '#4a463d'; g.fillRect(p.x - 3.2, p.y + 1.6, 6.4, 1.6);
      }
    });
    k.decal(top, -20, -24, 600, 364, BOARD_TOP + 0.04, { opaque: true, rough: 0.58 });
    const pinMap = DEFS.breadboard.pinMap;
    k.pinFn = (id) => { const p = pinMap[id]; return p ? { x: p.x, y: BOARD_TOP, z: p.y, style: 'hole' } : null; };
  },

  led(k, part) {
    const col = LED_COLORS[part.props.color] || LED_COLORS.red;
    k.tube(tin(), [[0, -5, 0], [0, 17, 0], [5, 25, 0], [5, 28, 0]], 1.2, 12);
    k.tube(tin(), [[20, -5, 0], [20, 17, 0], [15, 25, 0], [15, 28, 0]], 1.2, 12);
    const lens = emissive(k, col.dark, { emissive: col.glow });
    k.lathe(lens, 10, 0, lensProfile(11, 26, 11));
    // the anode is the leg to mark: current has to enter here
    const plus = k.tex(9, 9, 10, (g) => { text(g, '+', 4.5, 7.6, { color: '#c2331f', size: 10, weight: 700 }); });
    k.decal(plus, -11, -1, -2, 8, 0.5);
    const halo = k.glow(col.glow, 10, 42, 0, 60);
    const pool = k.pool(col.glow, 10, 0, 52);
    const dark = new THREE.Color(col.dark), lit = new THREE.Color(col.lens), burnt = new THREE.Color('#3a3a3a');
    k.update = (p, s) => {
      const b = s.burned ? 0 : s.bright || 0;
      lens.color.copy(s.burned ? burnt : dark).lerp(s.burned ? burnt : lit, Math.min(1, 0.2 + b * 0.9));
      lens.emissiveIntensity = b * 2.6;
      halo.material.opacity = b * 0.8;
      halo.scale.setScalar(44 + b * 56);
      pool.material.opacity = b * 0.42;
    };
    k.labelAt = [10, 58, 0];
  },

  rgbled(k) {
    k.tube(tin(), [[0, -5, 0], [0, 13, 0], [24, 26, 0], [24, 30, 0]], 1.15, 12);
    k.tube(tin(), [[20, -5, 0], [20, 13, 0], [28, 26, 0], [28, 30, 0]], 1.15, 12);
    k.tube(tin(), [[40, -5, 0], [40, 13, 0], [32, 26, 0], [32, 30, 0]], 1.15, 12);
    k.tube(tin(), [[60, -5, 0], [60, 13, 0], [36, 26, 0], [36, 30, 0]], 1.15, 12);
    const minus = k.tex(9, 9, 10, (g) => { text(g, '−', 4.5, 7.4, { color: '#2459b8', size: 10, weight: 700 }); });
    k.decal(minus, 15.5, 2, 24.5, 11, 0.5);
    const lens = emissive(k, '#d5dbe0', { emissive: '#ffffff', rough: 0.3 });
    k.lathe(lens, 30, 0, lensProfile(13.5, 28, 12));
    const halo = k.glow('#ffffff', 30, 46, 0, 70);
    const pool = k.pool('#ffffff', 30, 0, 60);
    const idle = new THREE.Color('#d5dbe0'), dead = new THREE.Color('#444444'), c = new THREE.Color();
    k.update = (p, s) => {
      const r = s.burned ? 0 : s.r || 0, g = s.burned ? 0 : s.g || 0, b = s.burned ? 0 : s.b || 0;
      const m = Math.max(r, g, b);
      if (m < 0.01) {
        lens.color.copy(s.burned ? dead : idle); lens.emissiveIntensity = 0; halo.material.opacity = 0; pool.material.opacity = 0;
        return;
      }
      c.setRGB(r / m, g / m, b / m);
      lens.color.copy(idle).lerp(c, Math.min(1, 0.35 + m * 0.6));
      lens.emissive.copy(c); lens.emissiveIntensity = m * 2.4;
      halo.material.color.copy(c); halo.material.opacity = m * 0.8; halo.scale.setScalar(50 + m * 60);
      pool.material.color.copy(c); pool.material.opacity = m * 0.42;
    };
    k.labelAt = [30, 64, 0];
  },

  resistor(k, part) {
    const bands = resistorBands(Number(part.props.ohms) || 220).colors;
    k.tube(tin(), [[0, -5, 0], [0, 5, 0], [2.5, 7.5, 0], [77.5, 7.5, 0], [80, 5, 0], [80, -5, 0]], 1.15, 40);
    // the body is turned around the lead: two shoulders with a slimmer waist
    const prof = [[0, -21], [5.2, -21], [7.3, -19], [7.5, -15.5], [6.4, -12], [6.4, 12], [7.5, 15.5], [7.3, 19], [5.2, 21], [0, 21]];
    // a material of its own: the body glows when it is hot and chars when it burns
    const lacquer = k.own(new THREE.MeshPhysicalMaterial({ color: '#dcc79c', roughness: 0.32, clearcoat: 0.6, clearcoatRoughness: 0.15, emissive: new THREE.Color('#ff3408'), emissiveIntensity: 0 }));
    const body = k.lathe(lacquer, 0, 0, prof, 24);
    body.rotation.z = -Math.PI / 2;
    body.position.set(40, 7.5, 0);
    const fresh = new THREE.Color('#dcc79c'), charred = new THREE.Color('#1d1814');
    const ember = k.glow('#ff5a1c', 40, 9, 0, 46);
    k.update = (p, s) => {
      const h = s.burned ? 0 : heatLevel('resistor', s);
      lacquer.color.copy(fresh).lerp(charred, s.burned ? 1 : h * 0.5);
      lacquer.emissiveIntensity = h * 1.6;
      ember.material.opacity = h * 0.55;
    };
    [[-12.1, 3.8], [-5.6, 3.8], [0.9, 3.8], [12.9, 3.8]].forEach(([at, w], i) => {
      const ring = new THREE.Mesh(new THREE.CylinderGeometry(i === 3 ? 6.75 : 6.6, i === 3 ? 6.75 : 6.6, w, 24, 1, true), mat(bands[i], { rough: 0.38, metal: i === 3 ? 0.7 : 0 }));
      ring.rotation.z = -Math.PI / 2;
      ring.position.set(40 + at, 7.5, 0);
      k.put(ring);
    });
    k.labelAt = [40, 22, 0];
  },

  // a ceramic disc, dipped in lacquer, with its value as a three-digit code
  capacitor(k, part) {
    const nf = Number(part.props.nf) || CAPS.capacitor.def;
    k.tube(tin(), [[0, -5, 0], [0, 9, 0], [5, 17, 0], [5, 22, 0]], 1.15, 12);
    k.tube(tin(), [[20, -5, 0], [20, 9, 0], [15, 17, 0], [15, 22, 0]], 1.15, 12);
    const lacquer = k.own(new THREE.MeshPhysicalMaterial({ color: '#dc9440', roughness: 0.36, clearcoat: 0.7, clearcoatRoughness: 0.2 }));
    const disc = new THREE.Mesh(new THREE.SphereGeometry(12, 28, 18), lacquer);
    disc.scale.set(1, 0.94, 0.3);
    disc.position.set(10, 30, 0);
    k.put(disc);
    // the lacquer runs a little way down both leads
    for (const x of [5, 15]) k.cyl(lacquer, x, 0, 1.9, 16.5, 22, 10, 2.4);
    const code = k.tex(16, 9, 12, (g) => { text(g, capCode(nf), 8, 7.2, { color: '#5a2f0b', size: 8, weight: 700 }); });
    k.decalV(code, 2, 26, 18, 35, 3.75, { rough: 0.5 });
    const fresh = new THREE.Color('#dc9440'), charred = new THREE.Color('#2a2019');
    k.update = (p, s) => { lacquer.color.copy(s.burst ? charred : fresh); };
    k.labelAt = [10, 50, 0];
  },

  // an electrolytic can in its sleeve: the light stripe marks the minus leg
  elcap(k, part) {
    const nf = Number(part.props.nf) || CAPS.elcap.def;
    const { w, h } = canSize(nf);
    const r = w / 2, y0 = 4, y1 = y0 + h;
    k.legs(DEFS.elcap.pins, y0 + 1);
    k.cyl(blackPlastic(), 10, 0, r - 1.2, y0 - 1.2, y0 + 0.4, 28);
    const sleeve = k.own(new THREE.MeshPhysicalMaterial({ color: '#22345f', roughness: 0.38, clearcoat: 0.5, clearcoatRoughness: 0.25 }));
    k.lathe(sleeve, 10, 0, [[r - 1.4, y0], [r, y0 + 1.4], [r, y0 + 3.2], [r - 0.7, y0 + 4], [r, y0 + 4.8], [r, y1 - 1.2], [r - 1.6, y1], [r - 3, y1]], 36);
    const lid = k.own(new THREE.MeshStandardMaterial({ color: '#d3d8de', metalness: 1, roughness: 0.3 }));
    k.cyl(lid, 10, 0, r - 2.6, y1 - 1.4, y1 - 0.2, 32);
    // the vent: lines scored into the lid, where the can opens if it must
    const vent = k.tex(w, w, 8, (g) => {
      g.strokeStyle = 'rgba(60,66,74,0.7)'; g.lineWidth = 0.6; g.lineCap = 'round';
      const c = w / 2, a = r - 5;
      g.beginPath();
      g.moveTo(c - a * 0.8, c); g.lineTo(c + a * 0.8, c);
      g.moveTo(c, c); g.lineTo(c - a * 0.45, c - a * 0.7);
      g.moveTo(c, c); g.lineTo(c + a * 0.45, c + a * 0.7);
      g.stroke();
    });
    k.decal(vent, 10 - r, -r, 10 + r, r, y1 - 0.15, { rough: 0.4, metal: 0.8 });
    // printing wraps round the sleeve: u runs round the can, v up it
    const band = (tex, mid, arc, from, to) => {
      const geo = new THREE.CylinderGeometry(r + 0.12, r + 0.12, to - from, 20, 1, true, mid - arc / 2, arc);
      const mesh = new THREE.Mesh(geo, k.flatMat(tex, { rough: 0.5 }));
      mesh.position.set(10, (from + to) / 2, 0);
      mesh.userData.flat = true;
      return k.put(mesh);
    };
    const arc = 0.95, bh = h - 9;
    const stripe = k.tex(r * arc, bh, 10, (g, tw, th) => {
      g.fillStyle = '#c2cbdc'; g.fillRect(0, 0, tw, th);
      g.fillStyle = '#27324d';
      for (let y = 5; y < th - 3; y += 9) g.fillRect(tw / 2 - 2.6, y, 5.2, 1.5);
    });
    band(stripe, 1.2, arc, y0 + 5.5, y0 + 5.5 + bh);              // on the side of the minus leg, turned a little to the front
    const value = formatFarads(nf).replace(' ', '');
    const print = k.tex(r * 1.5, bh, 10, (g, tw, th) => {
      g.translate(tw / 2, th / 2); g.rotate(-Math.PI / 2);
      text(g, value, 0, -1.2, { color: '#e4eaf6', size: 6.6, weight: 700 });
      text(g, `${CAPS.elcap.maxV} V`, 0, 6.2, { color: '#9fb0d0', size: 5.2, weight: 600 });
    });
    band(print, -0.25, 1.5, y0 + 5.5, y0 + 5.5 + bh);             // towards the front
    const plus = k.tex(9, 9, 10, (g) => { text(g, '+', 4.5, 7.6, { color: '#c2331f', size: 10, weight: 700 }); });
    k.decal(plus, 10 - r - 10, -1, 10 - r - 1, 8, 0.5);
    // what is left of the lid once the can has burst
    const torn = k.lathe(mat('#4a3b2f', { rough: 0.8, flat: true }), 10, 0, [[r - 2.6, y1 - 0.4], [r - 4, y1 + 4.5], [r * 0.45, y1 + 1.5], [r * 0.2, y1 + 6], [0, y1 + 2.5]], 9);
    torn.visible = false;
    const blue = new THREE.Color('#22345f'), charred = new THREE.Color('#1d1a19');
    k.update = (p, s) => {
      torn.visible = !!s.burst;
      sleeve.color.copy(s.burst ? charred : blue);
    };
    k.labelAt = [10, y1 + 14, 0];
  },

  button(k, part) {
    const caps = { red: '#d63a30', blue: '#2d6fd8', green: '#2f9e4d', yellow: '#e2b318', black: '#2a2d32' };
    for (const p of DEFS.button.pins) k.box(tin(), p.x - 1.7, p.x + 1.7, -5, 8, p.y < 30 ? p.y - 0.6 : 52, p.y < 30 ? 8 : p.y + 0.6);
    k.slab(mat('#26292e', { rough: 0.45 }), -6, 6, 46, 54, 1, 15, 4, 0.8);
    k.slab(tin(), -3.5, 8.5, 43.5, 51.5, 15, 16.2, 3, 0.3);
    for (const [x, z] of [[1, 13], [39, 13], [1, 47], [39, 47]]) k.cyl(mat('#3b3f46', { rough: 0.5 }), x, z, 2, 16.2, 17, 10);
    let cap;
    k.sub('press', () => {
      cap = k.lathe(mat(caps[part.props.color] || caps.red, { rough: 0.3, clearcoat: 0.5 }), 20, 30, [[0, 16], [13.5, 16], [13.5, 24.5], [12.6, 26], [11, 26.8], [0, 27]], 28);
    });
    k.update = (p, s) => { cap.position.y = s.pressed ? -3.2 : 0; };
    k.labelAt = [20, 34, 30];
  },

  slide(k, part) {
    k.legs(DEFS.slide.pins, 3);
    let lever;
    k.sub('toggle', () => {
      k.slab(tin(), -10, -10, 50, 10, 2, 16, 2, 0.8);
      k.box(mat('#111315', { rough: 0.5 }), 0, 40, 15.6, 16.3, -5.5, 5.5);
      lever = k.slab(mat('#eceef0', { rough: 0.35 }), -7, -4, 7, 4, 16, 27, 1.5, 0.7);
    });
    const target = (p) => (Number(p.props.pos) === 1 ? 30 : 10);
    lever.position.x = target(part);
    k.update = (p) => { lever.position.x += (target(p) - lever.position.x) * 0.35; };
    k.animated = (s, p) => Math.abs(lever.position.x - target(p)) > 0.05;
    k.labelAt = [20, 34, 0];
  },

  pot(k) {
    k.legs(DEFS.pot.pins, 4);
    const shell = k.own(new THREE.MeshPhysicalMaterial({ color: '#2a5db3', roughness: 0.4, clearcoat: 0.4, clearcoatRoughness: 0.15, emissive: new THREE.Color('#ff3408'), emissiveIntensity: 0 }));
    k.slab(shell, -10, -46, 50, 8, 3, 22, 5, 1);
    const blue = new THREE.Color('#2a5db3'), charred = new THREE.Color('#1d1814');
    const ember = k.glow('#ff5a1c', 20, 14, -19, 70);
    const ticks = k.tex(60, 54, 6, (g) => {
      g.translate(10, 46);
      g.strokeStyle = 'rgba(223,231,245,0.8)'; g.lineWidth = 1.1;
      for (let i = 0; i <= 10; i++) {
        const t = (-135 + i * 27) * DEG;
        g.beginPath(); g.moveTo(20 + Math.sin(t) * 21.5, -19 - Math.cos(t) * 21.5); g.lineTo(20 + Math.sin(t) * 25.5, -19 - Math.cos(t) * 25.5); g.stroke();
      }
    });
    k.decal(ticks, -10, -46, 50, 8, 22.05);
    const knob = k.sub('knob', () => {
      k.lathe(mat('#eef0f3', { rough: 0.3, clearcoat: 0.6 }), 0, 0, [[0, 22], [19, 22], [19, 25], [16.5, 26], [15.5, 39], [14, 41], [0, 41.4]], 36);
      k.box(mat('#d8452f', { rough: 0.4 }), -1.7, 1.7, 41.2, 42.2, -15, 0);
    }, [20, 0, -19]);
    k.update = (p, s) => {
      knob.rotation.y = -(-135 + (Number(p.props.value) / 100) * 270) * DEG;
      const h = s.burned ? 0 : heatLevel('pot', s);
      shell.color.copy(blue).lerp(charred, s.burned ? 0.85 : h * 0.4);
      shell.emissiveIntensity = h * 0.55;
      ember.material.opacity = h * 0.32;
    };
    k.acts.knob = { x: 20, y: -19, h: 41 };
    k.labelAt = [20, 52, -19];
  },

  ldr(k) {
    k.legs(DEFS.ldr.pins, 20);
    k.cyl(mat('#e4dfd2', { rough: 0.45 }), 10, 0, 13.5, 20, 25, 28);
    const face = k.tex(27, 27, 8, (g) => {
      g.fillStyle = '#e9e4d8'; g.beginPath(); g.arc(13.5, 13.5, 13.4, 0, 7); g.fill();
      g.strokeStyle = '#c44a2d'; g.lineWidth = 1.7; g.lineJoin = 'round';
      g.beginPath(); g.moveTo(4.5, 7.5);
      for (const [x, y] of [[22.5, 7.5], [22.5, 10.5], [4.5, 10.5], [4.5, 13.5], [22.5, 13.5], [22.5, 16.5], [4.5, 16.5], [4.5, 19.5], [22.5, 19.5]]) g.lineTo(x, y);
      g.stroke();
    });
    k.decal(face, -3.5, -13.5, 23.5, 13.5, 25.05, { rough: 0.12 });
    const sun = k.glow('#ffe27a', 10, 30, 0, 64);
    k.update = (p) => { sun.material.opacity = (Number(p.props.light) / 100) * 0.5; };
    k.labelAt = [10, 36, 0];
  },

  buzzer(k) {
    k.legs(DEFS.buzzer.pins, 4);
    k.lathe(mat('#1b1d21', { rough: 0.36 }), 20, 0, [[0, 3], [25, 3], [25, 36], [23.5, 38], [0, 38]], 40);
    const top = k.tex(50, 50, 6, (g) => {
      g.strokeStyle = '#3a3e45'; g.lineWidth = 1.2; g.beginPath(); g.arc(25, 25, 19, 0, 7); g.stroke();
      g.fillStyle = '#040405'; g.beginPath(); g.arc(25, 25, 4.6, 0, 7); g.fill();
      text(g, '+', 9, 19, { color: '#cfd4da', size: 10, weight: 700 });
    });
    k.decal(top, -5, -25, 45, 25, 38.05, { rough: 0.4 });
    const ringMat = k.own(new THREE.MeshBasicMaterial({ color: '#ffb070', transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
    const rings = [0, 1].map(() => {
      const geo = new THREE.RingGeometry(24, 26.4, 48);
      geo.rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(geo, ringMat.clone());
      k.own(m.material);
      m.position.set(20, 40, 0);
      m.userData.ghost = true;
      m.raycast = () => {};
      return k.put(m);
    });
    k.update = (p, s, now) => {
      const on = s.vol > 0.02;
      rings.forEach((r, i) => {
        const ph = ((now / 520) + i * 0.5) % 1;
        r.scale.setScalar(1 + ph * 0.9);
        r.position.y = 40 + ph * 14;
        r.material.opacity = on ? (1 - ph) * 0.85 : 0;
      });
    };
    k.animated = (s) => s.vol > 0.02;
    k.labelAt = [20, 48, 0];
  },

  servo(k) {
    k.legs(DEFS.servo.pins, 4);
    k.slab(blackPlastic(), -8, -6, 48, 6, 3, 17, 1.5, 0.6);
    // the servo's own leads leave the back half of its connector; a wire plugs into the front half
    for (const p of DEFS.servo.pins) k.pin(p.id, p.x, 16, 2.2, 'leg');
    const lead = (x, x2, color) => k.tube(mat(color, { rough: 0.5 }), [[x, 16, -3.6], [x, 24, -9], [(x + x2) / 2, 7, -46], [x2, 9, -80], [x2, 12, -96]], 1.7, 28);
    lead(0, 14, '#6b4423'); lead(20, 20, '#d12c2c'); lead(40, 26, '#f08a1c');
    const blue = mat('#2f72dc', { rough: 0.3, clearcoat: 0.6 });
    k.slab(blue, -24, -140, 64, -94, 0, 54, 4, 1.2);
    k.slab(blue, -38, -139, 78, -95, 34, 39.5, 3, 0.8);
    for (const x of [-31, 71]) k.cyl(mat('#0c0d0f', { rough: 0.7 }), x, -117, 3.4, 39.4, 39.7, 14);
    k.cyl(blue, 42, -117, 15, 54, 62, 32);
    k.cyl(blue, 12, -117, 8, 54, 59, 24);
    const name = k.tex(40, 14, 8, (g) => { text(g, 'SG90', 20, 10.5, { color: '#dbe7fb', size: 9, weight: 700 }); });
    k.decalV(name, 0, 14, 40, 28, -93.9, { rough: 0.3 });
    k.cyl(mat('#f2f3f4', { rough: 0.4 }), 42, -117, 5.5, 62, 68, 20);
    const arm = new THREE.Shape();
    arm.moveTo(-5, 0); arm.lineTo(-2.5, -41); arm.absarc(0, -41, 2.5, Math.PI, 0, true);
    arm.lineTo(5, 0); arm.lineTo(2.5, 25); arm.absarc(0, 25, 2.5, 0, Math.PI, true); arm.lineTo(-5, 0);
    const horn = k.sub(null, () => {
      k.extrude(mat('#f4f5f6', { rough: 0.38 }), arm, 66.5, 69.5, 0.5);
      for (const z of [-33, -23, -13]) k.cyl(mat('#8f959c', { rough: 0.6 }), 0, z, 1.3, 69.4, 69.7, 10);
      k.cyl(steel(), 0, 0, 3.6, 69.5, 71, 16);
    }, [42, 0, -117]);
    k.update = (p, s) => { horn.rotation.y = -((s.angle === undefined ? 90 : s.angle) - 90) * DEG; };
    k.labelAt = [42, 84, -117];
  },

  dht22(k) {
    k.legs(DEFS.dht22.pins, 18);
    k.slab(mat('#f3f4f5', { rough: 0.5 }), -10, -15, 70, 9, 16, 90, 3, 1);
    const face = k.tex(80, 74, 6, (g) => {
      g.fillStyle = '#f6f7f8'; g.fillRect(0, 0, 80, 74);
      for (let r = 0; r < 5; r++) for (let c = 0; c < 6; c++) {
        g.fillStyle = '#8c9299'; g.fillRect(7 + c * 11.4, 6 + r * 9, 7.5, 4.6);
        g.fillStyle = '#c9cdd2'; g.fillRect(7 + c * 11.4, 9.4 + r * 9, 7.5, 1.2);
      }
      text(g, 'DHT22', 40, 63, { color: '#5a616a', size: 8, weight: 700 });
    });
    k.decalV(face, -9, 17, 69, 89, 9.06, { opaque: true, rough: 0.5 });
    k.labelAt = [30, 100, -3];
  },

  hcsr04(k) {
    k.legs(DEFS.hcsr04.pins, 20);
    k.box(blackPlastic(), -6, 66, 14, 19, -3.4, 3.4);
    const board = mat('#1f5fa8', { rough: 0.4, clearcoat: 0.6, ccRough: 0.25 });
    const pcb = new THREE.Mesh(new THREE.BoxGeometry(176, 86, 5), board);
    pcb.position.set(30, 61, -2.5);
    k.put(pcb);
    const mesh = k.tex(48, 48, 6, (g) => {
      g.fillStyle = '#23262b'; g.beginPath(); g.arc(24, 24, 24, 0, 7); g.fill();
      g.fillStyle = '#0b0c0e';
      for (let y = 2; y < 48; y += 4) for (let x = 2; x < 48; x += 4) { if (Math.hypot(x - 24, y - 24) < 22.5) { g.beginPath(); g.arc(x, y, 1.1, 0, 7); g.fill(); } }
    });
    for (const x of [-14, 74]) {
      k.cylZ(steel(), x, 64, 31, 0, 26);
      k.decalV(mesh, x - 24, 40, x + 24, 88, 26.06, { rough: 0.6 });
    }
    const xtal = new THREE.Mesh(new THREE.CapsuleGeometry(4.6, 15, 6, 14), steel());
    xtal.rotation.z = Math.PI / 2;
    xtal.position.set(30, 95, 4.4);
    k.put(xtal);
    const silk = k.tex(176, 22, 6, (g) => {
      g.translate(58, 0);
      text(g, 'T', -14, 9, { color: '#d6e4f7', size: 7, weight: 700 }); text(g, 'R', 74, 9, { color: '#d6e4f7', size: 7, weight: 700 });
      ['Vcc', 'Trig', 'Echo', 'Gnd'].forEach((t, i) => text(g, t, i * 20, 16, { color: '#d6e4f7', size: 5.6 }));
    });
    k.decalV(silk, -58, 18, 118, 40, 0.06, { rough: 0.4 });
    // sound leaving the transmitter
    const waves = [0, 1].map(() => {
      const m = k.own(new THREE.MeshBasicMaterial({ color: '#ffb070', transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
      const r = new THREE.Mesh(new THREE.RingGeometry(21, 23.4, 48), m);
      r.position.set(-14, 64, 30);
      r.userData.ghost = true;
      r.raycast = () => {};
      return k.put(r);
    });
    let showUntil = 0;
    k.update = (p, s, now) => {
      if (s.busy) showUntil = now + 160;
      const on = now < showUntil;
      waves.forEach((r, i) => {
        const ph = ((now / 420) + i * 0.5) % 1;
        r.position.z = 30 + ph * 46;
        r.scale.setScalar(1 + ph * 0.7);
        r.material.opacity = on ? (1 - ph) * 0.85 : 0;
      });
    };
    k.animated = (s) => !!s.busy || performance.now() < showUntil;
    k.labelAt = [30, 114, 0];
  },

  pir(k) {
    for (const p of DEFS.pir.pins) k.tube(tin(), [[p.x, -5, 0], [p.x, 9, 0], [p.x, 12.5, -4], [p.x, 13.2, -20]], 1.2, 14);
    k.slab(mat('#1f7a4d', { rough: 0.42, clearcoat: 0.6, ccRough: 0.25 }), -28, -94, 68, -16, 12, 15, 5, 0.4);
    for (const [x, z] of [[-20, -86], [60, -86], [-20, -24], [60, -24]]) k.cyl(steel(), x, z, 3.4, 0, 12, 12);
    k.box(blackPlastic(), -6, 46, 15, 18, -24, -17);
    const domeMat = k.own(new THREE.MeshPhysicalMaterial({ color: '#f4f5f6', roughness: 0.16, clearcoat: 1, clearcoatRoughness: 0.1, flatShading: true, emissive: new THREE.Color('#ff5a48'), emissiveIntensity: 0 }));
    k.sub('motion', () => {
      k.slab(mat('#eceef0', { rough: 0.4 }), -12, -88, 52, -24, 15, 21, 4, 0.8);
      const dome = new THREE.Mesh(new THREE.SphereGeometry(30, 14, 7, 0, Math.PI * 2, 0, Math.PI / 2), domeMat);
      dome.position.set(20, 21, -56);
      k.put(dome);
    });
    const halo = k.glow('#ff5a48', 20, 40, -56, 120);
    const idle = new THREE.Color('#f4f5f6'), seen = new THREE.Color('#ffd0c8');
    k.update = (p, s) => {
      domeMat.color.copy(p.props.motion ? seen : idle);
      domeMat.emissiveIntensity = s.out ? 0.5 : 0;
      halo.material.opacity = s.out ? 0.42 : 0;
    };
    k.labelAt = [20, 62, -56];
  },

  touch(k) {
    k.tube(copper(), [[0, -5, 0], [0, 5, 0], [0, 7.4, -4], [0, 7.4, -20]], 1.6, 14);
    for (const [x, z] of [[-18, -62], [18, -62], [-18, -26], [18, -26]]) k.cyl(blackPlastic(), x, z, 3, 0, 6, 12);
    let ring;
    k.sub('touch', () => {
      k.slab(copper(), -26, -70, 26, -18, 6, 9, 11, 0.9);
      const print = k.tex(52, 52, 6, (g) => {
        g.translate(26, 70);
        g.strokeStyle = 'rgba(120,62,22,0.8)'; g.lineWidth = 1.6; g.lineCap = 'round';
        for (const [rx, ry, cy] of [[5, 7, -33], [10, 12, -37], [15, 16, -43]]) { g.beginPath(); g.ellipse(0, cy, rx, ry, 0, Math.PI * 1.08, Math.PI * 1.92); g.stroke(); }
        g.beginPath(); g.moveTo(0, -34); g.lineTo(0, -28); g.stroke();
      });
      k.decal(print, -26, -70, 26, -18, 9.05, { rough: 0.3, metal: 0.8 });
      const m = k.own(new THREE.MeshBasicMaterial({ color: '#ffb070', transparent: true, opacity: 0, depthWrite: false }));
      const outline = roundedRect(-30, -74, 30, -14, 14);
      outline.holes.push(roundedRect(-27.4, -71.4, 27.4, -16.6, 11.6));
      const geo = new THREE.ShapeGeometry(outline, 10);
      geo.rotateX(Math.PI / 2);
      ring = new THREE.Mesh(geo, m);
      m.side = THREE.DoubleSide;
      ring.position.y = 9.4;
      ring.userData.ghost = true;
      ring.raycast = () => {};
      k.put(ring);
    });
    k.update = (p, s) => { ring.material.opacity = s.touching ? 1 : 0; };
    k.labelAt = [0, 22, -44];
  },

  neopixel(k, part) {
    const n = Number(part.props.pixels) || 12;
    const size = n > 16 ? 6.5 : 9;
    for (const p of DEFS.neopixel.pins) k.tube(tin(), [[p.x, -5, 0], [p.x, 5, 0], [p.x, 8, -6], [20 + (p.x - 20) * 0.9, 9.4, -25]], 1.2, 14);
    const ring = new THREE.Shape();
    ring.absarc(20, -80, 62, 0, Math.PI * 2, false);
    const hole = new THREE.Path();
    hole.absarc(20, -80, 40, 0, Math.PI * 2, true);
    ring.holes.push(hole);
    k.extrude(mat('#141619', { rough: 0.45, clearcoat: 0.6, ccRough: 0.25 }), ring, 8, 11, 0.4).geometry.computeVertexNormals();
    for (const [x, z] of [[-34, -80], [74, -80], [20, -134]]) k.cyl(blackPlastic(), x, z, 3, 0, 8, 10);
    const names = k.tex(52, 9, 8, (g) => { ['G', '5V', 'DI'].forEach((t, i) => text(g, t, 6 + i * 20, 6.5, { color: '#aeb5bd', size: 5.4 })); });
    k.decal(names, -6, -36, 46, -27, 11.05);
    const white = mat('#f1f3f5', { rough: 0.35 });
    const px = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 - Math.PI / 2;
      const x = 20 + Math.cos(a) * 51, z = -80 + Math.sin(a) * 51;
      const body = new THREE.Mesh(new THREE.BoxGeometry(size, 3, size), white);
      body.position.set(x, 12.5, z);
      body.rotation.y = -a;
      k.put(body);
      const die = k.own(new THREE.MeshBasicMaterial({ color: '#2a2d31' }));
      const lens = k.cyl(die, x, z, size * 0.34, 14, 14.3, 14);
      px.push({ die, lens, halo: k.glow('#000000', x, 16, z, size * 5), pool: null });
    }
    let stamp;
    const off = new THREE.Color('#2a2d31'), c = new THREE.Color();
    k.update = (p, s) => {
      if (stamp === s.stamp) return;
      stamp = s.stamp;
      px.forEach((q, i) => {
        const v = s.colors && i < s.colors.length ? s.colors[i] : 0;
        const [r, g, b] = rgbOf(v);
        const m = Math.max(r, g, b);
        if (!m) { q.die.color.copy(off); q.halo.material.opacity = 0; return; }
        // LEDs look bright long before the number reaches 255
        const lvl = Math.pow(m, 0.45);
        c.setRGB(r / m, g / m, b / m);
        q.die.color.copy(c);
        q.halo.material.color.copy(c);
        q.halo.material.opacity = 0.25 + lvl * 0.7;
      });
    };
    k.labelAt = [20, 26, -80];
  },

  lcd1602(k, part) {
    const addr = '0x' + (Number(part.props.addr) || 39).toString(16).toUpperCase();
    for (const [x, z] of [[26, -34], [342, -34], [26, 96], [342, 96]]) k.cyl(steel(), x, z, 5, 0, 10, 14);
    k.slab(mat('#1d6b45', { rough: 0.42, clearcoat: 0.6, ccRough: 0.25 }), -10, -44, 352, 106, 10, 13, 5, 0.4);
    const silk = k.tex(362, 150, 4, (g) => {
      g.translate(10, 44);
      for (const [x, y] of [[26, -34], [342, -34], [26, 96], [342, 96]]) {
        g.fillStyle = '#c9b36a'; g.beginPath(); g.arc(x, y, 5.6, 0, 7); g.fill();
        g.fillStyle = '#0a0b0d'; g.beginPath(); g.arc(x, y, 3, 0, 7); g.fill();
      }
      ['GND', 'VCC', 'SDA', 'SCL'].forEach((t, i) => text(g, t, 10, i * 20 + 2.2, { color: '#d5ecd9', size: 5.8, align: 'left' }));
      text(g, 'LCD 1602 · I2C ' + addr, 184, 97, { color: '#d5ecd9', size: 6.6 });
    });
    k.decal(silk, -10, -44, 352, 106, 13.05, { rough: 0.5 });
    k.slab(mat('#121417', { rough: 0.36, metal: 0.5 }), 40, -26, 330, 78, 13, 30, 4, 1.2);
    const bg = k.own(new THREE.MeshBasicMaterial({ color: '#15203f' }));
    const scr = new THREE.PlaneGeometry(272, 80);
    scr.rotateX(-Math.PI / 2);
    const screen = new THREE.Mesh(scr, bg);
    screen.position.set(185, 30.06, 26);
    k.put(screen);
    const cv = lcdCanvas(null, false);
    const dots = new THREE.CanvasTexture(cv);
    dots.colorSpace = THREE.SRGBColorSpace;
    dots.magFilter = THREE.NearestFilter;
    k.own(dots);
    k.decal(dots, 55, 2.7, 315, 49.3, 30.12, { material: k.own(new THREE.MeshBasicMaterial({ map: dots, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })) });
    // a pane of glass over the display catches the light
    const glass = k.own(new THREE.MeshPhysicalMaterial({ color: '#ffffff', transparent: true, opacity: 0.1, roughness: 0.04, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.03, depthWrite: false }));
    const pane = k.decal(null, 49, -14, 321, 66, 30.3, { material: glass });
    pane.userData.ghost = true;
    k.box(blackPlastic(), -6.5, 6.5, 13, 18, -8, 68);
    const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(4.2, 15, 4.2), gold(), 4);
    const m4 = new THREE.Matrix4();
    DEFS.lcd1602.pins.forEach((p, i) => { posts.setMatrixAt(i, m4.makeTranslation(p.x, 25.5, p.y)); k.pin(p.id, p.x, 18, p.y, 'post'); });
    k.put(posts);
    let stamp;
    k.update = (p, s, now) => {
      const blink = s.model && s.model.blink ? Math.floor(now / 450) : 0;
      const key = s.stamp + ':' + blink + ':' + !!s.powered;
      if (stamp === key) return;
      stamp = key;
      const lit = s.powered && s.model && s.model.backlight;
      bg.color.set(!s.powered ? '#15203f' : lit ? '#1f49d8' : '#16255a');
      lcdCanvas(s.model, s.powered, cv);
      dots.needsUpdate = true;
    };
    k.animated = (s) => !!(s.model && s.model.blink);
    k.labelAt = [185, 44, -44];
  },

  oled(k, part) {
    const addr = '0x' + (Number(part.props.addr) || 60).toString(16).toUpperCase();
    for (const [x, z] of [[-18, 20], [78, 20], [-18, 110], [78, 110]]) k.cyl(steel(), x, z, 4, 0, 8, 12);
    k.slab(mat('#17325c', { rough: 0.42, clearcoat: 0.6, ccRough: 0.25 }), -26, -10, 86, 118, 8, 11, 5, 0.4);
    const silk = k.tex(112, 128, 5, (g) => {
      g.translate(26, 10);
      for (const [x, y] of [[-18, 20], [78, 20], [-18, 110], [78, 110]]) {
        g.fillStyle = '#c9b36a'; g.beginPath(); g.arc(x, y, 4.4, 0, 7); g.fill();
        g.fillStyle = '#0a0b0d'; g.beginPath(); g.arc(x, y, 2.4, 0, 7); g.fill();
      }
      ['GND', 'VCC', 'SCL', 'SDA'].forEach((t, i) => text(g, t, i * 20, 16, { color: '#cfdcf2', size: 5.6 }));
      text(g, 'SSD1306 · ' + addr, 30, 108, { color: '#8ea6cf', size: 5.6 });
    });
    k.decal(silk, -26, -10, 86, 118, 11.05, { rough: 0.5 });
    k.slab(mat('#030406', { rough: 0.06, clearcoat: 1, ccRough: 0.03 }), -22, 33, 82, 95, 11, 13.6, 2, 0.4);
    const cv = document.createElement('canvas');
    cv.width = 128; cv.height = 64;
    const dots = new THREE.CanvasTexture(cv);
    dots.colorSpace = THREE.SRGBColorSpace;
    dots.magFilter = THREE.NearestFilter;
    k.own(dots);
    const lit = k.own(new THREE.MeshBasicMaterial({ map: dots, transparent: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    const picture = k.decal(dots, -18, 40, 78, 88, 13.66, { material: lit });
    picture.visible = false;
    k.box(blackPlastic(), -7.5, 67.5, 11, 16, -6.5, 6.5);
    const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(4.2, 15, 4.2), gold(), 4);
    const m4 = new THREE.Matrix4();
    DEFS.oled.pins.forEach((p, i) => { posts.setMatrixAt(i, m4.makeTranslation(p.x, 23.5, p.y)); k.pin(p.id, p.x, 16, p.y, 'post'); });
    k.put(posts);
    let stamp;
    k.update = (p, s) => {
      const key = s.stamp + ':' + !!s.powered;
      if (stamp === key) return;
      stamp = key;
      const on = !!(s.model && s.powered);
      picture.visible = on;
      if (on) { oledCanvas(s.model, cv); dots.needsUpdate = true; }
    };
    k.labelAt = [30, 36, -8];
  },

  joystick(k) {
    for (const p of DEFS.joystick.pins) k.tube(tin(), [[p.x, -5, 0], [p.x, 9, 0], [p.x, 12.5, -4], [p.x, 13.2, -20]], 1.2, 14);
    k.slab(mat('#22262d', { rough: 0.42, clearcoat: 0.6, ccRough: 0.25 }), -20, -148, 100, -14, 12, 15, 5, 0.4);
    for (const [x, z] of [[-11, -139], [91, -139], [-11, -34], [91, -34]]) k.cyl(steel(), x, z, 3.6, 0, 12, 12);
    k.box(blackPlastic(), -6, 86, 15, 18, -24, -17);
    const silk = k.tex(120, 14, 6, (g) => {
      ['GND', '+5V', 'VRx', 'VRy', 'SW'].forEach((t, i) => text(g, t, 20 + i * 20, 9, { color: '#dfe4ea', size: 5.6 }));
    });
    k.decal(silk, -20, -40, 100, -26, 15.05, { rough: 0.5 });
    k.slab(tin(), 6, -122, 74, -54, 15, 36, 4, 1);
    const blue = mat('#2a5db3', { rough: 0.4, clearcoat: 0.4 });
    k.box(blue, 74, 88, 15, 34, -104, -70);
    k.box(blue, 23, 57, 15, 34, -54, -40);
    k.cyl(mat('#0c0d0f', { rough: 0.8 }), 40, -88, 22, 36, 36.6, 28);
    // the stick tilts about a point inside the housing
    const stick = k.sub('stick', () => {
      k.cyl(blackPlastic(), 0, 0, 5, 4, 26, 14);
      k.lathe(mat('#1c1d21', { rough: 0.55 }), 0, 0, [[0, 22], [9, 22], [20, 27], [26.5, 31], [27, 35], [24.5, 38.5], [12, 40], [0, 40]], 36);
      k.sub('press', () => { k.cyl(mat('#2b2d33', { rough: 0.7 }), 0, 0, 10, 39.6, 40.8, 24); });
    }, [40, 26, -88]);
    k.update = (p, s) => {
      stick.rotation.z = -(s.jx || 0) * 0.4;
      stick.rotation.x = (s.jy || 0) * 0.4;
      stick.position.y = s.pressed ? 23.5 : 26;
    };
    k.acts.stick = { x: 40, y: -88, h: 62 };
    k.labelAt = [40, 82, -88];
  },

  nmos(k) {
    for (const p of DEFS.nmos.pins) k.box(tin(), p.x - 2, p.x + 2, -5, 24, -1, 1);
    // the metal tab, with the hole for a heat sink
    const plate = new THREE.Shape();
    plate.moveTo(-16, 22); plate.lineTo(56, 22); plate.lineTo(56, 112); plate.lineTo(52, 116); plate.lineTo(-12, 116); plate.lineTo(-16, 112); plate.lineTo(-16, 22);
    const hole = new THREE.Path();
    hole.absarc(20, 98, 7.5, 0, Math.PI * 2, true);
    plate.holes.push(hole);
    const tab = new THREE.Mesh(new THREE.ExtrudeGeometry(plate, { depth: 5, bevelEnabled: false, curveSegments: 16 }), tin());
    tab.position.z = -17;
    k.put(tab);
    const body = k.own(new THREE.MeshStandardMaterial({ color: '#1c1d20', roughness: 0.42, emissive: new THREE.Color('#ff3408'), emissiveIntensity: 0 }));
    k.box(body, -16, 56, 22, 78, -12, 9);
    const face = k.tex(72, 56, 6, (g) => {
      text(g, DEFS.nmos.fet.model, 36, 28, { color: '#cfd4da', size: 9, weight: 700 });
      ['G', 'D', 'S'].forEach((t, i) => text(g, t, 16 + i * 20, 51, { color: '#9aa3ad', size: 6.4, weight: 700 }));
    });
    k.decalV(face, -16, 22, 56, 78, 9.06, { rough: 0.4 });
    const ember = k.glow('#ff5a1c', 20, 52, 4, 110);
    const fresh = new THREE.Color('#1c1d20'), charred = new THREE.Color('#3a2a22');
    k.update = (p, s) => {
      const h = s.burned ? 0 : heatLevel('nmos', s);
      body.color.copy(s.burned ? charred : fresh);
      body.emissiveIntensity = h * 0.9;
      ember.material.opacity = h * 0.4;
    };
    k.labelAt = [20, 128, -6];
  },

  diode(k) {
    k.tube(tin(), [[0, -5, 0], [0, 5, 0], [2.5, 7.5, 0], [77.5, 7.5, 0], [80, 5, 0], [80, -5, 0]], 1.3, 40);
    const epoxy = k.own(new THREE.MeshStandardMaterial({ color: '#1b1c1f', roughness: 0.4, emissive: new THREE.Color('#ff3408'), emissiveIntensity: 0 }));
    const body = k.lathe(epoxy, 0, 0, [[0, -20], [6.6, -20], [7.4, -19], [7.4, 19], [6.6, 20], [0, 20]], 24);
    body.rotation.z = -Math.PI / 2;
    body.position.set(40, 7.5, 0);
    // the ring marks the cathode
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(7.55, 7.55, 6, 24, 1, true), mat('#d3d7dc', { rough: 0.45 }));
    ring.rotation.z = -Math.PI / 2;
    ring.position.set(53, 7.5, 0);
    k.put(ring);
    const ember = k.glow('#ff5a1c', 40, 9, 0, 46);
    const fresh = new THREE.Color('#1b1c1f'), charred = new THREE.Color('#4a362c');
    k.update = (p, s) => {
      const h = s.burned ? 0 : heatLevel('diode', s);
      epoxy.color.copy(s.burned ? charred : fresh);
      epoxy.emissiveIntensity = h * 1.4;
      ember.material.opacity = h * 0.5;
    };
    k.labelAt = [40, 22, 0];
  },

  motor(k) {
    k.legs(DEFS.motor.pins, 5);
    const lead = (x, x2, color) => k.tube(mat(color, { rough: 0.5 }), [[x, 4, 0], [x, 9, -6], [(x + x2) / 2, 5, -18], [x2, 6, -30]], 1.7, 20);
    lead(0, -6, '#d12c2c'); lead(20, 26, '#17181b');
    // a round can with two flat sides, standing on its end cap
    const can = new THREE.Shape();
    can.moveTo(-24, -85.1); can.absarc(10, -64, 40, Math.PI + 0.556, -0.556, false);
    can.lineTo(44, -42.9); can.absarc(10, -64, 40, 0.556, Math.PI - 0.556, false); can.lineTo(-24, -85.1);
    k.cyl(mat('#efe9d6', { rough: 0.6 }), 10, -64, 33, 0, 10, 32);
    k.extrude(mat('#c9ced4', { metal: 1, rough: 0.32 }), can, 9, 70, 1.2);
    k.cyl(tin(), 10, -64, 11, 70, 75, 24);
    k.cyl(steel(), 10, -64, 2.4, 75, 96, 12);
    const blade = new THREE.Shape();
    blade.moveTo(0, 0); blade.bezierCurveTo(10, -16, 36, -14, 48, -2); blade.bezierCurveTo(38, 6, 12, 6, 0, 0);
    const yellow = mat('#f2b233', { rough: 0.45 });
    const prop = k.sub(null, () => {
      for (const turn of [0, Math.PI]) {
        k.extrude(yellow, blade, 88, 90, 0.4).rotation.y = turn;
      }
      k.cyl(mat('#d99a1e', { rough: 0.45 }), 0, 0, 6.5, 85, 93, 20);
    }, [10, 0, -64]);
    const haze = k.own(new THREE.MeshBasicMaterial({ color: '#f2b233', transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
    const disc = k.cyl(haze, 10, -64, 48, 88.6, 89.4, 40);
    disc.userData.ghost = true;
    disc.raycast = () => {};
    k.update = (p, s) => {
      const fast = Math.min(1, Math.abs(s.rpm || 0) / 9000);
      prop.rotation.y = -(s.spin || 0) * Math.PI * 2;
      haze.opacity = fast * 0.28;
    };
    k.animated = (s) => Math.abs(s.rpm || 0) > 5;
    k.labelAt = [10, 112, -64];
  },

  relay(k) {
    const def = DEFS.relay;
    for (const p of def.pins.slice(0, 3)) k.tube(tin(), [[p.x, -5, 0], [p.x, 9, 0], [p.x, 12.5, -4], [p.x, 13.2, -20]], 1.2, 14);
    k.slab(mat('#262a31', { rough: 0.42, clearcoat: 0.6, ccRough: 0.25 }), -32, -164, 72, -12, 12, 15, 5, 0.4);
    for (const [x, z] of [[-24, -116], [64, -116], [-24, -22], [64, -22]]) k.cyl(steel(), x, z, 3.2, 0, 12, 12);
    k.box(blackPlastic(), -6, 46, 15, 18, -23, -16);
    const silk = k.tex(104, 152, 6, (g) => {
      g.translate(32, 164);
      ['GND', 'VCC', 'IN'].forEach((t, i) => text(g, t, i * 20, -27, { color: '#dfe4ea', size: 5.6 }));
      [['NO', -20], ['COM', 20], ['NC', 60]].forEach(([t, x]) => text(g, t, x, -114, { color: '#dfe4ea', size: 5.6 }));
    });
    k.decal(silk, -32, -164, 72, -12, 15.05, { rough: 0.5 });
    // the screw terminals
    k.box(mat('#2f8a4e', { rough: 0.5 }), -30, 70, 15, 40, -158, -122);
    for (const p of def.pins.filter((q) => q.screw)) {
      k.cyl(steel(), p.x, p.y, 7.5, 40, 41.4, 20);
      k.box(mat('#555b63', { rough: 0.6 }), p.x - 5.5, p.x + 5.5, 41.3, 41.7, p.y - 0.9, p.y + 0.9);
      k.pin(p.id, p.x, 40, p.y, 'hole');
    }
    k.slab(mat('#2c6fd6', { rough: 0.35, clearcoat: 0.5 }), -12, -108, 52, -50, 15, 64, 3, 1.2);
    // on the lid: where the contact rests
    const lid = (toX) => k.tex(64, 58, 6, (g) => {
      g.translate(12, 108);
      g.strokeStyle = g.fillStyle = '#e8f0ff'; g.lineWidth = 1.6; g.lineCap = 'round';
      for (const [x, y] of [[4, -92], [20, -62], [36, -92]]) { g.beginPath(); g.arc(x, y, 2.6, 0, 7); g.fill(); }
      g.beginPath(); g.moveTo(20, -62); g.lineTo(toX, -88); g.stroke();
    });
    const off = k.decal(lid(34), -12, -108, 52, -50, 64.05, { rough: 0.4 });
    const on = k.decal(lid(6), -12, -108, 52, -50, 64.05, { rough: 0.4 });
    k.box(chip(), -26, -12, 15, 19, -44, -35);
    const lamp = emissive(k, '#5a1f1a', { emissive: '#ff4a3a', rough: 0.3 });
    k.box(lamp, 54, 62, 15, 18, -41, -35);
    const halo = k.glow('#ff4a3a', 58, 20, -38, 34);
    k.update = (p, s) => {
      on.visible = !!s.on; off.visible = !s.on;
      lamp.emissiveIntensity = s.on ? 2.4 : 0;
      halo.material.opacity = s.on ? 0.7 : 0;
    };
    k.labelAt = [20, 78, -80];
  },

  battery(k, part) {
    const b = BATTERIES[part.props.volts] || BATTERIES[6];
    const rows = b.cells > 4 ? 2 : 1, cols = b.cells / rows;
    const w = 104 / cols, len = 104 / rows, r = Math.min(13, w / 2 - 2);
    k.legs(DEFS.battery.pins, 5);
    const lead = (x, x2, color) => k.tube(mat(color, { rough: 0.5 }), [[x, 4, 0], [x, 9, -5], [(x + x2) / 2, 5, -13], [x2, 8, -22]], 1.7, 20);
    lead(0, -14, '#d12c2c'); lead(20, 34, '#17181b');
    // the holder: a tray with a wall around it
    const black = blackPlastic();
    k.slab(black, -48, -136, 68, -20, 0, 4, 6, 0.6);
    const wall = r + 6;
    k.box(black, -48, -44, 3, wall, -134, -22); k.box(black, 64, 68, 3, wall, -134, -22);
    k.box(black, -46, 66, 3, wall, -136, -132); k.box(black, -46, 66, 3, wall, -24, -20);
    if (rows === 2) k.box(black, -44, 64, 3, wall, -80, -76);
    const jacket = mat('#23262b', { rough: 0.35, clearcoat: 0.5 }), band = mat('#c98a2b', { metal: 0.6, rough: 0.3 });
    for (let row = 0; row < rows; row++) {
      for (let c = 0; c < cols; c++) {
        const x = -42 + (c + 0.5) * w, z0 = -130 + row * len + 5, z1 = -130 + (row + 1) * len - 5, up = (row + c) % 2 === 0;
        const cut = up ? z0 + (z1 - z0) * 0.28 : z1 - (z1 - z0) * 0.28;
        k.cylZ(jacket, x, 4 + r, r, up ? cut : z0, up ? z1 : cut);
        k.cylZ(band, x, 4 + r, r, up ? z0 : cut, up ? cut : z1);
        k.cylZ(steel(), x, 4 + r, 3.6, up ? z0 - 2.5 : z1, up ? z0 : z1 + 2.5, 12);
      }
    }
    k.labelAt = [10, r * 2 + 22, -78];
  },

  nrf24(k) {
    const def = DEFS.nrf24;
    k.slab(mat('#15171b', { rough: 0.4, clearcoat: 0.6, ccRough: 0.25 }), -70, -138, 10, 16, 2, 4.8, 3, 0.4);
    const silk = k.tex(80, 154, 6, (g) => {
      g.translate(70, 138);
      g.strokeStyle = '#d8b24a'; g.lineWidth = 2.6; g.lineJoin = 'round';
      g.beginPath();
      antennaPoints(-63, -131, 3, -104).forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.stroke();
      g.fillStyle = '#8a6a3c';
      for (const [x, y, w, h] of [[-62, -92, 8, 4.6], [-62, -80, 8, 4.6], [-36, -96, 4.6, 8], [-26, -50, 8, 4.6], [-60, -52, 4.6, 8]]) g.fillRect(x, y, w, h);
      for (const p of def.pins) text(g, p.id, p.x, p.y ? -30 : 13.6, { color: '#cfd4da', size: 4.7 });
    });
    k.decal(silk, -70, -138, 10, 16, 4.85, { rough: 0.45 });
    k.box(chip(), -46, -20, 4.8, 7.4, -84, -58);
    k.slab(steel(), -10, -90, 3, -56, 4.8, 9.4, 5, 1);
    // a header of two rows; a wire plugs onto each pin from above
    k.box(blackPlastic(), -67.5, 7.5, 4.8, 9.8, -27.5, 7.5);
    const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(4.2, 15, 4.2), gold(), def.pins.length);
    const m4 = new THREE.Matrix4();
    def.pins.forEach((p, i) => { posts.setMatrixAt(i, m4.makeTranslation(p.x, 17.3, p.y)); k.pin(p.id, p.x, 9.8, p.y, 'post'); });
    k.put(posts);
    // a flash over the antenna for every packet
    const flash = k.glow('#7fd0ff', -30, 16, -118, 80);
    let seen = 0, showUntil = 0;
    k.update = (p, s, now) => {
      const stamp = s.radio ? s.radio.stamp : 0;
      if (stamp !== seen) { if (stamp > seen) showUntil = now + 160; seen = stamp; }
      flash.material.opacity = now < showUntil ? 0.75 : 0;
    };
    k.animated = () => performance.now() < showUntil;
    k.labelAt = [-30, 30, -70];
  },

  router(k) {
    const white = mat('#eef0f2', { rough: 0.45, clearcoat: 0.3 }), grey = mat('#d9dde2', { rough: 0.6 });
    k.slab(white, -106, -50, 106, 36, 2, 26, 12, 2);
    k.slab(grey, -98, -42, 98, -4, 26, 27.2, 7, 0.4);
    for (const x of [-98, 98]) for (const z of [-40, 26]) k.cyl(blackPlastic(), x * 0.92, z, 5, 0, 2.4, 14);
    // two antennas on hinges at the back, standing up
    const black = blackPlastic();
    for (const x of [-74, 74]) {
      k.box(black, x - 8, x + 8, 8, 22, -58, -48);
      k.cyl(black, x, -54, 4.6, 20, 118, 14, 3.4);
    }
    // the lights on the top
    const lamps = [-70, -42, -14, 14].map((x) => {
      const m = emissive(k, '#3ddc84', { rough: 0.3 });
      k.cyl(m, x, 12, 3.4, 26, 27.4, 14);
      return m;
    });
    lamps[3].color.set('#ffb454'); lamps[3].emissive.set('#ffb454');
    const print = k.tex(212, 86, 4, (g) => {
      g.translate(106, 50);
      ['PWR', '2.4G', '5G', 'LAN'].forEach((t, i) => text(g, t, -70 + i * 28, 24, { color: '#7c858f', size: 5.6 }));
      text(g, 'WiFi', 84, 17, { color: '#8a929b', size: 8 });
    });
    k.decal(print, -106, -50, 106, 36, 26.1, { rough: 0.5 });
    const flash = k.glow('#7fd0ff', 0, 126, -54, 120);
    let seen = 0, showUntil = 0;
    k.update = (p, s, now) => {
      if (s.stamp !== seen) { if (s.stamp > seen) showUntil = now + 140; seen = s.stamp; }
      const busy = now < showUntil;
      flash.material.opacity = busy ? 0.55 : 0;
      const level = [s.on ? 1 : 0, s.on && s.bands.includes(2) ? (busy && Math.floor(now / 70) % 2 ? 0.35 : 1) : 0, s.on && s.bands.includes(5) ? (busy && Math.floor(now / 70) % 2 ? 0.35 : 1) : 0, s.on ? 1 : 0];
      lamps.forEach((m, i) => { m.emissiveIntensity = 0.05 + level[i] * 1.6; });
    };
    k.animated = () => performance.now() < showUntil;
    k.labelAt = [0, 60, 20];
  },
};

// Properties that change a part's shape or printing. Anything else is handled by update().
const SHAPE_PROPS = {
  led: ['color'], resistor: ['ohms'], capacitor: ['nf'], elcap: ['nf'], button: ['color'], neopixel: ['pixels'], lcd1602: ['addr'], oled: ['addr'], battery: ['volts'],
};

function shapeKey(part) {
  const keys = SHAPE_PROPS[part.type] || [];
  return part.type + '|' + keys.map((key) => part.props[key]).join('|');
}

// How high a part stands over each spot of its footprint, in its own coordinates, on a grid
// of TOP_CELL units. The bench leads cables over whatever is in their way with it. Every
// mesh counts as the box around it; one turned around the vertical counts as a cylinder.
const TOP_CELL = 4, TOP_PAD = 3.5;
const ROUND = new Set(['LatheGeometry', 'CylinderGeometry', 'SphereGeometry', 'CircleGeometry']);

function solids(group) {
  const out = [], m4 = new THREE.Matrix4(), b = new THREE.Box3();
  const add = (o, m) => {
    b.copy(o.geometry.boundingBox).applyMatrix4(m);
    if (b.max.y < 1.5) return;
    const e = m.elements;
    out.push({
      x0: b.min.x, x1: b.max.x, z0: b.min.z, z1: b.max.z, y0: b.min.y, y1: b.max.y,
      round: ROUND.has(o.geometry.type) && Math.abs(e[4]) < 1e-3 && Math.abs(e[6]) < 1e-3,
    });
  };
  group.traverse((o) => {
    if (!(o.isMesh || o.isInstancedMesh) || o.userData.ghost) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    if (o.isInstancedMesh) for (let i = 0; i < o.count; i++) { o.getMatrixAt(i, m4); add(o, m4.premultiply(o.matrixWorld)); }
    else add(o, o.matrixWorld);
  });
  return out;
}

// True if the solid covers the spot (x, z), reaching `pad` beyond its own outline.
function covers(s, x, z, pad) {
  if (x < s.x0 - pad || x > s.x1 + pad || z < s.z0 - pad || z > s.z1 + pad) return false;
  if (!s.round) return true;
  const rx = (s.x1 - s.x0) / 2 + pad, rz = (s.z1 - s.z0) / 2 + pad;
  const dx = (x - (s.x0 + s.x1) / 2) / rx, dz = (z - (s.z0 + s.z1) / 2) / rz;
  return dx * dx + dz * dz <= 1;
}

function heightMap(list, box) {
  const x0 = box.min.x - TOP_PAD - TOP_CELL, z0 = box.min.z - TOP_PAD - TOP_CELL;
  const cols = Math.ceil((box.max.x + TOP_PAD - x0) / TOP_CELL) + 2, rows = Math.ceil((box.max.z + TOP_PAD - z0) / TOP_CELL) + 2;
  const data = new Float32Array(cols * rows);
  for (const s of list) {
    const i0 = Math.max(0, Math.floor((s.x0 - TOP_PAD - x0) / TOP_CELL)), i1 = Math.min(cols - 1, Math.ceil((s.x1 + TOP_PAD - x0) / TOP_CELL));
    const j0 = Math.max(0, Math.floor((s.z0 - TOP_PAD - z0) / TOP_CELL)), j1 = Math.min(rows - 1, Math.ceil((s.z1 + TOP_PAD - z0) / TOP_CELL));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      if (data[j * cols + i] >= s.y1 || !covers(s, x0 + (i + 0.5) * TOP_CELL, z0 + (j + 0.5) * TOP_CELL, TOP_PAD)) continue;
      data[j * cols + i] = s.y1;
    }
  }
  return { x0, z0, cols, rows, cell: TOP_CELL, data };
}

// A pin that sits under the body of its part has no room for the plug of a wire. Such a
// plug goes into the next free spot one hole further on, as it would on a breadboard.
function plugSpots(k, def, list, box) {
  // leads are thin, and a plug slides over them: only something broad is in the way
  const bodies = list.filter((s) => Math.min(s.x1 - s.x0, s.z1 - s.z0) > 5);
  const blocked = (x, z, pad = 2.5) => bodies.some((s) => s.y0 < 12 && s.y1 > 3 && covers(s, x, z, pad));
  for (const p of def.pins) {
    const pin = k.pins[p.id];
    if (!pin || !pin.auto || !blocked(pin.x, pin.z)) continue;
    // first the side where the body ends soonest, front before back
    const front = box.max.z - pin.z <= pin.z - box.min.z ? 1 : -1, right = box.max.x - pin.x <= pin.x - box.min.x ? 1 : -1;
    for (const n of [1, 2, 3]) {
      const spot = [[0, front], [0, -front], [right, 0], [-right, 0]].map(([dx, dz]) => ({ x: pin.x + dx * n * PITCH, z: pin.z + dz * n * PITCH }))
        .find((c) => !blocked(c.x, c.z, 4.5) && !def.pins.some((q) => Math.abs(q.x - c.x) < 1 && Math.abs(q.y - c.z) < 1));
      if (spot) { pin.plug = spot; break; }
    }
  }
}

// Builds the model of one part.
function buildPart(part) {
  const k = new Kit(part.type);
  BUILD[part.type](k, part);
  const def = DEFS[part.type];
  if (!k.pinFn) {
    for (const p of def.pins) if (!k.pins[p.id]) { k.pin(p.id, p.x, 0, p.y, 'leg'); k.pins[p.id].auto = true; }
  }
  k.group.traverse((o) => {
    if (o.isMesh || o.isInstancedMesh) {
      const ghost = !!o.userData.ghost;
      o.castShadow = !ghost && !o.userData.flat;
      o.receiveShadow = !ghost;
    }
  });
  // every mesh knows which part and which control it belongs to
  const tag = (o, act) => {
    const a = o.userData.act || act;
    o.userData.part = part.id;
    if (a) o.userData.act = a;
    for (const c of o.children) tag(c, a);
  };
  tag(k.group, null);
  const box = new THREE.Box3();
  k.group.updateMatrixWorld(true);
  k.group.traverse((o) => {
    if ((o.isMesh || o.isInstancedMesh) && !o.userData.ghost) {
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      if (o.isInstancedMesh) { o.computeBoundingBox(); box.union(o.boundingBox.clone().applyMatrix4(o.matrixWorld)); }
      else box.union(o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld));
    }
  });
  box.min.y = Math.max(box.min.y, 0);
  const list = solids(k.group);
  if (!k.pinFn) plugSpots(k, def, list, box);
  return {
    group: k.group,
    box,
    top: heightMap(list, box),
    pinLocal: k.pinFn || ((id) => k.pins[id] || null),
    update: k.update,
    animated: k.animated || null,
    acts: k.acts,
    labelAt: k.labelAt || [(box.min.x + box.max.x) / 2, box.max.y + 8, (box.min.z + box.max.z) / 2],
    dispose() {
      k.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
      for (const x of k.owned) x.dispose();
    },
  };
}

// Both small transistors: a TO-92 case, flat side to the front.
for (const type of ['npn', 'pnp']) {
  const o = DEFS[type].bjt;
  BUILD[type] = (k) => {
    k.tube(tin(), [[0, -5, 0], [0, 9, 0], [11, 19, 0], [11, 26, 0]], 1.15, 14);
    k.tube(tin(), [[20, -5, 0], [20, 26, 0]], 1.15, 6);
    k.tube(tin(), [[40, -5, 0], [40, 9, 0], [29, 19, 0], [29, 26, 0]], 1.15, 14);
    const epoxy = k.own(new THREE.MeshStandardMaterial({ color: '#1c1d20', roughness: 0.42, emissive: new THREE.Color('#ff3408'), emissiveIntensity: 0 }));
    const outline = new THREE.Shape();
    outline.moveTo(2.8, 6); outline.lineTo(37.2, 6); outline.absarc(20, -2, 19, 0.435, Math.PI - 0.435, true); outline.lineTo(2.8, 6);
    k.extrude(epoxy, outline, 22, 52, 0.8);
    const face = k.tex(34, 30, 8, (g) => {
      text(g, o.model, 17, 13, { color: '#cfd4da', size: 6.6, weight: 700 });
      text(g, o.pnp ? 'PNP' : 'NPN', 17, 23, { color: '#9aa3ad', size: 6, weight: 700 });
    });
    k.decalV(face, 3, 22, 37, 52, 6.06, { rough: 0.4 });
    const names = k.tex(60, 10, 8, (g) => { ['E', 'B', 'C'].forEach((t, i) => text(g, t, 10 + i * 20, 8, { color: '#8a8f96', size: 8, weight: 700 })); });
    k.decal(names, -10, 4, 50, 14, 0.5);
    const ember = k.glow('#ff5a1c', 20, 38, 3, 60);
    const fresh = new THREE.Color('#1c1d20'), charred = new THREE.Color('#4a362c');
    k.update = (p, s) => {
      const h = s.burned ? 0 : heatLevel(type, s);
      epoxy.color.copy(s.burned ? charred : fresh);
      epoxy.emissiveIntensity = h * 1.2;
      ember.material.opacity = h * 0.45;
    };
    k.labelAt = [20, 64, 0];
  };
}

for (const b of BOARD_LIST) if (b.geo) BUILD[b.type] = devkitC(b);

PG.models3d = { BOARD_TOP, mat, shapeKey, buildPart };
})(globalThis.PG = globalThis.PG || {});
