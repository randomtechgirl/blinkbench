// esp_sleep.h
// Deep sleep. The board stops, its pins float, and it starts again from setup() when the
// timer runs out or the wake-up pin changes. RTC_DATA_ATTR variables keep their values.

#pragma once

#include "driver/gpio.h"
#include "esp_err.h"

typedef enum {
  ESP_SLEEP_WAKEUP_UNDEFINED = 0, ESP_SLEEP_WAKEUP_EXT0 = 2, ESP_SLEEP_WAKEUP_EXT1 = 3, ESP_SLEEP_WAKEUP_TIMER = 4, ESP_SLEEP_WAKEUP_TOUCHPAD = 5
} esp_sleep_wakeup_cause_t;
typedef esp_sleep_wakeup_cause_t esp_sleep_source_t;

#ifdef __cplusplus
extern "C" {
#endif

BB_IMPORT("f.esp_sleep_enable_timer_wakeup|i(d)") esp_err_t __bb_esp_sleep_enable_timer_wakeup(double us);
BB_IMPORT("f.esp_sleep_enable_ext0_wakeup|i(ii)") esp_err_t esp_sleep_enable_ext0_wakeup(gpio_num_t pin, int level);
BB_IMPORT("f.esp_deep_sleep_start|v()") void esp_deep_sleep_start(void);
BB_IMPORT("f.esp_deep_sleep|v(d)") void __bb_esp_deep_sleep(double us);
BB_IMPORT("f.esp_sleep_get_wakeup_cause|i()") esp_sleep_wakeup_cause_t esp_sleep_get_wakeup_cause(void);

static inline esp_err_t esp_sleep_enable_timer_wakeup(uint64_t us) { return __bb_esp_sleep_enable_timer_wakeup((double)us); }
static inline void esp_deep_sleep(uint64_t us) { __bb_esp_deep_sleep((double)us); }

#ifdef __cplusplus
}
#endif
