// Wire.h
// The I2C bus. The simulator knows which parts are wired to the bus and answers for
// their addresses (the usual I2C scanner works). The MPU6050, the DS3231 and the BME280
// have their registers: what is written here reaches them, and requestFrom() brings
// their bytes back. The LCD and the OLED take no raw bytes and are driven through
// their libraries.

#pragma once

#include <Arduino.h>

extern "C" {
BB_IMPORT("o.Wire.begin|z()") bool __bb_wire_begin0(void);
BB_IMPORT("o.Wire.begin|z(ii)") bool __bb_wire_begin(int sda, int scl);
BB_IMPORT("o.Wire.setClock|v(u)") void __bb_wire_setClock(uint32_t hz);
BB_IMPORT("o.Wire.beginTransmission|v(i)") void __bb_wire_beginTransmission(int address);
BB_IMPORT("o.Wire.endTransmission|i()") int __bb_wire_endTransmission(void);
BB_IMPORT("o.Wire.write|i(i)") int __bb_wire_write(int value);
BB_IMPORT("o.Wire.requestFrom|i(ii)") int __bb_wire_requestFrom(int address, int count);
BB_IMPORT("o.Wire.available|i()") int __bb_wire_available(void);
BB_IMPORT("o.Wire.read|i()") int __bb_wire_read(void);
}

class TwoWire : public Stream {
 public:
  bool begin() { return __bb_wire_begin0(); }
  bool begin(int sda, int scl, uint32_t frequency = 0) { (void)frequency; return __bb_wire_begin(sda, scl); }
  bool setPins(int sda, int scl) { return __bb_wire_begin(sda, scl); }
  bool end() { return true; }
  bool setClock(uint32_t hz) { __bb_wire_setClock(hz); return true; }

  void beginTransmission(uint8_t address) { __bb_wire_beginTransmission(address); }
  // 0: a part answered at the address. 2: nothing there. 4: the bus was not started.
  uint8_t endTransmission(bool stop = true) { (void)stop; return (uint8_t)__bb_wire_endTransmission(); }
  size_t requestFrom(uint8_t address, size_t count, bool stop = true) { (void)stop; return __bb_wire_requestFrom(address, (int)count); }

  size_t write(uint8_t value) override { return __bb_wire_write(value); }
  using Print::write;
  int available() override { return __bb_wire_available(); }
  int read() override { return __bb_wire_read(); }
  int peek() override { return -1; }
  void flush() override {}

 protected:
  int timedRead() override { return read(); }
  int timedPeek() override { return peek(); }
};

extern TwoWire Wire;
