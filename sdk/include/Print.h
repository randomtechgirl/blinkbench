// Print.h
// print(), println() and printf() for everything that takes text: the serial ports,
// network connections, displays. A class gives write(); the rest is built on it here.

#pragma once

#include <stdarg.h>
#include <stddef.h>
#include <stdint.h>

#include "Printable.h"
#include "WString.h"

class Print {
 public:
  Print() : _error(0) {}
  virtual ~Print() {}

  virtual size_t write(uint8_t c) = 0;
  virtual size_t write(const uint8_t *buffer, size_t size);
  size_t write(const char *text) { return text ? write((const uint8_t *)text, strlen(text)) : 0; }
  size_t write(const char *buffer, size_t size) { return write((const uint8_t *)buffer, size); }
  // write(0) would otherwise be a question between a byte and a null pointer
  size_t write(int value) { return write((uint8_t)value); }
  size_t write(unsigned int value) { return write((uint8_t)value); }
  size_t write(long value) { return write((uint8_t)value); }
  size_t write(unsigned long value) { return write((uint8_t)value); }
  virtual int availableForWrite() { return 0; }
  virtual void flush() {}

  int getWriteError() { return _error; }
  void clearWriteError() { _error = 0; }

  size_t printf(const char *format, ...) __attribute__((format(printf, 2, 3)));
  size_t vprintf(const char *format, va_list args);

  size_t print(const __FlashStringHelper *text);
  size_t print(const String &text);
  size_t print(const char *text);
  size_t print(char c);
  size_t print(unsigned char value, int base = 10);
  size_t print(int value, int base = 10);
  size_t print(unsigned int value, int base = 10);
  size_t print(long value, int base = 10);
  size_t print(unsigned long value, int base = 10);
  size_t print(long long value, int base = 10);
  size_t print(unsigned long long value, int base = 10);
  size_t print(double value, int decimals = 2);
  size_t print(const Printable &thing);

  size_t println(void);
  size_t println(const __FlashStringHelper *text);
  size_t println(const String &text);
  size_t println(const char *text);
  size_t println(char c);
  size_t println(unsigned char value, int base = 10);
  size_t println(int value, int base = 10);
  size_t println(unsigned int value, int base = 10);
  size_t println(long value, int base = 10);
  size_t println(unsigned long value, int base = 10);
  size_t println(long long value, int base = 10);
  size_t println(unsigned long long value, int base = 10);
  size_t println(double value, int decimals = 2);
  size_t println(const Printable &thing);

 protected:
  void setWriteError(int error = 1) { _error = error; }

 private:
  int _error;
  size_t printNumber(unsigned long long value, int base, bool negative);
};
