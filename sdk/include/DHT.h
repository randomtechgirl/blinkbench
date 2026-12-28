// DHT.h
// The DHT11 and DHT22 temperature and humidity sensors.

#pragma once

#include <Arduino.h>

#define DHT11 11
#define DHT12 12
#define DHT21 21
#define DHT22 22
#define AM2301 21
#define AM2302 22

extern "C" {
BB_IMPORT("new.DHT|h(ii)") int __bb_dht_new(int pin, int type);
BB_IMPORT("m.DHT.begin|v(h)") void __bb_dht_begin(int self);
BB_IMPORT("m.DHT.readTemperature|d(hz)") double __bb_dht_readTemperature(int self, bool fahrenheit);
BB_IMPORT("m.DHT.readHumidity|d(h)") double __bb_dht_readHumidity(int self);
BB_IMPORT("m.DHT.computeHeatIndex|d(hddz)") double __bb_dht_computeHeatIndex(int self, double temperature, double humidity, bool fahrenheit);
}

class DHT {
 public:
  DHT(uint8_t pin, uint8_t type, uint8_t count = 6) : _obj(__bb_dht_new(pin, type)) { (void)count; }

  void begin(uint8_t pull_time_us = 55) { (void)pull_time_us; __bb_dht_begin(_obj.handle()); }
  // NAN when the sensor does not answer: check with isnan()
  float readTemperature(bool fahrenheit = false, bool force = false) { (void)force; return (float)__bb_dht_readTemperature(_obj.handle(), fahrenheit); }
  float readHumidity(bool force = false) { (void)force; return (float)__bb_dht_readHumidity(_obj.handle()); }
  float convertCtoF(float c) { return c * 9 / 5 + 32; }
  float convertFtoC(float f) { return (f - 32) * 5 / 9; }
  float computeHeatIndex(float temperature, float humidity, bool fahrenheit = true) { return (float)__bb_dht_computeHeatIndex(_obj.handle(), temperature, humidity, fahrenheit); }
  bool read(bool force = false) { (void)force; return !isnan(readHumidity()); }

 private:
  bb::Object _obj;
};
