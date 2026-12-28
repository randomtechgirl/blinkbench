// WebServer.h
// The small HTTP server of the Arduino core: a function for every address, called from
// handleClient().

#pragma once

#include <Arduino.h>

#include <vector>

#include "IPAddress.h"

typedef enum { HTTP_GET = 1, HTTP_POST = 2, HTTP_DELETE = 4, HTTP_PUT = 8, HTTP_PATCH = 16, HTTP_HEAD = 32, HTTP_OPTIONS = 64, HTTP_ANY = 127 } HTTPMethod;

extern "C" {
BB_IMPORT("new.WebServer|h(i)") int __bb_web_new(int port);
BB_IMPORT("m.WebServer.on|v(hsk0)") void __bb_web_on(int self, const char *path, int callback);
BB_IMPORT("m.WebServer.on|v(hsik0)") void __bb_web_on_method(int self, const char *path, int method, int callback);
BB_IMPORT("m.WebServer.onNotFound|v(hk0)") void __bb_web_onNotFound(int self, int callback);
BB_IMPORT("m.WebServer.begin|v(h)") void __bb_web_begin(int self);
BB_IMPORT("m.WebServer.begin|v(hi)") void __bb_web_begin_port(int self, int port);
BB_IMPORT("m.WebServer.close|v(h)") void __bb_web_close(int self);
BB_IMPORT("m.WebServer.handleClient|v(h)") void __bb_web_handleClient(int self);
BB_IMPORT("m.WebServer.send|v(hiss)") void __bb_web_send(int self, int code, const char *type, const char *content);
BB_IMPORT("m.WebServer.sendHeader|v(hss)") void __bb_web_sendHeader(int self, const char *name, const char *value);
BB_IMPORT("m.WebServer.arg|s(hs)") int __bb_web_arg(int self, const char *name);
BB_IMPORT("m.WebServer.arg|s(hi)") int __bb_web_arg_at(int self, int index);
BB_IMPORT("m.WebServer.hasArg|z(hs)") bool __bb_web_hasArg(int self, const char *name);
BB_IMPORT("m.WebServer.args|i(h)") int __bb_web_args(int self);
BB_IMPORT("m.WebServer.argName|s(hi)") int __bb_web_argName(int self, int index);
BB_IMPORT("m.WebServer.uri|s(h)") int __bb_web_uri(int self);
BB_IMPORT("m.WebServer.method|i(h)") int __bb_web_method(int self);
BB_IMPORT("m.WebServer.header|s(hs)") int __bb_web_header(int self, const char *name);
BB_IMPORT("m.WebServer.hasHeader|z(hs)") bool __bb_web_hasHeader(int self, const char *name);
BB_IMPORT("m.WebServer.clientIP|p(h)") uint32_t __bb_web_clientIP(int self);
}

class WebServer {
 public:
  typedef std::function<void(void)> THandlerFunction;

  explicit WebServer(int port = 80) : _obj(__bb_web_new(port), __bb_web_close) {}
  ~WebServer() { for (int id : _callbacks) bb::drop(id); }
  WebServer(const WebServer &) = delete;
  WebServer &operator=(const WebServer &) = delete;

  void begin() { __bb_web_begin(_obj.handle()); }
  void begin(uint16_t port) { __bb_web_begin_port(_obj.handle(), port); }
  void close() { __bb_web_close(_obj.handle()); }
  void stop() { close(); }
  // Answers one request, if one is waiting. Call it in loop().
  void handleClient() { __bb_web_handleClient(_obj.handle()); }

  void on(const String &uri, THandlerFunction handler) { __bb_web_on(_obj.handle(), uri.c_str(), keep(std::move(handler))); }
  void on(const String &uri, HTTPMethod method, THandlerFunction handler) { __bb_web_on_method(_obj.handle(), uri.c_str(), method, keep(std::move(handler))); }
  void onNotFound(THandlerFunction handler) { __bb_web_onNotFound(_obj.handle(), keep(std::move(handler))); }

  void send(int code, const char *content_type = nullptr, const String &content = String()) { __bb_web_send(_obj.handle(), code, content_type ? content_type : "text/html", content.c_str()); }
  void send(int code, const String &content_type, const String &content) { __bb_web_send(_obj.handle(), code, content_type.c_str(), content.c_str()); }
  void send(int code, const char *content_type, const char *content) { __bb_web_send(_obj.handle(), code, content_type ? content_type : "text/html", content ? content : ""); }
  void sendHeader(const String &name, const String &value, bool first = false) { (void)first; __bb_web_sendHeader(_obj.handle(), name.c_str(), value.c_str()); }

  String uri() { return bb::text(__bb_web_uri(_obj.handle())); }
  HTTPMethod method() { return (HTTPMethod)__bb_web_method(_obj.handle()); }
  // arg("plain") is the body of a POST request
  String arg(const String &name) { return bb::text(__bb_web_arg(_obj.handle(), name.c_str())); }
  String arg(const char *name) { return bb::text(__bb_web_arg(_obj.handle(), name)); }
  String arg(int index) { return bb::text(__bb_web_arg_at(_obj.handle(), index)); }
  String argName(int index) { return bb::text(__bb_web_argName(_obj.handle(), index)); }
  int args() { return __bb_web_args(_obj.handle()); }
  bool hasArg(const String &name) { return __bb_web_hasArg(_obj.handle(), name.c_str()); }
  String header(const String &name) { return bb::text(__bb_web_header(_obj.handle(), name.c_str())); }
  bool hasHeader(const String &name) { return __bb_web_hasHeader(_obj.handle(), name.c_str()); }
  void collectHeaders(const char *names[], size_t count) { (void)names; (void)count; }
  // the address of the browser whose request is being answered
  IPAddress clientIP() { return IPAddress(__bb_web_clientIP(_obj.handle())); }

 private:
  bb::Object _obj;
  std::vector<int> _callbacks;
  int keep(THandlerFunction handler) { const int id = bb::callback(std::move(handler)); _callbacks.push_back(id); return id; }
};
