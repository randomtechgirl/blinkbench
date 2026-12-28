// WiFiUdp.h
// UDP datagrams.

#pragma once

#include <Arduino.h>

#include "IPAddress.h"

extern "C" {
BB_IMPORT("new.WiFiUDP|h()") int __bb_udp_new(void);
BB_IMPORT("m.WiFiUDP.begin|i(hi)") int __bb_udp_begin(int self, int port);
BB_IMPORT("m.WiFiUDP.stop|v(h)") void __bb_udp_stop(int self);
BB_IMPORT("m.WiFiUDP.beginPacket|i(hsi)") int __bb_udp_beginPacket(int self, const char *address, int port);
BB_IMPORT("m.WiFiUDP.add|i(hB)") int __bb_udp_add(int self, const uint8_t *bytes, size_t length);
BB_IMPORT("m.WiFiUDP.endPacket|i(h)") int __bb_udp_endPacket(int self);
BB_IMPORT("m.WiFiUDP.parsePacket|i(h)") int __bb_udp_parsePacket(int self);
BB_IMPORT("m.WiFiUDP.available|i(h)") int __bb_udp_available(int self);
BB_IMPORT("m.WiFiUDP.read|i(h)") int __bb_udp_read(int self);
BB_IMPORT("m.WiFiUDP.read|i(ho)") int __bb_udp_read_bytes(int self, uint8_t *buffer, size_t size);
BB_IMPORT("m.WiFiUDP.peek|i(h)") int __bb_udp_peek(int self);
BB_IMPORT("m.WiFiUDP.clear|v(h)") void __bb_udp_clear(int self);
BB_IMPORT("m.WiFiUDP.remoteIP|p(h)") uint32_t __bb_udp_remoteIP(int self);
BB_IMPORT("m.WiFiUDP.remotePort|i(h)") int __bb_udp_remotePort(int self);
}

class WiFiUDP : public Stream {
 public:
  WiFiUDP() {}

  uint8_t begin(uint16_t port) { return (uint8_t)__bb_udp_begin(self(), port); }
  void stop() { if (_obj.handle()) __bb_udp_stop(_obj.handle()); }

  // The address as numbers: names are not looked up for UDP in the simulator.
  int beginPacket(IPAddress ip, uint16_t port) { return __bb_udp_beginPacket(self(), ip.toString().c_str(), port); }
  int beginPacket(const char *address, uint16_t port) { return __bb_udp_beginPacket(self(), address, port); }
  int endPacket() { return __bb_udp_endPacket(self()); }
  size_t write(uint8_t c) override { return write(&c, 1); }
  size_t write(const uint8_t *buffer, size_t size) override { return size ? __bb_udp_add(self(), buffer, size) : 0; }
  using Print::write;

  int parsePacket() { return __bb_udp_parsePacket(self()); }
  int available() override { return __bb_udp_available(self()); }
  int read() override { return __bb_udp_read(self()); }
  int read(uint8_t *buffer, size_t size) { return size ? __bb_udp_read_bytes(self(), buffer, size) : 0; }
  int read(char *buffer, size_t size) { return read((uint8_t *)buffer, size); }
  int peek() override { return __bb_udp_peek(self()); }
  // drops what is left of the packet that parsePacket() opened
  void flush() override { __bb_udp_clear(self()); }
  void clear() { __bb_udp_clear(self()); }

  IPAddress remoteIP() { return IPAddress(__bb_udp_remoteIP(self())); }
  uint16_t remotePort() { return (uint16_t)__bb_udp_remotePort(self()); }

 protected:
  // a datagram is there or it is not: nothing more arrives by waiting
  int timedRead() override { return read(); }
  int timedPeek() override { return peek(); }

 private:
  bb::Object _obj;
  int self() { if (!_obj.handle()) _obj = bb::Object(__bb_udp_new(), __bb_udp_stop); return _obj.handle(); }
};

typedef WiFiUDP NetworkUDP;
