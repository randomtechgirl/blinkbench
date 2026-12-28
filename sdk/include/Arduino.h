// Arduino.h
// The Arduino-ESP32 core, as far as Blinkbench simulates it. Every function declared with
// BB_IMPORT is carried out by the page (js/runtime.js); the rest is ordinary C and C++
// that is compiled into the firmware.

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <ctype.h>

#include "blinkbench/abi.h"
#include "pins_arduino.h"
#include "binary.h"
#include "esp_sleep.h"
#include "esp_system.h"

#define ARDUINO 10819
#define ARDUINO_ARCH_ESP32 1
#define ESP32 1
#define ESP_ARDUINO_VERSION_MAJOR 3
#define ESP_ARDUINO_VERSION_MINOR 0
#define ESP_ARDUINO_VERSION_PATCH 0

#define HIGH 0x1
#define LOW 0x0

#define INPUT 0x01
#define OUTPUT 0x03
#define INPUT_PULLUP 0x05
#define INPUT_PULLDOWN 0x09

#define RISING 0x01
#define FALLING 0x02
#define CHANGE 0x03

#define LSBFIRST 0
#define MSBFIRST 1

#define DEC 10
#define HEX 16
#define OCT 8
#define BIN 2

#define PI 3.1415926535897932384626433832795
#define HALF_PI 1.5707963267948966192313216916398
#define TWO_PI 6.283185307179586476925286766559
#define DEG_TO_RAD 0.017453292519943295769236907684886
#define RAD_TO_DEG 57.295779513082320876798154814105
#define EULER 2.718281828459045235360287471352

#define ADC_0db 0
#define ADC_2_5db 1
#define ADC_6db 2
#define ADC_11db 3
#define ADC_12db 3

// Attributes that place code or data in a special memory of the chip. Only RTC_DATA_ATTR
// means something here: such a variable keeps its value through deep sleep.
#define IRAM_ATTR
#define DRAM_ATTR
#define ICACHE_RAM_ATTR
#define ICACHE_FLASH_ATTR
#define RTC_DATA_ATTR __attribute__((section("bb_rtc")))
#define RTC_NOINIT_ATTR __attribute__((section("bb_rtc")))

#define PROGMEM
#define PGM_P const char *
#define PSTR(s) (s)
#define pgm_read_byte(addr) (*(const unsigned char *)(addr))
#define pgm_read_word(addr) (*(const unsigned short *)(addr))
#define pgm_read_dword(addr) (*(const unsigned long *)(addr))
#define pgm_read_float(addr) (*(const float *)(addr))
#define pgm_read_ptr(addr) (*(const void *const *)(addr))
#define strlen_P strlen
#define strcpy_P strcpy
#define strncpy_P strncpy
#define strcmp_P strcmp
#define strncmp_P strncmp
#define strcat_P strcat
#define memcpy_P memcpy
#define sprintf_P sprintf
#define snprintf_P snprintf

#define constrain(amt, low, high) ((amt) < (low) ? (low) : ((amt) > (high) ? (high) : (amt)))
#define radians(deg) ((deg) * DEG_TO_RAD)
#define degrees(rad) ((rad) * RAD_TO_DEG)
#define sq(x) ((x) * (x))

#define lowByte(w) ((uint8_t)((w) & 0xff))
#define highByte(w) ((uint8_t)((w) >> 8))
#define bitRead(value, bit) (((value) >> (bit)) & 0x01)
#define bitSet(value, bit) ((value) |= (1UL << (bit)))
#define bitClear(value, bit) ((value) &= ~(1UL << (bit)))
#define bitToggle(value, bit) ((value) ^= (1UL << (bit)))
#define bitWrite(value, bit, bitvalue) ((bitvalue) ? bitSet(value, bit) : bitClear(value, bit))
#define bit(b) (1UL << (b))
#define _BV(b) (1UL << (b))

#define digitalPinToInterrupt(p) (p)
#define NOT_AN_INTERRUPT (-1)

typedef bool boolean;
typedef uint8_t byte;
typedef unsigned int word;
typedef uint32_t touch_value_t;

