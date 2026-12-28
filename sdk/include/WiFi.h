// WiFi.h
// The WiFi object of the Arduino core: station, access point, scanning and events. The
// radio, the access points and the air between the boards are those of the simulator.

#pragma once

#include <Arduino.h>

#include "IPAddress.h"
#include "esp_wifi_types.h"

#include "WiFiClient.h"
#include "WiFiServer.h"
#include "WiFiUdp.h"

typedef enum {
  WL_NO_SHIELD = 255, WL_STOPPED = 254, WL_IDLE_STATUS = 0, WL_NO_SSID_AVAIL = 1, WL_SCAN_COMPLETED = 2, WL_CONNECTED = 3,
  WL_CONNECT_FAILED = 4, WL_CONNECTION_LOST = 5, WL_DISCONNECTED = 6
} wl_status_t;

typedef enum {
  WIFI_POWER_19_5dBm = 78, WIFI_POWER_19dBm = 76, WIFI_POWER_18_5dBm = 74, WIFI_POWER_17dBm = 68, WIFI_POWER_15dBm = 60,
  WIFI_POWER_13dBm = 52, WIFI_POWER_11dBm = 44, WIFI_POWER_8_5dBm = 34, WIFI_POWER_7dBm = 28, WIFI_POWER_5dBm = 20,
  WIFI_POWER_2dBm = 8, WIFI_POWER_MINUS_1dBm = -4
} wifi_power_t;

#define WIFI_SCAN_RUNNING (-1)
#define WIFI_SCAN_FAILED (-2)

typedef enum {
  ARDUINO_EVENT_WIFI_READY = 101, ARDUINO_EVENT_WIFI_SCAN_DONE = 102,
  ARDUINO_EVENT_WIFI_STA_START = 110, ARDUINO_EVENT_WIFI_STA_STOP = 111, ARDUINO_EVENT_WIFI_STA_CONNECTED = 112,
  ARDUINO_EVENT_WIFI_STA_DISCONNECTED = 113, ARDUINO_EVENT_WIFI_STA_GOT_IP = 115, ARDUINO_EVENT_WIFI_STA_LOST_IP = 117,
  ARDUINO_EVENT_WIFI_AP_START = 130, ARDUINO_EVENT_WIFI_AP_STOP = 131, ARDUINO_EVENT_WIFI_AP_STACONNECTED = 132,
  ARDUINO_EVENT_WIFI_AP_STADISCONNECTED = 133, ARDUINO_EVENT_WIFI_AP_STAIPASSIGNED = 134,
  ARDUINO_EVENT_MAX = 0
} arduino_event_id_t;

// What an event brings along. Only the member that belongs to the event is filled in.
typedef union {
  struct { uint8_t ssid[32]; uint8_t ssid_len; uint8_t bssid[6]; uint8_t channel; wifi_auth_mode_t authmode; } wifi_sta_connected;
  struct { uint8_t ssid[32]; uint8_t ssid_len; uint8_t bssid[6]; uint8_t reason; int8_t rssi; } wifi_sta_disconnected;
  struct { esp_netif_ip_info_t ip_info; bool ip_changed; } got_ip;
  struct { uint8_t mac[6]; uint8_t aid; } wifi_ap_staconnected;
  struct { uint8_t mac[6]; uint8_t aid; } wifi_ap_stadisconnected;
  struct { esp_ip4_addr_t ip; uint8_t mac[6]; } wifi_ap_staipassigned;
  struct { uint32_t status; uint8_t number; uint8_t scan_id; } wifi_scan_done;
} arduino_event_info_t;

typedef struct {
  arduino_event_id_t event_id;
  arduino_event_info_t event_info;
} arduino_event_t;

typedef arduino_event_id_t WiFiEvent_t;
typedef arduino_event_info_t WiFiEventInfo_t;
typedef void (*WiFiEventCb)(arduino_event_id_t event);
typedef std::function<void(arduino_event_id_t event, arduino_event_info_t info)> WiFiEventFuncCb;
typedef void (*WiFiEventSysCb)(arduino_event_t *event);
typedef size_t wifi_event_id_t;
typedef wifi_event_id_t WiFiEventId_t;

