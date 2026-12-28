// WiFiClient.h
// One end of a TCP connection. Copies of a WiFiClient are the same connection; it is
// closed when the last copy is gone, or by stop().

#pragma once

#include <Arduino.h>

#include "IPAddress.h"

extern "C" {
BB_IMPORT("new.WiFiClient|h()") int __bb_client_new(void);
BB_IMPORT("m.WiFiClient.connect|i(hsi)") int __bb_client_connect(int self, const char *host, int port);
BB_IMPORT("m.WiFiClient.connect|i(hsii)") int __bb_client_connect_ms(int self, const char *host, int port, int timeout_ms);
BB_IMPORT("m.WiFiClient.connected|z(h)") bool __bb_client_connected(int self);
BB_IMPORT("m.WiFiClient.available|i(h)") int __bb_client_available(int self);
BB_IMPORT("m.WiFiClient.read|i(h)") int __bb_client_read(int self);
BB_IMPORT("m.WiFiClient.read|i(ho)") int __bb_client_read_bytes(int self, uint8_t *buffer, size_t size);
BB_IMPORT("m.WiFiClient.peek|i(h)") int __bb_client_peek(int self);
BB_IMPORT("m.WiFiClient.wait|z(h)") bool __bb_client_wait(int self);
BB_IMPORT("m.WiFiClient.readStringUntil|s(hi)") int __bb_client_readStringUntil(int self, int terminator);
BB_IMPORT("m.WiFiClient.readString|s(h)") int __bb_client_readString(int self);
BB_IMPORT("m.WiFiClient.send|i(hB)") int __bb_client_send(int self, const uint8_t *bytes, size_t length);
BB_IMPORT("m.WiFiClient.stop|v(h)") void __bb_client_stop(int self);
BB_IMPORT("m.WiFiClient.setTimeout|v(hu)") void __bb_client_setTimeout(int self, uint32_t ms);
BB_IMPORT("m.WiFiClient.setNoDelay|v(hz)") void __bb_client_setNoDelay(int self, bool on);
BB_IMPORT("m.WiFiClient.remoteIP|p(h)") uint32_t __bb_client_remoteIP(int self);
BB_IMPORT("m.WiFiClient.remotePort|i(h)") int __bb_client_remotePort(int self);
BB_IMPORT("m.WiFiClient.localIP|p(h)") uint32_t __bb_client_localIP(int self);
BB_IMPORT("m.WiFiClient.localPort|i(h)") int __bb_client_localPort(int self);
}

class Client : public Stream {
 public:
  virtual int connect(IPAddress ip, uint16_t port) = 0;
  virtual int connect(const char *host, uint16_t port) = 0;
  virtual void stop() = 0;
  virtual uint8_t connected() = 0;
  virtual operator bool() = 0;
};

class WiFiClient : public Client {
 public:
  WiFiClient() {}
  // a connection the simulator already has: one that a server accepted
  explicit WiFiClient(int handle) : _obj(handle, __bb_client_stop) {}

  int connect(IPAddress ip, uint16_t port) override { return __bb_client_connect(self(), ip.toString().c_str(), port); }
  int connect(IPAddress ip, uint16_t port, int32_t timeout_ms) { return __bb_client_connect_ms(self(), ip.toString().c_str(), port, timeout_ms); }
  int connect(const char *host, uint16_t port) override { return __bb_client_connect(self(), host, port); }
  int connect(const char *host, uint16_t port, int32_t timeout_ms) { return __bb_client_connect_ms(self(), host, port, timeout_ms); }
  void stop() override { if (_obj.handle()) __bb_client_stop(_obj.handle()); }
  uint8_t connected() override { return _obj.handle() && __bb_client_connected(_obj.handle()); }
  operator bool() override { return connected(); }

  int available() override { return _obj.handle() ? __bb_client_available(_obj.handle()) : 0; }
  int read() override { return _obj.handle() ? __bb_client_read(_obj.handle()) : -1; }
  int read(uint8_t *buffer, size_t size) { return _obj.handle() && size ? __bb_client_read_bytes(_obj.handle(), buffer, size) : 0; }
  int peek() override { return _obj.handle() ? __bb_client_peek(_obj.handle()) : -1; }
  void flush() override {}
  void clear() { while (available() > 0) read(); }

  size_t write(uint8_t c) override { return write(&c, 1); }
  size_t write(const uint8_t *buffer, size_t size) override { return _obj.handle() && size ? __bb_client_send(_obj.handle(), buffer, size) : 0; }
  using Print::write;

  void setTimeout(unsigned long ms) override { _timeout = ms; __bb_client_setTimeout(self(), ms); }
  void setNoDelay(bool on) { __bb_client_setNoDelay(self(), on); }
  String readStringUntil(char terminator) override { return _obj.handle() ? bb::text(__bb_client_readStringUntil(_obj.handle(), (uint8_t)terminator)) : String(); }
  String readString() override { return _obj.handle() ? bb::text(__bb_client_readString(_obj.handle())) : String(); }
  size_t readBytes(char *buffer, size_t length) override;
  using Stream::readBytes;

  IPAddress remoteIP() { return IPAddress(_obj.handle() ? __bb_client_remoteIP(_obj.handle()) : 0); }
  uint16_t remotePort() { return _obj.handle() ? (uint16_t)__bb_client_remotePort(_obj.handle()) : 0; }
  IPAddress localIP() { return IPAddress(_obj.handle() ? __bb_client_localIP(_obj.handle()) : 0); }
  uint16_t localPort() { return _obj.handle() ? (uint16_t)__bb_client_localPort(_obj.handle()) : 0; }

  bool operator==(const WiFiClient &other) const { return _obj.handle() == other._obj.handle(); }
  bool operator!=(const WiFiClient &other) const { return !(*this == other); }

 protected:
  int timedRead() override;
  int timedPeek() override;

 private:
  bb::Object _obj;
  int self() { if (!_obj.handle()) _obj = bb::Object(__bb_client_new(), __bb_client_stop); return _obj.handle(); }
};

typedef WiFiClient NetworkClient;
