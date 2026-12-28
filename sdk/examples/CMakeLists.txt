# The two example firmwares. Build both with:  cmake --workflow --preset blinkbench

cmake_minimum_required(VERSION 3.25)
project(blinkbench_examples C CXX)

include("${CMAKE_CURRENT_SOURCE_DIR}/../cmake/Blinkbench.cmake")

blinkbench_add_firmware(blink blink/blink.cpp)
blinkbench_add_firmware(wifi-server wifi-server/wifi-server.cpp)