extern "C" {
BB_IMPORT("o.WiFi.mode|z(i)") bool __bb_wifi_mode(int mode);
BB_IMPORT("o.WiFi.getMode|i()") int __bb_wifi_getMode(void);
BB_IMPORT("o.WiFi.enableSTA|z(z)") bool __bb_wifi_enableSTA(bool on);
BB_IMPORT("o.WiFi.enableAP|z(z)") bool __bb_wifi_enableAP(bool on);
BB_IMPORT("o.WiFi.begin|i()") int __bb_wifi_begin0(void);
BB_IMPORT("o.WiFi.begin|i(ssim)") int __bb_wifi_begin(const char *ssid, const char *pass, int channel, const uint8_t *bssid);
BB_IMPORT("o.WiFi.status|i()") int __bb_wifi_status(void);
BB_IMPORT("o.WiFi.isConnected|z()") bool __bb_wifi_isConnected(void);
BB_IMPORT("o.WiFi.waitForConnectResult|i(u)") int __bb_wifi_waitForConnectResult(uint32_t ms);
BB_IMPORT("o.WiFi.disconnect|z(z)") bool __bb_wifi_disconnect(bool off);
BB_IMPORT("o.WiFi.reconnect|z()") bool __bb_wifi_reconnect(void);
BB_IMPORT("o.WiFi.setAutoReconnect|z(z)") bool __bb_wifi_setAutoReconnect(bool on);
BB_IMPORT("o.WiFi.getAutoReconnect|z()") bool __bb_wifi_getAutoReconnect(void);
BB_IMPORT("o.WiFi.config|z(p)") bool __bb_wifi_config1(uint32_t ip);
BB_IMPORT("o.WiFi.config|z(pp)") bool __bb_wifi_config2(uint32_t ip, uint32_t gw);
BB_IMPORT("o.WiFi.config|z(ppp)") bool __bb_wifi_config3(uint32_t ip, uint32_t gw, uint32_t mask);
BB_IMPORT("o.WiFi.config|z(pppp)") bool __bb_wifi_config4(uint32_t ip, uint32_t gw, uint32_t mask, uint32_t dns);
BB_IMPORT("o.WiFi.localIP|p()") uint32_t __bb_wifi_localIP(void);
BB_IMPORT("o.WiFi.subnetMask|p()") uint32_t __bb_wifi_subnetMask(void);
BB_IMPORT("o.WiFi.gatewayIP|p()") uint32_t __bb_wifi_gatewayIP(void);
BB_IMPORT("o.WiFi.dnsIP|p()") uint32_t __bb_wifi_dnsIP(void);
BB_IMPORT("o.WiFi.broadcastIP|p()") uint32_t __bb_wifi_broadcastIP(void);
BB_IMPORT("o.WiFi.networkID|p()") uint32_t __bb_wifi_networkID(void);
BB_IMPORT("o.WiFi.macAddress|s()") int __bb_wifi_macAddress(void);
BB_IMPORT("o.WiFi.macAddress|v(O)") void __bb_wifi_macBytes(uint8_t *mac, int length);
BB_IMPORT("o.WiFi.getHostname|s()") int __bb_wifi_getHostname(void);
BB_IMPORT("o.WiFi.setHostname|z(s)") bool __bb_wifi_setHostname(const char *name);
BB_IMPORT("o.WiFi.psk|s()") int __bb_wifi_psk(void);
BB_IMPORT("o.WiFi.SSID|s()") int __bb_wifi_SSID0(void);
BB_IMPORT("o.WiFi.SSID|s(i)") int __bb_wifi_SSID(int index);
BB_IMPORT("o.WiFi.RSSI|i()") int __bb_wifi_RSSI0(void);
BB_IMPORT("o.WiFi.RSSI|i(i)") int __bb_wifi_RSSI(int index);
BB_IMPORT("o.WiFi.channel|i()") int __bb_wifi_channel0(void);
BB_IMPORT("o.WiFi.channel|i(i)") int __bb_wifi_channel(int index);
BB_IMPORT("o.WiFi.encryptionType|i(i)") int __bb_wifi_encryptionType(int index);
BB_IMPORT("o.WiFi.BSSIDstr|s()") int __bb_wifi_BSSIDstr0(void);
BB_IMPORT("o.WiFi.BSSIDstr|s(i)") int __bb_wifi_BSSIDstr(int index);
BB_IMPORT("o.WiFi.setTxPower|z(i)") bool __bb_wifi_setTxPower(int quarter_dbm);
BB_IMPORT("o.WiFi.getTxPower|i()") int __bb_wifi_getTxPower(void);
BB_IMPORT("o.WiFi.getBand|i()") int __bb_wifi_getBand(void);
BB_IMPORT("o.WiFi.getBandMode|i()") int __bb_wifi_getBandMode(void);
BB_IMPORT("o.WiFi.setBandMode|z(i)") bool __bb_wifi_setBandMode(int mode);
BB_IMPORT("o.WiFi.scanNetworks|i(zz)") int __bb_wifi_scanNetworks(bool async, bool hidden);
BB_IMPORT("o.WiFi.scanComplete|i()") int __bb_wifi_scanComplete(void);
BB_IMPORT("o.WiFi.scanDelete|v()") void __bb_wifi_scanDelete(void);
BB_IMPORT("o.WiFi.softAP|z(ssiii)") bool __bb_wifi_softAP(const char *ssid, const char *pass, int channel, int hidden, int max);
BB_IMPORT("o.WiFi.softAPConfig|z(ppp)") bool __bb_wifi_softAPConfig(uint32_t ip, uint32_t gw, uint32_t mask);
BB_IMPORT("o.WiFi.softAPdisconnect|z(z)") bool __bb_wifi_softAPdisconnect(bool off);
BB_IMPORT("o.WiFi.softAPIP|p()") uint32_t __bb_wifi_softAPIP(void);
BB_IMPORT("o.WiFi.softAPBroadcastIP|p()") uint32_t __bb_wifi_softAPBroadcastIP(void);
BB_IMPORT("o.WiFi.softAPSubnetMask|p()") uint32_t __bb_wifi_softAPSubnetMask(void);
BB_IMPORT("o.WiFi.softAPmacAddress|s()") int __bb_wifi_softAPmacAddress(void);
BB_IMPORT("o.WiFi.softAPgetStationNum|i()") int __bb_wifi_softAPgetStationNum(void);
BB_IMPORT("o.WiFi.softAPSSID|s()") int __bb_wifi_softAPSSID(void);
BB_IMPORT("o.WiFi.softAPgetHostname|s()") int __bb_wifi_softAPgetHostname(void);
BB_IMPORT("o.WiFi.softAPsetHostname|z(s)") bool __bb_wifi_softAPsetHostname(const char *name);
BB_IMPORT("o.WiFi.onEvent|i(k1i)") int __bb_wifi_onEvent(int callback, int event);
BB_IMPORT("o.WiFi.removeEvent|v(i)") void __bb_wifi_removeEvent(int id);
BB_IMPORT("x.hostByName|i(sO)") int __bb_wifi_hostByName(const char *name, uint8_t *address, int length);
}

