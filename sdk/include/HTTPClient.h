// HTTPClient.h
// HTTP requests to the servers on the bench. There is no internet behind the simulated
// network, and no https.

#pragma once

#include <Arduino.h>

#include "WiFiClient.h"

#define HTTP_CODE_OK 200
#define HTTP_CODE_CREATED 201
#define HTTP_CODE_NO_CONTENT 204
#define HTTP_CODE_MOVED_PERMANENTLY 301
#define HTTP_CODE_FOUND 302
#define HTTP_CODE_BAD_REQUEST 400
#define HTTP_CODE_NOT_FOUND 404
#define HTTP_CODE_INTERNAL_SERVER_ERROR 500

#define HTTPC_ERROR_CONNECTION_REFUSED (-1)
#define HTTPC_ERROR_SEND_HEADER_FAILED (-2)
#define HTTPC_ERROR_SEND_PAYLOAD_FAILED (-3)
#define HTTPC_ERROR_NOT_CONNECTED (-4)
#define HTTPC_ERROR_CONNECTION_LOST (-5)
#define HTTPC_ERROR_NO_STREAM (-6)
#define HTTPC_ERROR_NO_HTTP_SERVER (-7)
#define HTTPC_ERROR_READ_TIMEOUT (-11)

extern "C" {
BB_IMPORT("new.HTTPClient|h()") int __bb_http_new(void);
BB_IMPORT("m.HTTPClient.begin|z(hs)") bool __bb_http_begin(int self, const char *url);
BB_IMPORT("m.HTTPClient.addHeader|v(hss)") void __bb_http_addHeader(int self, const char *name, const char *value);
BB_IMPORT("m.HTTPClient.setTimeout|v(hu)") void __bb_http_setTimeout(int self, uint32_t ms);
BB_IMPORT("m.HTTPClient.setConnectTimeout|v(hu)") void __bb_http_setConnectTimeout(int self, uint32_t ms);
BB_IMPORT("m.HTTPClient.setUserAgent|v(hs)") void __bb_http_setUserAgent(int self, const char *agent);
BB_IMPORT("m.HTTPClient.GET|i(h)") int __bb_http_GET(int self);
BB_IMPORT("m.HTTPClient.sendRequest|i(hsB)") int __bb_http_sendRequest(int self, const char *method, const uint8_t *payload, size_t size);
BB_IMPORT("m.HTTPClient.getString|s(h)") int __bb_http_getString(int self);
BB_IMPORT("m.HTTPClient.getSize|i(h)") int __bb_http_getSize(int self);
BB_IMPORT("m.HTTPClient.header|s(hs)") int __bb_http_header(int self, const char *name);
BB_IMPORT("m.HTTPClient.hasHeader|z(hs)") bool __bb_http_hasHeader(int self, const char *name);
BB_IMPORT("m.HTTPClient.end|v(h)") void __bb_http_end(int self);
}

class HTTPClient {
 public:
  HTTPClient() {}

  bool begin(const String &url) { return __bb_http_begin(self(), url.c_str()); }
  // the connection is made by the HTTPClient itself; the client is not used
  bool begin(WiFiClient &client, const String &url) { (void)client; return begin(url); }
  void end() { if (_obj.handle()) __bb_http_end(_obj.handle()); }

  void addHeader(const String &name, const String &value, bool first = false, bool replace = true) { (void)first; (void)replace; __bb_http_addHeader(self(), name.c_str(), value.c_str()); }
  void setTimeout(uint32_t ms) { __bb_http_setTimeout(self(), ms); }
  void setConnectTimeout(int32_t ms) { __bb_http_setConnectTimeout(self(), ms); }
  void setReuse(bool reuse) { (void)reuse; }
  void setUserAgent(const String &agent) { __bb_http_setUserAgent(self(), agent.c_str()); }
  void collectHeaders(const char *names[], size_t count) { (void)names; (void)count; }

  // The status code of the answer, or one of the HTTPC_ERROR numbers below zero.
  int GET() { return __bb_http_GET(self()); }
  int POST(const uint8_t *payload, size_t size) { return __bb_http_sendRequest(self(), "POST", payload, size); }
  int POST(const String &payload) { return POST((const uint8_t *)payload.c_str(), payload.length()); }
  int PUT(const uint8_t *payload, size_t size) { return __bb_http_sendRequest(self(), "PUT", payload, size); }
  int PUT(const String &payload) { return PUT((const uint8_t *)payload.c_str(), payload.length()); }
  int sendRequest(const char *method, const uint8_t *payload = nullptr, size_t size = 0) { return __bb_http_sendRequest(self(), method, payload, size); }
  int sendRequest(const char *method, const String &payload) { return sendRequest(method, (const uint8_t *)payload.c_str(), payload.length()); }

  String getString() { return bb::text(__bb_http_getString(self())); }
  int getSize() { return __bb_http_getSize(self()); }
  String header(const char *name) { return bb::text(__bb_http_header(self(), name)); }
  bool hasHeader(const char *name) { return __bb_http_hasHeader(self(), name); }
  bool connected() { return false; }
  static String errorToString(int code);

 private:
  bb::Object _obj;
  int self() { if (!_obj.handle()) _obj = bb::Object(__bb_http_new(), __bb_http_end); return _obj.handle(); }
};
