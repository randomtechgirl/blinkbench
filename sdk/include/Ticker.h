// Ticker.h
// Calls a function at a fixed interval, or once after a while. The function runs like
// an interrupt handler: it has to return at once and cannot wait for anything.

#pragma once

#include <Arduino.h>

extern "C" {
BB_IMPORT("new.Ticker|h()") int __bb_ticker_new(void);
BB_IMPORT("m.Ticker.start|v(hdk0z)") void __bb_ticker_start(int self, double us, int callback, bool repeat);
BB_IMPORT("m.Ticker.detach|v(h)") void __bb_ticker_detach(int self);
BB_IMPORT("m.Ticker.active|z(h)") bool __bb_ticker_active(int self);
}

class Ticker {
 public:
  typedef std::function<void(void)> callback_function_t;

  Ticker() : _callback(0) {}
  ~Ticker() { detach(); }
  Ticker(const Ticker &) = delete;
  Ticker &operator=(const Ticker &) = delete;

  void attach(float seconds, callback_function_t callback) { start(seconds * 1e6, std::move(callback), true); }
  void attach_ms(uint64_t ms, callback_function_t callback) { start(ms * 1e3, std::move(callback), true); }
  void attach_us(uint64_t us, callback_function_t callback) { start((double)us, std::move(callback), true); }
  void once(float seconds, callback_function_t callback) { start(seconds * 1e6, std::move(callback), false); }
  void once_ms(uint64_t ms, callback_function_t callback) { start(ms * 1e3, std::move(callback), false); }
  void once_us(uint64_t us, callback_function_t callback) { start((double)us, std::move(callback), false); }

  template <typename T> void attach(float seconds, void (*callback)(T), T arg) { start(seconds * 1e6, [callback, arg]() { callback(arg); }, true); }
  template <typename T> void attach_ms(uint64_t ms, void (*callback)(T), T arg) { start(ms * 1e3, [callback, arg]() { callback(arg); }, true); }
  template <typename T> void once(float seconds, void (*callback)(T), T arg) { start(seconds * 1e6, [callback, arg]() { callback(arg); }, false); }
  template <typename T> void once_ms(uint64_t ms, void (*callback)(T), T arg) { start(ms * 1e3, [callback, arg]() { callback(arg); }, false); }

  void detach() {
    if (_obj.handle()) __bb_ticker_detach(_obj.handle());
    bb::drop(_callback);
    _callback = 0;
  }
  bool active() { return _obj.handle() && __bb_ticker_active(_obj.handle()); }

 private:
  bb::Object _obj;
  int _callback;
  void start(double us, callback_function_t callback, bool repeat) {
    if (!_obj.handle()) _obj = bb::Object(__bb_ticker_new(), __bb_ticker_detach);
    const int old = _callback;
    _callback = bb::callback(std::move(callback));
    __bb_ticker_start(_obj.handle(), us, _callback, repeat);
    bb::drop(old);
  }
};