class WiFiClass {
 public:
  /* ---- mode ---- */
  bool mode(wifi_mode_t m) { return __bb_wifi_mode(m); }
  wifi_mode_t getMode() { return (wifi_mode_t)__bb_wifi_getMode(); }
  bool enableSTA(bool on) { return __bb_wifi_enableSTA(on); }
  bool enableAP(bool on) { return __bb_wifi_enableAP(on); }

  /* ---- station ---- */
  wl_status_t begin(const char *ssid, const char *passphrase = nullptr, int32_t channel = 0, const uint8_t *bssid = nullptr, bool connect = true) {
    (void)connect;
    return (wl_status_t)__bb_wifi_begin(ssid, passphrase, channel, bssid);
  }
  wl_status_t begin(const String &ssid, const String &passphrase = String(), int32_t channel = 0, const uint8_t *bssid = nullptr, bool connect = true) {
    return begin(ssid.c_str(), passphrase.length() ? passphrase.c_str() : nullptr, channel, bssid, connect);
  }
  wl_status_t begin() { return (wl_status_t)__bb_wifi_begin0(); }
  wl_status_t status() { return (wl_status_t)__bb_wifi_status(); }
  bool isConnected() { return __bb_wifi_isConnected(); }
  uint8_t waitForConnectResult(unsigned long timeout_ms = 60000) { return (uint8_t)__bb_wifi_waitForConnectResult(timeout_ms); }
  bool disconnect(bool wifi_off = false, bool erase_ap = false) { (void)erase_ap; return __bb_wifi_disconnect(wifi_off); }
  bool reconnect() { return __bb_wifi_reconnect(); }
  bool setAutoReconnect(bool on) { return __bb_wifi_setAutoReconnect(on); }
  bool getAutoReconnect() { return __bb_wifi_getAutoReconnect(); }
  bool setSleep(bool on) { (void)on; return true; }
  bool getSleep() { return true; }
  void persistent(bool on) { (void)on; }

  bool config(IPAddress local_ip, IPAddress gateway = IPAddress(), IPAddress subnet = IPAddress(), IPAddress dns1 = IPAddress(), IPAddress dns2 = IPAddress()) {
    (void)dns2;
    if ((uint32_t)dns1) return __bb_wifi_config4(local_ip, gateway, (uint32_t)subnet ? (uint32_t)subnet : (uint32_t)IPAddress(255, 255, 255, 0), dns1);
    if ((uint32_t)subnet) return __bb_wifi_config3(local_ip, gateway, subnet);
    if ((uint32_t)gateway) return __bb_wifi_config2(local_ip, gateway);
    return __bb_wifi_config1(local_ip);
  }
  IPAddress localIP() { return IPAddress(__bb_wifi_localIP()); }
  IPAddress subnetMask() { return IPAddress(__bb_wifi_subnetMask()); }
  IPAddress gatewayIP() { return IPAddress(__bb_wifi_gatewayIP()); }
  IPAddress dnsIP(uint8_t index = 0) { (void)index; return IPAddress(__bb_wifi_dnsIP()); }
  IPAddress broadcastIP() { return IPAddress(__bb_wifi_broadcastIP()); }
  IPAddress networkID() { return IPAddress(__bb_wifi_networkID()); }
  String macAddress() { return bb::text(__bb_wifi_macAddress()); }
  uint8_t *macAddress(uint8_t *mac) { __bb_wifi_macBytes(mac, 6); return mac; }
  const char *getHostname();
  bool setHostname(const char *name) { return __bb_wifi_setHostname(name); }
  String psk() { return bb::text(__bb_wifi_psk()); }

