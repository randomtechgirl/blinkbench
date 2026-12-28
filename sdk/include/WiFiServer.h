// WiFiServer.h
// A TCP server: listens on a port and hands out the connections that come in.

#pragma once

#include <Arduino.h>

#include "WiFiClient.h"

extern "C" {
BB_IMPORT("new.WiFiServer|h(ii)") int __bb_server_new(int port, int max_clients);
BB_IMPORT("m.WiFiServer.begin|v(hi)") void __bb_server_begin(int self, int port);
BB_IMPORT("m.WiFiServer.accept|h(h)") int __bb_server_accept(int self);
BB_IMPORT("m.WiFiServer.hasClient|z(h)") bool __bb_server_hasClient(int self);
BB_IMPORT("m.WiFiServer.ok|z(h)") bool __bb_server_ok(int self);
BB_IMPORT("m.WiFiServer.end|v(h)") void __bb_server_end(int self);
}

class WiFiServer {
 public:
  explicit WiFiServer(uint16_t port = 80, uint8_t max_clients = 4) : _obj(__bb_server_new(port, max_clients), __bb_server_end) {}

  void begin(uint16_t port = 0) { __bb_server_begin(_obj.handle(), port); }
  // The next connection that came in. Test the result: if (client) { ... }
  WiFiClient accept() { return WiFiClient(__bb_server_accept(_obj.handle())); }
  WiFiClient available() { return accept(); }
  bool hasClient() { return __bb_server_hasClient(_obj.handle()); }
  void end() { __bb_server_end(_obj.handle()); }
  void close() { end(); }
  void stop() { end(); }
  void setNoDelay(bool on) { (void)on; }
  operator bool() { return __bb_server_ok(_obj.handle()); }

 private:
  bb::Object _obj;
};

typedef WiFiServer NetworkServer;