#ifdef __cplusplus
extern "C" {
#endif

/* ---- digital and analog pins ---- */

BB_IMPORT("f.pinMode|v(ii)") void pinMode(uint8_t pin, uint8_t mode);
BB_IMPORT("f.digitalWrite|v(ii)") void digitalWrite(uint8_t pin, uint8_t value);
BB_IMPORT("f.digitalRead|i(i)") int digitalRead(uint8_t pin);

BB_IMPORT("f.analogRead|i(i)") uint16_t analogRead(uint8_t pin);
BB_IMPORT("f.analogReadMilliVolts|i(i)") uint32_t analogReadMilliVolts(uint8_t pin);
BB_IMPORT("f.analogReadResolution|v(i)") void analogReadResolution(uint8_t bits);
BB_IMPORT("f.analogSetAttenuation|v(i)") void analogSetAttenuation(int attenuation);
BB_IMPORT("f.analogSetPinAttenuation|v(ii)") void analogSetPinAttenuation(uint8_t pin, int attenuation);
BB_IMPORT("f.analogWrite|v(ii)") void analogWrite(uint8_t pin, int value);
// These two are the ones of core 2.x: one setting for every pin that analogWrite() drives.
BB_IMPORT("f.analogWriteResolution|v(i)") void analogWriteResolution(uint8_t bits);
BB_IMPORT("f.analogWriteFrequency|v(u)") void analogWriteFrequency(uint32_t hz);
BB_IMPORT("f.dacWrite|v(ii)") void dacWrite(uint8_t pin, uint8_t value);
BB_IMPORT("f.touchRead|u(i)") touch_value_t touchRead(uint8_t pin);

BB_IMPORT("f.rgbLedWrite|v(iiii)") void rgbLedWrite(uint8_t pin, uint8_t red, uint8_t green, uint8_t blue);
BB_IMPORT("f.neopixelWrite|v(iiii)") void neopixelWrite(uint8_t pin, uint8_t red, uint8_t green, uint8_t blue);

/* ---- PWM ---- */

BB_IMPORT("f.ledcSetup|d(idi)") double ledcSetup(uint8_t channel, double freq, uint8_t resolution_bits);
BB_IMPORT("f.ledcAttachPin|v(ii)") void ledcAttachPin(uint8_t pin, uint8_t channel);
BB_IMPORT("f.ledcAttach|z(idi)") bool ledcAttach(uint8_t pin, double freq, uint8_t resolution_bits);
BB_IMPORT("f.ledcWrite|v(iu)") void ledcWrite(uint8_t channel_or_pin, uint32_t duty);
BB_IMPORT("f.ledcWriteTone|d(id)") double ledcWriteTone(uint8_t channel_or_pin, double freq);
BB_IMPORT("f.ledcRead|u(i)") uint32_t ledcRead(uint8_t channel_or_pin);
BB_IMPORT("f.ledcChangeFrequency|d(idi)") double ledcChangeFrequency(uint8_t channel_or_pin, double freq, uint8_t resolution_bits);
BB_IMPORT("f.ledcDetachPin|v(i)") void ledcDetachPin(uint8_t pin);
BB_IMPORT("f.ledcDetach|z(i)") bool ledcDetach(uint8_t pin);

BB_IMPORT("f.tone|v(idd)") void __bb_tone(uint8_t pin, double frequency, double duration_ms);
BB_IMPORT("f.noTone|v(i)") void noTone(uint8_t pin);

/* ---- time ---- */

BB_IMPORT("f.delay|v(u)") void delay(uint32_t ms);
BB_IMPORT("f.delayMicroseconds|v(u)") void delayMicroseconds(uint32_t us);
BB_IMPORT("f.millis|u()") unsigned long millis(void);
BB_IMPORT("f.micros|u()") unsigned long micros(void);
BB_IMPORT("f.yield|v()") void yield(void);
BB_IMPORT("f.pulseIn|u(iid)") unsigned long __bb_pulseIn(uint8_t pin, uint8_t state, double timeout_us);

/* ---- interrupts ---- */

void attachInterrupt(uint8_t pin, void (*handler)(void), int mode);
void attachInterruptArg(uint8_t pin, void (*handler)(void *), void *arg, int mode);
void detachInterrupt(uint8_t pin);
BB_IMPORT("f.noInterrupts|v()") void noInterrupts(void);
BB_IMPORT("f.interrupts|v()") void interrupts(void);

/* ---- the rest ---- */

BB_IMPORT("f.shiftOut|v(iiii)") void shiftOut(uint8_t data_pin, uint8_t clock_pin, uint8_t bit_order, uint8_t value);
BB_IMPORT("f.randomSeed|v(u)") void randomSeed(unsigned long seed);
BB_IMPORT("f.random|i(i)") long __bb_random(long max);
BB_IMPORT("f.random|i(ii)") long __bb_random_range(long min, long max);

BB_IMPORT("f.temperatureRead|d()") double __bb_temperatureRead(void);
BB_IMPORT("f.getCpuFrequencyMhz|i()") uint32_t getCpuFrequencyMhz(void);
BB_IMPORT("f.setCpuFrequencyMhz|z(i)") bool setCpuFrequencyMhz(uint32_t mhz);

static inline float temperatureRead(void) { return (float)__bb_temperatureRead(); }
static inline void noToneOrTone(uint8_t pin, unsigned int frequency) { if (frequency) __bb_tone(pin, frequency, 0); else noTone(pin); }

long map(long x, long in_min, long in_max, long out_min, long out_max);

// The two functions every firmware has.
void setup(void);
void loop(void);

#ifdef __cplusplus
}  // extern "C"

