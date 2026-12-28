// esp_err.h
// Error codes of the ESP-IDF functions that Blinkbench has.

#pragma once

#include <stdint.h>

#include "blinkbench/abi.h"

typedef int esp_err_t;

#define ESP_OK 0
#define ESP_FAIL (-1)
#define ESP_ERR_INVALID_ARG 0x102
#define ESP_ERR_WIFI_NOT_INIT 0x3001
#define ESP_ERR_ESPNOW_BASE 0x3064
#define ESP_ERR_ESPNOW_NOT_INIT 0x3065
#define ESP_ERR_ESPNOW_ARG 0x3066
#define ESP_ERR_ESPNOW_NO_MEM 0x3067
#define ESP_ERR_ESPNOW_FULL 0x3068
#define ESP_ERR_ESPNOW_NOT_FOUND 0x3069
#define ESP_ERR_ESPNOW_INTERNAL 0x306A
#define ESP_ERR_ESPNOW_EXIST 0x306B
#define ESP_ERR_ESPNOW_IF 0x306C
#define ESP_ERR_ESPNOW_CHAN 0x306D

#define ESP_ERROR_CHECK(x) do { esp_err_t bb_err_ = (x); if (bb_err_ != ESP_OK) abort(); } while (0)
#define ESP_ERROR_CHECK_WITHOUT_ABORT(x) (x)

#ifdef __cplusplus
extern "C" {
#endif

// The name of an error code. The text is valid until the next call.
const char *esp_err_to_name(esp_err_t code);

#ifdef __cplusplus
}
#endif
