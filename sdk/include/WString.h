// WString.h
// The Arduino String class. It is compiled into the firmware, so it behaves here as it
// does on the chip.

#pragma once

#ifdef __cplusplus

#include <stddef.h>
#include <stdint.h>
#include <string.h>

class __FlashStringHelper;
#define FPSTR(p) (reinterpret_cast<const __FlashStringHelper *>(p))
#define F(text) (FPSTR(text))

class StringSumHelper;

class String {
 public:
  String(const char *text = "");
  String(const char *text, unsigned int length);
  String(const String &other);
  String(String &&other) noexcept;
  String(const __FlashStringHelper *text);
  explicit String(char c);
  explicit String(unsigned char value, unsigned char base = 10);
  explicit String(int value, unsigned char base = 10);
  explicit String(unsigned int value, unsigned char base = 10);
  explicit String(long value, unsigned char base = 10);
  explicit String(unsigned long value, unsigned char base = 10);
  explicit String(long long value, unsigned char base = 10);
  explicit String(unsigned long long value, unsigned char base = 10);
  explicit String(float value, unsigned int decimals = 2);
  explicit String(double value, unsigned int decimals = 2);
  ~String();

  bool reserve(unsigned int size);
  unsigned int length() const { return _len; }
  bool isEmpty() const { return _len == 0; }
  void clear() { _len = 0; if (_buf) _buf[0] = 0; }

  String &operator=(const String &other);
  String &operator=(String &&other) noexcept;
  String &operator=(const char *text);
  String &operator=(const __FlashStringHelper *text);

  bool concat(const String &other);
  bool concat(const char *text);
  bool concat(const char *text, unsigned int length);
  bool concat(const __FlashStringHelper *text);
  bool concat(char c);
  bool concat(unsigned char value);
  bool concat(int value);
  bool concat(unsigned int value);
  bool concat(long value);
  bool concat(unsigned long value);
  bool concat(long long value);
  bool concat(unsigned long long value);
  bool concat(float value);
  bool concat(double value);

  template <typename T> String &operator+=(const T &value) { concat(value); return *this; }

  friend StringSumHelper &operator+(const StringSumHelper &left, const String &right);
  friend StringSumHelper &operator+(const StringSumHelper &left, const char *right);
  friend StringSumHelper &operator+(const StringSumHelper &left, const __FlashStringHelper *right);
  friend StringSumHelper &operator+(const StringSumHelper &left, char right);
  friend StringSumHelper &operator+(const StringSumHelper &left, unsigned char right);
  friend StringSumHelper &operator+(const StringSumHelper &left, int right);
  friend StringSumHelper &operator+(const StringSumHelper &left, unsigned int right);
  friend StringSumHelper &operator+(const StringSumHelper &left, long right);
  friend StringSumHelper &operator+(const StringSumHelper &left, unsigned long right);
  friend StringSumHelper &operator+(const StringSumHelper &left, long long right);
  friend StringSumHelper &operator+(const StringSumHelper &left, unsigned long long right);
  friend StringSumHelper &operator+(const StringSumHelper &left, float right);
  friend StringSumHelper &operator+(const StringSumHelper &left, double right);

  explicit operator bool() const { return _buf != nullptr; }
  int compareTo(const String &other) const;
  bool equals(const String &other) const;
  bool equals(const char *text) const;
  bool equalsIgnoreCase(const String &other) const;
  bool operator==(const String &other) const { return equals(other); }
  bool operator==(const char *text) const { return equals(text); }
  bool operator!=(const String &other) const { return !equals(other); }
  bool operator!=(const char *text) const { return !equals(text); }
  bool operator<(const String &other) const { return compareTo(other) < 0; }
  bool operator>(const String &other) const { return compareTo(other) > 0; }
  bool operator<=(const String &other) const { return compareTo(other) <= 0; }
  bool operator>=(const String &other) const { return compareTo(other) >= 0; }
  bool startsWith(const String &prefix) const;
  bool startsWith(const String &prefix, unsigned int offset) const;
  bool endsWith(const String &suffix) const;

  char charAt(unsigned int index) const;
  void setCharAt(unsigned int index, char c);
  char operator[](unsigned int index) const;
  char &operator[](unsigned int index);
  void getBytes(unsigned char *buffer, unsigned int size, unsigned int index = 0) const;
  void toCharArray(char *buffer, unsigned int size, unsigned int index = 0) const { getBytes((unsigned char *)buffer, size, index); }
  const char *c_str() const { return _buf ? _buf : ""; }
  char *begin() { return _buf; }
  char *end() { return _buf + _len; }
  const char *begin() const { return c_str(); }
  const char *end() const { return c_str() + _len; }

  int indexOf(char c, unsigned int from = 0) const;
  int indexOf(const String &text, unsigned int from = 0) const;
  int lastIndexOf(char c) const;
  int lastIndexOf(char c, unsigned int from) const;
  int lastIndexOf(const String &text) const;
  int lastIndexOf(const String &text, unsigned int from) const;
  String substring(unsigned int from) const { return substring(from, _len); }
  String substring(unsigned int from, unsigned int to) const;

  void replace(char find, char with);
  void replace(const String &find, const String &with);
  void remove(unsigned int index);
  void remove(unsigned int index, unsigned int count);
  void toLowerCase();
  void toUpperCase();
  void trim();

  long toInt() const;
  float toFloat() const;
  double toDouble() const;

 protected:
  char *_buf;
  unsigned int _cap;
  unsigned int _len;
  void move(String &other);
};

inline bool operator==(const char *left, const String &right) { return right.equals(left); }
inline bool operator!=(const char *left, const String &right) { return !right.equals(left); }

class StringSumHelper : public String {
 public:
  StringSumHelper(const String &s) : String(s) {}
  StringSumHelper(const char *p) : String(p) {}
  StringSumHelper(const __FlashStringHelper *p) : String(p) {}
  StringSumHelper(char c) : String(c) {}
  StringSumHelper(unsigned char num) : String(num) {}
  StringSumHelper(int num) : String(num) {}
  StringSumHelper(unsigned int num) : String(num) {}
  StringSumHelper(long num) : String(num) {}
  StringSumHelper(unsigned long num) : String(num) {}
  StringSumHelper(long long num) : String(num) {}
  StringSumHelper(unsigned long long num) : String(num) {}
  StringSumHelper(float num) : String(num) {}
  StringSumHelper(double num) : String(num) {}
};

#endif
