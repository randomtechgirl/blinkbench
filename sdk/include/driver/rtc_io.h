// driver/rtc_io.h
// Pull resistors that stay on while the chip is in deep sleep.

#pragma once

#include "driver/gpio.h"
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

BB_IMPORT("f.rtc_gpio_pullup_en|i(i)") esp_err_t rtc_gpio_pullup_en(gpio_num_t pin);
BB_IMPORT("f.rtc_gpio_pullup_dis|i(i)") esp_err_t rtc_gpio_pullup_dis(gpio_num_t pin);
BB_IMPORT("f.rtc_gpio_pulldown_en|i(i)") esp_err_t rtc_gpio_pulldown_en(gpio_num_t pin);
BB_IMPORT("f.rtc_gpio_pulldown_dis|i(i)") esp_err_t rtc_gpio_pulldown_dis(gpio_num_t pin);

#ifdef __cplusplus
}
#endif
