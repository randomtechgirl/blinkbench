// SPI.h
// The SPI bus. Its pins matter: the nRF24L01 module is found by the pins that begin()
// names. Raw transfers are answered with 0, because no part on the bench speaks raw SPI.

#pragma once

#include <Arduino.h>

#define SPI_MODE0 0
#define SPI_MODE1 1
#define SPI_MODE2 2
#define SPI_MODE3 3
#define SPI_LSBFIRST 0
#define SPI_MSBFIRST 1

extern "C" {
BB_IMPORT("o.SPI.begin|v(iiii)") void __bb_spi_begin(int sck, int miso, int mosi, int ss);
BB_IMPORT("o.SPI.end|v()") void __bb_spi_end(void);
BB_IMPORT("o.SPI.transfer|i()") int __bb_spi_transfer(void);
}

class SPISettings {
 public:
  SPISettings() {}
  SPISettings(uint32_t clock, uint8_t bit_order, uint8_t data_mode) { (void)clock; (void)bit_order; (void)data_mode; }
};

class SPIClass {
 public:
  void begin(int8_t sck = -1, int8_t miso = -1, int8_t mosi = -1, int8_t ss = -1) { __bb_spi_begin(sck, miso, mosi, ss); }
  void end() { __bb_spi_end(); }
  void setFrequency(uint32_t hz) { (void)hz; }
  void setDataMode(uint8_t mode) { (void)mode; }
  void setBitOrder(uint8_t order) { (void)order; }
  void setClockDivider(uint32_t divider) { (void)divider; }
  void beginTransaction(SPISettings settings) { (void)settings; }
  void endTransaction() {}
  uint8_t transfer(uint8_t data) { (void)data; return (uint8_t)__bb_spi_transfer(); }
  uint16_t transfer16(uint16_t data) { (void)data; return (uint16_t)__bb_spi_transfer(); }
  void transfer(void *buffer, size_t size) { __bb_spi_transfer(); memset(buffer, 0, size); }
};

extern SPIClass SPI;
