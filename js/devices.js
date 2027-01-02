// devices.js
// The things that take part in the simulated network, built from the WiFi radio of
// wifi.js and the IP stack of ip.js:
//
//   ChipNet   the WiFi side of one board: one radio, a station interface and an access
//             point interface on it, ESP-NOW, and the IP stack with its DHCP client
//   Router    a WiFi router from the parts shelf: an access point on 2.4 GHz and one on
//             5 GHz, bridged with its cable ports, a DHCP server and a name server, and
//             an uplink to the outside (inet.js) with address translation
//   Laptop    the computer whose browser the Network tab is: on a cable to every router,
//             and joining the network of a board when a page is asked for there
//
// No DOM in here. sim.js creates and removes these; runtime.js talks to ChipNet.

(function (PG) {
'use strict';

const { M_PER_UNIT } = PG.radio;
const { Radio, ApIf, StaIf, CHANNELS, REASON, BROADCAST, macAdd, isGroup, bandOf } = PG.wifi;
const { Stack, DhcpServer, DhcpClient, toBytes, toText, sameNet, ipNum, ANY, LIMITED } = PG.ip;

const AP_IP = '192.168.4.1';
const MASK = '255.255.255.0';
const NOW_MAX = 250;          // bytes in one ESP-NOW message
const NOW_PEERS = 20;
// How long a device takes to work out an answer, in microseconds: least and most. A
// board is slower than a router or a computer; a router looks through its table and
// checks the address before it offers it, the small server inside a board just answers.
const QUICK_US = [300, 2500];
const ROUTER_DHCP_US = [15000, 200000];
const BOARD_DHCP_US = [2000, 12000];
const WAN = '198.51.100.';    // the outer addresses of the routers (TEST-NET-2, kept free for examples)
const WAN_US = [6000, 14000]; // one way from a router to the servers out there: each router has its own
const WAN_JITTER_US = 1500;
const WAN_HOPS = 11;          // routers a packet passes on that way
const NAT_MAX = 600;

/* ------------------------------------------------------------------ */
/* The WiFi chip of a board                                           */
/* ------------------------------------------------------------------ */

class ChipNet {
  // o: { id, label, mac, pos(), bands, hostname, notify(name, info) }
  constructor(air, o) {
    this.air = air;
    this.o = o;
    this.label = o.label;
    this.notify = o.notify || (() => {});
    // the antenna printed on the module loses a few dB against a proper one
    this.radio = new Radio(air, { id: o.id, label: o.label, pos: o.pos, bands: o.bands, gain: -5 });
    this.sta = new StaIf(this.radio, o.mac, o.label);
    this.ap = new ApIf(this.radio, macAdd(o.mac, 1), o.label + ' (access point)');
    this.sta.enabled = false;
    this.ap.enabled = false;
    this.stack = new Stack(air, o.hostname);
    this.staNet = this.stack.addIf(this.sta, 'sta');
    this.apNet = this.stack.addIf(this.ap, 'ap');
    this.mode = 0;              // WIFI_OFF, WIFI_STA, WIFI_AP, WIFI_AP_STA
    this.bandMode = this.radio.bands.includes(5) ? 3 : 1;
    this.fixed = null;          // { ip, mask, gw, dns } from WiFi.config()
    this.apAddr = { ip: AP_IP, mask: MASK, gw: AP_IP };
    this.apServer = null;
    this.apCh = 1;
    this.autoReconnect = true;
    this.status = 'idle';       // idle | joining | up | failed | lost | none
    this.reason = 0;
    this.keyFails = 0;
    this.since = 0;             // when the address arrived
    this.now = { on: false, peers: new Map(), onRecv: null, onSent: null, last: null, sent: 0, failed: 0, got: 0 };
    this.dhcp = new DhcpClient(this.stack, this.staNet, (cfg) => this.gotIp(cfg), () => this.lostIp());

    this.sta.onEvent = (name, info) => this.notify('sta-' + name, info);
    this.sta.onLink = (up, reason) => (up ? this.linkUp() : this.linkDown(reason));
    // a wrong password is not tried for ever
    this.sta.again = (reason) => this.autoReconnect && reason !== REASON.ASSOC_LEAVE && reason !== REASON.AUTH_FAIL;
    this.ap.onStation = (mac, joined, s) => this.notify(joined ? 'ap-sta-connected' : 'ap-sta-disconnected', { mac, aid: s.aid });
    this.sta.onAction = this.ap.onAction = (f, rssi) => this.nowInput(f, rssi);
  }

  destroy() {
    this.dhcp.stop();
    this.sta.cancel();
    this.ap.stop();
    this.air.remove(this.radio);
  }

  /* ---- the radio ---- */

  // The channels the radio may use, in the order a scan goes through them.
  channels() {
    return this.radio.bands.filter((b) => this.bandMode === 3 || (b === 2 ? 1 : 2) === this.bandMode).flatMap((b) => CHANNELS[b]);
  }

  setMode(m) {
    m &= 3;
    if (m === this.mode) return;
    const had = this.mode;
    this.mode = m;
    if (m !== 0) this.radio.setOn(true);
    if ((had & 1) && !(m & 1)) this.disconnect();
    if ((had & 2) && !(m & 2)) this.softAPstop();
    this.sta.enabled = !!(m & 1);
    this.ap.enabled = !!(m & 2);
    if (!(had & 1) && (m & 1)) this.notify('sta-start', {});
    if (m === 0) {
      this.now.on = false;
      // the goodbye frames still go out, then the radio is off
      this.air.after(30000, () => { if (this.mode === 0) this.radio.setOn(false); });
    }
  }

  setChannel(ch) {
    if (!this.radio.on || this.sta.state !== 'idle' || !this.channels().includes(ch)) return false;
    this.radio.tune(ch);
    this.apCh = ch;
    return true;
  }

  /* ---- station ---- */

  begin(ssid, pass, channel, bssid) {
    this.setMode(this.mode | 1);
    this.dhcp.stop();
    if (this.staNet.up) this.stack.clearAddr(this.staNet);
    this.status = 'joining';
    this.reason = 0;
    this.keyFails = 0;
    this.sta.connect({ ssid, pass, channel: channel || 0, bssid: bssid || null, channels: this.channels() });
  }

  disconnect() {
    this.dhcp.stop();
    const had = this.staNet.up;
    this.sta.leave(REASON.ASSOC_LEAVE, true);
    if (had) { this.stack.clearAddr(this.staNet); this.notify('sta-lost-ip', {}); }
    this.status = 'idle';
  }

  linkUp() {
    this.keyFails = 0;
    if (this.fixed) this.gotIp(this.fixed);
    else this.dhcp.start();
  }

  linkDown(reason) {
    this.dhcp.stop();
    const had = this.staNet.up;
    if (had) { this.stack.clearAddr(this.staNet); this.notify('sta-lost-ip', {}); }
    this.reason = reason;
    if (reason !== REASON.HANDSHAKE_4WAY_TIMEOUT) this.keyFails = 0;
    else if (++this.keyFails >= 2) {
      // the same refusal twice in a row: the chip reports a wrong password and stops trying
      this.reason = REASON.AUTH_FAIL;
      this.sta.want = null;
      this.notify('sta-disconnected', { reason: REASON.AUTH_FAIL, ssid: this.sta.ssid, bssid: '', rssi: 0 });
    }
    this.status = this.reason === REASON.NO_AP_FOUND ? 'none' : this.reason === REASON.AUTH_FAIL ? 'failed'
      : this.reason === REASON.BEACON_TIMEOUT || this.reason === REASON.HANDSHAKE_TIMEOUT ? 'lost' : 'down';
  }

  gotIp(cfg) {
    this.stack.setAddr(this.staNet, cfg);
    this.status = 'up';
    this.since = this.air.t;
    this.notify('sta-got-ip', { ...cfg });
  }

  lostIp() {
    this.stack.clearAddr(this.staNet);
    this.status = 'joining';
    this.notify('sta-lost-ip', {});
  }

  get connected() { return this.status === 'up' && this.sta.state === 'run'; }

  scan(done) { return this.sta.scan(this.channels(), done); }

  /* ---- access point ---- */

  // o: { ssid, pass, channel, hidden, max }
  softAP(o) {
    this.setMode(this.mode | 2);
    // one radio: while the station is joined somewhere, the access point is on that channel
    if (this.sta.state === 'idle') { const ch = this.channels().includes(o.channel) ? o.channel : this.channels()[0]; this.radio.tune(ch); this.apCh = ch; }
    const fresh = !this.ap.up;
    if (!fresh && (this.ap.ssid !== o.ssid || this.ap.pass !== (o.pass || ''))) this.ap.stop();
    this.ap.start(o);
    if (!this.apNet.up) {
      this.stack.setAddr(this.apNet, this.apAddr);
      this.apServer = new DhcpServer(this.stack, this.apNet, { first: PG.ip.ipStr(PG.ip.ipNum(this.apAddr.ip) + 1), count: 12, lease: 7200, shout: true, lag: BOARD_DHCP_US });
      this.apServer.onLease = (mac, ip) => this.notify('ap-sta-ip', { mac, ip });
    }
    if (fresh) this.notify('ap-start', {});
    return true;
  }

  softAPstop() {
    if (!this.ap.up) return;
    this.ap.stop();
    if (this.apServer) { this.apServer.stop(); this.apServer = null; }
    this.stack.clearAddr(this.apNet);
    this.notify('ap-stop', {});
  }

  /* ---- ESP-NOW ---- */

  // Sends to one peer, or with mac null to all of them. Returns an esp_err_t name.
  nowSend(mac, bytes) {
    const now = this.now;
    if (!now.on) return 'NOT_INIT';
    if (!bytes.length || bytes.length > NOW_MAX) return 'ARG';
    const list = mac ? [mac] : [...now.peers.keys()];
    if (!list.length) return 'NOT_FOUND';
    for (const to of list) {
      const peer = now.peers.get(to);
      if (!peer) return 'NOT_FOUND';
      const via = peer.ifidx === 1 ? this.ap : this.sta;
      if (!via.enabled) return 'IF';
      if (peer.channel && peer.channel !== this.radio.ch) return 'CHAN';
    }
    for (const to of list) {
      const peer = now.peers.get(to);
      const via = peer.ifidx === 1 ? this.ap : this.sta;
      const ok = via.tx({ kind: 'action', ra: to, bssid: BROADCAST, data: bytes, len: 43 + bytes.length }, (sent) => {
        if (sent) now.sent++; else now.failed++;
        if (now.onSent) now.onSent(to, sent);
      });
      if (!ok) return 'NO_MEM';
    }
    return 'OK';
  }

  nowInput(f, rssi) {
    const now = this.now;
    if (!now.on || now.last === f) return;      // a broadcast reaches both interfaces: once is enough
    now.last = f;
    now.got++;
    if (now.onRecv) now.onRecv(f.ta, f.data, Math.round(rssi), f.ra);
  }
}

/* ------------------------------------------------------------------ */
/* A router                                                           */
/* ------------------------------------------------------------------ */

class Router {
  // o: { id, label, mac, pos(), subnet, outside, noWay(pkt) }: subnet is the third number of
  // its addresses, outside what its uplink leads to (inet.js), noWay is told of a packet
  // that wanted out while the uplink was off
  constructor(air, o) {
    this.air = air;
    this.o = o;
    this.label = o.label;
    this.ip = `192.168.${o.subnet}.1`;
    this.radios = {};
    this.aps = {};
    for (const [band, n] of [[2, 1], [5, 2]]) {
      const radio = new Radio(air, { id: o.id + '/' + band, label: o.label, pos: o.pos, bands: [band], gain: 2, maxDbm: 20 });
      radio.tune(band === 5 ? 36 : 6);
      const ap = new ApIf(radio, macAdd(o.mac, n), `${o.label} (${band === 5 ? '5' : '2.4'} GHz)`);
      ap.max = 32;
      ap.lag = QUICK_US;
      ap.bridge = (dst, src, proto, pkt, from) => this.bridge(dst, src, proto, pkt, from);
      this.radios[band] = radio;
      this.aps[band] = ap;
    }
    this.cables = [];           // links of the devices on its cable ports
    this.stack = new Stack(air, 'router');
    this.stack.arpQueue = 16;
    this.self = { mac: o.mac, l2send: (dst, proto, pkt, done) => { this.bridge(dst, o.mac, proto, pkt, this.self); if (done) done(true); return true; } };
    this.lan = this.stack.addIf(this.self, 'lan');
    this.stack.setAddr(this.lan, { ip: this.ip, mask: MASK });
    this.server = new DhcpServer(this.stack, this.lan, { first: `192.168.${o.subnet}.100`, count: 100, lease: 86400, dns: this.ip, names: true, lag: ROUTER_DHCP_US, upstream: (name) => this.lookup(name) });
    this.cfg = null;
    // the uplink: what is not for this network leaves through it, under the router's outer address
    this.outside = o.outside || null;
    this.uplink = true;
    this.wanIp = WAN + o.subnet;
    this.wanLag = WAN_US[0] + air.rand() * (WAN_US[1] - WAN_US[0]);
    this.natOut = new Map();    // "udp:192.168.1.100:50000" -> the port it has outside
    this.natIn = new Map();     // "udp:50000" -> { ip, port } inside
    this.upAt = 0; this.downAt = 0;
    this.seen = new Set();      // names that were looked up outside already
    this.passed = { out: 0, in: 0 };
    if (this.outside) this.outside.routers.add(this);
    const own = this.self.input;
    this.self.input = (src, dst, proto, pkt) => { if (proto === 'ip' && this.leaves(pkt)) this.toOutside(pkt); else own(src, dst, proto, pkt); };
  }

  get online() { return !!(this.uplink && this.outside && this.cfg && this.cfg.power); }

  // Is a packet that reached the router meant for somewhere else than its own network?
  leaves(pkt) {
    return pkt.dst !== LIMITED && pkt.dst !== this.ip && !sameNet(pkt.dst, this.ip, MASK) && (ipNum(pkt.dst) >>> 28) !== 14;
  }

  // One way to the servers, in microseconds: a little different for every packet, but
  // never so that a later one overtakes an earlier one.
  wanDelay() { return this.wanLag + this.air.rand() * WAN_JITTER_US; }

  toOutside(pkt) {
    const l4 = pkt[pkt.proto];
    if (!l4) return;
    if (!this.online) { if (this.o.noWay) this.o.noWay(pkt); return; }
    const key = `${pkt.proto}:${pkt.src}:${l4.sport}`;
    let port = this.natOut.get(key);
    if (!port) {
      port = l4.sport;
      while (this.natIn.has(`${pkt.proto}:${port}`)) port = 20000 + Math.floor(this.air.rand() * 40000);
      this.natOut.set(key, port);
      this.natIn.set(`${pkt.proto}:${port}`, { ip: pkt.src, port: l4.sport });
      if (this.natIn.size > NAT_MAX) {
        const first = this.natIn.keys().next().value, e = this.natIn.get(first);
        this.natIn.delete(first);
        this.natOut.delete(`${first.slice(0, first.indexOf(':'))}:${e.ip}:${e.port}`);
      }
    }
    const out = { ...pkt, src: this.wanIp, ttl: pkt.ttl - 1, [pkt.proto]: { ...l4, sport: port } };
    this.passed.out++;
    this.upAt = Math.max(this.upAt + 1, this.air.t + this.wanDelay());
    this.air.at(this.upAt, () => { if (this.online && this.outside.routers.has(this)) this.outside.arrive(out, this); });
  }

  // A packet from out there for the outer address of this router.
  fromOutside(ip) {
    this.downAt = Math.max(this.downAt + 1, this.air.t + this.wanDelay());
    this.air.at(this.downAt, () => {
      if (!this.online) return;
      const l4 = ip[ip.proto];
      const e = this.natIn.get(`${ip.proto}:${l4.dport}`);
      if (!e) return;
      const pkt = { ...ip, dst: e.ip, [ip.proto]: { ...l4, dport: e.port } };
      const id = ip.id, ttl = ip.ttl - WAN_HOPS;
      this.passed.in++;
      this.stack.sendIp(pkt);
      pkt.id = id; pkt.ttl = ttl;
    });
  }

  // The inner address and port behind one of the outer ports, or null.
  inner(proto, port) { return this.natIn.get(`${proto}:${port}`) || null; }

  // A name that no board of this network has: the router asks out there. Returns
  // { ip, lag } or null: the first time the answer takes the way there and back.
  lookup(name) {
    if (!this.online) return null;
    const ip = PG.inet.addressOf(name);
    if (!ip) return null;
    const known = this.seen.has(name);
    this.seen.add(name);
    return { ip, lag: known ? 300 + this.air.rand() * 400 : 2 * this.wanDelay() + 2000 + this.air.rand() * 9000 };
  }

  // cfg: { power, ssid, pass, band ('both' | '2' | '5'), ch2, ch5, uplink }
  apply(cfg) {
    const key = JSON.stringify(cfg);
    if (key === this.key) return;
    this.key = key;
    this.cfg = cfg;
    this.uplink = cfg.uplink !== false;
    for (const band of [2, 5]) {
      const on = cfg.power && (cfg.band === 'both' || Number(cfg.band) === band) && cfg.ssid !== '';
      const ap = this.aps[band], radio = this.radios[band];
      const ch = band === 5 ? cfg.ch5 : cfg.ch2;
      // switched off at the wall: it falls silent, and the stations notice by the missing beacons
      if (ap.up && !cfg.power) { ap.stop(true); radio.setOn(false); continue; }
      // another name, password or channel: the stations are sent away and have to find the network again
      if (ap.up && (!on || ap.ssid !== cfg.ssid || ap.pass !== cfg.pass || radio.ch !== ch)) ap.stop();
      if (on) {
        // a change of channel waits until the goodbye is out
        const go = () => { radio.setOn(true); radio.tune(ch); ap.start({ ssid: cfg.ssid, pass: cfg.pass, max: 32 }); };
        if (radio.on && radio.ch !== ch && (radio.cur || radio.queue.length)) this.air.after(20000, () => { if (this.cfg === cfg) go(); }); else go();
      } else this.air.after(20000, () => { if (!ap.up) radio.setOn(false); });
    }
  }

  bands() { return [2, 5].filter((b) => this.aps[b].up); }
  stations() { return [2, 5].flatMap((b) => [...this.aps[b].stations].filter(([, s]) => s.state === 'ok').map(([mac, s]) => ({ mac, band: b, rssi: s.rssi, since: s.since }))); }

  // A frame that has to go on: to a station, to a cable port, to the router itself, or to all.
  bridge(dst, src, proto, pkt, from) {
    if (isGroup(dst)) {
      for (const b of [2, 5]) if (this.aps[b] !== from) this.aps[b].data(dst, src, proto, pkt);
      for (const c of this.cables) if (c !== from) c.deliver(src, dst, proto, pkt);
      if (from !== this.self) this.self.input(src, dst, proto, pkt);
      return;
    }
    if (dst === this.o.mac) { if (from !== this.self) this.self.input(src, dst, proto, pkt); return; }
    for (const b of [2, 5]) if (this.aps[b].stations.has(dst)) { this.aps[b].data(dst, src, proto, pkt); return; }
    const c = this.cables.find((x) => x.mac === dst);
    if (c && c !== from) c.deliver(src, dst, proto, pkt);
  }

  // A cable port: returns the link for the stack of the device on the other end.
  cable(mac) {
    const air = this.air;
    const link = {
      mac, input: null,
      l2send: (dst, proto, pkt, done) => { air.after(30, () => this.bridge(dst, mac, proto, pkt, link)); if (done) done(true); return true; },
      deliver: (src, dst, proto, pkt) => { air.after(30, () => { if (link.input) link.input(src, dst, proto, pkt); }); },
    };
    this.cables.push(link);
    return link;
  }

  destroy() {
    for (const b of [2, 5]) { this.aps[b].stop(); this.air.remove(this.radios[b]); }
    if (this.outside) this.outside.routers.delete(this);
  }
}

/* ------------------------------------------------------------------ */
/* The computer of the Network tab                                    */
/* ------------------------------------------------------------------ */

class Laptop {
  constructor(air) {
    this.air = air;
    this.mac = '3C:22:FB:10:20:30';
    this.stack = new Stack(air, 'computer');
    this.stack.arpQueue = 16;
    this.wired = new Map();     // Router -> iface
    this.wifi = new Map();      // ChipNet -> { radio, sta, iface, dhcp }
    this.n = 0;
  }

  plug(router) {
    if (this.wired.has(router)) return this.wired.get(router);
    const iface = this.stack.addIf(router.cable(macAdd(this.mac, 16 + this.wired.size)), 'cable to ' + router.label);
    this.stack.setAddr(iface, { ip: `192.168.${router.o.subnet}.2`, mask: MASK, dns: router.ip });
    this.wired.set(router, iface);
    return iface;
  }

  // Joins the network a board has opened, the way a phone next to it would. Returns the
  // record { sta, iface, state() }.
  join(net) {
    let w = this.wifi.get(net);
    if (w) {
      // the board may have changed the name or the password since
      if (w.sta.state === 'idle' && (!w.sta.want || w.sta.want.ssid !== net.ap.ssid || w.sta.want.pass !== net.ap.pass)) this.dial(w, net);
      return w;
    }
    const n = ++this.n;
    // one and a half metres to the side, whatever the scale of the bench
    const away = () => { const p = net.radio.pos(); return { x: p.x + 1.5 / (M_PER_UNIT * this.air.scale), y: p.y }; };
    const radio = new Radio(this.air, { id: 'computer/' + n, label: 'This computer', pos: away, bands: [2, 5] });
    radio.setOn(true);
    const sta = new StaIf(radio, macAdd(this.mac, n), 'This computer');
    sta.lag = QUICK_US;
    const iface = this.stack.addIf(sta, 'WiFi of ' + net.label);
    w = { net, radio, sta, iface, dhcp: null };
    w.dhcp = new DhcpClient(this.stack, iface, (cfg) => this.stack.setAddr(iface, cfg), () => this.stack.clearAddr(iface));
    sta.onLink = (up) => { if (up) w.dhcp.start(); else { w.dhcp.stop(); if (iface.up) this.stack.clearAddr(iface); } };
    this.wifi.set(net, w);
    this.dial(w, net);
    return w;
  }

  dial(w, net) {
    w.sta.connect({ ssid: net.ap.ssid, pass: net.ap.pass, channels: CHANNELS[bandOf(net.radio.ch)], channel: net.radio.ch });
  }

  leave(net) {
    const w = this.wifi.get(net);
    if (!w) return;
    w.dhcp.stop();
    w.sta.leave();
    this.stack.clearAddr(w.iface);
    this.stack.ifs.splice(this.stack.ifs.indexOf(w.iface), 1);
    // let the goodbye frame out before the radio goes
    this.air.after(50000, () => this.air.remove(w.radio));
    this.wifi.delete(net);
  }

  unplug(router) {
    const iface = this.wired.get(router);
    if (!iface) return;
    this.stack.clearAddr(iface);
    this.stack.ifs.splice(this.stack.ifs.indexOf(iface), 1);
    this.wired.delete(router);
  }

  // One HTTP request over a real connection. o: { method, host, port, path, body, via }
  // done(error, { status, headers, type, text }). Returns a function that gives up.
  fetch(o, done) {
    const air = this.air;
    let over = false, timer = null, conn = null;
    const end = (err, res) => {
      if (over) return;
      over = true;
      air.cancel(timer);
      if (conn && conn.state !== 'closed') { if (err) conn.abort(); else conn.close(); }
      done(err, res);
    };
    conn = this.stack.connect(o.host, o.port, o.via);
    if (!conn) { end('noroute'); return () => {}; }
    const head = `${o.method} ${o.path} HTTP/1.1\r\nHost: ${o.host}${o.port === 80 ? '' : ':' + o.port}\r\nUser-Agent: Blinkbench\r\nAccept: */*\r\nConnection: close\r\n`
      + (o.method === 'POST' ? `Content-Type: application/x-www-form-urlencoded\r\nContent-Length: ${toBytes(o.body).length}\r\n` : '') + '\r\n';
    timer = air.after(8e6, () => end(conn.state === 'syn-sent' ? 'connect-timeout' : 'timeout'));
    conn.onOpen = () => {
      const bytes = toBytes(head + (o.method === 'POST' ? o.body : ''));
      let sent = conn.write(bytes);
      conn.onSpace = () => { if (sent < bytes.length) sent += conn.write(bytes.subarray(sent)); };
    };
    const got = [];
    const parse = (final) => {
      got.push(conn.read(conn.inq.length));
      const all = new Uint8Array(got.reduce((n, c) => n + c.length, 0));
      let at = 0;
      for (const c of got) { all.set(c, at); at += c.length; }
      got.length = 0; got.push(all);
      const text = toText(all);
      const cut = text.indexOf('\r\n\r\n');
      if (cut < 0) { if (final) end(all.length ? 'garbled' : 'empty'); return; }
      const lines = text.slice(0, cut).split('\r\n');
      const m = /^HTTP\/1\.[01] (\d{3})/.exec(lines[0]);
      if (!m) { end('garbled'); return; }
      const headers = lines.slice(1).map((l) => { const i = l.indexOf(':'); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; });
      const find = (name) => { const h = headers.find((x) => x[0].toLowerCase() === name); return h ? h[1] : null; };
      const want = find('content-length');
      const headBytes = toBytes(text.slice(0, cut + 4)).length;
      const have = all.length - headBytes;
      if (!final && (want === null || have < Number(want))) return;
      end(null, { status: Number(m[1]), headers, type: find('content-type') || 'text/plain', text: toText(all.subarray(headBytes, want === null ? all.length : headBytes + Number(want))) });
    };
    conn.onData = () => parse(false);
    conn.onEnd = () => parse(true);
    conn.onClose = (err) => { if (!over) { if (err === 'refused') end('refused'); else if (err) end(conn.opened ? 'reset' : err); else parse(true); } };
    return () => end('gone');
  }
}

PG.devices = { ChipNet, Router, Laptop, AP_IP, MASK, NOW_MAX, NOW_PEERS, sameNet, ANY };
})(globalThis.PG = globalThis.PG || {});
