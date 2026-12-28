# A firmware project for Blinkbench. Copy this folder, put your sources into src, and
# build with:  cmake --workflow --preset blinkbench

cmake_minimum_required(VERSION 3.25)
project(firmware C CXX)

# The sdk folder of your copy of Blinkbench. This template sits inside it; a project that
# lives elsewhere sets the path here or with -DBLINKBENCH_SDK=...
set(BLINKBENCH_SDK "${CMAKE_CURRENT_SOURCE_DIR}/.." CACHE PATH "The sdk folder of Blinkbench")
include("${BLINKBENCH_SDK}/cmake/Blinkbench.cmake")

blinkbench_add_firmware(firmware
  src/main.cpp
)
