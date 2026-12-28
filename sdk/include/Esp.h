// Esp.h
// The ESP object: what the chip says about itself, and restart().

#pragma once

#include "WString.h"
#include "blinkbench/abi.h"

extern "C" {
BB_IMPORT("o.ESP.restart|v()") void __bb_esp_restart(void);
BB_IMPORT("o.ESP.getFreeHeap|u()") uint32_t __bb_esp_getFreeHeap(void);
BB_IMPORT("o.ESP.getHeapSize|u()") uint32_t __bb_esp_getHeapSize(void);
BB_IMPORT("o.ESP.getChipModel|s()") int __bb_esp_getChipModel(void);
BB_IMPORT("o.ESP.getChipRevision|i()") int __bb_esp_getChipRevision(void);
BB_IMPORT("o.ESP.getChipCores|i()") int __bb_esp_getChipCores(void);
BB_IMPORT("o.ESP.getCpuFreqMHz|u()") uint32_t __bb_esp_getCpuFreqMHz(void);
BB_IMPORT("o.ESP.getFlashChipSize|u()") uint32_t __bb_esp_getFlashChipSize(void);
BB_IMPORT("o.ESP.getSdkVersion|s()") int __bb_esp_getSdkVersion(void);
BB_IMPORT("o.ESP.getEfuseMac|d()") double __bb_esp_getEfuseMac(void);
}

class EspClass {
 public:
  [[noreturn]] void restart() { __bb_esp_restart(); __builtin_unreachable(); }
  uint32_t getFreeHeap() { return __bb_esp_getFreeHeap(); }
  uint32_t getHeapSize() { return __bb_esp_getHeapSize(); }
  uint32_t getMinFreeHeap() { return __bb_esp_getFreeHeap(); }
  uint32_t getMaxAllocHeap() { return __bb_esp_getFreeHeap(); }
  const char *getChipModel();
  uint8_t getChipRevision() { return (uint8_t)__bb_esp_getChipRevision(); }
  uint8_t getChipCores() { return (uint8_t)__bb_esp_getChipCores(); }
  uint32_t getCpuFreqMHz() { return __bb_esp_getCpuFreqMHz(); }
  uint32_t getFlashChipSize() { return __bb_esp_getFlashChipSize(); }
  const char *getSdkVersion();
  // the last three bytes of the MAC address, as the simulator's ESP.getEfuseMac() gives them
  uint64_t getEfuseMac() { return (uint64_t)__bb_esp_getEfuseMac(); }
};

extern EspClass ESP;
