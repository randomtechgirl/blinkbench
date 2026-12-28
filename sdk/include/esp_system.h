// esp_system.h

#pragma once

#include "esp_err.h"
#include "esp_mac.h"

#ifdef __cplusplus
extern "C" {
#endif

BB_IMPORT("o.ESP.restart|v()") void esp_restart(void) __attribute__((noreturn));
BB_IMPORT("o.ESP.getFreeHeap|u()") uint32_t esp_get_free_heap_size(void);
BB_IMPORT("f.esp_random|u()") uint32_t esp_random(void);

#ifdef __cplusplus
}
#endif
