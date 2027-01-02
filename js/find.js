// find.js
// The search that opens on two taps of Shift: what fits a few typed words, best first.
// It looks through one index with four kinds of entry: the parts of the shelf, the
// examples, the functions and classes of the Reference tab, and things the page can do.
// The first three are read from the tables that already hold them, so a new part, example
// or library function is found without a line here. The actions come from main.js, which
// is the one that can carry them out (provide()).

(function (PG) {
'use strict';

const { DEFS, CATEGORIES } = PG.parts;
const BRD = PG.board;

// The kinds, in the order their groups are listed when two of them fit equally well.
// most: how many entries of a kind a search shows at the most.
const KINDS = [
  { id: 'part', name: 'Parts', most: 200 },
  { id: 'example', name: 'Examples', most: 8 },
  { id: 'reference', name: 'Reference', most: 8 },
  { id: 'action', name: 'Actions', most: 8 },
];

// Words someone may type for a part that neither its name nor its short description says.
const ALSO = {
  breadboard: 'protoboard prototyping',
  led: 'light lamp diode',
  rgbled: 'light lamp color',
  resistor: 'ohm',
  capacitor: 'cap farad',
  elcap: 'cap farad polarised polarized',
  button: 'switch key tactile pushbutton',
  slide: 'toggle',
  pot: 'pot dial trimmer variable resistor analog',
  ldr: 'light sensor brightness',
  buzzer: 'speaker beeper beep tone',
  servo: 'motor',
  dht22: 'thermometer hygrometer',
  hcsr04: 'sonar range rangefinder',
  pir: 'movement presence infrared',
  touch: 'capacitive sensor',
  neopixel: 'ws2812 ws2812b pixel strip',
  lcd1602: 'hd44780 display screen text',
  oled: 'ssd1306 display screen',
  mpu6050: 'imu gyroscope acceleration tilt motion',
  bme280: 'barometer altitude',
  ds3231: 'rtc',
  encoder: 'dial',
  tft: 'ili9341 xpt2046 screen lcd color',
  joystick: 'thumbstick analog',
  keypad: 'keyboard matrix membrane buttons',
  sevenseg: 'seven number',
  tm1637: 'seven segment number clock',
  stepper: 'uln2003 driver',
  ds18b20: 'onewire 1wire dallas',
  sdcard: 'sd memory',
  hc595: 'expander serial parallel',
  max7219: 'dot display',
  irrecv: 'infrared',
  irremote: 'infrared',
  irled: 'infrared emitter transmitter',
  rc522: 'nfc mifare mfrc522 tag',
  l298n: 'h-bridge hbridge',
  npn: 'bjt switch',
  pnp: 'bjt switch',
  nmos: 'fet transistor switch',
  diode: 'rectifier flyback',
  motor: 'dc',
  relay: 'switch contact',
  battery: 'power cells source',
  nrf24: 'nrf24l01 transceiver wireless',
  router: 'access point ap wlan network hotspot',
  note: 'label text comment sticky paper memo caption',
  strip: 'ws2812 ws2812b neopixel pixel addressable rgb led',
  neomatrix: 'ws2812 ws2812b neopixel pixel addressable rgb led panel grid',
  ntc: 'thermistor temperature resistor thermometer',
  soil: 'moisture humidity water plant capacitive',
  reed: 'magnet magnetic switch contact door',
  tilt: 'ball switch vibration orientation',
  mic: 'microphone sound noise audio clap loudness',
  pcf8574: 'expander io gpio port i2c',
  ads1115: 'adc analog converter i2c voltage',
  gps: 'neo6m gnss location position nmea serial uart satellite',
  meter: 'multimeter voltmeter ammeter voltage current measure probe',
};

// "HC-SR04" -> ['hc', 'sr04'], "LCD 16×2" -> ['lcd', '16x2']
function wordsOf(text) {
  return String(text || '').toLowerCase().replace(/×/g, 'x').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/).filter(Boolean);
}

// "analogRead" -> "analog Read": the words inside a name are words to find, too.
const camel = (text) => String(text || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2');

// One thing the search can find. name is its first line and what counts most, note the
// line under it, cat the small word on the right. also: words that find it without being
// shown. Whatever else its kind needs to act on it rides along in `more`.
function entry(kind, id, name, note, cat, also, more) {
  return {
    kind, id, name, note: note || '', cat: cat || '', ...more,
    nameWords: wordsOf(camel(name)),
    alsoWords: wordsOf(camel(also)),
    catWords: wordsOf(cat),
    noteWords: wordsOf(note),
  };
}

// Every part of the shelf, in the order of the list on the left.
function partEntries() {
  const out = BRD.LIST.map((b) => entry('part', b.type, b.name, b.blurb, 'Boards', `${b.type} ${b.short} board microcontroller mcu`));
  for (const cat of CATEGORIES) {
    for (const t of Object.keys(DEFS)) {
      if (DEFS[t].cat === cat.id) out.push(entry('part', t, DEFS[t].name, DEFS[t].blurb, cat.name, `${t} ${ALSO[t] || ''}`));
    }
  }
  return out;
}

// The examples, found by their title and by the parts they put on the bench, as the field
// of the Examples tab finds them. icon: the part that says most about one, for its picture.
const PLAIN_PARTS = new Set(['breadboard', 'resistor', 'capacitor', 'elcap']);
function exampleEntries() {
  const { EXAMPLES, EXAMPLE_GROUPS } = PG.examples;
  return EXAMPLES.map((x) => {
    const group = EXAMPLE_GROUPS.find((g) => g.id === x.group);
    const used = PG.panels.exampleParts(x);
    const board = x.board && BRD.BOARDS[x.board] ? BRD.BOARDS[x.board] : null;
    const icon = used.find((t) => !PLAIN_PARTS.has(t) && !DEFS[t].board) || used.find((t) => !DEFS[t].board) || (board || BRD.BOARDS[BRD.DEFAULT]).type;
    return entry('example', x.id, x.title, x.about, group ? group.name : '', `example ${used.map((t) => DEFS[t].name).join(' ')} ${board ? board.name : ''}`, { icon });
  });
}

// What the Reference tab lists under "Arduino functions": the functions, the library
// classes and their methods. The id is the one the tab gives the entry (data-api).
function referenceEntries() {
  const { FUNCS, CLASSES } = PG.api;
  const out = [];
  for (const [name, f] of Object.entries(FUNCS)) {
    if (f.quiet) continue;
    out.push(entry('reference', name, f.sig || name + '()', f.doc, f.group, name, { glyph: 'f' }));
  }
  for (const [name, c] of Object.entries(CLASSES)) {
    const title = c.title || name;
    out.push(entry('reference', name, title, c.doc, 'Library', `${name} ${c.group || ''} ${c.include || ''}`, { glyph: 't' }));
    const seen = new Set();
    for (const [m, d] of Object.entries(c.methods)) {
      const sig = d.sig || `${m}()`;
      if (seen.has(sig) || d.quiet) continue;
      seen.add(sig);
      out.push(entry('reference', `${name}.${m}`, sig, d.doc, title, `${m} ${title}`, { glyph: 'f' }));
    }
  }
  return out;
}

// Where the entries of each kind come from. provide() adds a source or replaces one.
const sources = { part: partEntries, example: exampleEntries, reference: referenceEntries };
let index = null;

// list: a function that returns entries as plain objects, { id, name, note, cat, also, ... }.
function provide(kind, list) {
  sources[kind] = () => list().map((x) => entry(kind, x.id, x.name, x.note, x.cat, x.also, x));
  index = null;
}

// kind -> its entries. Made when the first search asks for it, when every table is loaded.
function all() {
  if (!index) {
    index = {};
    for (const k of KINDS) index[k.id] = sources[k.id] ? sources[k.id]() : [];
  }
  return index;
}

// How well a typed word fits a run of words: 3 when the run begins with it, 2 when one of
// the later words begins with it, 1 when it sits inside a word, 0 when it is not there.
// Words count as written together too, so "hcsr04" finds "HC-SR04" and "4x4" finds "4 × 4".
function fit(words, token) {
  let inside = 0;
  for (let i = 0; i < words.length; i++) {
    if (words[i].startsWith(token) || words.slice(i).join('').startsWith(token)) return i ? 2 : 3;
    if (token.length > 1 && words[i].includes(token)) inside = 1;
  }
  return inside;
}

// How well an entry fits all the typed words, or null when one of them is missing.
// level says where the weakest word was found: 3 in the name, 2 in the words that stand
// for it or in its group, 1 in the line under the name.
function rate(item, tokens) {
  let score = 0, level = 3;
  for (const token of tokens) {
    const inName = fit(item.nameWords, token);
    const [s, l] = inName ? [60 + inName * 20, 3]
      : fit(item.alsoWords, token) > 1 ? [40, 2]
      : fit(item.catWords, token) > 1 ? [25, 2]
      : fit(item.noteWords, token) > 1 ? [15, 1]
      : [0, 0];
    if (!s) return null;
    score += s;
    level = Math.min(level, l);
  }
  if (item.nameWords.join('') === tokens.join('')) score += 50;
  return { score, level };
}

// What fits every word of the query, as one list in groups: [{ kind, name, items, total }],
// the entries of a group best first and at most `most` of them (total counts them all).
// A word that names a part puts the parts on top. After that the group whose best entry
// fits best comes first, and of two that fit alike the one that is earlier in KINDS.
// Without a query the answer is the shelf: every part, in the order of the list on the left.
function search(query) {
  const tokens = String(query || '').split(/\s+/).map((t) => wordsOf(t).join('')).filter(Boolean);
  const idx = all();
  if (!tokens.length) return [{ kind: 'part', name: 'Parts', items: idx.part.slice(), total: idx.part.length }];
  const groups = [];
  KINDS.forEach((k, rank) => {
    const found = [];
    idx[k.id].forEach((item, order) => {
      const r = rate(item, tokens);
      if (r) found.push({ item, order, ...r });
    });
    if (!found.length) return;
    found.sort((a, b) => b.score - a.score || a.order - b.order);
    const named = k.id === 'part' && found.some((f) => f.level === 3);
    groups.push({ kind: k.id, name: k.name, items: found.slice(0, k.most).map((f) => f.item), total: found.length, best: named ? Infinity : found[0].score, rank });
  });
  groups.sort((a, b) => b.best - a.best || a.rank - b.rank);
  return groups.map(({ kind, name, items, total }) => ({ kind, name, items, total }));
}

PG.find = { search, provide, KINDS };
})(globalThis.PG = globalThis.PG || {});
