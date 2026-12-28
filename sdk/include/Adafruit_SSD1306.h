// Adafruit_SSD1306.h
// The monochrome OLED display with the SSD1306 controller, on I2C.

#pragma once

#include <Arduino.h>

#include "Adafruit_GFX.h"
#include "Wire.h"

#define SSD1306_BLACK 0
#define SSD1306_WHITE 1
#define SSD1306_INVERSE 2
#define SSD1306_EXTERNALVCC 1
#define SSD1306_SWITCHCAPVCC 2
#ifndef BLACK
#define BLACK SSD1306_BLACK
#define WHITE SSD1306_WHITE
#define INVERSE SSD1306_INVERSE
#endif

extern "C" {
BB_IMPORT("new.Adafruit_SSD1306|h(ii)") int __bb_oled_new(int width, int height);
BB_IMPORT("m.Adafruit_SSD1306.begin|z(hi)") bool __bb_oled_begin(int self, int vcc);
BB_IMPORT("m.Adafruit_SSD1306.begin|z(hii)") bool __bb_oled_begin_at(int self, int vcc, int address);
BB_IMPORT("m.Adafruit_SSD1306.display|v(h)") void __bb_oled_display(int self);
BB_IMPORT("m.Adafruit_SSD1306.clearDisplay|v(h)") void __bb_oled_clearDisplay(int self);
BB_IMPORT("m.Adafruit_SSD1306.fillScreen|v(hi)") void __bb_oled_fillScreen(int self, int color);
BB_IMPORT("m.Adafruit_SSD1306.invertDisplay|v(hz)") void __bb_oled_invertDisplay(int self, bool on);
BB_IMPORT("m.Adafruit_SSD1306.dim|v(hz)") void __bb_oled_dim(int self, bool on);
BB_IMPORT("m.Adafruit_SSD1306.width|i(h)") int __bb_oled_width(int self);
BB_IMPORT("m.Adafruit_SSD1306.height|i(h)") int __bb_oled_height(int self);
BB_IMPORT("m.Adafruit_SSD1306.setTextSize|v(hi)") void __bb_oled_setTextSize(int self, int size);
BB_IMPORT("m.Adafruit_SSD1306.setTextColor|v(hi)") void __bb_oled_setTextColor(int self, int color);
BB_IMPORT("m.Adafruit_SSD1306.setTextColor|v(hii)") void __bb_oled_setTextColor_bg(int self, int color, int background);
BB_IMPORT("m.Adafruit_SSD1306.setCursor|v(hii)") void __bb_oled_setCursor(int self, int x, int y);
BB_IMPORT("m.Adafruit_SSD1306.setTextWrap|v(hz)") void __bb_oled_setTextWrap(int self, bool wrap);
BB_IMPORT("m.Adafruit_SSD1306.getCursorX|i(h)") int __bb_oled_getCursorX(int self);
BB_IMPORT("m.Adafruit_SSD1306.getCursorY|i(h)") int __bb_oled_getCursorY(int self);
BB_IMPORT("m.Adafruit_SSD1306.drawPixel|v(hiii)") void __bb_oled_drawPixel(int self, int x, int y, int color);
BB_IMPORT("m.Adafruit_SSD1306.drawFastHLine|v(hiiii)") void __bb_oled_drawFastHLine(int self, int x, int y, int w, int color);
BB_IMPORT("m.Adafruit_SSD1306.drawFastVLine|v(hiiii)") void __bb_oled_drawFastVLine(int self, int x, int y, int h, int color);
BB_IMPORT("m.Adafruit_SSD1306.drawLine|v(hiiiii)") void __bb_oled_drawLine(int self, int x0, int y0, int x1, int y1, int color);
BB_IMPORT("m.Adafruit_SSD1306.drawRect|v(hiiiii)") void __bb_oled_drawRect(int self, int x, int y, int w, int h, int color);
BB_IMPORT("m.Adafruit_SSD1306.fillRect|v(hiiiii)") void __bb_oled_fillRect(int self, int x, int y, int w, int h, int color);
BB_IMPORT("m.Adafruit_SSD1306.drawCircle|v(hiiii)") void __bb_oled_drawCircle(int self, int x, int y, int r, int color);
BB_IMPORT("m.Adafruit_SSD1306.fillCircle|v(hiiii)") void __bb_oled_fillCircle(int self, int x, int y, int r, int color);
BB_IMPORT("m.Adafruit_SSD1306.drawRoundRect|v(hiiiiii)") void __bb_oled_drawRoundRect(int self, int x, int y, int w, int h, int r, int color);
BB_IMPORT("m.Adafruit_SSD1306.fillRoundRect|v(hiiiiii)") void __bb_oled_fillRoundRect(int self, int x, int y, int w, int h, int r, int color);
BB_IMPORT("m.Adafruit_SSD1306.drawTriangle|v(hiiiiiii)") void __bb_oled_drawTriangle(int self, int x0, int y0, int x1, int y1, int x2, int y2, int color);
BB_IMPORT("m.Adafruit_SSD1306.fillTriangle|v(hiiiiiii)") void __bb_oled_fillTriangle(int self, int x0, int y0, int x1, int y1, int x2, int y2, int color);
BB_IMPORT("m.Adafruit_SSD1306.drawChar|v(hiiiiii)") void __bb_oled_drawChar(int self, int x, int y, int code, int color, int background, int size);
BB_IMPORT("x.text|i(hb)") int __bb_text(int self, const uint8_t *bytes, size_t length);
}

