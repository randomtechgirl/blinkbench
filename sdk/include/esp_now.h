// esp_now.h
// ESP-NOW: messages from board to board without a network. The frames go through the
// simulated air like those of a sketch, and show up in the capture of the Network tab.

#pragma once

#include "esp_err.h"
#include "esp_wifi_types.h"

#define ESP_NOW_ETH_ALEN 6
#define ESP_NOW_KEY_LEN 16
#define ESP_NOW_MAX_DATA_LEN 250
#define ESP_NOW_MAX_TOTAL_PEER_NUM 20

typedef enum { ESP_NOW_SEND_SUCCESS = 0, ESP_NOW_SEND_FAIL = 1 } esp_now_send_status_t;

typedef struct esp_now_peer_info {
  uint8_t peer_addr[ESP_NOW_ETH_ALEN];
  uint8_t lmk[ESP_NOW_KEY_LEN];
  uint8_t channel;
  wifi_interface_t ifidx;
  bool encrypt;       // accepted, but messages are not encrypted in the simulator
  void *priv;
} esp_now_peer_info_t;

typedef struct esp_now_recv_info {
  uint8_t *src_addr;
  uint8_t *des_addr;
  wifi_pkt_rx_ctrl_t *rx_ctrl;
} esp_now_recv_info_t;

typedef struct {
  uint8_t *des_addr;
  uint8_t *src_addr;
} wifi_tx_info_t;

typedef void (*esp_now_recv_cb_t)(const esp_now_recv_info_t *info, const uint8_t *data, int length);
typedef void (*esp_now_send_cb_t)(const uint8_t *mac, esp_now_send_status_t status);

#ifdef __cplusplus
extern "C" {
#endif

BB_IMPORT("f.esp_now_init|i()") esp_err_t esp_now_init(void);
BB_IMPORT("f.esp_now_deinit|i()") esp_err_t __bb_esp_now_deinit(void);
BB_IMPORT("x.esp_now_peer|i(imiiz)") esp_err_t __bb_esp_now_peer(int modify, const uint8_t *mac, int channel, int ifidx, bool encrypt);
BB_IMPORT("f.esp_now_del_peer|i(m)") esp_err_t esp_now_del_peer(const uint8_t *mac);
BB_IMPORT("f.esp_now_is_peer_exist|z(m)") bool esp_now_is_peer_exist(const uint8_t *mac);
BB_IMPORT("f.esp_now_send|i(mb)") esp_err_t esp_now_send(const uint8_t *mac, const uint8_t *data, size_t length);

esp_err_t esp_now_deinit(void);
esp_err_t esp_now_register_recv_cb(esp_now_recv_cb_t callback);
esp_err_t esp_now_register_send_cb(esp_now_send_cb_t callback);
esp_err_t esp_now_unregister_recv_cb(void);
esp_err_t esp_now_unregister_send_cb(void);

static inline esp_err_t esp_now_add_peer(const esp_now_peer_info_t *peer) {
  return peer ? __bb_esp_now_peer(0, peer->peer_addr, peer->channel, peer->ifidx, peer->encrypt) : ESP_ERR_ESPNOW_ARG;
}
static inline esp_err_t esp_now_mod_peer(const esp_now_peer_info_t *peer) {
  return peer ? __bb_esp_now_peer(1, peer->peer_addr, peer->channel, peer->ifidx, peer->encrypt) : ESP_ERR_ESPNOW_ARG;
}

#ifdef __cplusplus
}

// The receive function of core 2.x, which gets the address of the sender only, and the
// send function of the newest cores, which gets both addresses.
typedef void (*esp_now_recv_cb_v2_t)(const uint8_t *mac, const uint8_t *data, int length);
typedef void (*esp_now_send_cb_v3_t)(const wifi_tx_info_t *info, esp_now_send_status_t status);
esp_err_t esp_now_register_recv_cb(esp_now_recv_cb_v2_t callback);
esp_err_t esp_now_register_send_cb(esp_now_send_cb_v3_t callback);
#endif
