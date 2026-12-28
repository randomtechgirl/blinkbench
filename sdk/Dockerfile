# The Blinkbench SDK with the Emscripten compiler it needs, so that nothing has to be
# installed apart from Docker.
#
#   docker build -t blinkbench-sdk sdk
#   docker run --rm -u "$(id -u):$(id -g)" -v "$PWD":/work blinkbench-sdk --board esp32 -o app.wasm src/main.cpp
#
# The arguments after the image name are those of build.py. Paths are relative to the
# folder that is mounted at /work.

ARG EMSDK_VERSION=7.0.5
FROM emscripten/emsdk:${EMSDK_VERSION}

COPY . /opt/blinkbench-sdk

# Build one example now: Emscripten compiles its own libraries on first use, and this way
# they are part of the image and every later build starts at once.
RUN python3 /opt/blinkbench-sdk/build.py /opt/blinkbench-sdk/examples/wifi-server/wifi-server.cpp -o /tmp/warm.wasm \
 && python3 /opt/blinkbench-sdk/build.py --cpu-time /opt/blinkbench-sdk/examples/blink/blink.cpp -o /tmp/warm.wasm \
 && rm /tmp/warm.wasm

ENV BLINKBENCH_SDK=/opt/blinkbench-sdk
WORKDIR /work
ENTRYPOINT ["python3", "/opt/blinkbench-sdk/build.py"]