class Adafruit_SSD1306 : public Print {
 public:
  Adafruit_SSD1306(uint8_t width, uint8_t height, TwoWire *wire = &Wire, int8_t reset_pin = -1) : _obj(__bb_oled_new(width, height)) { (void)wire; (void)reset_pin; }

  // address 0 means the usual one, 0x3C
  bool begin(uint8_t vcc = SSD1306_SWITCHCAPVCC, uint8_t address = 0, bool reset = true, bool periph_begin = true) {
    (void)reset; (void)periph_begin;
    return address ? __bb_oled_begin_at(_obj.handle(), vcc, address) : __bb_oled_begin(_obj.handle(), vcc);
  }
  // Nothing appears before display() is called: drawing goes to a buffer first.
  void display() { __bb_oled_display(_obj.handle()); }
  void clearDisplay() { __bb_oled_clearDisplay(_obj.handle()); }
  void fillScreen(uint16_t color) { __bb_oled_fillScreen(_obj.handle(), color); }
  void invertDisplay(bool on) { __bb_oled_invertDisplay(_obj.handle(), on); }
  void dim(bool on) { __bb_oled_dim(_obj.handle(), on); }
  int16_t width() { return (int16_t)__bb_oled_width(_obj.handle()); }
  int16_t height() { return (int16_t)__bb_oled_height(_obj.handle()); }
  void setRotation(uint8_t rotation) { (void)rotation; }
  void cp437(bool on = true) { (void)on; }

  void setTextSize(uint8_t size) { __bb_oled_setTextSize(_obj.handle(), size); }
  void setTextColor(uint16_t color) { __bb_oled_setTextColor(_obj.handle(), color); }
  void setTextColor(uint16_t color, uint16_t background) { __bb_oled_setTextColor_bg(_obj.handle(), color, background); }
  void setCursor(int16_t x, int16_t y) { __bb_oled_setCursor(_obj.handle(), x, y); }
  void setTextWrap(bool wrap) { __bb_oled_setTextWrap(_obj.handle(), wrap); }
  int16_t getCursorX() { return (int16_t)__bb_oled_getCursorX(_obj.handle()); }
  int16_t getCursorY() { return (int16_t)__bb_oled_getCursorY(_obj.handle()); }

  void drawPixel(int16_t x, int16_t y, uint16_t color) { __bb_oled_drawPixel(_obj.handle(), x, y, color); }
  void drawFastHLine(int16_t x, int16_t y, int16_t w, uint16_t color) { __bb_oled_drawFastHLine(_obj.handle(), x, y, w, color); }
  void drawFastVLine(int16_t x, int16_t y, int16_t h, uint16_t color) { __bb_oled_drawFastVLine(_obj.handle(), x, y, h, color); }
  void drawLine(int16_t x0, int16_t y0, int16_t x1, int16_t y1, uint16_t color) { __bb_oled_drawLine(_obj.handle(), x0, y0, x1, y1, color); }
  void drawRect(int16_t x, int16_t y, int16_t w, int16_t h, uint16_t color) { __bb_oled_drawRect(_obj.handle(), x, y, w, h, color); }
  void fillRect(int16_t x, int16_t y, int16_t w, int16_t h, uint16_t color) { __bb_oled_fillRect(_obj.handle(), x, y, w, h, color); }
  void drawCircle(int16_t x, int16_t y, int16_t r, uint16_t color) { __bb_oled_drawCircle(_obj.handle(), x, y, r, color); }
  void fillCircle(int16_t x, int16_t y, int16_t r, uint16_t color) { __bb_oled_fillCircle(_obj.handle(), x, y, r, color); }
  void drawRoundRect(int16_t x, int16_t y, int16_t w, int16_t h, int16_t r, uint16_t color) { __bb_oled_drawRoundRect(_obj.handle(), x, y, w, h, r, color); }
  void fillRoundRect(int16_t x, int16_t y, int16_t w, int16_t h, int16_t r, uint16_t color) { __bb_oled_fillRoundRect(_obj.handle(), x, y, w, h, r, color); }
  void drawTriangle(int16_t x0, int16_t y0, int16_t x1, int16_t y1, int16_t x2, int16_t y2, uint16_t color) { __bb_oled_drawTriangle(_obj.handle(), x0, y0, x1, y1, x2, y2, color); }
  void fillTriangle(int16_t x0, int16_t y0, int16_t x1, int16_t y1, int16_t x2, int16_t y2, uint16_t color) { __bb_oled_fillTriangle(_obj.handle(), x0, y0, x1, y1, x2, y2, color); }
  void drawChar(int16_t x, int16_t y, unsigned char c, uint16_t color, uint16_t background, uint8_t size) { __bb_oled_drawChar(_obj.handle(), x, y, c, color, background, size); }

  size_t write(uint8_t c) override { return __bb_text(_obj.handle(), &c, 1); }
  size_t write(const uint8_t *buffer, size_t size) override { return size ? __bb_text(_obj.handle(), buffer, size) : 0; }
  using Print::write;

 private:
  bb::Object _obj;
};
