// zip.js
// Packs text files into one .zip archive, so that the sketches of several boards arrive as
// a single download. The files are stored as they are, without compression: sketches are
// small, and this way the page needs no library for it.

(function (PG) {
'use strict';

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}

function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

// files: [{ name, text }] or [{ name, bytes }], where a name may hold folders: 'ESP1/ESP1.ino'.
// Returns the archive as a Uint8Array.
function pack(files, when = new Date()) {
  const utf8 = new TextEncoder();
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const date = (Math.max(0, when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const entries = files.map((f) => {
    const data = f.bytes ? Uint8Array.from(f.bytes) : utf8.encode(f.text);
    return { name: utf8.encode(f.name), data, crc: crc32(data), at: 0 };
  });

  let size = 22;
  for (const e of entries) size += 30 + e.name.length + e.data.length + 46 + e.name.length;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let p = 0;
  const u16 = (v) => { view.setUint16(p, v, true); p += 2; };
  const u32 = (v) => { view.setUint32(p, v, true); p += 4; };
  const raw = (bytes) => { out.set(bytes, p); p += bytes.length; };
  // what the entry of a file and its line in the directory have in common
  const common = (e) => {
    u16(20);                // version needed: folders in names
    u16(0x0800);            // names are UTF-8
    u16(0);                 // stored, not compressed
    u16(time); u16(date);
    u32(e.crc); u32(e.data.length); u32(e.data.length);
    u16(e.name.length); u16(0);
  };

  for (const e of entries) {
    e.at = p;
    u32(0x04034B50);
    common(e);
    raw(e.name);
    raw(e.data);
  }
  const dirAt = p;
  for (const e of entries) {
    u32(0x02014B50);
    u16(20);
    common(e);
    u16(0); u16(0); u16(0);       // no comment, one disk, nothing said about the content
    u32(0);
    u32(e.at);
    raw(e.name);
  }
  const dirSize = p - dirAt;
  u32(0x06054B50);
  u16(0); u16(0);
  u16(entries.length); u16(entries.length);
  u32(dirSize); u32(dirAt);
  u16(0);
  return out;
}

PG.zip = { pack, crc32 };
})(globalThis.PG = globalThis.PG || {});
