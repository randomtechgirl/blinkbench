// LiquidCrystal_I2C.h
// A character LCD (HD44780) behind an I2C backpack.

#pragma once

#include <Arduino.h>

extern "C" {
BB_IMPORT("new.LiquidCrystal_I2C|h(iii)") int __bb_lcd_new(int address, int columns, int rows);
BB_IMPORT("m.LiquidCrystal_I2C.init|v(h)") void __bb_lcd_init(int self);
BB_IMPORT("m.LiquidCrystal_I2C.backlight|v(h)") void __bb_lcd_backlight(int self);
BB_IMPORT("m.LiquidCrystal_I2C.noBacklight|v(h)") void __bb_lcd_noBacklight(int self);
BB_IMPORT("m.LiquidCrystal_I2C.clear|v(h)") void __bb_lcd_clear(int self);
BB_IMPORT("m.LiquidCrystal_I2C.home|v(h)") void __bb_lcd_home(int self);
BB_IMPORT("m.LiquidCrystal_I2C.setCursor|v(hii)") void __bb_lcd_setCursor(int self, int column, int row);
BB_IMPORT("m.LiquidCrystal_I2C.display|v(h)") void __bb_lcd_display(int self);
BB_IMPORT("m.LiquidCrystal_I2C.noDisplay|v(h)") void __bb_lcd_noDisplay(int self);
BB_IMPORT("m.LiquidCrystal_I2C.cursor|v(h)") void __bb_lcd_cursor(int self);
BB_IMPORT("m.LiquidCrystal_I2C.noCursor|v(h)") void __bb_lcd_noCursor(int self);
BB_IMPORT("m.LiquidCrystal_I2C.blink|v(h)") void __bb_lcd_blink(int self);
BB_IMPORT("m.LiquidCrystal_I2C.noBlink|v(h)") void __bb_lcd_noBlink(int self);
BB_IMPORT("m.LiquidCrystal_I2C.scrollDisplayLeft|v(h)") void __bb_lcd_scrollDisplayLeft(int self);
BB_IMPORT("m.LiquidCrystal_I2C.scrollDisplayRight|v(h)") void __bb_lcd_scrollDisplayRight(int self);
BB_IMPORT("m.LiquidCrystal_I2C.createChar|v(hiB)") void __bb_lcd_createChar(int self, int slot, const uint8_t *rows, int count);
BB_IMPORT("m.LiquidCrystal_I2C.write|i(hi)") int __bb_lcd_write(int self, int code);
BB_IMPORT("x.text|i(hb)") int __bb_text(int self, const uint8_t *bytes, size_t length);
}

class LiquidCrystal_I2C : public Print {
 public:
  LiquidCrystal_I2C(uint8_t address, uint8_t columns, uint8_t rows) : _obj(__bb_lcd_new(address, columns, rows)) {}

  void init() { __bb_lcd_init(_obj.handle()); }
  void begin() { init(); }
  void begin(uint8_t columns, uint8_t rows) { (void)columns; (void)rows; init(); }
  void backlight() { __bb_lcd_backlight(_obj.handle()); }
  void noBacklight() { __bb_lcd_noBacklight(_obj.handle()); }
  void setBacklight(uint8_t on) { if (on) backlight(); else noBacklight(); }
  void clear() { __bb_lcd_clear(_obj.handle()); }
  void home() { __bb_lcd_home(_obj.handle()); }
  void setCursor(uint8_t column, uint8_t row) { __bb_lcd_setCursor(_obj.handle(), column, row); }
  void display() { __bb_lcd_display(_obj.handle()); }
  void noDisplay() { __bb_lcd_noDisplay(_obj.handle()); }
  void cursor() { __bb_lcd_cursor(_obj.handle()); }
  void noCursor() { __bb_lcd_noCursor(_obj.handle()); }
  void blink() { __bb_lcd_blink(_obj.handle()); }
  void noBlink() { __bb_lcd_noBlink(_obj.handle()); }
  void scrollDisplayLeft() { __bb_lcd_scrollDisplayLeft(_obj.handle()); }
  void scrollDisplayRight() { __bb_lcd_scrollDisplayRight(_obj.handle()); }
  // slot 0 to 7; eight rows of five dots each. Show it with lcd.write(slot).
  void createChar(uint8_t slot, const uint8_t rows[8]) { __bb_lcd_createChar(_obj.handle(), slot, rows, 8); }

  // One byte is one character of the display: 0 to 7 are the ones createChar() made.
  size_t write(uint8_t c) override { return __bb_lcd_write(_obj.handle(), c); }
  size_t write(const uint8_t *buffer, size_t size) override { return size ? __bb_text(_obj.handle(), buffer, size) : 0; }
  using Print::write;

 private:
  bb::Object _obj;
};
