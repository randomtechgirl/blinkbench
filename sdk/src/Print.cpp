// Print.cpp
// print(), println() and printf() on top of write().

#include <Arduino.h>

size_t Print::write(const uint8_t *buffer, size_t size) {
  size_t n = 0;
  while (size--) {
    if (!write(*buffer++)) break;
    n++;
  }
  return n;
}

size_t Print::vprintf(const char *format, va_list args) {
  char small[128];
  va_list copy;
  va_copy(copy, args);
  const int need = vsnprintf(small, sizeof(small), format, copy);
  va_end(copy);
  if (need < 0) return 0;
  if (need < (int)sizeof(small)) return write((const uint8_t *)small, need);
  char *big = (char *)malloc(need + 1);
  if (!big) return 0;
  vsnprintf(big, need + 1, format, args);
  const size_t n = write((const uint8_t *)big, need);
  free(big);
  return n;
}

size_t Print::printf(const char *format, ...) {
  va_list args;
  va_start(args, format);
  const size_t n = vprintf(format, args);
  va_end(args);
  return n;
}

size_t Print::printNumber(unsigned long long value, int base, bool negative) {
  char buffer[72];
  char *p = buffer + sizeof(buffer) - 1;
  *p = 0;
  if (base < 2 || base > 36) base = 10;
  do {
    const unsigned d = (unsigned)(value % base);
    *--p = (char)(d < 10 ? '0' + d : 'A' + d - 10);
    value /= base;
  } while (value);
  if (negative) *--p = '-';
  return write(p);
}

size_t Print::print(const __FlashStringHelper *text) { return write((const char *)text); }
size_t Print::print(const String &text) { return write((const uint8_t *)text.c_str(), text.length()); }
size_t Print::print(const char *text) { return write(text); }
size_t Print::print(char c) { return write((uint8_t)c); }
size_t Print::print(unsigned char value, int base) { return print((unsigned long long)value, base); }
size_t Print::print(int value, int base) { return print((long)value, base); }
size_t Print::print(unsigned int value, int base) { return print((unsigned long long)value, base); }
// a negative number in another base than ten shows its bits, as on the chip
size_t Print::print(long value, int base) {
  if (base == 0) return write((uint8_t)value);
  if (base == 10 && value < 0) return printNumber(0UL - (unsigned long)value, 10, true);
  return printNumber((unsigned long)value, base, false);
}
size_t Print::print(unsigned long value, int base) { return print((unsigned long long)value, base); }
size_t Print::print(long long value, int base) {
  if (base == 0) return write((uint8_t)value);
  if (base == 10 && value < 0) return printNumber(0ULL - (unsigned long long)value, 10, true);
  return printNumber((unsigned long long)value, base, false);
}
size_t Print::print(unsigned long long value, int base) {
  if (base == 0) return write((uint8_t)value);
  return printNumber(value, base, false);
}
size_t Print::print(double value, int decimals) {
  char buffer[360];
  if (decimals < 0) decimals = 2;
  if (decimals > 30) decimals = 30;
  if (isnan(value)) return write("nan");
  if (isinf(value)) return write(value < 0 ? "-inf" : "inf");
  if (value > 4294967040.0 || value < -4294967040.0) return write("ovf");
  const int n = snprintf(buffer, sizeof(buffer), "%.*f", decimals, value);
  return n > 0 ? write((const uint8_t *)buffer, n) : 0;
}
size_t Print::print(const Printable &thing) { return thing.printTo(*this); }

size_t Print::println(void) { return write("\r\n"); }

// one write for the text and the end of the line, where the text is short enough
static size_t line(Print &out, const char *text, size_t length) {
  char buffer[160];
  if (length + 2 > sizeof(buffer)) {
    const size_t n = out.write((const uint8_t *)text, length);
    return n + out.write("\r\n");
  }
  memcpy(buffer, text, length);
  buffer[length] = '\r';
  buffer[length + 1] = '\n';
  return out.write((const uint8_t *)buffer, length + 2);
}

size_t Print::println(const __FlashStringHelper *text) { return println((const char *)text); }
size_t Print::println(const String &text) { return line(*this, text.c_str(), text.length()); }
size_t Print::println(const char *text) { return text ? line(*this, text, strlen(text)) : println(); }
size_t Print::println(char c) { return line(*this, &c, 1); }
size_t Print::println(unsigned char value, int base) { return print(value, base) + println(); }
size_t Print::println(int value, int base) { return println((long long)value, base); }
size_t Print::println(unsigned int value, int base) { return println((unsigned long long)value, base); }
size_t Print::println(long value, int base) { return println((long long)value, base); }
size_t Print::println(unsigned long value, int base) { return println((unsigned long long)value, base); }
size_t Print::println(long long value, int base) {
  if (base != 10) return print(value, base) + println();
  return println(String(value));
}
size_t Print::println(unsigned long long value, int base) {
  if (base != 10) return print(value, base) + println();
  return println(String(value));
}
size_t Print::println(double value, int decimals) {
  if (isnan(value) || isinf(value) || value > 4294967040.0 || value < -4294967040.0) return print(value, decimals) + println();
  return println(String(value, (unsigned int)(decimals < 0 ? 2 : decimals)));
}
size_t Print::println(const Printable &thing) { return print(thing) + println(); }
