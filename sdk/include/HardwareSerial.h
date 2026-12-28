// HardwareSerial.h
// The serial ports. Serial is the one on the USB socket: what it sends appears in the
// serial monitor. Serial1 and Serial2 are wired to pins and reach other parts on the bench.

#pragma once

#include "Stream.h"
#include "blinkbench/abi.h"
#include "pins_arduino.h"

#define SERIAL_5N1 0x8000010
#define SERIAL_6N1 0x8000014
#define SERIAL_7N1 0x8000018
#define SERIAL_8N1 0x800001c
#define SERIAL_8N2 0x800003c
#define SERIAL_7E1 0x800001a
#define SERIAL_8E1 0x800001e
#define SERIAL_8O1 0x800001f

extern "C" {
BB_IMPORT("u.begin|v(iuiii)") void __bb_uart_begin(int port, uint32_t baud, uint32_t config, int rx, int tx);
BB_IMPORT("u.end|v(i)") void __bb_uart_end(int port);
BB_IMPORT("u.setPins|z(iii)") bool __bb_uart_setPins(int port, int rx, int tx);
BB_IMPORT("u.available|i(i)") int __bb_uart_available(int port);
BB_IMPORT("u.read|i(i)") int __bb_uart_read(int port);
BB_IMPORT("u.peek|i(i)") int __bb_uart_peek(int port);
BB_IMPORT("u.setTimeout|v(iu)") void __bb_uart_setTimeout(int port, uint32_t ms);
BB_IMPORT("u.readString|l(i)") int __bb_uart_readString(int port);
BB_IMPORT("u.readStringUntil|l(ii)") int __bb_uart_readStringUntil(int port, int terminator);
BB_IMPORT("u.parseInt|i(i)") long __bb_uart_parseInt(int port);
BB_IMPORT("u.parseFloat|d(i)") double __bb_uart_parseFloat(int port);
BB_IMPORT("x.uart_write|i(ib)") int __bb_uart_write(int port, const uint8_t *bytes, size_t length);
}

class HardwareSerial : public Stream {
 public:
  explicit HardwareSerial(int port) : _port(port), _baud(0) {}

  void begin(unsigned long baud, uint32_t config = SERIAL_8N1, int8_t rxPin = -1, int8_t txPin = -1) { _baud = baud; __bb_uart_begin(_port, baud, config, rxPin, txPin); }
  void end() { _baud = 0; __bb_uart_end(_port); }
  bool setPins(int8_t rxPin, int8_t txPin, int8_t ctsPin = -1, int8_t rtsPin = -1) { (void)ctsPin; (void)rtsPin; return __bb_uart_setPins(_port, rxPin, txPin); }
  void updateBaudRate(unsigned long baud) { _baud = baud; __bb_uart_begin(_port, baud, SERIAL_8N1, -1, -1); }
  uint32_t baudRate() const { return _baud; }
  void setDebugOutput(bool) {}
  size_t setRxBufferSize(size_t size) { return size; }
  size_t setTxBufferSize(size_t size) { return size; }
  operator bool() const { return true; }

  int available() override { return __bb_uart_available(_port); }
  int read() override { return __bb_uart_read(_port); }
  int peek() override { return __bb_uart_peek(_port); }
  void flush() override {}
  int availableForWrite() override { return 128; }

  size_t write(uint8_t c) override { return __bb_uart_write(_port, &c, 1); }
  size_t write(const uint8_t *buffer, size_t size) override { return size ? __bb_uart_write(_port, buffer, size) : 0; }
  using Print::write;

  void setTimeout(unsigned long ms) override { _timeout = ms; __bb_uart_setTimeout(_port, ms); }
  long parseInt() override { return __bb_uart_parseInt(_port); }
  float parseFloat() override { return (float)__bb_uart_parseFloat(_port); }
  String readString() override { return bb::text(__bb_uart_readString(_port)); }
  String readStringUntil(char terminator) override { return bb::text(__bb_uart_readStringUntil(_port, (uint8_t)terminator)); }
  using Stream::readBytes;

 private:
  int _port;
  uint32_t _baud;
};

extern HardwareSerial Serial;
extern HardwareSerial Serial1;
#if SOC_UART_NUM > 2
extern HardwareSerial Serial2;
#endif
