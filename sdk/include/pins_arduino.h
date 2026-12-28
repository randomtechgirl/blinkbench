// pins_arduino.h
// The pin names of the board the firmware is built for. A .wasm file is built for one
// kind of board: names such as LED_BUILTIN are plain numbers once it is compiled.

#pragma once

#include <stdint.h>

#if defined(BLINKBENCH_BOARD_ESP32C3)
#include "blinkbench/boards/esp32c3.h"
#elif defined(BLINKBENCH_BOARD_ESP32C5)
#include "blinkbench/boards/esp32c5.h"
#elif defined(BLINKBENCH_BOARD_ESP32C6)
#include "blinkbench/boards/esp32c6.h"
#elif defined(BLINKBENCH_BOARD_ESP32S3)
#include "blinkbench/boards/esp32s3.h"
#else
#include "blinkbench/boards/esp32.h"
#endif
