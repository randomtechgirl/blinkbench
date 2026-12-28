// Preferences.h
// Named values in the flash memory. They outlast a reset and a new start of the
// simulation; the Pins tab shows them.

#pragma once

#include <Arduino.h>

extern "C" {
BB_IMPORT("new.Preferences|h()") int __bb_prefs_new(void);
BB_IMPORT("m.Preferences.begin|z(hsz)") bool __bb_prefs_begin(int self, const char *name, bool read_only);
BB_IMPORT("m.Preferences.end|v(h)") void __bb_prefs_end(int self);
BB_IMPORT("m.Preferences.clear|z(h)") bool __bb_prefs_clear(int self);
BB_IMPORT("m.Preferences.remove|z(hs)") bool __bb_prefs_remove(int self, const char *key);
BB_IMPORT("m.Preferences.isKey|z(hs)") bool __bb_prefs_isKey(int self, const char *key);
BB_IMPORT("m.Preferences.putChar|i(hsi)") int __bb_prefs_putChar(int self, const char *key, int value);
BB_IMPORT("m.Preferences.putUChar|i(hsi)") int __bb_prefs_putUChar(int self, const char *key, int value);
BB_IMPORT("m.Preferences.putShort|i(hsi)") int __bb_prefs_putShort(int self, const char *key, int value);
BB_IMPORT("m.Preferences.putUShort|i(hsi)") int __bb_prefs_putUShort(int self, const char *key, int value);
BB_IMPORT("m.Preferences.putInt|i(hsi)") int __bb_prefs_putInt(int self, const char *key, int value);
BB_IMPORT("m.Preferences.putUInt|i(hsu)") int __bb_prefs_putUInt(int self, const char *key, uint32_t value);
BB_IMPORT("m.Preferences.putLong|i(hsi)") int __bb_prefs_putLong(int self, const char *key, int value);
BB_IMPORT("m.Preferences.putULong|i(hsu)") int __bb_prefs_putULong(int self, const char *key, uint32_t value);
BB_IMPORT("m.Preferences.putFloat|i(hsd)") int __bb_prefs_putFloat(int self, const char *key, double value);
BB_IMPORT("m.Preferences.putDouble|i(hsd)") int __bb_prefs_putDouble(int self, const char *key, double value);
BB_IMPORT("m.Preferences.putBool|i(hsz)") int __bb_prefs_putBool(int self, const char *key, bool value);
BB_IMPORT("m.Preferences.putString|i(hss)") int __bb_prefs_putString(int self, const char *key, const char *value);
BB_IMPORT("m.Preferences.getChar|i(hsi)") int __bb_prefs_getChar(int self, const char *key, int fallback);
BB_IMPORT("m.Preferences.getUChar|i(hsi)") int __bb_prefs_getUChar(int self, const char *key, int fallback);
BB_IMPORT("m.Preferences.getShort|i(hsi)") int __bb_prefs_getShort(int self, const char *key, int fallback);
BB_IMPORT("m.Preferences.getUShort|i(hsi)") int __bb_prefs_getUShort(int self, const char *key, int fallback);
BB_IMPORT("m.Preferences.getInt|i(hsi)") int __bb_prefs_getInt(int self, const char *key, int fallback);
BB_IMPORT("m.Preferences.getUInt|u(hsu)") uint32_t __bb_prefs_getUInt(int self, const char *key, uint32_t fallback);
BB_IMPORT("m.Preferences.getLong|i(hsi)") int __bb_prefs_getLong(int self, const char *key, int fallback);
BB_IMPORT("m.Preferences.getULong|u(hsu)") uint32_t __bb_prefs_getULong(int self, const char *key, uint32_t fallback);
BB_IMPORT("m.Preferences.getFloat|d(hsd)") double __bb_prefs_getFloat(int self, const char *key, double fallback);
BB_IMPORT("m.Preferences.getDouble|d(hsd)") double __bb_prefs_getDouble(int self, const char *key, double fallback);
BB_IMPORT("m.Preferences.getBool|z(hsz)") bool __bb_prefs_getBool(int self, const char *key, bool fallback);
BB_IMPORT("m.Preferences.getString|s(hss)") int __bb_prefs_getString(int self, const char *key, const char *fallback);
}

