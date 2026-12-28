// blinkbench/abi.h
// How firmware and the Blinkbench page talk to each other.
//
// The firmware is one WebAssembly module. Every function of the simulated Arduino core
// is an import of that module, and the name of the import says what it is:
//
//   module "bb"     f.pinMode|v(ii)          a function
//                   o.WiFi.status|i()        a method of one of the global objects
//                   u.begin|v(iuiii)         a method of a serial port (first argument: which one)
//                   new.WiFiUDP|h()          makes an object of the simulator, returns its handle
//                   m.WiFiUDP.begin|i(hi)    a method of such an object (first argument: the handle)
//                   x.uart_write|i(ib)       a call with glue of its own on the page's side
//   module "bbrt"   housekeeping that takes no simulated time
//
// After the bar comes the result and, in brackets, the arguments:
//
//   v nothing    i int32    u uint32    d double    z bool
//   s text (const char *, UTF-8)    l text with one byte per character
//   b bytes going in (pointer, length)      B the same, where the length is implied
//   o bytes coming back (pointer, length)   O the same, where the length is implied
//   m a MAC address (pointer to six bytes, or NULL)
//   h handle of an object    p IPv4 address (uint32, first byte lowest)
//   k0 callback void()   k1 WiFi event   k2 ESP-NOW receive   k3 ESP-NOW send
//
// A call that returns text returns its length; the text itself is fetched with bbrt "take".
// The page checks every import of a file against what it has before it starts it
// (js/firmware.js), so a declaration here that the page does not know is reported by name.

#pragma once

#define BLINKBENCH 1
#define BLINKBENCH_ABI 1
#define BLINKBENCH_SDK_VERSION "1.0.0"

#define BB_IMPORT(sig) __attribute__((import_module("bb"), import_name(sig)))
#define BB_RT(sig) __attribute__((import_module("bbrt"), import_name(sig)))
#define BB_EXPORT(name) __attribute__((export_name(name), used, visibility("default")))

#ifdef __cplusplus
extern "C" {
#endif

BB_RT("take|v(ii)") void __bb_take(char *dest, int capacity);
BB_RT("release|v(i)") void __bb_release(int handle);

#ifdef __cplusplus
}

#include <functional>

class String;

namespace bb {

// The text a call has just returned (its result was the length).
String text(int length);

// Keeps a function of the firmware where the page can call it. Returns its number
// (never 0); drop() gives the number back. A handler gets what the page passes along
// with the call: for a WiFi event its number and a record, for ESP-NOW the addresses.
int callback(std::function<void()> fn);
int handler(std::function<void(int a, int b, int c)> fn);
void drop(int id);

// A shared reference to an object that lives on the page's side, such as the connection
// behind a WiFiClient. Copies refer to the same object; it goes when the last copy goes.
class Object {
 public:
  Object() : _ref(nullptr) {}
  explicit Object(int handle, void (*last)(int handle) = nullptr);
  Object(const Object &other);
  Object &operator=(const Object &other);
  ~Object();
  int handle() const { return _ref ? _ref->handle : 0; }

 private:
  struct Ref { int handle; int count; void (*last)(int); };
  Ref *_ref;
  void release();
};

}  // namespace bb
#endif
