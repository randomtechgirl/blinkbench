// esp_mac.h

#pragma once

#include "esp_err.h"
#include "esp_wifi_types.h"

#ifdef __cplusplus
extern "C" {
#endif

BB_IMPORT("f.esp_read_mac|i(Oi)") esp_err_t __bb_esp_read_mac(uint8_t *mac, int length, int type);
static inline esp_err_t esp_read_mac(uint8_t *mac, esp_mac_type_t type) { return __bb_esp_read_mac(mac, 6, type); }

#ifdef __cplusplus
}
#endif
