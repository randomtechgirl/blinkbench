// RF24.h
// The nRF24L01+ radio module, through the RF24 library. Packets go through the simulated
// air to the other modules on the bench.

#pragma once

#include <Arduino.h>

#include "SPI.h"

typedef enum { RF24_PA_MIN = 0, RF24_PA_LOW = 1, RF24_PA_HIGH = 2, RF24_PA_MAX = 3 } rf24_pa_dbm_e;
typedef enum { RF24_1MBPS = 0, RF24_2MBPS = 1, RF24_250KBPS = 2 } rf24_datarate_e;
typedef enum { RF24_CRC_DISABLED = 0, RF24_CRC_8 = 1, RF24_CRC_16 = 2 } rf24_crclength_e;

extern "C" {
BB_IMPORT("new.RF24|h(ii)") int __bb_rf24_new(int ce, int csn);
BB_IMPORT("m.RF24.begin|z(h)") bool __bb_rf24_begin(int self);
BB_IMPORT("m.RF24.isChipConnected|z(h)") bool __bb_rf24_isChipConnected(int self);
BB_IMPORT("m.RF24.isPVariant|z(h)") bool __bb_rf24_isPVariant(int self);
BB_IMPORT("m.RF24.setPALevel|v(hi)") void __bb_rf24_setPALevel(int self, int level);
BB_IMPORT("m.RF24.getPALevel|i(h)") int __bb_rf24_getPALevel(int self);
BB_IMPORT("m.RF24.setChannel|v(hi)") void __bb_rf24_setChannel(int self, int channel);
BB_IMPORT("m.RF24.getChannel|i(h)") int __bb_rf24_getChannel(int self);
BB_IMPORT("m.RF24.setDataRate|z(hi)") bool __bb_rf24_setDataRate(int self, int rate);
BB_IMPORT("m.RF24.getDataRate|i(h)") int __bb_rf24_getDataRate(int self);
BB_IMPORT("m.RF24.setPayloadSize|v(hi)") void __bb_rf24_setPayloadSize(int self, int size);
BB_IMPORT("m.RF24.getPayloadSize|i(h)") int __bb_rf24_getPayloadSize(int self);
BB_IMPORT("m.RF24.enableDynamicPayloads|v(h)") void __bb_rf24_enableDynamicPayloads(int self);
BB_IMPORT("m.RF24.disableDynamicPayloads|v(h)") void __bb_rf24_disableDynamicPayloads(int self);
BB_IMPORT("m.RF24.getDynamicPayloadSize|i(h)") int __bb_rf24_getDynamicPayloadSize(int self);
BB_IMPORT("m.RF24.setAutoAck|v(hz)") void __bb_rf24_setAutoAck(int self, bool on);
BB_IMPORT("m.RF24.setRetries|v(hii)") void __bb_rf24_setRetries(int self, int delay, int count);
BB_IMPORT("m.RF24.maskIRQ|v(hzzz)") void __bb_rf24_maskIRQ(int self, bool tx_ok, bool tx_fail, bool rx_ready);
BB_IMPORT("m.RF24.powerDown|v(h)") void __bb_rf24_powerDown(int self);
BB_IMPORT("m.RF24.powerUp|v(h)") void __bb_rf24_powerUp(int self);
BB_IMPORT("m.RF24.testRPD|z(h)") bool __bb_rf24_testRPD(int self);
BB_IMPORT("m.RF24.openWritingPipe|v(hB)") void __bb_rf24_openWritingPipe(int self, const uint8_t *address, int length);
BB_IMPORT("m.RF24.openReadingPipe|v(hiB)") void __bb_rf24_openReadingPipe(int self, int pipe, const uint8_t *address, int length);
BB_IMPORT("m.RF24.closeReadingPipe|v(hi)") void __bb_rf24_closeReadingPipe(int self, int pipe);
BB_IMPORT("m.RF24.startListening|v(h)") void __bb_rf24_startListening(int self);
BB_IMPORT("m.RF24.stopListening|v(h)") void __bb_rf24_stopListening(int self);
BB_IMPORT("m.RF24.available|z(h)") bool __bb_rf24_available(int self);
BB_IMPORT("x.rf24_available|z(hO)") bool __bb_rf24_available_pipe(int self, uint8_t *pipe, int length);
BB_IMPORT("m.RF24.rxFifoFull|z(h)") bool __bb_rf24_rxFifoFull(int self);
BB_IMPORT("m.RF24.flush_rx|v(h)") void __bb_rf24_flush_rx(int self);
BB_IMPORT("m.RF24.flush_tx|v(h)") void __bb_rf24_flush_tx(int self);
BB_IMPORT("m.RF24.read|v(ho)") void __bb_rf24_read(int self, void *buffer, size_t length);
BB_IMPORT("m.RF24.write|z(hb)") bool __bb_rf24_write(int self, const void *buffer, size_t length);
BB_IMPORT("m.RF24.printDetails|v(h)") void __bb_rf24_printDetails(int self);
BB_IMPORT("m.RF24.printPrettyDetails|v(h)") void __bb_rf24_printPrettyDetails(int self);
}

