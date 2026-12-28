// WString.cpp
// The Arduino String class.

#include <Arduino.h>

static const char *digits_of(unsigned long long value, unsigned char base, bool negative, char *end) {
  if (base < 2 || base > 36) base = 10;
  char *p = end;
  *p = 0;
  do {
    const unsigned d = (unsigned)(value % base);
    *--p = (char)(d < 10 ? '0' + d : 'a' + d - 10);
    value /= base;
  } while (value);
  if (negative) *--p = '-';
  return p;
}

static const char *float_text(double value, unsigned int decimals, char *buffer, size_t size) {
  if (decimals > 30) decimals = 30;
  snprintf(buffer, size, "%.*f", (int)decimals, value);
  return buffer;
}

String::String(const char *text) : _buf(nullptr), _cap(0), _len(0) { if (text) concat(text, strlen(text)); }
String::String(const char *text, unsigned int length) : _buf(nullptr), _cap(0), _len(0) { if (text) concat(text, length); }
String::String(const String &other) : _buf(nullptr), _cap(0), _len(0) { concat(other.c_str(), other._len); }
String::String(String &&other) noexcept : _buf(nullptr), _cap(0), _len(0) { move(other); }
String::String(const __FlashStringHelper *text) : String((const char *)text) {}
String::String(char c) : _buf(nullptr), _cap(0), _len(0) { concat(&c, 1); }

#define BB_STRING_INT(type, wide, negative)                                              \
  String::String(type value, unsigned char base) : _buf(nullptr), _cap(0), _len(0) {     \
    char buffer[72];                                                                     \
    const bool minus = (negative) && base == 10;                                         \
    const unsigned long long u = minus ? 0ULL - (unsigned long long)(long long)value : (unsigned long long)(wide)value; \
    concat(digits_of(u, base, minus, buffer + sizeof(buffer) - 1));                      \
  }
BB_STRING_INT(unsigned char, unsigned char, false)
BB_STRING_INT(int, unsigned int, value < 0)
BB_STRING_INT(unsigned int, unsigned int, false)
BB_STRING_INT(long, unsigned long, value < 0)
BB_STRING_INT(unsigned long, unsigned long, false)
BB_STRING_INT(long long, unsigned long long, value < 0)
BB_STRING_INT(unsigned long long, unsigned long long, false)

String::String(float value, unsigned int decimals) : String((double)value, decimals) {}
String::String(double value, unsigned int decimals) : _buf(nullptr), _cap(0), _len(0) {
  char buffer[360];
  concat(float_text(value, decimals, buffer, sizeof(buffer)));
}

String::~String() { free(_buf); }

void String::move(String &other) {
  free(_buf);
  _buf = other._buf; _cap = other._cap; _len = other._len;
  other._buf = nullptr; other._cap = 0; other._len = 0;
}

bool String::reserve(unsigned int size) {
  if (_buf && _cap >= size) return true;
  unsigned int cap = _cap ? _cap * 2 : 15;
  if (cap < size) cap = size;
  char *grown = (char *)realloc(_buf, cap + 1);
  if (!grown) return false;
  if (!_buf) grown[0] = 0;
  _buf = grown;
  _cap = cap;
  return true;
}

String &String::operator=(const String &other) {
  if (this == &other) return *this;
  _len = 0;
  if (_buf) _buf[0] = 0;
  concat(other.c_str(), other._len);
  return *this;
}
String &String::operator=(String &&other) noexcept { if (this != &other) move(other); return *this; }
String &String::operator=(const char *text) {
  // the text may be part of this string
  String copy(text);
  move(copy);
  return *this;
}
String &String::operator=(const __FlashStringHelper *text) { return *this = (const char *)text; }

bool String::concat(const char *text, unsigned int length) {
  if (!text) return false;
  const bool inside = _buf && text >= _buf && text <= _buf + _len;
  const size_t offset = inside ? (size_t)(text - _buf) : 0;
  if (!reserve(_len + length)) return false;
  if (inside) text = _buf + offset;
  memmove(_buf + _len, text, length);
  _len += length;
  _buf[_len] = 0;
  return true;
}
bool String::concat(const String &other) { return concat(other.c_str(), other._len); }
bool String::concat(const char *text) { return text ? concat(text, strlen(text)) : false; }
bool String::concat(const __FlashStringHelper *text) { return concat((const char *)text); }
bool String::concat(char c) { return concat(&c, 1); }
bool String::concat(unsigned char value) { return concat(String(value)); }
bool String::concat(int value) { return concat(String(value)); }
bool String::concat(unsigned int value) { return concat(String(value)); }
bool String::concat(long value) { return concat(String(value)); }
bool String::concat(unsigned long value) { return concat(String(value)); }
bool String::concat(long long value) { return concat(String(value)); }
bool String::concat(unsigned long long value) { return concat(String(value)); }
bool String::concat(float value) { return concat(String(value)); }
bool String::concat(double value) { return concat(String(value)); }

#define BB_STRING_SUM(type)                                                   \
  StringSumHelper &operator+(const StringSumHelper &left, type right) {       \
    StringSumHelper &sum = const_cast<StringSumHelper &>(left);               \
    sum.concat(right);                                                        \
    return sum;                                                               \
  }
BB_STRING_SUM(const String &)
BB_STRING_SUM(const char *)
BB_STRING_SUM(const __FlashStringHelper *)
BB_STRING_SUM(char)
BB_STRING_SUM(unsigned char)
BB_STRING_SUM(int)
BB_STRING_SUM(unsigned int)
BB_STRING_SUM(long)
BB_STRING_SUM(unsigned long)
BB_STRING_SUM(long long)
BB_STRING_SUM(unsigned long long)
BB_STRING_SUM(float)
BB_STRING_SUM(double)

