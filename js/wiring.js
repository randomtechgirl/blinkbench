// wiring.js
// The wiring list and the parts list of a bench, for building the circuit with real parts.
// Both are worked out from the model alone, parts and wires, so they are there whether a
// sketch runs or not.
//
//   lists(parts, wires)   -> { parts, wires, nets, loose, alone, seats, notes }
//   text(parts, wires)    -> the same as plain text, for a file or a chat
//   html(parts, wires)    -> the same for the page
//
// What is joined is found the way the simulator finds it: the links inside a part, a leg
// that sits in a breadboard hole, and the wires. The breadboard itself is left out of the
// list: two legs in one row are simply two ends that are joined.

(function (PG) {
'use strict';

const { DEFS, pinKey, pinPos, toLocal, designators, isBoardPart, describeHole } = PG.parts;

const COLOR_NAMES = { red: 'red', black: 'black', yellow: 'yellow', green: 'green', blue: 'blue', orange: 'orange', purple: 'purple', white: 'white' };

// The properties that matter when a part is bought or set up, and how each one reads.
const option = (def, key, v) => { const o = def.props[key].options; return o && o[v] !== undefined ? String(o[v]) : String(v); };
const WORTH = {
  led: { color: (v, d) => option(d, 'color', v).toLowerCase() },
  resistor: { ohms: (v, d) => option(d, 'ohms', v) },
  capacitor: { nf: (v, d) => option(d, 'nf', v) },
  elcap: { nf: (v, d) => option(d, 'nf', v) },
  button: { latch: (v) => (v ? 'latching' : '') },
  pot: { ohms: (v, d) => option(d, 'ohms', v) },
  buzzer: { kind: (v) => v },
  neopixel: { pixels: (v) => `${v} LEDs` },
  strip: { pixels: (v) => `${v} LEDs` },
  neomatrix: { layout: (v) => (v === 'zigzag' ? 'LEDs in a zigzag' : 'LEDs row by row') },
  lcd1602: { addr: (v, d) => 'I2C address ' + option(d, 'addr', v) },
  oled: { addr: (v, d) => 'I2C address ' + option(d, 'addr', v) },
  bme280: { addr: (v, d) => 'I2C address ' + option(d, 'addr', v) },
  sevenseg: { color: (v, d) => option(d, 'color', v).toLowerCase(), common: (v) => 'common ' + v },
  irremote: { protocol: (v, d) => option(d, 'protocol', v) },
  l298n: { jumpers: (v) => (v ? '' : 'jumpers on ENA and ENB taken off') },
  relay: { trigger: (v, d) => 'switches on when IN is ' + option(d, 'trigger', v) },
  battery: { volts: (v, d) => option(d, 'volts', v) },
};

// A note lies on the bench and is no part of the circuit.
const isNote = (part) => part.type === 'note' || !!DEFS[part.type].note;

// "Anode (+)" -> "anode (+)", but SDA and VCC stay as they are.
const lower = (s) => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

// What a pin is called: "ESP1 GPIO4 (D4)", "R1 lead 1".
function pinName(part, pinId, labels) {
  const def = DEFS[part.type], name = labels[part.id] || def.name;
  if (isBoardPart(part)) {
    const h = def.board.PIN_BY_ID[pinId];
    if (!h) return `${name} ${pinId}`;
    if (h.kind !== 'gpio') return `${name} ${h.label}`;
    return `${name} GPIO${h.gpio}${/^(IO)?\d+$/.test(h.label) ? '' : ` (${h.label})`}`;
  }
  if (def.isBoard) return holeName(pinId);
  const pin = def.pinMap[pinId];
  return `${name} ${lower(pin && pin.label ? pin.label : pinId)}`;
}

// A hole of a breadboard: "hole e12", "the top + rail".
function holeName(hole) {
  const d = describeHole(hole);
  const title = d && d.title ? d.title : String(hole);
  return /rail$/.test(title) ? 'the ' + lower(title) : lower(title);
}

// "2 black wires", "yellow wire"
function wireWords(colors) {
  const count = {};
  for (const c of colors) count[c] = (count[c] || 0) + 1;
  const list = Object.entries(count).map(([c, n]) => (n === 1 ? COLOR_NAMES[c] || c : `${n} ${COLOR_NAMES[c] || c}`));
  if (!list.length) return '';
  const words = list.length > 1 ? list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1] : list[0];
  return `${words} ${colors.length === 1 ? 'wire' : 'wires'}`;
}

function lists(parts, wires) {
  parts = parts.filter((p) => DEFS[p.type]);
  const labels = designators(parts);
  const byId = new Map(parts.map((p) => [p.id, p]));
  const circuit = parts.filter((p) => !isNote(p));
  const breadboards = circuit.filter((p) => DEFS[p.type].isBoard);

  // ---- what is joined: a union of the pins, as the simulator joins them
  const up = new Map();
  const find = (k) => { let r = k; while (up.has(r) && up.get(r) !== r) r = up.get(r); up.set(k, r); return r; };
  const join = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) up.set(ra, rb); };
  const ends = [];                 // the pins of parts that something is on: { part, pin, key, by: 'wire' | 'hole', color?, hole? }
  const seatOf = new Map();        // part id -> [{ pin, bb, hole }]
  for (const part of circuit) {
    const def = DEFS[part.type];
    for (const [a, b] of def.links || []) join(pinKey(part, a), pinKey(part, b));
    if (def.isBoard) continue;
    for (const bb of breadboards) {
      const bdef = DEFS[bb.type];
      for (const pin of def.pins) {
        const w = pinPos(part, pin), l = toLocal(bb, w.x, w.y);
        const hole = bdef.holeAt(l.x, l.y);
        if (!hole) continue;
        join(pinKey(part, pin.id), pinKey(bb, hole));
        ends.push({ part, pin: pin.id, key: pinKey(part, pin.id), by: 'hole', bb, hole });
        if (!seatOf.has(part.id)) seatOf.set(part.id, []);
        seatOf.get(part.id).push({ pin: pin.id, bb, hole });
      }
    }
  }
  const real = [];                 // the wires whose two ends exist
  for (const w of wires) {
    const pa = byId.get(w.from.part), pb = byId.get(w.to.part);
    if (!pa || !pb || isNote(pa) || isNote(pb)) continue;
    const ka = pinKey(pa, w.from.pin), kb = pinKey(pb, w.to.pin);
    join(ka, kb);
    real.push({ w, pa, pb, ka, kb });
    if (!DEFS[pa.type].isBoard) ends.push({ part: pa, pin: w.from.pin, key: ka, by: 'wire', color: w.color });
    if (!DEFS[pb.type].isBoard) ends.push({ part: pb, pin: w.to.pin, key: kb, by: 'wire', color: w.color });
  }

  // ---- the nets: every group of ends that is joined
  const groups = new Map();
  for (const e of ends) {
    const root = find(e.key);
    if (!groups.has(root)) groups.set(root, { ends: new Map(), wires: [], holes: false });
    const g = groups.get(root);
    const name = pinName(e.part, e.pin, labels);
    // two legs of a part that are one inside (both GND pins of a board, the two legs on one
    // side of a button) are one end when they are in use together
    if (!g.ends.has(name)) g.ends.set(name, { name, part: e.part, pin: e.pin, colors: [] });
    if (e.by === 'wire') g.ends.get(name).colors.push(e.color);
    else g.holes = true;
  }
  for (const r of real) {
    const g = groups.get(find(r.ka));
    if (g) g.wires.push(r.w.color);
  }

  const boards = circuit.filter(isBoardPart);
  const nets = [], loose = [], joined = new Set();
  for (const [root, g] of groups) {
    // the pins of a board first, then the parts in the order they came onto the bench
    const order = (e) => (isBoardPart(e.part) ? 0 : 1e6) + circuit.indexOf(e.part);
    const list = [...g.ends.values()].sort((a, b) => order(a) - order(b));
    // what the net is: ground, a supply, or the GPIO that drives it
    const kinds = new Set(), gpios = [];
    for (const e of list) {
      if (isBoardPart(e.part)) {
        const h = DEFS[e.part.type].board.PIN_BY_ID[e.pin];
        if (h && h.kind === 'gpio') gpios.push({ board: e.part, gpio: h.gpio });
        else if (h && (h.kind === 'gnd' || h.kind === '3v3' || h.kind === 'vin')) kinds.add(h.kind + '|' + e.part.id);
      } else if (e.part.type === 'battery') kinds.add((e.pin === 'P' ? 'bat+' : 'bat-') + '|' + e.part.id);
    }
    const names = [...kinds].map((k) => {
      const [kind, id] = k.split('|');
      const which = boards.length > 1 || kind.startsWith('bat') ? ` of ${labels[id]}` : '';
      return { gnd: 'Ground', '3v3': '3.3 V', vin: '5 V', 'bat+': 'Battery plus', 'bat-': 'Battery minus' }[kind] + which;
    });
    const rank = kinds.size ? Math.min(...[...kinds].map((k) => ['gnd', '3v3', 'vin', 'bat+', 'bat-'].indexOf(k.split('|')[0]))) : gpios.length ? 10 + boards.indexOf(gpios[0].board) + gpios[0].gpio / 100 : 100;
    if (list.length < 2) {
      // one end alone: worth a word only when a wire leads away from it to nowhere
      const e = list[0];
      if (e.colors.length) {
        const far = real.find((r) => (r.ka === pinKey(e.part, e.pin) && DEFS[r.pb.type].isBoard) || (r.kb === pinKey(e.part, e.pin) && DEFS[r.pa.type].isBoard));
        const where = far ? (DEFS[far.pb.type].isBoard ? pinName(far.pb, far.w.to.pin, labels) : pinName(far.pa, far.w.from.pin, labels)) : '';
        loose.push({ end: e.name, color: e.colors[0], where });
      }
      continue;
    }
    for (const e of list) joined.add(e.part.id);
    nets.push({ name: [...new Set(names)].join(' and '), short: kinds.size > 1 && [...kinds].some((k) => k.startsWith('gnd')) && [...kinds].some((k) => /^(3v3|vin|bat\+)/.test(k)),
      ends: list.map((e) => ({ name: e.name, wire: wireWords(e.colors) })), wires: g.wires, holes: g.holes, rank, root });
  }
  nets.sort((a, b) => a.rank - b.rank || a.ends[0].name.localeCompare(b.ends[0].name, 'en', { numeric: true }));

  // ---- the parts: how many of what
  const rows = new Map();
  for (const part of circuit) {
    const def = DEFS[part.type];
    const worth = WORTH[part.type] || {};
    const says = Object.entries(worth).map(([key, write]) => (def.props && def.props[key] ? write(part.props && part.props[key] !== undefined ? part.props[key] : def.props[key].def, def) : '')).filter(Boolean);
    const what = def.name + (says.length ? ', ' + says.join(', ') : '');
    if (!rows.has(what)) rows.set(what, { what, names: [] });
    rows.get(what).names.push(labels[part.id]);
  }
  const partRows = [...rows.values()].map((r) => ({ count: r.names.length, what: r.what, names: r.names }));

  // a part with legs of which none is joined to another part
  const alone = circuit.filter((p) => !DEFS[p.type].isBoard && !isBoardPart(p) && DEFS[p.type].pins.length && !joined.has(p.id)).map((p) => labels[p.id]);

  // where the legs and the wire ends sit on a breadboard, for building it the same way
  const seats = [];
  for (const part of circuit) {
    const list = seatOf.get(part.id);
    if (list) seats.push({ name: labels[part.id], bb: labels[list[0].bb.id], pins: list.map((s) => ({ pin: isBoardPart(part) ? pinName(part, s.pin, labels).slice(labels[part.id].length + 1) : lower(String((DEFS[part.type].pinMap[s.pin] || {}).label || s.pin)), hole: holeName(s.hole).replace(/^hole /, '') })) });
  }
  const holeWires = [];
  for (const r of real) {
    const a = DEFS[r.pa.type].isBoard, b = DEFS[r.pb.type].isBoard;
    if (!a && !b) continue;
    const side = (part, pin, hole) => (hole ? holeName(pin) + (breadboards.length > 1 ? ` of ${labels[part.id]}` : '') : pinName(part, pin, labels));
    holeWires.push({ color: COLOR_NAMES[r.w.color] || r.w.color, from: side(r.pa, r.w.from.pin, a), to: side(r.pb, r.w.to.pin, b) });
  }

  // what a note says: its text property, whatever that is called
  const noteText = (p) => {
    const props = p.props || {}, spec = DEFS[p.type].props || {};
    const key = ['text', 'note'].find((k) => k in props) || Object.keys(spec).find((k) => /^text/.test(spec[k].kind || ''));
    return String((key && props[key]) || '').trim();
  };
  const notes = parts.filter(isNote).map(noteText).filter(Boolean);
  return { parts: partRows, wires: real.map((r) => r.w.color), nets, loose, alone, seats, holeWires, notes, several: breadboards.length > 1 };
}

