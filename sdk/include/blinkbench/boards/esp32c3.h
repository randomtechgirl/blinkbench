// Pin names of the ESP32-C3-DevKitM-1, as js/board.js has them.
// Included by pins_arduino.h when the firmware is built with --board esp32c3.

#pragma once

#define BLINKBENCH_BOARD_ID "esp32c3"
#define BLINKBENCH_BOARD_TOKEN esp32c3
#define ARDUINO_BOARD "ESP32C3_DEV"
#define ARDUINO_ESP32C3_DEV 1
#define CONFIG_IDF_TARGET "esp32c3"
#define CONFIG_IDF_TARGET_ESP32C3 1
#define SOC_UART_NUM 2
#define SOC_DAC_SUPPORTED 0
#define SOC_TOUCH_SENSOR_SUPPORTED 0
#define SOC_WIFI_SUPPORT_5G 0

static const uint8_t LED_BUILTIN = 30;
#define BUILTIN_LED LED_BUILTIN
#define LED_BUILTIN LED_BUILTIN
static const uint8_t RGB_BUILTIN = 30;
#define RGB_BUILTIN RGB_BUILTIN
#define RGB_BRIGHTNESS 64

static const uint8_t TX = 21;
static const uint8_t RX = 20;
static const uint8_t SDA = 8;
static const uint8_t SCL = 9;
static const uint8_t SS = 7;
static const uint8_t MOSI = 6;
static const uint8_t MISO = 5;
static const uint8_t SCK = 4;

static const uint8_t A0 = 0;
static const uint8_t A1 = 1;
static const uint8_t A2 = 2;
static const uint8_t A3 = 3;
static const uint8_t A4 = 4;
static const uint8_t A5 = 5;