class RF24 {
 public:
  RF24(uint16_t ce_pin, uint16_t csn_pin, uint32_t spi_speed = 10000000) : _obj(__bb_rf24_new(ce_pin, csn_pin)) { (void)spi_speed; }

  bool begin() { return __bb_rf24_begin(_obj.handle()); }
  bool begin(SPIClass *spi) { (void)spi; return begin(); }
  bool isChipConnected() { return __bb_rf24_isChipConnected(_obj.handle()); }
  bool isPVariant() { return __bb_rf24_isPVariant(_obj.handle()); }

  void setPALevel(uint8_t level, bool lna = true) { (void)lna; __bb_rf24_setPALevel(_obj.handle(), level); }
  uint8_t getPALevel() { return (uint8_t)__bb_rf24_getPALevel(_obj.handle()); }
  void setChannel(uint8_t channel) { __bb_rf24_setChannel(_obj.handle(), channel); }
  uint8_t getChannel() { return (uint8_t)__bb_rf24_getChannel(_obj.handle()); }
  bool setDataRate(rf24_datarate_e rate) { return __bb_rf24_setDataRate(_obj.handle(), rate); }
  rf24_datarate_e getDataRate() { return (rf24_datarate_e)__bb_rf24_getDataRate(_obj.handle()); }
  void setPayloadSize(uint8_t size) { __bb_rf24_setPayloadSize(_obj.handle(), size); }
  uint8_t getPayloadSize() { return (uint8_t)__bb_rf24_getPayloadSize(_obj.handle()); }
  void enableDynamicPayloads() { __bb_rf24_enableDynamicPayloads(_obj.handle()); }
  void disableDynamicPayloads() { __bb_rf24_disableDynamicPayloads(_obj.handle()); }
  uint8_t getDynamicPayloadSize() { return (uint8_t)__bb_rf24_getDynamicPayloadSize(_obj.handle()); }
  void setAutoAck(bool on) { __bb_rf24_setAutoAck(_obj.handle(), on); }
  void setAutoAck(uint8_t pipe, bool on) { (void)pipe; __bb_rf24_setAutoAck(_obj.handle(), on); }
  void setRetries(uint8_t delay, uint8_t count) { __bb_rf24_setRetries(_obj.handle(), delay, count); }
  void setAddressWidth(uint8_t width) { (void)width; }
  void setCRCLength(rf24_crclength_e length) { (void)length; }
  void disableCRC() {}
  void maskIRQ(bool tx_ok, bool tx_fail, bool rx_ready) { __bb_rf24_maskIRQ(_obj.handle(), tx_ok, tx_fail, rx_ready); }
  void powerDown() { __bb_rf24_powerDown(_obj.handle()); }
  void powerUp() { __bb_rf24_powerUp(_obj.handle()); }
  bool testRPD() { return __bb_rf24_testRPD(_obj.handle()); }
  bool testCarrier() { return testRPD(); }

  // an address has five bytes, such as "00001"
  void openWritingPipe(const uint8_t *address) { __bb_rf24_openWritingPipe(_obj.handle(), address, 5); }
  void openWritingPipe(uint64_t address) { uint8_t a[5]; split(address, a); openWritingPipe(a); }
  void openReadingPipe(uint8_t pipe, const uint8_t *address) { __bb_rf24_openReadingPipe(_obj.handle(), pipe, address, 5); }
  void openReadingPipe(uint8_t pipe, uint64_t address) { uint8_t a[5]; split(address, a); openReadingPipe(pipe, a); }
  void closeReadingPipe(uint8_t pipe) { __bb_rf24_closeReadingPipe(_obj.handle(), pipe); }
  void startListening() { __bb_rf24_startListening(_obj.handle()); }
  void stopListening() { __bb_rf24_stopListening(_obj.handle()); }

  bool available() { return __bb_rf24_available(_obj.handle()); }
  bool available(uint8_t *pipe) { return __bb_rf24_available_pipe(_obj.handle(), pipe, 1); }
  bool rxFifoFull() { return __bb_rf24_rxFifoFull(_obj.handle()); }
  void flush_rx() { __bb_rf24_flush_rx(_obj.handle()); }
  void flush_tx() { __bb_rf24_flush_tx(_obj.handle()); }
  void read(void *buffer, uint8_t length) { __bb_rf24_read(_obj.handle(), buffer, length); }
  // true when the other side acknowledged the packet
  bool write(const void *buffer, uint8_t length) { return __bb_rf24_write(_obj.handle(), buffer, length); }
  bool writeFast(const void *buffer, uint8_t length) { return write(buffer, length); }
  bool txStandBy() { return true; }
  bool txStandBy(uint32_t timeout_ms) { (void)timeout_ms; return true; }
  void printDetails() { __bb_rf24_printDetails(_obj.handle()); }
  void printPrettyDetails() { __bb_rf24_printPrettyDetails(_obj.handle()); }

 private:
  bb::Object _obj;
  static void split(uint64_t address, uint8_t out[5]) { for (int i = 0; i < 5; i++) { out[i] = (uint8_t)address; address >>= 8; } }
};
