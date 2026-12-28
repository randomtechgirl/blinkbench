// Pin names of the ESP32-C5-DevKitC-1, as js/board.js has them.
// Included by pins_arduino.h when the firmware is built with --board esp32c5.

#pragma once

#define BLINKBENCH_BOARD_ID "esp32c5"
#define BLINKBENCH_BOARD_TOKEN esp32c5
#define ARDUINO_BOARD "ESP32C5_DEV"
#define ARDUINO_ESP32C5_DEV 1
#define CONFIG_IDF_TARGET "esp32c5"
#define CONFIG_IDF_TARGET_ESP32C5 1
#define SOC_UART_NUM 2
#define SOC_DAC_SUPPORTED 0
#define SOC_TOUCH_SENSOR_SUPPORTED 0
#define SOC_WIFI_SUPPORT_5G 1

static const uint8_t LED_BUILTIN = 56;
#define BUILTIN_LED LED_BUILTIN
#define LED_BUILTIN LED_BUILTIN
static const uint8_t RGB_BUILTIN = 56;
#define RGB_BUILTIN RGB_BUILTIN
#define RGB_BRIGHTNESS 64

static const uint8_t TX = 11;
static const uint8_t RX = 12;
static const uint8_t SDA = 0;
static const uint8_t SCL = 1;
static const uint8_t SS = 6;
static const uint8_t MOSI = 8;
static const uint8_t MISO = 9;
static const uint8_t SCK = 10;

static const uint8_t A0 = 1;
static const uint8_t A1 = 2;
static const uint8_t A2 = 3;
static const uint8_t A3 = 4;
static const uint8_t A4 = 5;
static const uint8_t A5 = 6;
