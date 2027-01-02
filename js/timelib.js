// timelib.js
// The clock of the chip and what a sketch reaches the outside with (inet.js):
//
//   the clock     time(), localtime(), mktime(), strftime() and the time zone, as the C
//                 library of the chip has them; configTime() and getLocalTime() of the core
//   SNTP          the client inside the chip that configTime() starts: it asks a time
//                 server over UDP, sets the clock and asks again every hour
//   NTPClient     the library that does the same by hand with a WiFiUDP object
//   PubSubClient  MQTT over a WiFiClient: real packets to the broker behind the router
//
// The clock starts at zero when the board gets power, as on the chip: until a time
// server has answered, the year is 1970. It runs on through a restart and deep sleep.

(function (PG) {
'use strict';

const { cstr, isBox } = PG.runtime;
const { toBytes } = PG.ip;
const { bytesOf } = PG.netlib;
const I = PG.inet;

/* ------------------------------------------------------------------ */
/* Time zones                                                         */
/* ------------------------------------------------------------------ */

const US_START = { kind: 'M', m: 3, w: 2, d: 0, at: 7200 };     // what the C library assumes when TZ names
const US_END = { kind: 'M', m: 11, w: 1, d: 0, at: 7200 };      // a summer time but gives no dates for it
const UTC = { text: 'UTC0', std: { name: 'UTC', off: 0 }, dst: null, start: null, end: null };

// A TZ text as POSIX writes it, for example "CET-1CEST,M3.5.0,M10.5.0/3":
// { std: { name, off }, dst: { name, off } or null, start, end }. off is in seconds and
// counts the way POSIX does: what has to be added to the local time to get UTC.
function parseTz(text) {
  const s = String(text || '').trim();
  let i = 0;
  const name = () => {
    if (s[i] === '<') { const e = s.indexOf('>', i); if (e < 0) return null; const n = s.slice(i + 1, e); i = e + 1; return n; }
    const m = /^[A-Za-z]{3,}/.exec(s.slice(i));
    if (!m) return null;
    i += m[0].length;
    return m[0];
  };
  const offset = () => {
    const m = /^([+-]?)(\d{1,3})(?::(\d{1,2}))?(?::(\d{1,2}))?/.exec(s.slice(i));
    if (!m) return null;
    i += m[0].length;
    const v = Number(m[2]) * 3600 + Number(m[3] || 0) * 60 + Number(m[4] || 0);
    return m[1] === '-' ? -v : v;
  };
  const std = name();
  const so = std ? offset() : null;
  if (so === null) return { ...UTC, text: s, bad: s !== '' };
  const tz = { text: s, std: { name: std, off: so }, dst: null, start: null, end: null };
  const dn = name();
  if (!dn) return tz;
  const doff = offset();
  tz.dst = { name: dn, off: doff === null ? so - 3600 : doff };
  const rule = () => {
    if (s[i] !== ',') return null;
    const rest = s.slice(i + 1);
    let m, r;
    if ((m = /^M(\d{1,2})\.(\d)\.(\d)/.exec(rest))) r = { kind: 'M', m: Number(m[1]), w: Number(m[2]), d: Number(m[3]) };
    else if ((m = /^J(\d{1,3})/.exec(rest))) r = { kind: 'J', n: Number(m[1]) };
    else if ((m = /^(\d{1,3})/.exec(rest))) r = { kind: 'D', n: Number(m[1]) };
    else return null;
    i += 1 + m[0].length;
    r.at = 7200;
    if (s[i] === '/') { i++; const t = offset(); if (t !== null) r.at = t; }
    return r;
  };
  tz.start = rule() || US_START;
  tz.end = rule() || US_END;
  return tz;
}

// What configTime(gmtOffset, daylightOffset) makes of its two numbers: the core writes
// them into a TZ text with a summer time that has no dates, so the C library uses the
// dates of the USA.
function tzFromOffsets(gmt, daylight) {
  gmt = Math.trunc(Number(gmt) || 0); daylight = Math.trunc(Number(daylight) || 0);
  const hms = (sec) => { const a = Math.abs(sec); return `${sec < 0 ? '-' : ''}${Math.floor(a / 3600)}${a % 3600 ? `:${String(Math.floor((a % 3600) / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}` : ''}`; };
  return parseTz(`UTC${hms(-gmt)}DST${daylight === 3600 ? '' : hms(-gmt - daylight)}`);
}

const leap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

// The day a rule names in one year, as milliseconds of its midnight.
function ruleDay(r, year) {
  if (r.kind === 'M') {
    const first = new Date(Date.UTC(year, r.m - 1, 1)).getUTCDay();
    let day = 1 + ((r.d - first + 7) % 7) + (Math.max(1, r.w) - 1) * 7;
    const last = new Date(Date.UTC(year, r.m, 0)).getUTCDate();
    while (day > last) day -= 7;
    return Date.UTC(year, r.m - 1, day);
  }
  if (r.kind === 'J') return Date.UTC(year, 0, r.n + (leap(year) && r.n >= 60 ? 1 : 0));
  return Date.UTC(year, 0, r.n + 1);
}

function isDst(tz, utcMs) {
  if (!tz.dst) return false;
  const year = new Date(utcMs - tz.std.off * 1000).getUTCFullYear();
  const start = ruleDay(tz.start, year) + (tz.start.at + tz.std.off) * 1000;
  const end = ruleDay(tz.end, year) + (tz.end.at + tz.dst.off) * 1000;
  return start < end ? utcMs >= start && utcMs < end : !(utcMs >= end && utcMs < start);
}

/* ------------------------------------------------------------------ */
/* struct tm                                                          */
/* ------------------------------------------------------------------ */

const TM_FIELDS = ['tm_sec', 'tm_min', 'tm_hour', 'tm_mday', 'tm_mon', 'tm_year', 'tm_wday', 'tm_yday', 'tm_isdst'];

// The fields of a moment, in a time zone or (tz null) in UTC.
function fieldsOf(utcSec, tz) {
  const ms = Math.floor(Number(utcSec) || 0) * 1000;
  const dst = tz ? isDst(tz, ms) : false;
  const off = tz ? (dst ? tz.dst.off : tz.std.off) : 0;
  const d = new Date(ms - off * 1000);
  const y = d.getUTCFullYear();
  return {
    tm_sec: d.getUTCSeconds(), tm_min: d.getUTCMinutes(), tm_hour: d.getUTCHours(), tm_mday: d.getUTCDate(), tm_mon: d.getUTCMonth(), tm_year: y - 1900,
    tm_wday: d.getUTCDay(), tm_yday: Math.round((Date.UTC(y, d.getUTCMonth(), d.getUTCDate()) - Date.UTC(y, 0, 1)) / 864e5), tm_isdst: dst ? 1 : 0,
  };
}

const isTm = (x) => x !== null && typeof x === 'object' && 'tm_year' in x;
const num = (x) => Math.trunc(Number(x) || 0);

// The moment the fields of a struct tm name in a time zone, in seconds since 1970.
function epochOf(t, tz) {
  const local = Date.UTC(num(t.tm_year) + 1900, num(t.tm_mon), num(t.tm_mday), num(t.tm_hour), num(t.tm_min), num(t.tm_sec));
  if (Number.isNaN(local)) return -1;
  let utc = local + tz.std.off * 1000;
  if (tz.dst && (num(t.tm_isdst) > 0 || (num(t.tm_isdst) < 0 && isDst(tz, utc)))) utc = local + tz.dst.off * 1000;
  return Math.floor(utc / 1000);
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// strftime(): the text a format makes of a struct tm.
function strftime(format, t, tz) {
  tz = tz || UTC;
  const p = (n, w = 2, c = '0') => String(Math.trunc(n)).padStart(w, c);
  const v = (k) => num(t[k]);
  const year = v('tm_year') + 1900;
  const wday = ((v('tm_wday') % 7) + 7) % 7, mon = ((v('tm_mon') % 12) + 12) % 12;
  const isoWeeks = (y) => { const f = (x) => (x + Math.floor(x / 4) - Math.floor(x / 100) + Math.floor(x / 400)) % 7; return f(y) === 4 || f(y - 1) === 3 ? 53 : 52; };
  const iso = () => {
    let w = Math.floor((v('tm_yday') - ((wday + 6) % 7) + 10) / 7), y = year;
    if (w < 1) { y--; w = isoWeeks(y); } else if (w > isoWeeks(y)) { w = 1; y++; }
    return { w, y };
  };
  const zone = () => (v('tm_isdst') > 0 && tz.dst ? tz.dst : tz.std);
  const one = (c) => {
    switch (c) {
      case 'a': return DAYS[wday].slice(0, 3);
      case 'A': return DAYS[wday];
      case 'b': case 'h': return MONTHS[mon].slice(0, 3);
      case 'B': return MONTHS[mon];
      case 'c': return `${one('a')} ${one('b')} ${one('e')} ${one('T')} ${year}`;
      case 'C': return p(Math.floor(year / 100));
      case 'd': return p(v('tm_mday'));
      case 'D': case 'x': return `${one('m')}/${one('d')}/${one('y')}`;
      case 'e': return p(v('tm_mday'), 2, ' ');
      case 'F': return `${year}-${one('m')}-${one('d')}`;
      case 'g': return p(iso().y % 100);
      case 'G': return String(iso().y);
      case 'H': return p(v('tm_hour'));
      case 'I': return p(v('tm_hour') % 12 || 12);
      case 'j': return p(v('tm_yday') + 1, 3);
      case 'k': return p(v('tm_hour'), 2, ' ');
      case 'l': return p(v('tm_hour') % 12 || 12, 2, ' ');
      case 'm': return p(mon + 1);
      case 'M': return p(v('tm_min'));
      case 'n': return '\n';
      case 'p': return v('tm_hour') < 12 ? 'AM' : 'PM';
      case 'P': return v('tm_hour') < 12 ? 'am' : 'pm';
      case 'r': return `${one('I')}:${one('M')}:${one('S')} ${one('p')}`;
      case 'R': return `${one('H')}:${one('M')}`;
      case 's': return String(epochOf(t, tz));
      case 'S': return p(v('tm_sec'));
      case 't': return '\t';
      case 'T': case 'X': return `${one('H')}:${one('M')}:${one('S')}`;
      case 'u': return String(wday || 7);
      case 'U': return p(Math.floor((v('tm_yday') + 7 - wday) / 7));
      case 'V': return p(iso().w);
      case 'w': return String(wday);
      case 'W': return p(Math.floor((v('tm_yday') + 7 - ((wday + 6) % 7)) / 7));
      case 'y': return p(((year % 100) + 100) % 100);
      case 'Y': return String(year);
      case 'z': { const o = -zone().off, a = Math.abs(o); return `${o < 0 ? '-' : '+'}${p(Math.floor(a / 3600))}${p(Math.floor((a % 3600) / 60))}`; }
      case 'Z': return zone().name;
      case '%': return '%';
      default: return null;
    }
  };
  return cstr(format).replace(/%[EO_0^#-]?([A-Za-z%])/g, (m, c) => { const out = one(c); return out === null ? m : out; });
}

/* ------------------------------------------------------------------ */
/* The clock of one chip                                              */
/* ------------------------------------------------------------------ */

const SNTP_RETRY_US = 15e6;     // after a request that got no answer, doubling up to ten times that
const SNTP_EVERY_MS = 3600000;  // how often the chip asks again once its clock is set

function stateOf(rt) {
  if (!rt.clk) {
    rt.clk = {
      tz: UTC, env: new Map(),
      sntp: { on: false, servers: [], at: 0, timer: null, wait: SNTP_RETRY_US, everyMs: SNTP_EVERY_MS, status: 0, count: 0, why: '', onSync: null, asked: 0 },
    };
  }
  return rt.clk;
}

// Milliseconds since 1970 on the clock of the chip. Without a time server that is the
// time since the board got power.
function clockMs(rt) {
  const h = rt.host;
  const bench = h.benchTime ? h.benchTime() : rt.t;
  return h.sysTime ? h.sysTime.off + bench / 1000 : rt.t / 1000;
}
const setClock = (rt, ms, benchUs) => { rt.host.sysTime = { off: ms - benchUs / 1000 }; };

function sntpStop(rt) {
  const sn = stateOf(rt).sntp;
  if (sn.timer) rt.cancel(sn.timer);
  sn.timer = null;
  sn.on = false;
}

function sntpStart(rt) {
  const sn = stateOf(rt).sntp;
  if (sn.timer) rt.cancel(sn.timer);
  sn.on = sn.servers.length > 0;
  sn.wait = SNTP_RETRY_US;
  sn.at = 0;
  if (sn.on) sn.timer = rt.schedule(rt.t + 1000, () => sntpAsk(rt));
}

// One request of the SNTP client inside the chip: the name of the server is looked up,
// 48 bytes go out over UDP, and the answer sets the clock.
function sntpAsk(rt) {
  const sn = stateOf(rt).sntp, host = rt.host;
  sn.timer = null;
  if (!sn.on || host.rt !== rt) return;
  const again = (us) => { if (sn.on && host.rt === rt) { if (sn.timer) rt.cancel(sn.timer); sn.timer = rt.schedule(rt.t + us, () => sntpAsk(rt)); } };
  const failed = (why) => { sn.why = why; sn.at++; again(sn.wait); sn.wait = Math.min(sn.wait * 2, SNTP_RETRY_US * 10); };
  const dev = rt.o.WiFi.dev;
  if (!dev || !dev.stack.ifs.some((i) => i.up)) { failed('nonet'); return; }
  const stack = dev.stack, air = dev.air;
  const server = sn.servers[sn.at % sn.servers.length];
  sn.asked++;
  sn.status = sn.status === 1 ? 1 : 2;
  host.netCall(() => {
    stack.resolve(server, (ip) => {
      if (host.rt !== rt || !sn.on) return;
      if (!ip) { failed('name'); return; }
      const port = stack.port();
      const req = new Uint8Array(48);
      req[0] = 0x23;                                    // version 4, mode 3: a client
      I.ntpStamp(req, 40, clockMs(rt));
      const sentAt = req.slice(40, 48);
      let timer = null;
      const end = () => { air.cancel(timer); stack.udpClose(port); };
      stack.udpOpen(port, (data, from, fromPort) => {
        if (fromPort !== I.NTP_PORT || data.length < 48 || (data[0] & 7) !== 4 || data[1] === 0) return;
        if (!sentAt.every((b, k) => data[24 + k] === b)) return;           // not the answer to this request
        end();
        if (host.rt !== rt || !sn.on) return;
        setClock(rt, I.ntpTime(data, 40), air.t);
        sn.status = 1;
        sn.count++;
        sn.why = '';
        sn.wait = SNTP_RETRY_US;
        if (host.unwarn) host.unwarn('time-unset');
        if (sn.onSync) {
          const now = clockMs(rt), tv = rt.timevalType ? rt.timevalType() : {};
          tv.tv_sec = Math.floor(now / 1000);
          tv.tv_usec = Math.floor((now % 1000) * 1000);
          rt.later(sn.onSync, 'a time sync function', [tv]);
        }
        again(sn.everyMs * 1000);
      });
      if (!stack.udpSend(port, ip, I.NTP_PORT, req)) { end(); failed('nonet'); return; }
      timer = air.after(SNTP_RETRY_US, () => { stack.udpClose(port); if (host.rt === rt && sn.on) failed('silent'); });
    });
  });
}

// Why the clock is still unset, in words for the Problems tab.
function whyUnset(rt) {
  const sn = stateOf(rt).sntp, wifi = rt.o.WiFi;
  if (!sn.on) return 'No time server was named: call configTime(gmtOffset, daylightOffset, "pool.ntp.org") once WiFi is connected.';
  if (sn.why === 'nonet' || !wifi.dev || !wifi.isConnected()) return 'The board is on no network, so its request for the time went nowhere. The chip tries again 15 seconds later, then after 30, 60 and so on: call configTime() after WiFi.status() is WL_CONNECTED and the first answer comes at once.';
  if (sn.why === 'name') return `The name "${sn.servers[0]}" could not be looked up. A time server answers behind a WiFi router whose uplink is switched on; the network a board opens itself has no way out.`;
  if (sn.why === 'silent') return `"${sn.servers[0]}" did not answer. A time server answers behind a WiFi router whose uplink is switched on.`;
  return 'The answer of the time server has not arrived yet. The first one takes a moment: wait for getLocalTime() to return true.';
}

/* ------------------------------------------------------------------ */
/* The plain functions                                                */
/* ------------------------------------------------------------------ */

function functions(rt) {
  const host = rt.host;
  const st = () => stateOf(rt);
  const unbox = (x) => (isBox(x) ? x.v : x);
  const secs = (x) => { x = unbox(x); return typeof x === 'number' ? Math.floor(x) : Math.floor(clockMs(rt) / 1000); };
  // a struct tm of the sketch when it has the type, otherwise a plain object with the same fields
  const makeTm = (f) => { const o = rt.tmType ? rt.tmType() : {}; for (const k of TM_FIELDS) o[k] = f[k]; return o; };
  const fill = (dest, f) => { dest = unbox(dest); if (dest !== null && typeof dest === 'object') for (const k of TM_FIELDS) dest[k] = f[k]; return dest; };
  const names = (list) => list.map((s) => (s === undefined || s === null || s === 0 ? '' : cstr(unbox(s)).trim())).filter(Boolean).slice(0, 3);
  const setTz = (text) => {
    const s = st();
    s.env.set('TZ', String(text));
    s.tz = parseTz(text);
    if (s.tz.bad) host.warn('time-tz', `The time zone "${text}" is not one the chip understands, so the clock shows UTC. It is written like "CET-1CEST,M3.5.0,M10.5.0/3": the name and the hours behind UTC (negative east of Greenwich), then the name of the summer time and the days on which it starts and ends.`);
    else if (host.unwarn) host.unwarn('time-tz');
  };
  const sntpServers = (list) => {
    const sn = st().sntp;
    sn.servers = names(list);
    sntpStart(rt);
    if (!sn.servers.length) host.warn('time-server', 'configTime() was called without the name of a time server, so nobody is asked. Pass one as the third argument, for example "pool.ntp.org".');
  };

  const F = {
    configTime: (gmt, daylight, ...servers) => {
      const s = st();
      s.tz = tzFromOffsets(gmt, daylight);
      s.env.set('TZ', s.tz.text);
      sntpServers(servers);
    },
    configTzTime: (tz, ...servers) => { sntpServers(servers); setTz(cstr(unbox(tz))); },
    *getLocalTime(dest, ms) {
      const end = rt.t + (ms === undefined ? 5000 : Math.max(0, Number(ms) || 0)) * 1000;
      for (;;) {
        const f = fieldsOf(Math.floor(clockMs(rt) / 1000), st().tz);
        fill(dest, f);
        if (f.tm_year > 2016 - 1900) return true;
        if (rt.t >= end || rt.inISR) break;
        yield* rt.sleepUntil(Math.min(end, rt.t + 10000));
      }
      host.warn('time-unset', `getLocalTime() returned false: the clock of the chip has not been set yet and still counts from 1970. ${whyUnset(rt)}`);
      return false;
    },
    time: (dest) => {
      const t = Math.floor(clockMs(rt) / 1000);
      if (isBox(dest) && typeof dest.v === 'number') dest.v = t;
      return t;
    },
    localtime: (t) => makeTm(fieldsOf(secs(t), st().tz)),
    gmtime: (t) => makeTm(fieldsOf(secs(t), null)),
    localtime_r: (t, dest) => fill(dest, fieldsOf(secs(t), st().tz)),
    gmtime_r: (t, dest) => fill(dest, fieldsOf(secs(t), null)),
    mktime: (t) => {
      t = unbox(t);
      if (!isTm(t)) return -1;
      const e = epochOf(t, st().tz);
      if (e !== -1 || num(t.tm_year) === 69) fill(t, fieldsOf(e, st().tz));
      return e;
    },
    strftime: (buf, size, format, t) => {
      t = unbox(t);
      if (!isTm(t)) return 0;
      const s = strftime(format, t, st().tz);
      size = Math.trunc(Number(size) || 0);
      if (s.length + 1 > size) return 0;              // it does not fit: the C library writes nothing it promises
      rt.strcpy(buf, s);
      return s.length;
    },
    asctime: (t) => { t = unbox(t); return isTm(t) ? strftime('%c\n', t, st().tz) : ''; },
    ctime: (t) => strftime('%c\n', fieldsOf(secs(t), st().tz), st().tz),
    difftime: (a, b) => Number(unbox(a)) - Number(unbox(b)),
    gettimeofday: (tv) => {
      tv = unbox(tv);
      const ms = clockMs(rt);
      if (tv !== null && typeof tv === 'object') { tv.tv_sec = Math.floor(ms / 1000); tv.tv_usec = Math.floor((ms % 1000) * 1000); }
      return 0;
    },
    settimeofday: (tv) => {
      tv = unbox(tv);
      if (tv === null || typeof tv !== 'object' || !('tv_sec' in tv)) return -1;
      setClock(rt, Number(tv.tv_sec) * 1000 + Number(tv.tv_usec || 0) / 1000, host.benchTime ? host.benchTime() : rt.t);
      return 0;
    },
    setenv: (name, value) => {
      name = cstr(unbox(name)); value = cstr(unbox(value));
      if (name === 'TZ') setTz(value); else st().env.set(name, value);
      return 0;
    },
    getenv: (name) => st().env.get(cstr(unbox(name))) || '',
    tzset: () => { const s = st(); if (s.env.has('TZ')) s.tz = parseTz(s.env.get('TZ')); },

    // the SNTP client, for sketches that set it up themselves
    sntp_setoperatingmode: () => {},
    sntp_setservername: (idx, name) => { const sn = st().sntp; sn.servers[Math.max(0, Math.min(2, num(idx)))] = cstr(unbox(name)).trim(); sn.servers = sn.servers.filter(Boolean); },
    sntp_init: () => sntpStart(rt),
    sntp_stop: () => sntpStop(rt),
    sntp_enabled: () => st().sntp.on,
    sntp_restart: () => { const on = st().sntp.on; if (on) sntpStart(rt); return on; },
    sntp_set_sync_interval: (ms) => { st().sntp.everyMs = Math.max(15000, num(ms)); },
    sntp_get_sync_interval: () => st().sntp.everyMs,
    sntp_get_sync_status: () => { const sn = st().sntp, was = sn.status; if (was === 1) sn.status = 0; return was; },
    sntp_set_time_sync_notification_cb: (fn) => { st().sntp.onSync = typeof fn === 'function' ? fn : null; },
  };
  for (const k of ['setoperatingmode', 'setservername', 'init', 'stop', 'enabled', 'restart']) F['esp_sntp_' + k] = F['sntp_' + k];
  return F;
}

// What Serial.println(&timeinfo, "%H:%M:%S") prints.
function formatTime(t, format, rt) {
  return strftime(typeof format === 'string' && format ? format : '%c', t, rt && rt.clk ? rt.clk.tz : UTC);
}

/* ------------------------------------------------------------------ */
/* NTPClient                                                          */
/* ------------------------------------------------------------------ */

// The NTPClient library: it writes the request itself and reads the seconds out of the
// answer. It knows no time zones, only a fixed offset in seconds.
class NTPClient {
  constructor(rt, udp, a, b, c) {
    this.rt = rt;
    this.udp = udp;
    this.name = 'pool.ntp.org';
    this.offset = 0;
    this.every = 60000;
    this.port = 1337;
    this.begun = false;
    this.epoch = 0;             // seconds since 1970 at the moment of the last answer
    this.last = 0;              // millis() of that moment; 0: no answer yet
    const rest = [a, b, c].filter((x) => x !== undefined);
    if (typeof rest[0] === 'string' || rest[0] instanceof Uint8Array) this.name = cstr(rest.shift());
    if (rest.length) this.offset = num(rest.shift());
    if (rest.length) this.every = num(rest.shift());
  }
  millis() { return Math.floor(this.rt.t / 1000); }

  begin(port) {
    if (port !== undefined) this.port = num(port);
    if (this.udp && this.udp.begin) this.udp.begin(this.port);
    this.begun = true;
  }

  *forceUpdate() {
    const rt = this.rt, udp = this.udp;
    if (!udp || !udp.parsePacket) { rt.host.warn('ntp-udp', 'NTPClient needs a WiFiUDP object to send with: WiFiUDP ntpUDP; NTPClient timeClient(ntpUDP, "pool.ntp.org");'); return false; }
    if (!this.begun) this.begin();
    while (udp.parsePacket() !== 0) udp.flush();       // what an earlier request left behind
    const req = new Uint8Array(48);
    req.set([0xE3, 0, 6, 0xEC], 0);
    req.set([49, 0x4E, 49, 52], 12);
    if (!(yield* udp.beginPacket(this.name, 123))) return false;
    udp.write(req, 48);
    if (!udp.endPacket()) return false;
    let n = 0, size = 0;
    do {
      yield* rt.sleepUntil(rt.t + 10000);
      size = udp.parsePacket();
      if (n > 100) {
        rt.host.warn('ntp-silent', `timeClient.update() got no answer from "${this.name}" within a second. A time server answers behind a WiFi router whose uplink is switched on, once the board has joined its network.`);
        return false;
      }
      n++;
    } while (size === 0);
    const got = new Uint8Array(48);
    udp.read(got, 48);
    this.last = Math.max(1, this.millis() - 10 * (n + 1));
    this.epoch = (((got[40] << 24) | (got[41] << 16) | (got[42] << 8) | got[43]) >>> 0) - I.NTP_DELTA;
    if (rt.host.unwarn) rt.host.unwarn('ntp-');
    return true;
  }

  *update() {
    if (this.last === 0 || this.millis() - this.last >= this.every) {
      if (!this.begun) this.begin();
      return yield* this.forceUpdate();
    }
    return false;
  }

  isTimeSet() { return this.last !== 0; }
  getEpochTime() { return this.offset + this.epoch + Math.floor((this.millis() - this.last) / 1000); }
  getDay() { return (Math.floor(this.getEpochTime() / 86400) + 4) % 7; }
  getHours() { return Math.floor((this.getEpochTime() % 86400) / 3600); }
  getMinutes() { return Math.floor((this.getEpochTime() % 3600) / 60); }
  getSeconds() { return this.getEpochTime() % 60; }
  getFormattedTime() { const p = (n) => String(n).padStart(2, '0'); return `${p(this.getHours())}:${p(this.getMinutes())}:${p(this.getSeconds())}`; }
  end() { if (this.udp && this.udp.stop) this.udp.stop(); this.begun = false; }
  setTimeOffset(s) { this.offset = num(s); }
  setUpdateInterval(ms) { this.every = num(ms); }
  setPoolServerName(name) { this.name = cstr(name); }
  setRandomPort(lo, hi) { lo = lo === undefined ? 49152 : num(lo); hi = hi === undefined ? 65535 : num(hi); this.port = lo + Math.floor(this.rt.rand() * Math.max(1, hi - lo)); }
}

/* ------------------------------------------------------------------ */
/* PubSubClient                                                       */
/* ------------------------------------------------------------------ */

const MQ = I.MQ;
const MQTT_STATE = { TIMEOUT: -4, LOST: -3, FAILED: -2, DISCONNECTED: -1, CONNECTED: 0 };
const MAX_HEADER = 5;           // what the library keeps free at the front of its buffer

// The PubSubClient library: MQTT 3.1.1 over a WiFiClient, with one buffer for everything
// that comes in or goes out. It publishes with QoS 0 and subscribes with QoS 0 or 1.
class PubSubClient {
  constructor(rt, ...args) {
    this.rt = rt;
    this.client = null;
    this.host = '';
    this.port = 1883;
    this.callback = null;
    this.bufferSize = 256;
    this.keepAlive = 15;
    this.socketTimeout = 15;
    this.status = MQTT_STATE.DISCONNECTED;
    this.nextId = 1;
    this.lastIn = 0; this.lastOut = 0;
    this.pinged = false;
    this.lastLoop = 0;
    this.pub = null;            // the message beginPublish() has opened
    for (const a of args) {
      if (typeof a === 'function') this.callback = a;
      else if (a !== null && typeof a === 'object' && typeof a.connect === 'function') this.client = a;
      else if (typeof a === 'string' || a instanceof Uint8Array) this.host = cstr(a);
      else if (typeof a === 'number') this.port = Math.trunc(a);
    }
  }
  now() { return this.rt.t / 1000; }

  setServer(host, port) { this.host = cstr(host); this.port = port === undefined ? 1883 : Math.trunc(port); return this; }
  setCallback(fn) { this.callback = typeof fn === 'function' ? fn : null; return this; }
  setClient(c) { this.client = c; return this; }
  setKeepAlive(s) { this.keepAlive = Math.max(0, num(s)); return this; }
  setSocketTimeout(s) { this.socketTimeout = Math.max(0, num(s)); return this; }
  setBufferSize(n) { n = num(n); if (n <= 0) return false; this.bufferSize = n; return true; }
  getBufferSize() { return this.bufferSize; }
  state() { return this.status; }

  // connect(id) / (id, user, pass) / (id, willTopic, willQos, willRetain, willMessage) /
  // (id, user, pass, willTopic, willQos, willRetain, willMessage, [cleanSession])
  *connect(id, ...a) {
    const rt = this.rt, c = this.client;
    if (this.connected()) return true;
    if (!c) { rt.host.warn('mqtt-client', 'This PubSubClient has no connection to send over. Hand it a WiFiClient: WiFiClient espClient; PubSubClient client(espClient);'); this.status = MQTT_STATE.FAILED; return false; }
    if (!this.host) { rt.host.warn('mqtt-server', 'client.connect() was called before client.setServer(), so there is no broker to go to. Call client.setServer("broker.hivemq.com", 1883) in setup().'); this.status = MQTT_STATE.FAILED; return false; }
    let user = null, pass = null, will = null, clean = true;
    if (a.length === 2) [user, pass] = a;
    else if (a.length === 4) will = a;
    else if (a.length >= 6) { [user, pass] = a; will = a.slice(2, 6); if (a.length > 6) clean = !!a[6]; }
    const opt = (x) => (x === null || x === undefined || x === 0 ? null : cstr(x));
    user = opt(user); pass = opt(pass);
    if (will && opt(will[0]) === null) will = null;
    if (!c.connected() && !(yield* c.connect(this.host, this.port))) { this.status = MQTT_STATE.FAILED; return false; }
    this.nextId = 1;
    const flags = (clean ? 2 : 0) | (will ? 4 | ((num(will[1]) & 3) << 3) | (will[2] ? 32 : 0) : 0) | (user !== null ? 128 | (pass !== null ? 64 : 0) : 0);
    const body = I.cat(I.mqText('MQTT'), Uint8Array.of(4, flags, this.keepAlive >> 8, this.keepAlive & 255), I.mqText(cstr(id)),
      ...(will ? [I.mqText(cstr(will[0])), I.mqText(cstr(will[3]))] : []), ...(user !== null ? [I.mqText(user)] : []), ...(user !== null && pass !== null ? [I.mqText(pass)] : []));
    if (body.length + MAX_HEADER > this.bufferSize) {
      rt.host.warn('mqtt-big', `client.connect(): the client id, will and password together need ${body.length + MAX_HEADER} bytes, and the buffer of PubSubClient holds ${this.bufferSize}. Make them shorter, or call client.setBufferSize() first.`);
      c.stop();
      this.status = MQTT_STATE.FAILED;
      return false;
    }
    yield* c.send(I.mqPacket(MQ.CONNECT, 0, body));
    this.lastIn = this.lastOut = this.now();
    const got = yield* this.readPacket(true);
    if (got === null) { this.status = MQTT_STATE.TIMEOUT; c.stop(); return false; }
    if (got && got.type === MQ.CONNACK && got.body.length === 2) {
      if (got.body[1] === 0) {
        this.lastIn = this.now();
        this.lastLoop = rt.t;
        this.pinged = false;
        this.status = MQTT_STATE.CONNECTED;
        return true;
      }
      this.status = got.body[1];
    }
    c.stop();
    return false;
  }

  // One packet off the connection. Waits for its first byte only when `wait` is set, and
  // for the rest of a packet that has begun always, as the library does. Returns
  // { type, flags, body }, false for one that was larger than the buffer and is thrown
  // away, or null when the time ran out.
  *readPacket(wait) {
    const rt = this.rt, c = this.client.conn;
    if (!c) return null;
    const limit = this.socketTimeout * 1e6;
    const need = function* (n) { return c.inq.length >= n || (yield* rt.waitNet(() => c.inq.length >= n || c.ended, limit)) ? c.inq.length >= n : false; };
    if (!c.inq.length && !wait) return null;
    if (!(yield* need(2))) return null;
    // the length of the rest: one to four bytes behind the first
    let len = 0, mul = 1, used = 1;
    for (;;) {
      if (!(yield* need(used + 1))) return null;
      const b = c.inq.byte(used++);
      len += (b & 127) * mul;
      mul *= 128;
      if (!(b & 128)) break;
      if (used > 4) { this.status = MQTT_STATE.LOST; this.client.stop(); return null; }
    }
    if (!(yield* need(used + len))) return null;
    const raw = rt.host.netCall(() => c.read(used + len));
    if (used + len > this.bufferSize) return false;
    return { type: raw[0] >> 4, flags: raw[0] & 15, body: raw.subarray(used) };
  }

  *loop() {
    const rt = this.rt, c = this.client;
    if (!this.connected()) return false;
    this.lastLoop = rt.t;
    const t = this.now(), keep = this.keepAlive * 1000;
    if (keep > 0 && (t - this.lastIn > keep || t - this.lastOut > keep)) {
      if (this.pinged) { this.status = MQTT_STATE.TIMEOUT; c.stop(); return false; }
      yield* c.send(I.mqPacket(MQ.PINGREQ, 0));
      this.lastOut = this.lastIn = t;
      this.pinged = true;
    }
    if (c.available()) {
      const p = yield* this.readPacket(false);
      if (p) {
        this.lastIn = t;
        if (p.type === MQ.PUBLISH) {
          const m = I.mqParsePublish(p.flags, p.body);
          if (this.callback) {
            // the text of the topic and the bytes lie in the buffer of the client: the sketch gets them as they are
            const payload = new Uint8Array(m.payload.length + 1);
            payload.set(m.payload);
            rt.d++;
            try { yield* this.callback(m.topic, payload, m.payload.length); } finally { rt.d--; }
          }
          if (m.qos === 1 && this.connected()) { yield* c.send(I.mqPacket(MQ.PUBACK, 0, I.mqId(m.id))); this.lastOut = t; }
        } else if (p.type === MQ.PINGREQ) yield* c.send(I.mqPacket(MQ.PINGRESP, 0));
        else if (p.type === MQ.PINGRESP) this.pinged = false;
      } else if (p === false) {
        rt.host.warn('mqtt-big-in', `A message for this board was larger than the buffer of PubSubClient (${this.bufferSize} bytes for topic, payload and header) and was thrown away, as the library does. Call client.setBufferSize() with a larger number before connecting.`);
      } else if (!this.connected()) return false;
    }
    return true;
  }

  connected() {
    const c = this.client;
    if (!c) return false;
    if (!c.connected()) {
      if (this.status === MQTT_STATE.CONNECTED) {
        this.status = MQTT_STATE.LOST;
        const rt = this.rt;
        if (this.keepAlive > 0 && rt.t - this.lastLoop > this.keepAlive * 1.5e6) {
          rt.host.warn('mqtt-noloop', `The broker closed the connection: it heard nothing from this board for ${Math.round(this.keepAlive * 1.5)} seconds. client.loop() sends the keep-alive ping and takes in the messages, so it has to run in every pass of loop(); a long delay() keeps it from doing so.`);
        }
        c.stop();
      }
      return false;
    }
    return this.status === MQTT_STATE.CONNECTED;
  }

  *put(type, flags, ...body) {
    const bytes = I.mqPacket(type, flags, ...body);
    const n = yield* this.client.send(bytes);
    this.lastOut = this.now();
    return n === bytes.length;
  }

  // publish(topic, text) / (topic, text, retained) / (topic, bytes, length) / (topic, bytes, length, retained)
  *publish(topic, payload, a, b) {
    if (!this.connected()) return false;
    topic = cstr(topic);
    let bytes, retained = false;
    const inner = isBox(payload) ? payload.v : payload;
    // a number behind the payload is its length, unless it is the 0 or 1 that stands for "retained" behind a text
    const flag = typeof inner === 'string' && b === undefined && (a === 0 || a === 1) && inner.length !== a;
    if (typeof a === 'number' && !flag) { bytes = typeof inner === 'string' ? toBytes(inner).subarray(0, Math.max(0, a)) : bytesOf(payload, a); retained = !!b; }
    else { bytes = toBytes(cstr(inner)); retained = !!a; }
    const t = toBytes(topic);
    if (this.bufferSize < MAX_HEADER + 2 + t.length + bytes.length) {
      this.rt.host.warn('mqtt-big', `client.publish() returned false: topic and payload need ${MAX_HEADER + 2 + t.length + bytes.length} bytes, and the buffer of PubSubClient holds ${this.bufferSize}. Call client.setBufferSize() with a larger number, or send less.`);
      return false;
    }
    return yield* this.put(MQ.PUBLISH, retained ? 1 : 0, I.mqText(topic), bytes);
  }
  *publish_P(topic, payload, a, b) { return yield* this.publish(topic, payload, a, b); }

  beginPublish(topic, length, retained) {
    if (!this.connected()) return false;
    this.pub = { topic: cstr(topic), left: Math.max(0, num(length)), retained: !!retained, parts: [] };
    return true;
  }
  // between beginPublish() and endPublish(): the bytes of the message
  add(bytes) {
    const p = this.pub;
    if (!p) return 0;
    const n = Math.min(bytes.length, p.left);
    p.parts.push(bytes.subarray(0, n));
    p.left -= n;
    return n;
  }
  write(v, len) { return this.add(len === undefined && typeof v === 'number' ? Uint8Array.of(v & 255) : len === undefined ? toBytes(cstr(isBox(v) ? v.v : v)) : bytesOf(v, len)); }
  print(v, fmt, isFloat) { return this.add(toBytes(PG.runtime.fmtValue(v, fmt, isFloat))); }
  *endPublish() {
    const p = this.pub;
    this.pub = null;
    if (!p || !this.connected()) return 0;
    return (yield* this.put(MQ.PUBLISH, p.retained ? 1 : 0, I.mqText(p.topic), ...p.parts)) ? 1 : 0;
  }

  *subscribe(topic, qos) {
    qos = qos === undefined ? 0 : num(qos);
    topic = cstr(topic);
    if (qos > 1 || !topic) return false;
    if (this.bufferSize < 9 + toBytes(topic).length || !this.connected()) return false;
    const id = this.msgId();
    return yield* this.put(MQ.SUBSCRIBE, 2, I.mqId(id), I.mqText(topic), Uint8Array.of(qos));
  }
  *unsubscribe(topic) {
    topic = cstr(topic);
    if (!topic || this.bufferSize < 9 + toBytes(topic).length || !this.connected()) return false;
    return yield* this.put(MQ.UNSUBSCRIBE, 2, I.mqId(this.msgId()), I.mqText(topic));
  }
  msgId() { this.nextId = this.nextId >= 65535 ? 1 : this.nextId + 1; return this.nextId; }

  *disconnect() {
    const c = this.client;
    if (c && c.connected() && this.status === MQTT_STATE.CONNECTED) yield* c.send(I.mqPacket(MQ.DISCONNECT, 0));
    this.status = MQTT_STATE.DISCONNECTED;
    if (c) c.stop();
    this.lastIn = this.lastOut = this.now();
  }
}
PG.timelib = { classes: { NTPClient, PubSubClient }, functions, parseTz, tzFromOffsets, isDst, fieldsOf, epochOf, strftime, formatTime, clockMs, stateOf, TM_FIELDS };
})(globalThis.PG = globalThis.PG || {});