#include <algorithm>
#include <cmath>

using std::abs;
using std::isinf;
using std::isnan;
using std::max;
using std::min;
using std::round;

inline void tone(uint8_t pin, unsigned int frequency, unsigned long duration = 0) { __bb_tone(pin, frequency, duration); }
inline unsigned long pulseIn(uint8_t pin, uint8_t state, unsigned long timeout = 1000000UL) { return __bb_pulseIn(pin, state, timeout); }
inline unsigned long pulseInLong(uint8_t pin, uint8_t state, unsigned long timeout = 1000000UL) { return __bb_pulseIn(pin, state, timeout); }

inline long random(long max) { return __bb_random(max); }
inline long random(long min, long max) { return __bb_random_range(min, max); }

inline uint16_t makeWord(uint16_t w) { return w; }
inline uint16_t makeWord(uint8_t high, uint8_t low) { return (uint16_t)((high << 8) | low); }
#define word(...) makeWord(__VA_ARGS__)

// attachInterrupt() with anything that can be called, such as a lambda that captures
void __bb_attach(uint8_t pin, std::function<void(void)> handler, int mode);
template <typename F, typename = typename std::enable_if<!std::is_convertible<F, void (*)(void)>::value>::type>
void attachInterrupt(uint8_t pin, F handler, int mode) { __bb_attach(pin, std::function<void(void)>(handler), mode); }

inline bool isAlpha(int c) { return isalpha(c) != 0; }
inline bool isAlphaNumeric(int c) { return isalnum(c) != 0; }
inline bool isAscii(int c) { return c >= 0 && c < 128; }
inline bool isControl(int c) { return iscntrl(c) != 0; }
inline bool isDigit(int c) { return isdigit(c) != 0; }
inline bool isGraph(int c) { return isgraph(c) != 0; }
inline bool isHexadecimalDigit(int c) { return isxdigit(c) != 0; }
inline bool isLowerCase(int c) { return islower(c) != 0; }
inline bool isPrintable(int c) { return isprint(c) != 0; }
inline bool isPunct(int c) { return ispunct(c) != 0; }
inline bool isSpace(int c) { return isspace(c) != 0; }
inline bool isUpperCase(int c) { return isupper(c) != 0; }
inline bool isWhitespace(int c) { return c == ' ' || c == '\t'; }

#include "WString.h"
#include "Printable.h"
#include "Print.h"
#include "Stream.h"
#include "IPAddress.h"
#include "HardwareSerial.h"
#include "Esp.h"

#else  // C

#ifndef min
#define min(a, b) ((a) < (b) ? (a) : (b))
#endif
#ifndef max
#define max(a, b) ((a) > (b) ? (a) : (b))
#endif
static inline void tone(uint8_t pin, unsigned int frequency) { __bb_tone(pin, frequency, 0); }
static inline unsigned long pulseIn(uint8_t pin, uint8_t state, unsigned long timeout) { return __bb_pulseIn(pin, state, timeout); }

#endif