class Preferences {
 public:
  Preferences() {}

  bool begin(const char *name, bool read_only = false, const char *partition = nullptr) { (void)partition; return __bb_prefs_begin(self(), name, read_only); }
  void end() { __bb_prefs_end(self()); }
  bool clear() { return __bb_prefs_clear(self()); }
  bool remove(const char *key) { return __bb_prefs_remove(self(), key); }
  bool isKey(const char *key) { return __bb_prefs_isKey(self(), key); }

  size_t putChar(const char *key, int8_t value) { return __bb_prefs_putChar(self(), key, value); }
  size_t putUChar(const char *key, uint8_t value) { return __bb_prefs_putUChar(self(), key, value); }
  size_t putShort(const char *key, int16_t value) { return __bb_prefs_putShort(self(), key, value); }
  size_t putUShort(const char *key, uint16_t value) { return __bb_prefs_putUShort(self(), key, value); }
  size_t putInt(const char *key, int32_t value) { return __bb_prefs_putInt(self(), key, value); }
  size_t putUInt(const char *key, uint32_t value) { return __bb_prefs_putUInt(self(), key, value); }
  size_t putLong(const char *key, int32_t value) { return __bb_prefs_putLong(self(), key, value); }
  size_t putULong(const char *key, uint32_t value) { return __bb_prefs_putULong(self(), key, value); }
  size_t putFloat(const char *key, float value) { return __bb_prefs_putFloat(self(), key, value); }
  size_t putDouble(const char *key, double value) { return __bb_prefs_putDouble(self(), key, value); }
  size_t putBool(const char *key, bool value) { return __bb_prefs_putBool(self(), key, value); }
  size_t putString(const char *key, const char *value) { return __bb_prefs_putString(self(), key, value ? value : ""); }
  size_t putString(const char *key, const String &value) { return __bb_prefs_putString(self(), key, value.c_str()); }

  int8_t getChar(const char *key, int8_t fallback = 0) { return (int8_t)__bb_prefs_getChar(self(), key, fallback); }
  uint8_t getUChar(const char *key, uint8_t fallback = 0) { return (uint8_t)__bb_prefs_getUChar(self(), key, fallback); }
  int16_t getShort(const char *key, int16_t fallback = 0) { return (int16_t)__bb_prefs_getShort(self(), key, fallback); }
  uint16_t getUShort(const char *key, uint16_t fallback = 0) { return (uint16_t)__bb_prefs_getUShort(self(), key, fallback); }
  int32_t getInt(const char *key, int32_t fallback = 0) { return __bb_prefs_getInt(self(), key, fallback); }
  uint32_t getUInt(const char *key, uint32_t fallback = 0) { return __bb_prefs_getUInt(self(), key, fallback); }
  int32_t getLong(const char *key, int32_t fallback = 0) { return __bb_prefs_getLong(self(), key, fallback); }
  uint32_t getULong(const char *key, uint32_t fallback = 0) { return __bb_prefs_getULong(self(), key, fallback); }
  float getFloat(const char *key, float fallback = NAN) { return (float)__bb_prefs_getFloat(self(), key, fallback); }
  double getDouble(const char *key, double fallback = NAN) { return __bb_prefs_getDouble(self(), key, fallback); }
  bool getBool(const char *key, bool fallback = false) { return __bb_prefs_getBool(self(), key, fallback); }
  String getString(const char *key, const String &fallback = String()) { return bb::text(__bb_prefs_getString(self(), key, fallback.c_str())); }
  size_t getString(const char *key, char *value, size_t size) {
    const String text = getString(key);
    if (!value || text.length() + 1 > size) return 0;
    memcpy(value, text.c_str(), text.length() + 1);
    return text.length() + 1;
  }

 private:
  bb::Object _obj;
  int self() { if (!_obj.handle()) _obj = bb::Object(__bb_prefs_new()); return _obj.handle(); }
};