int String::compareTo(const String &other) const {
  const unsigned int n = _len < other._len ? _len : other._len;
  const int c = memcmp(c_str(), other.c_str(), n);
  if (c) return c;
  return _len == other._len ? 0 : _len < other._len ? -1 : 1;
}
bool String::equals(const String &other) const { return _len == other._len && memcmp(c_str(), other.c_str(), _len) == 0; }
bool String::equals(const char *text) const { return text ? strcmp(c_str(), text) == 0 : _len == 0; }
bool String::equalsIgnoreCase(const String &other) const {
  if (_len != other._len) return false;
  const char *a = c_str(), *b = other.c_str();
  for (unsigned int i = 0; i < _len; i++) if (tolower((unsigned char)a[i]) != tolower((unsigned char)b[i])) return false;
  return true;
}
bool String::startsWith(const String &prefix) const { return startsWith(prefix, 0); }
bool String::startsWith(const String &prefix, unsigned int offset) const {
  if (offset > _len || prefix._len > _len - offset) return false;
  return memcmp(c_str() + offset, prefix.c_str(), prefix._len) == 0;
}
bool String::endsWith(const String &suffix) const {
  if (suffix._len > _len) return false;
  return memcmp(c_str() + _len - suffix._len, suffix.c_str(), suffix._len) == 0;
}

char String::charAt(unsigned int index) const { return index < _len ? _buf[index] : 0; }
void String::setCharAt(unsigned int index, char c) { if (index < _len) _buf[index] = c; }
char String::operator[](unsigned int index) const { return charAt(index); }
char &String::operator[](unsigned int index) {
  static char nothing;
  if (index >= _len) { nothing = 0; return nothing; }
  return _buf[index];
}
void String::getBytes(unsigned char *buffer, unsigned int size, unsigned int index) const {
  if (!buffer || !size) return;
  if (index >= _len) { buffer[0] = 0; return; }
  unsigned int n = size - 1;
  if (n > _len - index) n = _len - index;
  memcpy(buffer, _buf + index, n);
  buffer[n] = 0;
}

int String::indexOf(char c, unsigned int from) const {
  if (from >= _len) return -1;
  const char *at = (const char *)memchr(_buf + from, c, _len - from);
  return at ? (int)(at - _buf) : -1;
}
int String::indexOf(const String &text, unsigned int from) const {
  if (from > _len || text._len > _len - from) return -1;
  if (!text._len) return (int)from;
  for (unsigned int i = from; i + text._len <= _len; i++) if (memcmp(_buf + i, text._buf, text._len) == 0) return (int)i;
  return -1;
}
int String::lastIndexOf(char c) const { return _len ? lastIndexOf(c, _len - 1) : -1; }
int String::lastIndexOf(char c, unsigned int from) const {
  if (!_len) return -1;
  if (from >= _len) from = _len - 1;
  for (int i = (int)from; i >= 0; i--) if (_buf[i] == c) return i;
  return -1;
}
int String::lastIndexOf(const String &text) const { return lastIndexOf(text, _len); }
int String::lastIndexOf(const String &text, unsigned int from) const {
  if (text._len > _len) return -1;
  if (from > _len - text._len) from = _len - text._len;
  for (int i = (int)from; i >= 0; i--) if (memcmp(c_str() + i, text.c_str(), text._len) == 0) return i;
  return -1;
}
String String::substring(unsigned int from, unsigned int to) const {
  if (from > to) { const unsigned int t = from; from = to; to = t; }
  if (from >= _len) return String();
  if (to > _len) to = _len;
  return String(_buf + from, to - from);
}

void String::replace(char find, char with) { for (unsigned int i = 0; i < _len; i++) if (_buf[i] == find) _buf[i] = with; }
void String::replace(const String &find, const String &with) {
  if (!_len || !find._len) return;
  String out;
  unsigned int at = 0;
  for (;;) {
    const int hit = indexOf(find, at);
    if (hit < 0) break;
    out.concat(_buf + at, (unsigned int)hit - at);
    out.concat(with);
    at = (unsigned int)hit + find._len;
  }
  if (!at) return;
  out.concat(_buf + at, _len - at);
  move(out);
}
void String::remove(unsigned int index) { remove(index, (unsigned int)-1); }
void String::remove(unsigned int index, unsigned int count) {
  if (index >= _len || !count) return;
  if (count > _len - index) count = _len - index;
  memmove(_buf + index, _buf + index + count, _len - index - count);
  _len -= count;
  _buf[_len] = 0;
}
void String::toLowerCase() { for (unsigned int i = 0; i < _len; i++) _buf[i] = (char)tolower((unsigned char)_buf[i]); }
void String::toUpperCase() { for (unsigned int i = 0; i < _len; i++) _buf[i] = (char)toupper((unsigned char)_buf[i]); }
void String::trim() {
  if (!_len) return;
  unsigned int from = 0, to = _len;
  while (from < to && isspace((unsigned char)_buf[from])) from++;
  while (to > from && isspace((unsigned char)_buf[to - 1])) to--;
  memmove(_buf, _buf + from, to - from);
  _len = to - from;
  _buf[_len] = 0;
}

long String::toInt() const { return _buf ? atol(_buf) : 0; }
float String::toFloat() const { return _buf ? (float)atof(_buf) : 0; }
double String::toDouble() const { return _buf ? atof(_buf) : 0; }