// What a net is called. One of two ends needs no name unless it is ground or a supply.
function netTitle(net) {
  if (net.ends.length === 2 && (!net.name || (/^Battery/.test(net.name) && !net.short))) return null;
  return (net.name || 'Joined together') + (net.short ? ' (these should never be joined: a short circuit)' : '');
}
const netHow = (net) => (net.wires.length ? wireWords(net.wires) : 'same breadboard row') + (net.wires.length && net.holes ? ', over the breadboard' : '');

const looseLine = (l) => `A ${COLOR_NAMES[l.color] || l.color} wire from ${l.end} ends ${l.where ? `in ${l.where}, ` : ''}where nothing else is.`;

function text(parts, wires, title) {
  const L = lists(parts, wires);
  const out = [];
  const head = (s) => { if (out.length) out.push(''); out.push(s, '-'.repeat(s.length)); };
  out.push(title || 'Wiring list', '');
  out.push('Parts', '-----');
  const w = Math.max(0, ...L.parts.map((r) => `${r.count} x ${r.what}`.length));
  for (const r of L.parts) out.push(`${`${r.count} x ${r.what}`.padEnd(w)}   ${r.names.join(', ')}`);
  if (L.wires.length) out.push(`${L.wires.length} jumper ${L.wires.length === 1 ? 'wire' : 'wires'}: ${wireWords(L.wires).replace(/ wires?$/, '')}`);

  head('Connections');
  if (!L.nets.length) out.push('Nothing is connected yet.');
  const pair = (n) => `${netTitle(n) ? netTitle(n) + ': ' : ''}${n.ends[0].name} -- ${n.ends[1].name}`;
  const pw = Math.max(0, ...L.nets.filter((n) => n.ends.length === 2).map((n) => pair(n).length));
  let lastBlock = false;
  for (const n of L.nets) {
    if (n.ends.length === 2) {
      if (lastBlock) out.push('');
      out.push(`${pair(n).padEnd(pw)}   ${netHow(n)}`);
      lastBlock = false;
    } else {
      if (out[out.length - 1] !== '' && out[out.length - 1][0] !== '-') out.push('');
      out.push(`${netTitle(n)}: ${n.ends.length} ends, ${netHow(n)}`);
      const ew = Math.max(...n.ends.map((e) => e.name.length));
      for (const e of n.ends) out.push(`  ${e.wire ? e.name.padEnd(ew) + '   ' + e.wire : e.name}`);
      lastBlock = true;
    }
  }
  const remarks = [];
  if (L.alone.length) remarks.push(`Not connected to anything: ${L.alone.join(', ')}`);
  for (const l of L.loose) remarks.push(looseLine(l));
  if (remarks.length) out.push('', ...remarks);

  if (L.seats.length || L.holeWires.length) {
    head('On the breadboard');
    const sw = Math.max(0, ...L.seats.map((s) => s.name.length), ...L.holeWires.map((h) => h.color.length + 5));
    for (const s of L.seats) {
      // a chip with many legs takes more than one line
      const words = s.pins.map((p, i) => `${p.pin} in ${p.hole}${i < s.pins.length - 1 ? ',' : L.several ? ` of ${s.bb}` : ''}`);
      let line = s.name.padEnd(sw) + '  ';
      for (const word of words) {
        if (line.length + word.length + 1 > 92 && line.trim().length > s.name.length) { out.push(line); line = ' '.repeat(sw + 2); }
        line += ' ' + word;
      }
      out.push(line);
    }
    for (const h of L.holeWires) out.push(`${`${h.color} wire`.padEnd(sw)}   ${h.from} to ${h.to}`);
  }
  if (L.notes.length) {
    head('Notes on the bench');
    for (const n of L.notes) out.push('- ' + n.replace(/\s*\n\s*/g, ' '));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function html(parts, wires) {
  const L = lists(parts, wires);
  let h = '<h3>Parts</h3><table class="wl"><tbody>';
  for (const r of L.parts) h += `<tr><td class="n">${r.count} ×</td><td>${esc(r.what)}</td><td class="wl-des">${esc(r.names.join(', '))}</td></tr>`;
  if (L.wires.length) h += `<tr><td class="n">${L.wires.length} ×</td><td>jumper wire</td><td class="wl-des">${esc(wireWords(L.wires).replace(/ wires?$/, ''))}</td></tr>`;
  h += '</tbody></table><h3>Connections</h3>';
  if (!L.nets.length) h += '<p class="wl-none">Nothing is connected yet.</p>';
  else {
    h += '<table class="wl"><tbody>';
    for (const n of L.nets) {
      const title = netTitle(n);
      if (n.ends.length === 2) h += `<tr${n.short ? ' class="bad"' : ''}><td>${title ? `<b>${esc(title)}</b> ` : ''}${esc(n.ends[0].name)}</td><td>${esc(n.ends[1].name)}</td><td class="how">${esc(netHow(n))}</td></tr>`;
      else {
        h += `<tr class="wl-net${n.short ? ' bad' : ''}"><th colspan="2">${esc(title)}</th><td class="how">${n.ends.length} ends, ${esc(netHow(n))}</td></tr>`;
        for (const e of n.ends) h += `<tr class="wl-end"><td colspan="2">${esc(e.name)}</td><td class="how">${esc(e.wire)}</td></tr>`;
      }
    }
    h += '</tbody></table>';
  }
  if (L.alone.length) h += `<p class="wl-note">Not connected to anything: ${esc(L.alone.join(', '))}</p>`;
  for (const l of L.loose) h += `<p class="wl-note">${esc(looseLine(l))}</p>`;
  if (L.seats.length || L.holeWires.length) {
    h += '<h3>On the breadboard</h3><table class="wl"><tbody>';
    for (const s of L.seats) h += `<tr><td class="wl-des">${esc(s.name)}</td><td colspan="2">${s.pins.map((p) => `${esc(p.pin)} in ${esc(p.hole)}`).join(', ')}${L.several ? ` of ${esc(s.bb)}` : ''}</td></tr>`;
    for (const w of L.holeWires) h += `<tr><td class="wl-des">${esc(w.color)} wire</td><td colspan="2">${esc(w.from)} to ${esc(w.to)}</td></tr>`;
    h += '</tbody></table>';
  }
  if (L.notes.length) h += `<h3>Notes on the bench</h3><ul class="wl-notes">${L.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>`;
  return h;
}

PG.wiring = { lists, text, html };
})(globalThis.PG = globalThis.PG || {});
