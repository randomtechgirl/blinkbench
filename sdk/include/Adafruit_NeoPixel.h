// Adafruit_NeoPixel.h
// WS2812 LED strips and rings.

#pragma once

#include <Arduino.h>

#define NEO_RGB 6
#define NEO_GRB 82
#define NEO_RGBW 198
#define NEO_GRBW 210
#define NEO_KHZ800 0x0000
#define NEO_KHZ400 0x0100

typedef uint16_t neoPixelType;

extern "C" {
BB_IMPORT("new.Adafruit_NeoPixel|h(ii)") int __bb_neo_new(int count, int pin);
BB_IMPORT("m.Adafruit_NeoPixel.begin|v(h)") void __bb_neo_begin(int self);
BB_IMPORT("m.Adafruit_NeoPixel.show|v(h)") void __bb_neo_show(int self);
BB_IMPORT("m.Adafruit_NeoPixel.setPin|v(hi)") void __bb_neo_setPin(int self, int pin);
BB_IMPORT("m.Adafruit_NeoPixel.updateLength|v(hi)") void __bb_neo_updateLength(int self, int count);
BB_IMPORT("m.Adafruit_NeoPixel.numPixels|i(h)") int __bb_neo_numPixels(int self);
BB_IMPORT("m.Adafruit_NeoPixel.setBrightness|v(hi)") void __bb_neo_setBrightness(int self, int brightness);
BB_IMPORT("m.Adafruit_NeoPixel.getBrightness|i(h)") int __bb_neo_getBrightness(int self);
BB_IMPORT("m.Adafruit_NeoPixel.setPixelColor|v(hiu)") void __bb_neo_setPixelColor(int self, int index, uint32_t color);
BB_IMPORT("m.Adafruit_NeoPixel.getPixelColor|u(hi)") uint32_t __bb_neo_getPixelColor(int self, int index);
BB_IMPORT("m.Adafruit_NeoPixel.fill|v(huii)") void __bb_neo_fill(int self, uint32_t color, int first, int count);
BB_IMPORT("m.Adafruit_NeoPixel.clear|v(h)") void __bb_neo_clear(int self);
}

class Adafruit_NeoPixel {
 public:
  Adafruit_NeoPixel(uint16_t count, int16_t pin = 6, neoPixelType type = NEO_GRB + NEO_KHZ800) : _obj(__bb_neo_new(count, pin)) { (void)type; }

  void begin() { __bb_neo_begin(_obj.handle()); }
  void show() { __bb_neo_show(_obj.handle()); }
  void setPin(int16_t pin) { __bb_neo_setPin(_obj.handle(), pin); }
  void updateLength(uint16_t count) { __bb_neo_updateLength(_obj.handle(), count); }
  uint16_t numPixels() { return (uint16_t)__bb_neo_numPixels(_obj.handle()); }
  void setBrightness(uint8_t brightness) { __bb_neo_setBrightness(_obj.handle(), brightness); }
  uint8_t getBrightness() { return (uint8_t)__bb_neo_getBrightness(_obj.handle()); }
  void setPixelColor(uint16_t index, uint8_t r, uint8_t g, uint8_t b) { __bb_neo_setPixelColor(_obj.handle(), index, Color(r, g, b)); }
  void setPixelColor(uint16_t index, uint32_t color) { __bb_neo_setPixelColor(_obj.handle(), index, color); }
  uint32_t getPixelColor(uint16_t index) { return __bb_neo_getPixelColor(_obj.handle(), index); }
  void fill(uint32_t color = 0, uint16_t first = 0, uint16_t count = 0) { __bb_neo_fill(_obj.handle(), color, first, count); }
  void clear() { __bb_neo_clear(_obj.handle()); }
  bool canShow() { return true; }

  static uint32_t Color(uint8_t r, uint8_t g, uint8_t b) { return ((uint32_t)r << 16) | ((uint32_t)g << 8) | b; }
  static uint32_t Color(uint8_t r, uint8_t g, uint8_t b, uint8_t w) { (void)w; return Color(r, g, b); }
  static uint32_t ColorHSV(uint16_t hue, uint8_t sat = 255, uint8_t val = 255);
  static uint32_t gamma32(uint32_t color);
  static uint8_t gamma8(uint8_t x);

 private:
  bb::Object _obj;
};
