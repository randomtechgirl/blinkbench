// libraries.cpp
// The parts of the libraries that are more than one call into the page: the global
// objects, WiFi events, the ESP-NOW callbacks and a few functions that run in the firmware.

#include <Arduino.h>

#include <vector>

#include <Adafruit_NeoPixel.h>
#include <HTTPClient.h>
#include <SPI.h>
#include <WiFi.h>
#include <Wire.h>
#include <esp_now.h>

WiFiClass WiFi;
TwoWire Wire;
SPIClass SPI;

/* ---- WiFi ---- */

const char *WiFiClass::getHostname() {
  static String name;
  name = bb::text(__bb_wifi_getHostname());
  return name.c_str();
}

const char *WiFiClass::softAPgetHostname() {
  static String name;
  name = bb::text(__bb_wifi_softAPgetHostname());
  return name.c_str();
}

// "AA:BB:CC:DD:EE:FF" as six bytes; null when the text is not an address
static uint8_t *mac_bytes(const String &text) {
  static uint8_t mac[6];
  unsigned int part[6];
  if (sscanf(text.c_str(), "%x:%x:%x:%x:%x:%x", &part[0], &part[1], &part[2], &part[3], &part[4], &part[5]) != 6) return nullptr;
  for (int i = 0; i < 6; i++) mac[i] = (uint8_t)part[i];
  return mac;
}

uint8_t *WiFiClass::BSSID() { return mac_bytes(BSSIDstr()); }
uint8_t *WiFiClass::BSSID(uint8_t index) { return mac_bytes(BSSIDstr(index)); }

int WiFiClass::hostByName(const char *name, IPAddress &result) {
  uint8_t bytes[4] = {0, 0, 0, 0};
  const int found = __bb_wifi_hostByName(name, bytes, 4);
  result = IPAddress(bytes);
  return found;
}

// What the page hands over with an event (js/firmware.js, wifiEvent): one record for
// every kind of event, from which the member of the union is filled in.
//   0 ssid[33]   33 ssid length   34 bssid or mac[6]   40 channel   41 authmode   42 reason   43 rssi
//   44 ip   48 netmask   52 gateway   56 aid   58 number of networks found
static arduino_event_info_t event_info(int event, const uint8_t *raw) {
  arduino_event_info_t info;
  memset(&info, 0, sizeof(info));
  uint32_t ip[3];
  uint16_t aid, number;
  memcpy(ip, raw + 44, 12);
  memcpy(&aid, raw + 56, 2);
  memcpy(&number, raw + 58, 2);
  switch (event) {
    case ARDUINO_EVENT_WIFI_STA_CONNECTED:
      memcpy(info.wifi_sta_connected.ssid, raw, 32);
      info.wifi_sta_connected.ssid_len = raw[33];
      memcpy(info.wifi_sta_connected.bssid, raw + 34, 6);
      info.wifi_sta_connected.channel = raw[40];
      info.wifi_sta_connected.authmode = (wifi_auth_mode_t)raw[41];
      break;
    case ARDUINO_EVENT_WIFI_STA_DISCONNECTED:
      memcpy(info.wifi_sta_disconnected.ssid, raw, 32);
      info.wifi_sta_disconnected.ssid_len = raw[33];
      memcpy(info.wifi_sta_disconnected.bssid, raw + 34, 6);
      info.wifi_sta_disconnected.reason = raw[42];
      info.wifi_sta_disconnected.rssi = (int8_t)raw[43];
      break;
    case ARDUINO_EVENT_WIFI_STA_GOT_IP:
      info.got_ip.ip_info.ip.addr = ip[0];
      info.got_ip.ip_info.netmask.addr = ip[1];
      info.got_ip.ip_info.gw.addr = ip[2];
      info.got_ip.ip_changed = true;
      break;
    case ARDUINO_EVENT_WIFI_AP_STACONNECTED:
      memcpy(info.wifi_ap_staconnected.mac, raw + 34, 6);
      info.wifi_ap_staconnected.aid = (uint8_t)aid;
      break;
    case ARDUINO_EVENT_WIFI_AP_STADISCONNECTED:
      memcpy(info.wifi_ap_stadisconnected.mac, raw + 34, 6);
      info.wifi_ap_stadisconnected.aid = (uint8_t)aid;
      break;
    case ARDUINO_EVENT_WIFI_AP_STAIPASSIGNED:
      info.wifi_ap_staipassigned.ip.addr = ip[0];
      memcpy(info.wifi_ap_staipassigned.mac, raw + 34, 6);
      break;
    case ARDUINO_EVENT_WIFI_SCAN_DONE:
      info.wifi_scan_done.number = (uint8_t)number;
      break;
    default:
      break;
  }
  return info;
}

