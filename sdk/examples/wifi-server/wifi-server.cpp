// WiFi server: the board opens an access point and serves a small page that switches
// its LED. Open http://192.168.4.1/ in the browser of the Network tab.

#include <Arduino.h>
#include <WebServer.h>
#include <WiFi.h>

static const char *AP_NAME = "blinkbench-fw";
static const char *AP_PASSWORD = "firmware123";

static WebServer server(80);
static bool led_on = false;
static unsigned long requests = 0;

static String page() {
  String html = F("<!DOCTYPE html><html><head><title>Firmware server</title></head><body>");
  html += F("<h1>Firmware server</h1><p>The LED is <b>");
  html += led_on ? "on" : "off";
  html += F("</b>.</p><p><a href=\"/on\">Switch on</a> | <a href=\"/off\">Switch off</a></p><p>Requests answered: ");
  html += requests;
  html += F("</p></body></html>");
  return html;
}

static void show() {
  requests++;
  server.send(200, "text/html", page());
}

static void set_led(bool on) {
  led_on = on;
  digitalWrite(LED_BUILTIN, on ? HIGH : LOW);
  Serial.printf("LED %s, asked by %s\n", on ? "on" : "off", server.clientIP().toString().c_str());
  show();
}

static void on_wifi(WiFiEvent_t event, WiFiEventInfo_t info) {
  if (event == ARDUINO_EVENT_WIFI_AP_STACONNECTED) {
    const uint8_t *m = info.wifi_ap_staconnected.mac;
    Serial.printf("Station joined: %02X:%02X:%02X:%02X:%02X:%02X\n", m[0], m[1], m[2], m[3], m[4], m[5]);
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(LED_BUILTIN, OUTPUT);

  WiFi.onEvent(on_wifi);
  if (!WiFi.softAP(AP_NAME, AP_PASSWORD)) {
    Serial.println("The access point did not start");
    return;
  }
  Serial.print("Access point \"");
  Serial.print(AP_NAME);
  Serial.print("\" is up, address ");
  Serial.println(WiFi.softAPIP());

  server.on("/", show);
  server.on("/on", []() { set_led(true); });
  server.on("/off", []() { set_led(false); });
  server.onNotFound([]() { server.send(404, "text/plain", "Nothing here: " + server.uri()); });
  server.begin();
  Serial.println("Web server started on port 80");
}

void loop() {
  server.handleClient();
  delay(2);
}
