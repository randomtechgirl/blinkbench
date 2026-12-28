// Stream.h
// Reading on top of available(), read() and peek(): text, numbers, and waiting for them
// for as long as setTimeout() says.

#pragma once

#include "Print.h"

class Stream : public Print {
 public:
  Stream() : _timeout(1000) {}

  virtual int available() = 0;
  virtual int read() = 0;
  virtual int peek() = 0;

  virtual void setTimeout(unsigned long ms) { _timeout = ms; }
  unsigned long getTimeout() const { return _timeout; }

  bool find(const char *target);
  bool find(const char *target, size_t length);
  bool find(char target) { return find(&target, 1); }
  bool findUntil(const char *target, const char *terminator);

  virtual long parseInt();
  virtual float parseFloat();

  virtual size_t readBytes(char *buffer, size_t length);
  size_t readBytes(uint8_t *buffer, size_t length) { return readBytes((char *)buffer, length); }
  virtual size_t readBytesUntil(char terminator, char *buffer, size_t length);
  size_t readBytesUntil(char terminator, uint8_t *buffer, size_t length) { return readBytesUntil(terminator, (char *)buffer, length); }
  virtual String readString();
  virtual String readStringUntil(char terminator);

 protected:
  unsigned long _timeout;
  // the next byte, waiting for it up to the timeout; -1 when none came
  virtual int timedRead();
  virtual int timedPeek();
};
