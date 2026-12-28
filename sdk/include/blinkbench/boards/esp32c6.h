// Pin names of the ESP32-C6-DevKitC-1, as js/board.js has them.
// Included by pins_arduino.h when the firmware is built with --board esp32c6.

#pragma once

#define BLINKBENCH_BOARD_ID "esp32c6"
#define BLINKBENCH_BOARD_TOKEN esp32c6
#define ARDUINO_BOARD "ESP32C6_DEV"
#define ARDUINO_ESP32C6_DEV 1
#define CONFIG_IDF_TARGET "esp32c6"
#define CONFIG_IDF_TARGET_ESP32C6 1
#define SOC_UART_NUM 2
#define SOC_DAC_SUPPORTED 0
#define SOC_TOUCH_SENSOR_SUPPORTED 0
#define SOC_WIFI_SUPPORT_5G 0

static const uint8_t LED_BUILTIN = 39;
#define BUILTIN_LED LED_BUILTIN
#define LED_BUILTIN LED_BUILTIN
static const uint8_t RGB_BUILTIN = 39;
#define RGB_BUILTIN RGB_BUILTIN
#define RGB_BRIGHTNESS 64

static const uint8_t TX = 16;
static const uint8_t RX = 17;
static const uint8_t SDA = 23;
static const uint8_t SCL = 22;
static const uint8_t SS = 18;
static const uint8_t MOSI = 19;
static const uint8_t MISO = 20;
static const uint8_t SCK = 21;

static const uint8_t A0 = 0;
static const uint8_t A1 = 1;
static const uint8_t A2 = 2;
static const uint8_t A3 = 3;
static const uint8_t A4 = 4;
static const uint8_t A5 = 5;
static const uint8_t A6 = 6;