// the number onEvent() returned -> the callback behind it
static std::vector<int> &event_slots() {
  static std::vector<int> list;
  return list;
}

wifi_event_id_t WiFiClass::onEvent(WiFiEventFuncCb callback, arduino_event_id_t event) {
  if (!callback) return 0;
  const int slot = bb::handler([callback](int id, int raw, int) {
    callback((arduino_event_id_t)id, event_info(id, (const uint8_t *)raw));
  });
  const int id = __bb_wifi_onEvent(slot, event);
  if (id <= 0) { bb::drop(slot); return 0; }
  if ((int)event_slots().size() <= id) event_slots().resize(id + 1, 0);
  event_slots()[id] = slot;
  return (wifi_event_id_t)id;
}

wifi_event_id_t WiFiClass::onEvent(WiFiEventCb callback, arduino_event_id_t event) {
  if (!callback) return 0;
  return onEvent(WiFiEventFuncCb([callback](arduino_event_id_t id, arduino_event_info_t) { callback(id); }), event);
}

wifi_event_id_t WiFiClass::onEvent(WiFiEventSysCb callback, arduino_event_id_t event) {
  if (!callback) return 0;
  return onEvent(WiFiEventFuncCb([callback](arduino_event_id_t id, arduino_event_info_t info) {
    arduino_event_t e;
    e.event_id = id;
    e.event_info = info;
    callback(&e);
  }), event);
}

void WiFiClass::removeEvent(wifi_event_id_t id) {
  if (id == 0 || id >= event_slots().size() || !event_slots()[id]) return;
  __bb_wifi_removeEvent((int)id);
  bb::drop(event_slots()[id]);
  event_slots()[id] = 0;
}

/* ---- WiFiClient ---- */

int WiFiClient::timedRead() {
  int c = read();
  if (c >= 0 || !connected()) return c;
  return __bb_client_wait(_obj.handle()) ? read() : -1;
}

int WiFiClient::timedPeek() {
  int c = peek();
  if (c >= 0 || !connected()) return c;
  return __bb_client_wait(_obj.handle()) ? peek() : -1;
}

size_t WiFiClient::readBytes(char *buffer, size_t length) {
  size_t n = 0;
  while (n < length) {
    const int got = read((uint8_t *)buffer + n, length - n);
    if (got > 0) { n += got; continue; }
    if (!connected() || !__bb_client_wait(_obj.handle())) break;
  }
  return n;
}

/* ---- HTTPClient ---- */

String HTTPClient::errorToString(int code) {
  switch (code) {
    case HTTPC_ERROR_CONNECTION_REFUSED: return F("connection refused");
    case HTTPC_ERROR_SEND_HEADER_FAILED: return F("send header failed");
    case HTTPC_ERROR_SEND_PAYLOAD_FAILED: return F("send payload failed");
    case HTTPC_ERROR_NOT_CONNECTED: return F("not connected");
    case HTTPC_ERROR_CONNECTION_LOST: return F("connection lost");
    case HTTPC_ERROR_NO_STREAM: return F("no stream");
    case HTTPC_ERROR_NO_HTTP_SERVER: return F("no HTTP server");
    case HTTPC_ERROR_READ_TIMEOUT: return F("read Timeout");
    default: return String();
  }
}

/* ---- ESP-NOW ---- */

extern "C" {
BB_IMPORT("f.esp_now_register_recv_cb|i(k2)") esp_err_t __bb_esp_now_register_recv_cb(int callback);
BB_IMPORT("f.esp_now_register_send_cb|i(k3)") esp_err_t __bb_esp_now_register_send_cb(int callback);
BB_IMPORT("f.esp_now_unregister_recv_cb|i()") esp_err_t __bb_esp_now_unregister_recv_cb(void);
BB_IMPORT("f.esp_now_unregister_send_cb|i()") esp_err_t __bb_esp_now_unregister_send_cb(void);
BB_IMPORT("f.esp_err_to_name|s(i)") int __bb_esp_err_to_name(int code);
}

static int now_recv_slot, now_send_slot;

