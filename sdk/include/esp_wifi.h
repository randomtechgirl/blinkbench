// esp_wifi.h
// The functions of the ESP-IDF WiFi driver that Blinkbench has.

#pragma once

#include "esp_err.h"
#include "esp_wifi_types.h"

#ifdef __cplusplus
extern "C" {
#endif

BB_IMPORT("f.esp_wifi_set_channel|i(i)") esp_err_t __bb_esp_wifi_set_channel(int primary);
BB_IMPORT("f.esp_wifi_set_promiscuous|i()") esp_err_t __bb_esp_wifi_set_promiscuous(void);
BB_IMPORT("f.esp_wifi_set_ps|i()") esp_err_t __bb_esp_wifi_set_ps(void);
BB_IMPORT("f.esp_wifi_set_max_tx_power|i(i)") esp_err_t __bb_esp_wifi_set_max_tx_power(int quarter_dbm);
BB_IMPORT("f.esp_wifi_get_mac|i(iO)") esp_err_t __bb_esp_wifi_get_mac(int ifx, uint8_t *mac, int length);

static inline esp_err_t esp_wifi_set_channel(uint8_t primary, wifi_second_chan_t second) { (void)second; return __bb_esp_wifi_set_channel(primary); }
// accepted and without effect: every frame the radio hears is in the capture of the Network tab anyway
static inline esp_err_t esp_wifi_set_promiscuous(bool on) { (void)on; return __bb_esp_wifi_set_promiscuous(); }
static inline esp_err_t esp_wifi_set_ps(wifi_ps_type_t type) { (void)type; return __bb_esp_wifi_set_ps(); }
static inline esp_err_t esp_wifi_set_max_tx_power(int8_t quarter_dbm) { return __bb_esp_wifi_set_max_tx_power(quarter_dbm); }
static inline esp_err_t esp_wifi_get_mac(wifi_interface_t ifx, uint8_t mac[6]) { return __bb_esp_wifi_get_mac(ifx, mac, 6); }

#ifdef __cplusplus
}
#endif