  String SSID() { return bb::text(__bb_wifi_SSID0()); }
  int8_t RSSI() { return (int8_t)__bb_wifi_RSSI0(); }
  int32_t channel() { return __bb_wifi_channel0(); }
  String BSSIDstr() { return bb::text(__bb_wifi_BSSIDstr0()); }
  uint8_t *BSSID();

  bool setTxPower(wifi_power_t power) { return __bb_wifi_setTxPower(power); }
  wifi_power_t getTxPower() { return (wifi_power_t)__bb_wifi_getTxPower(); }
  wifi_band_t getBand() { return (wifi_band_t)__bb_wifi_getBand(); }
  wifi_band_mode_t getBandMode() { return (wifi_band_mode_t)__bb_wifi_getBandMode(); }
  bool setBandMode(wifi_band_mode_t mode) { return __bb_wifi_setBandMode(mode); }

  /* ---- scanning ---- */
  int16_t scanNetworks(bool async = false, bool show_hidden = false, bool passive = false, uint32_t max_ms_per_chan = 300, uint8_t channel = 0) {
    (void)passive; (void)max_ms_per_chan; (void)channel;
    return (int16_t)__bb_wifi_scanNetworks(async, show_hidden);
  }
  int16_t scanComplete() { return (int16_t)__bb_wifi_scanComplete(); }
  void scanDelete() { __bb_wifi_scanDelete(); }
  String SSID(uint8_t index) { return bb::text(__bb_wifi_SSID(index)); }
  int32_t RSSI(uint8_t index) { return __bb_wifi_RSSI(index); }
  int32_t channel(uint8_t index) { return __bb_wifi_channel(index); }
  wifi_auth_mode_t encryptionType(uint8_t index) { return (wifi_auth_mode_t)__bb_wifi_encryptionType(index); }
  String BSSIDstr(uint8_t index) { return bb::text(__bb_wifi_BSSIDstr(index)); }
  uint8_t *BSSID(uint8_t index);

  /* ---- access point ---- */
  bool softAP(const char *ssid, const char *passphrase = nullptr, int channel = 1, int ssid_hidden = 0, int max_connection = 4) {
    return __bb_wifi_softAP(ssid, passphrase, channel, ssid_hidden, max_connection);
  }
  bool softAP(const String &ssid, const String &passphrase = String(), int channel = 1, int ssid_hidden = 0, int max_connection = 4) {
    return softAP(ssid.c_str(), passphrase.length() ? passphrase.c_str() : nullptr, channel, ssid_hidden, max_connection);
  }
  bool softAPConfig(IPAddress local_ip, IPAddress gateway, IPAddress subnet) { return __bb_wifi_softAPConfig(local_ip, gateway, subnet); }
  bool softAPdisconnect(bool wifi_off = false) { return __bb_wifi_softAPdisconnect(wifi_off); }
  IPAddress softAPIP() { return IPAddress(__bb_wifi_softAPIP()); }
  IPAddress softAPBroadcastIP() { return IPAddress(__bb_wifi_softAPBroadcastIP()); }
  IPAddress softAPSubnetMask() { return IPAddress(__bb_wifi_softAPSubnetMask()); }
  String softAPmacAddress() { return bb::text(__bb_wifi_softAPmacAddress()); }
  uint8_t softAPgetStationNum() { return (uint8_t)__bb_wifi_softAPgetStationNum(); }
  String softAPSSID() { return bb::text(__bb_wifi_softAPSSID()); }
  const char *softAPgetHostname();
  bool softAPsetHostname(const char *name) { return __bb_wifi_softAPsetHostname(name); }

  /* ---- the rest ---- */
  // Names are looked up among the boards on the bench; there is no internet behind them.
  int hostByName(const char *name, IPAddress &result);

  wifi_event_id_t onEvent(WiFiEventCb callback, arduino_event_id_t event = ARDUINO_EVENT_MAX);
  wifi_event_id_t onEvent(WiFiEventFuncCb callback, arduino_event_id_t event = ARDUINO_EVENT_MAX);
  wifi_event_id_t onEvent(WiFiEventSysCb callback, arduino_event_id_t event = ARDUINO_EVENT_MAX);
  void removeEvent(wifi_event_id_t id);
};

extern WiFiClass WiFi;
