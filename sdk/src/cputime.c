// cputime.c
// Processor time for a build with --cpu-time.
//
// Simulated time passes when the firmware calls a library function. Code that only
// calculates takes no time at all, and a loop that waits for millis() to change without
// calling anything else would never end. With --cpu-time the compiler puts a call to the
// function below at the start of every basic block of the firmware's own code. The page
// is told how many blocks have run and moves the clock on by an estimate for them. It is
// an estimate: a block is counted as a fixed number of processor cycles, whatever is in it.
//
// This file itself is compiled without that option.

#include <stdint.h>

#include "blinkbench/abi.h"

#define BB_CPU_BATCH 1000

BB_IMPORT("x.cpu|v(i)") void __bb_cpu(int blocks);

static uint32_t blocks;

void __sanitizer_cov_trace_pc_guard_init(uint32_t *start, uint32_t *stop) {
  (void)start;
  (void)stop;
}

void __sanitizer_cov_trace_pc_guard(uint32_t *guard) {
  (void)guard;
  if (++blocks < BB_CPU_BATCH) return;
  blocks = 0;
  __bb_cpu(BB_CPU_BATCH);
}
