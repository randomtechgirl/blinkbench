// Stream.cpp
// Reading text and numbers with a timeout, on top of available(), read() and peek().

#include <Arduino.h>

int Stream::timedRead() {
  int c = read();
  if (c >= 0) return c;
  const unsigned long start = millis();
  while (millis() - start < _timeout) {
    delay(1);
    c = read();
    if (c >= 0) return c;
  }
  return -1;
}

int Stream::timedPeek() {
  int c = peek();
  if (c >= 0) return c;
  const unsigned long start = millis();
  while (millis() - start < _timeout) {
    delay(1);
    c = peek();
    if (c >= 0) return c;
  }
  return -1;
}

bool Stream::find(const char *target) { return target ? find(target, strlen(target)) : false; }

bool Stream::find(const char *target, size_t length) {
  if (!length) return true;
  size_t at = 0;
  for (;;) {
    const int c = timedRead();
    if (c < 0) return false;
    if ((char)c == target[at]) {
      if (++at == length) return true;
    } else {
      at = (char)c == target[0] ? 1 : 0;
    }
  }
}

bool Stream::findUntil(const char *target, const char *terminator) {
  const size_t length = target ? strlen(target) : 0, stop = terminator ? strlen(terminator) : 0;
  if (!length) return true;
  size_t at = 0, end = 0;
  for (;;) {
    const int c = timedRead();
    if (c < 0) return false;
    if ((char)c == target[at]) { if (++at == length) return true; } else at = (char)c == target[0] ? 1 : 0;
    if (stop) { if ((char)c == terminator[end]) { if (++end == stop) return false; } else end = (char)c == terminator[0] ? 1 : 0; }
  }
}

long Stream::parseInt() {
  int c;
  // skip what is not the start of a number
  for (;;) {
    c = timedPeek();
    if (c < 0) return 0;
    if (c == '-' || (c >= '0' && c <= '9')) break;
    read();
  }
  bool negative = false;
  long value = 0;
  do {
    if (c == '-') negative = true; else value = value * 10 + (c - '0');
    read();
    c = timedPeek();
  } while (c >= '0' && c <= '9');
  return negative ? -value : value;
}

float Stream::parseFloat() {
  int c;
  for (;;) {
    c = timedPeek();
    if (c < 0) return 0;
    if (c == '-' || c == '.' || (c >= '0' && c <= '9')) break;
    read();
  }
  bool negative = false, fraction = false;
  double value = 0, scale = 1;
  do {
    if (c == '-') negative = true;
    else if (c == '.') fraction = true;
    else { value = value * 10 + (c - '0'); if (fraction) scale *= 0.1; }
    read();
    c = timedPeek();
  } while ((c >= '0' && c <= '9') || (c == '.' && !fraction));
  value *= scale;
  return (float)(negative ? -value : value);
}

size_t Stream::readBytes(char *buffer, size_t length) {
  size_t n = 0;
  while (n < length) {
    const int c = timedRead();
    if (c < 0) break;
    buffer[n++] = (char)c;
  }
  return n;
}

size_t Stream::readBytesUntil(char terminator, char *buffer, size_t length) {
  size_t n = 0;
  while (n < length) {
    const int c = timedRead();
    if (c < 0 || (char)c == terminator) break;
    buffer[n++] = (char)c;
  }
  return n;
}

String Stream::readString() {
  String out;
  for (int c = timedRead(); c >= 0; c = timedRead()) out += (char)c;
  return out;
}

String Stream::readStringUntil(char terminator) {
  String out;
  for (int c = timedRead(); c >= 0 && (char)c != terminator; c = timedRead()) out += (char)c;
  return out;
}
