# Blinkbench.cmake
# Builds firmware for Blinkbench with CMake: C and C++ sources in, one .wasm file out.
#
#   include(path/to/sdk/cmake/Blinkbench.cmake)
#   blinkbench_add_firmware(app src/main.cpp src/other.cpp)
#
# Configure with the Emscripten toolchain file (the presets next to the template do).
#
#   BLINKBENCH_BOARD      the board whose pin names the firmware uses: esp32, esp32s3,
#                         esp32c3, esp32c5 or esp32c6
#   BLINKBENCH_CPU_TIME   count the processor time of the firmware's own code as simulated
#                         time (an estimate; the build gets slower and larger)
#
# This does what sdk/build.py does; the two are kept in step.

get_filename_component(BLINKBENCH_SDK_DIR "${CMAKE_CURRENT_LIST_DIR}/.." ABSOLUTE)

set(BLINKBENCH_BOARD "esp32" CACHE STRING "The board whose pin names the firmware uses")
set_property(CACHE BLINKBENCH_BOARD PROPERTY STRINGS esp32 esp32s3 esp32c3 esp32c5 esp32c6)
option(BLINKBENCH_CPU_TIME "Count the processor time of the firmware's own code as simulated time" OFF)

if(NOT EMSCRIPTEN)
  message(FATAL_ERROR "Blinkbench firmware is built with Emscripten. Configure with its toolchain file: "
    "cmake --preset blinkbench, or -DCMAKE_TOOLCHAIN_FILE=<emsdk>/upstream/emscripten/cmake/Modules/Platform/Emscripten.cmake")
endif()
if(NOT BLINKBENCH_BOARD MATCHES "^(esp32|esp32s3|esp32c3|esp32c5|esp32c6)$")
  message(FATAL_ERROR "BLINKBENCH_BOARD is '${BLINKBENCH_BOARD}'. It has to be esp32, esp32s3, esp32c3, esp32c5 or esp32c6.")
endif()

file(GLOB BLINKBENCH_CORE_SOURCES CONFIGURE_DEPENDS "${BLINKBENCH_SDK_DIR}/src/*.cpp" "${BLINKBENCH_SDK_DIR}/src/*.c")

function(blinkbench_add_firmware target)
  if(NOT ARGN)
    message(FATAL_ERROR "blinkbench_add_firmware(${target} ...) needs the source files of the firmware.")
  endif()
  string(TOUPPER "${BLINKBENCH_BOARD}" board)

  add_executable(${target} ${ARGN} ${BLINKBENCH_CORE_SOURCES})
  set_target_properties(${target} PROPERTIES SUFFIX ".wasm" CXX_STANDARD 17 CXX_STANDARD_REQUIRED ON CXX_EXTENSIONS ON)
  target_include_directories(${target} PRIVATE "${BLINKBENCH_SDK_DIR}/include")
  target_compile_definitions(${target} PRIVATE BLINKBENCH_BOARD_${board}=1)
  target_compile_options(${target} PRIVATE -fno-exceptions -Wall -Wno-unused-function -Wno-unknown-attributes $<$<COMPILE_LANGUAGE:CXX>:-fno-rtti>)

  if(BLINKBENCH_CPU_TIME)
    target_compile_definitions(${target} PRIVATE BLINKBENCH_CPU_TIME=1)
    # only the firmware's own code is counted, not the SDK underneath it
    set_property(SOURCE ${ARGN} APPEND PROPERTY COMPILE_OPTIONS -fsanitize-coverage=trace-pc-guard,no-prune)
  endif()

  # one module with no JavaScript around it, whose calls into the page can wait (Asyncify)
  target_link_options(${target} PRIVATE
    -O2
    -sSTANDALONE_WASM --no-entry
    -sASYNCIFY "-sASYNCIFY_IMPORTS=bb.*"
    -sALLOW_MEMORY_GROWTH -sINITIAL_MEMORY=4MB -sSTACK_SIZE=262144
    -sERROR_ON_UNDEFINED_SYMBOLS=1
    --profiling-funcs
    -sEXPORTED_FUNCTIONS=_bb_setup,_bb_loop,_bb_event,_bb_alloc,_bb_free,_bb_rtc)

  add_custom_command(TARGET ${target} POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E echo "$<TARGET_FILE:${target}> is firmware for the ${BLINKBENCH_BOARD}. Load it in Blinkbench: Code tab, Firmware.")
endfunction()
