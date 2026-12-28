// IPAddress.cpp

#include <Arduino.h>

const IPAddress INADDR_NONE(0, 0, 0, 0);

bool IPAddress::fromString(const char *text) {
  uint8_t parts[4];
  int at = 0, value = -1;
  if (!text) { _addr = 0; return false; }
  for (const char *p = text;; p++) {
    if (*p >= '0' && *p <= '9') {
      value = (value < 0 ? 0 : value * 10) + (*p - '0');
      if (value > 255) { _addr = 0; return false; }
    } else if (*p == '.' || *p == 0) {
      if (value < 0 || at > 3) { _addr = 0; return false; }
      parts[at++] = (uint8_t)value;
      value = -1;
      if (*p == 0) break;
    } else { _addr = 0; return false; }
  }
  if (at != 4) { _addr = 0; return false; }
  memcpy(&_addr, parts, 4);
  return true;
}

String IPAddress::toString() const {
  char buffer[16];
  const uint8_t *b = (const uint8_t *)&_addr;
  snprintf(buffer, sizeof(buffer), "%u.%u.%u.%u", b[0], b[1], b[2], b[3]);
  return String(buffer);
}

size_t IPAddress::printTo(Print &p) const { return p.print(toString()); }