// The page hands over (js/firmware.js, nowReceived): the sender's address, the address
// the message went to, signal strength and channel, then the message itself.
static esp_err_t register_recv(std::function<void(const esp_now_recv_info_t *, const uint8_t *, int)> fn) {
  const int slot = bb::handler([fn](int record, int data, int length) {
    uint8_t *raw = (uint8_t *)record;
    wifi_pkt_rx_ctrl_t ctrl;
    ctrl.rssi = (int8_t)raw[12];
    ctrl.channel = raw[13];
    esp_now_recv_info_t info = {raw, raw + 6, &ctrl};
    fn(&info, (const uint8_t *)data, length);
  });
  const esp_err_t err = __bb_esp_now_register_recv_cb(slot);
  if (err != ESP_OK) { bb::drop(slot); return err; }
  bb::drop(now_recv_slot);
  now_recv_slot = slot;
  return ESP_OK;
}

static esp_err_t register_send(std::function<void(const uint8_t *, esp_now_send_status_t)> fn) {
  const int slot = bb::handler([fn](int mac, int status, int) { fn((const uint8_t *)mac, (esp_now_send_status_t)status); });
  const esp_err_t err = __bb_esp_now_register_send_cb(slot);
  if (err != ESP_OK) { bb::drop(slot); return err; }
  bb::drop(now_send_slot);
  now_send_slot = slot;
  return ESP_OK;
}

extern "C" esp_err_t esp_now_register_recv_cb(esp_now_recv_cb_t callback) {
  if (!callback) return esp_now_unregister_recv_cb();
  return register_recv(callback);
}

esp_err_t esp_now_register_recv_cb(esp_now_recv_cb_v2_t callback) {
  if (!callback) return esp_now_unregister_recv_cb();
  return register_recv([callback](const esp_now_recv_info_t *info, const uint8_t *data, int length) { callback(info->src_addr, data, length); });
}

extern "C" esp_err_t esp_now_register_send_cb(esp_now_send_cb_t callback) {
  if (!callback) return esp_now_unregister_send_cb();
  return register_send(callback);
}

esp_err_t esp_now_register_send_cb(esp_now_send_cb_v3_t callback) {
  if (!callback) return esp_now_unregister_send_cb();
  return register_send([callback](const uint8_t *mac, esp_now_send_status_t status) {
    static uint8_t own[6];
    WiFi.macAddress(own);
    wifi_tx_info_t info = {(uint8_t *)mac, own};
    callback(&info, status);
  });
}

extern "C" esp_err_t esp_now_unregister_recv_cb(void) {
  bb::drop(now_recv_slot);
  now_recv_slot = 0;
  return __bb_esp_now_unregister_recv_cb();
}

extern "C" esp_err_t esp_now_unregister_send_cb(void) {
  bb::drop(now_send_slot);
  now_send_slot = 0;
  return __bb_esp_now_unregister_send_cb();
}

extern "C" esp_err_t esp_now_deinit(void) {
  bb::drop(now_recv_slot);
  bb::drop(now_send_slot);
  now_recv_slot = now_send_slot = 0;
  return __bb_esp_now_deinit();
}

extern "C" const char *esp_err_to_name(esp_err_t code) {
  static String name;
  name = bb::text(__bb_esp_err_to_name(code));
  return name.c_str();
}

/* ---- Adafruit_NeoPixel ---- */

uint32_t Adafruit_NeoPixel::ColorHSV(uint16_t hue16, uint8_t sat, uint8_t val) {
  int r, g, b;
  const int hue = (int)(((uint32_t)hue16 * 1530 + 32768) / 65536);
  if (hue < 510) { b = 0; if (hue < 255) { r = 255; g = hue; } else { r = 510 - hue; g = 255; } }
  else if (hue < 1020) { r = 0; if (hue < 765) { g = 255; b = hue - 510; } else { g = 1020 - hue; b = 255; } }
  else if (hue < 1530) { g = 0; if (hue < 1275) { r = hue - 1020; b = 255; } else { r = 255; b = 1530 - hue; } }
  else { r = 255; g = 0; b = 0; }
  const int v1 = 1 + val, s1 = 1 + sat, s2 = 255 - sat;
  const auto channel = [&](int c) { return (uint32_t)(((((c * s1) >> 8) + s2) * v1) >> 8); };
  return (channel(r) << 16) | (channel(g) << 8) | channel(b);
}

uint8_t Adafruit_NeoPixel::gamma8(uint8_t x) { return (uint8_t)lround(pow(x / 255.0, 2.6) * 255.0); }

uint32_t Adafruit_NeoPixel::gamma32(uint32_t color) {
  return ((uint32_t)gamma8((color >> 16) & 255) << 16) | ((uint32_t)gamma8((color >> 8) & 255) << 8) | gamma8(color & 255);
}
