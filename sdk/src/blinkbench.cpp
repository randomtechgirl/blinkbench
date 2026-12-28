// blinkbench.cpp
// The part of the SDK that every firmware contains: what the page calls (setup, loop,
// callbacks, memory for the data it hands over) and the few global objects.

#include <Arduino.h>

#include <vector>

/* ---- what the file says about itself ---- */

// A custom section of the .wasm file named "blinkbench", read by the page before it
// starts the firmware. The compiler has no attribute that makes one, the assembler does.
#ifdef BLINKBENCH_CPU_TIME
#define BB_META_CPU "1"
#else
#define BB_META_CPU "0"
#endif
#define BB_TEXT_OF(x) #x
#define BB_TEXT(x) BB_TEXT_OF(x)
__asm__(".section .custom_section.blinkbench,\"\",@\n"
        ".ascii \"{\\\"abi\\\":" BB_TEXT(BLINKBENCH_ABI) ",\\\"sdk\\\":\\\"" BLINKBENCH_SDK_VERSION "\\\",\\\"board\\\":\\\"" BB_TEXT(BLINKBENCH_BOARD_TOKEN)
        "\\\",\\\"cpuTime\\\":" BB_META_CPU "}\"\n"
        ".text\n");

/* ---- callbacks ---- */

namespace {

typedef std::function<void(int, int, int)> Handler;

// function-local, so that it exists before the first global object registers a callback
std::vector<Handler> &slots() {
  static std::vector<Handler> list(1);
  return list;
}

std::vector<int> &spare() {
  static std::vector<int> list;
  return list;
}

}  // namespace

namespace bb {

int handler(Handler fn) {
  int id;
  if (!spare().empty()) { id = spare().back(); spare().pop_back(); } else { id = (int)slots().size(); slots().emplace_back(); }
  slots()[id] = std::move(fn);
  return id;
}

int callback(std::function<void()> fn) {
  return handler([fn](int, int, int) { fn(); });
}

void drop(int id) {
  if (id <= 0 || id >= (int)slots().size() || !slots()[id]) return;
  slots()[id] = nullptr;
  spare().push_back(id);
}

String text(int length) {
  if (length <= 0) return String();
  char small[256];
  char *buffer = length < (int)sizeof(small) ? small : (char *)malloc(length + 1);
  if (!buffer) return String();
  __bb_take(buffer, length);
  String out(buffer, length);
  if (buffer != small) free(buffer);
  return out;
}

Object::Object(int handle, void (*last)(int)) : _ref(handle ? new Ref{handle, 1, last} : nullptr) {}
Object::Object(const Object &other) : _ref(other._ref) { if (_ref) _ref->count++; }
Object &Object::operator=(const Object &other) {
  if (other._ref) other._ref->count++;
  release();
  _ref = other._ref;
  return *this;
}
Object::~Object() { release(); }
void Object::release() {
  if (!_ref || --_ref->count > 0) { _ref = nullptr; return; }
  if (_ref->last) _ref->last(_ref->handle);
  __bb_release(_ref->handle);
  delete _ref;
  _ref = nullptr;
}

}  // namespace bb

/* ---- what the page calls ---- */

extern "C" {

BB_EXPORT("bb_setup") void bb_setup(void) { setup(); }
BB_EXPORT("bb_loop") void bb_loop(void) { loop(); }

// A callback: an interrupt, a timer, a WiFi event, a request for the web server.
BB_EXPORT("bb_event") void bb_event(int kind, int id, int a, int b, int c) {
  (void)kind;
  if (id <= 0 || id >= (int)slots().size()) return;
  Handler fn = slots()[id];       // a copy: the function may drop or replace itself
  if (fn) fn(a, b, c);
}

BB_EXPORT("bb_alloc") void *bb_alloc(size_t size) { return malloc(size); }
BB_EXPORT("bb_free") void bb_free(void *block) { free(block); }

// Where the RTC_DATA_ATTR variables are. The page keeps these bytes through deep sleep.
extern char __start_bb_rtc[] __attribute__((weak));
extern char __stop_bb_rtc[] __attribute__((weak));
BB_EXPORT("bb_rtc") char *bb_rtc(int end) { return end ? __stop_bb_rtc : __start_bb_rtc; }

/* ---- interrupts ---- */

BB_IMPORT("f.attachInterrupt|v(ik0i)") void __bb_attachInterrupt(int pin, int callback, int mode);
BB_IMPORT("f.detachInterrupt|v(i)") void __bb_detachInterrupt(int pin);

}  // extern "C"

static int isr_slot[128];

void __bb_attach(uint8_t pin, std::function<void(void)> handler, int mode) {
  int id = bb::callback(std::move(handler));
  __bb_attachInterrupt(pin, id, mode);
  if (pin < 128) { bb::drop(isr_slot[pin]); isr_slot[pin] = id; }
}

extern "C" void attachInterrupt(uint8_t pin, void (*handler)(void), int mode) {
  if (handler) __bb_attach(pin, handler, mode);
}

extern "C" void attachInterruptArg(uint8_t pin, void (*handler)(void *), void *arg, int mode) {
  if (handler) __bb_attach(pin, [handler, arg]() { handler(arg); }, mode);
}

extern "C" void detachInterrupt(uint8_t pin) {
  __bb_detachInterrupt(pin);
  if (pin < 128) { bb::drop(isr_slot[pin]); isr_slot[pin] = 0; }
}

/* ---- the rest of Arduino.h ---- */

extern "C" long map(long x, long in_min, long in_max, long out_min, long out_max) {
  const long run = in_max - in_min;
  if (run == 0) return out_min;
  return (long)((long long)(x - in_min) * (out_max - out_min) / run) + out_min;
}

HardwareSerial Serial(0);
HardwareSerial Serial1(1);
#if SOC_UART_NUM > 2
HardwareSerial Serial2(2);
#endif

EspClass ESP;

const char *EspClass::getChipModel() {
  static String model;
  model = bb::text(__bb_esp_getChipModel());
  return model.c_str();
}

const char *EspClass::getSdkVersion() {
  static String version;
  version = bb::text(__bb_esp_getSdkVersion());
  return version.c_str();
}
