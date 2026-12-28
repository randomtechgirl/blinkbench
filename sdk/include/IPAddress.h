// IPAddress.h
// An IPv4 address.

#pragma once

#include <stdint.h>

#include "Printable.h"
#include "WString.h"

class IPAddress : public Printable {
 public:
  IPAddress() : _addr(0) {}
  IPAddress(uint8_t a, uint8_t b, uint8_t c, uint8_t d) : _addr((uint32_t)a | ((uint32_t)b << 8) | ((uint32_t)c << 16) | ((uint32_t)d << 24)) {}
  IPAddress(uint32_t address) : _addr(address) {}
  IPAddress(const uint8_t *bytes) { memcpy(&_addr, bytes, 4); }
  IPAddress(const char *text) { fromString(text); }

  bool fromString(const char *text);
  bool fromString(const String &text) { return fromString(text.c_str()); }
  String toString() const;

  // the address as one number: the first of the four numbers is the lowest byte
  operator uint32_t() const { return _addr; }
  bool operator==(const IPAddress &other) const { return _addr == other._addr; }
  bool operator!=(const IPAddress &other) const { return _addr != other._addr; }
  bool operator==(uint32_t other) const { return _addr == other; }
  bool operator!=(uint32_t other) const { return _addr != other; }
  uint8_t operator[](int index) const { return ((const uint8_t *)&_addr)[index & 3]; }
  uint8_t &operator[](int index) { return ((uint8_t *)&_addr)[index & 3]; }
  IPAddress &operator=(uint32_t address) { _addr = address; return *this; }
  IPAddress &operator=(const char *text) { fromString(text); return *this; }

  size_t printTo(Print &p) const override;

 private:
  uint32_t _addr;
};

extern const IPAddress INADDR_NONE;
#define INADDR_ANY IPAddress()
