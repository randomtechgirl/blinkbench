# Blinkbench SDK

Builds firmware for [Blinkbench](../README.md): C and C++ in, one `.wasm` file out. The
file is loaded on a board of the bench (Code tab, Firmware) and runs there in place of a
sketch, against the simulated Arduino core, WiFi stack and part libraries.

```
sdk/include/     the headers: Arduino.h, WiFi.h, WebServer.h, esp_now.h, the part libraries
sdk/src/         what every firmware contains: String, Print, Stream, callbacks, entry
sdk/build.py     the build script
sdk/cmake/       the same as a CMake module
sdk/template/    a project to copy: CMakeLists.txt, CMakePresets.json, src/main.cpp
sdk/examples/    blink and wifi-server
sdk/Dockerfile   the SDK with the compiler it needs
```

## Build

There are three ways. All of them make the same file.

### With Docker, nothing else installed

```
docker build -t blinkbench-sdk sdk
docker run --rm -u "$(id -u):$(id -g)" -v "$PWD":/work blinkbench-sdk --board esp32 -o app.wasm src/main.cpp
```

The first line is needed once. What follows the image name are the arguments of `build.py`;
paths are relative to the folder mounted at `/work`.

### With the build script

Install the [Emscripten SDK](https://emscripten.org/docs/getting_started/downloads.html)
once (`./emsdk install 7.0.5 && ./emsdk activate 7.0.5`) and load it into the shell
(`source emsdk_env.sh`), or set `EMSDK` to its folder. Then:

```
python3 sdk/build.py examples/blink/blink.cpp
python3 sdk/build.py --board esp32c3 -o out/app.wasm src/main.cpp src/net.cpp
```

| Option | Does |
| --- | --- |
| `-o FILE` | the `.wasm` file to write; default: the name of the first source, in the current folder |
| `--board NAME` | `esp32` (default), `esp32s3`, `esp32c3`, `esp32c5`, `esp32c6` |
| `--cpu-time` | count the processor time of your own code as simulated time (see below) |
| `-I DIR`, `-D NAME[=VALUE]` | another include folder, a preprocessor definition |
| `-O LEVEL` | `0`, `1`, `2` (default), `3`, `s`, `z` |
| `-g` | keep debug information |
| `--flag=FLAG` | another option for the compiler and the linker |
| `-v` | show the commands |

Sources are `.c`, `.cpp`, `.cc`, `.cxx` and `.ino`. An `.ino` file is compiled as C++ with
`Arduino.h` included; functions have to be declared before they are used, as in any C++
file.

### With CMake

Copy `sdk/template`, or add two lines to a project of your own:

```cmake
include(path/to/sdk/cmake/Blinkbench.cmake)
blinkbench_add_firmware(app src/main.cpp)
```

With `EMSDK` set, one command configures and builds `build/firmware.wasm`:

```
cmake --workflow --preset blinkbench
```

The preset `blinkbench-cpu-time` builds with processor time counted, into `build-cpu-time`.
The board is the cache variable `BLINKBENCH_BOARD`. The presets need CMake 3.25; on Windows
give CMake a generator Emscripten works with, such as Ninja. The template looks for the SDK
one folder up; a project elsewhere sets `BLINKBENCH_SDK`.

## The file

- **Entry.** `setup()` and `loop()`, as in a sketch. There is no `main()`.
- **Board.** Pin names such as `LED_BUILTIN`, `SDA` or `A0` are numbers once the file is
  built, so a file is built for one kind of board. Loaded on another kind it runs, and the
  Problems tab says that the names mean other pins there.
- **Language.** C17 and C++17 with the standard library, without exceptions and RTTI.
- **Output.** `Serial` goes to the serial monitor, and so do `printf()` and `puts()`.
- **Memory that survives.** `Preferences` through every reset; variables marked
  `RTC_DATA_ATTR` through deep sleep.
- **Callbacks.** Interrupt handlers, `Ticker` functions, WiFi events and ESP-NOW callbacks
  run like interrupt handlers: they cannot wait, and a `delay()` in one is skipped.
  The functions of `WebServer::on()` run from `handleClient()` and may wait.
- **Size.** Up to 8 MB.

## Time

Simulated time passes in the calls into the library: `delay()`, `Serial.print()` at its baud
rate, a `connect()` that waits. Each call also costs a microsecond. Your own calculations
cost nothing, so this prints `0`:

```cpp
unsigned long t0 = micros();
for (int i = 0; i < 1000000; i++) sum += table[i & 255];
Serial.println(micros() - t0);
```

and a loop that waits without calling anything, `while (!done) {}`, never gives the page its
turn back: the tab freezes. Put a `yield()` or `delay(1)` into such a loop, or build with
`--cpu-time`. The compiler then reports every basic block of your sources (not of the SDK),
and the page counts 5 processor cycles of the board's clock for each: a loop takes time, an
interrupt can come in the middle of it, and an endless one keeps the page alive. It is an
estimate, not a cycle count. The file gets larger (up to a quarter in the builds tried) and
slower.

## What is declared

Only this exists; the linker refuses the rest. No registers, no FreeRTOS, no ESP-IDF
drivers, no file system, no Bluetooth. `Wire` answers for the addresses of the parts on the
bus (an I2C scanner works) and `SPI` knows its pins, but neither carries raw bytes: the
displays and the radio module are driven through their libraries.

- `<Arduino.h>`: `constrain` `radians` `degrees` `sq` `lowByte` `highByte` `bitRead` `bitSet` `bitClear` `bitToggle` `bitWrite` `bit` `digitalPinToInterrupt` `pinMode` `digitalWrite` `digitalRead` `analogRead` `analogReadMilliVolts` `analogReadResolution` `analogSetAttenuation` `analogSetPinAttenuation` `analogWrite` `analogWriteResolution` `analogWriteFrequency` `dacWrite` `touchRead` `rgbLedWrite` `neopixelWrite` `ledcSetup` `ledcAttachPin` `ledcAttach` `ledcWrite` `ledcWriteTone` `ledcRead` `ledcChangeFrequency` `ledcDetachPin` `ledcDetach` `noTone` `delay` `delayMicroseconds` `millis` `micros` `yield` `attachInterrupt` `attachInterruptArg` `detachInterrupt` `noInterrupts` `interrupts` `shiftOut` `randomSeed` `getCpuFrequencyMhz` `setCpuFrequencyMhz` `temperatureRead` `noToneOrTone` `map` `tone` `pulseIn` `pulseInLong` `random` `makeWord` `isAlpha` `isAlphaNumeric` `isAscii` `isControl` `isDigit` `isGraph` `isHexadecimalDigit` `isLowerCase` `isPrintable` `isPunct` `isSpace` `isUpperCase` `isWhitespace` `min` `max`
- `<WString.h>` **String**: `reserve` `isEmpty` `clear` `concat` `compareTo` `equals` `equalsIgnoreCase` `startsWith` `endsWith` `charAt` `setCharAt` `getBytes` `toCharArray` `c_str` `begin` `end` `indexOf` `lastIndexOf` `substring` `replace` `remove` `toLowerCase` `toUpperCase` `trim` `toInt` `toFloat` `toDouble`
- `<Print.h>` **Print**: `write` `availableForWrite` `flush` `getWriteError` `clearWriteError` `printf` `vprintf` `print` `println`
- `<Stream.h>` **Stream**: `available` `read` `peek` `setTimeout` `find` `findUntil` `parseInt` `parseFloat` `readBytes` `readBytesUntil` `readString` `readStringUntil`
- `<HardwareSerial.h>` **Serial, Serial1, Serial2**: `begin` `end` `setPins` `updateBaudRate` `baudRate` `setDebugOutput` `setRxBufferSize` `setTxBufferSize` `available` `read` `peek` `flush` `availableForWrite` `write` `setTimeout` `parseInt` `parseFloat` `readString` `readStringUntil`
- `<IPAddress.h>` **IPAddress**: `fromString` `toString` `printTo`
- `<Esp.h>` **ESP**: `restart` `getFreeHeap` `getHeapSize` `getMinFreeHeap` `getMaxAllocHeap` `getChipModel` `getChipRevision` `getChipCores` `getCpuFreqMHz` `getFlashChipSize` `getSdkVersion` `getEfuseMac`
- `<esp_system.h>`: `esp_restart` `esp_get_free_heap_size` `esp_random`
- `<esp_sleep.h>`: `esp_sleep_enable_ext0_wakeup` `esp_deep_sleep_start` `esp_sleep_get_wakeup_cause` `esp_sleep_enable_timer_wakeup` `esp_deep_sleep`
- `<driver/rtc_io.h>`: `rtc_gpio_pullup_en` `rtc_gpio_pullup_dis` `rtc_gpio_pulldown_en` `rtc_gpio_pulldown_dis`
- `<WiFi.h>` **WiFi**: `mode` `getMode` `enableSTA` `enableAP` `begin` `status` `isConnected` `waitForConnectResult` `disconnect` `reconnect` `setAutoReconnect` `getAutoReconnect` `setSleep` `getSleep` `persistent` `config` `localIP` `subnetMask` `gatewayIP` `dnsIP` `broadcastIP` `networkID` `macAddress` `getHostname` `setHostname` `psk` `SSID` `RSSI` `channel` `BSSIDstr` `BSSID` `setTxPower` `getTxPower` `getBand` `getBandMode` `setBandMode` `scanNetworks` `scanComplete` `scanDelete` `encryptionType` `softAP` `softAPConfig` `softAPdisconnect` `softAPIP` `softAPBroadcastIP` `softAPSubnetMask` `softAPmacAddress` `softAPgetStationNum` `softAPSSID` `softAPgetHostname` `softAPsetHostname` `hostByName` `onEvent` `removeEvent`
- `<WiFiClient.h>` **WiFiClient**: `connect` `stop` `connected` `available` `read` `peek` `flush` `clear` `write` `setTimeout` `setNoDelay` `readStringUntil` `readString` `readBytes` `remoteIP` `remotePort` `localIP` `localPort`
- `<WiFiServer.h>` **WiFiServer**: `begin` `accept` `available` `hasClient` `end` `close` `stop` `setNoDelay`
- `<WiFiUdp.h>` **WiFiUDP**: `begin` `stop` `beginPacket` `endPacket` `write` `parsePacket` `available` `read` `peek` `flush` `clear` `remoteIP` `remotePort`
- `<WebServer.h>` **WebServer**: `begin` `close` `stop` `handleClient` `on` `onNotFound` `send` `sendHeader` `uri` `method` `arg` `argName` `args` `hasArg` `header` `hasHeader` `collectHeaders` `clientIP`
- `<HTTPClient.h>` **HTTPClient**: `begin` `end` `addHeader` `setTimeout` `setConnectTimeout` `setReuse` `setUserAgent` `collectHeaders` `GET` `POST` `PUT` `sendRequest` `getString` `getSize` `header` `hasHeader` `connected` `errorToString`
- `<esp_now.h>`: `esp_now_init` `esp_now_del_peer` `esp_now_is_peer_exist` `esp_now_send` `esp_now_deinit` `esp_now_register_recv_cb` `esp_now_register_send_cb` `esp_now_unregister_recv_cb` `esp_now_unregister_send_cb` `esp_now_add_peer` `esp_now_mod_peer`
- `<esp_wifi.h>`: `esp_wifi_set_channel` `esp_wifi_set_promiscuous` `esp_wifi_set_ps` `esp_wifi_set_max_tx_power` `esp_wifi_get_mac`
- `<esp_mac.h>`: `esp_read_mac`
- `<esp_err.h>`: `esp_err_to_name`
- `<Wire.h>` **Wire**: `begin` `setPins` `end` `setClock` `beginTransmission` `endTransmission` `requestFrom` `write` `available` `read` `peek` `flush`
- `<SPI.h>` **SPI**: `begin` `end` `setFrequency` `setDataMode` `setBitOrder` `setClockDivider` `beginTransaction` `endTransaction` `transfer` `transfer16`
- `<Preferences.h>` **Preferences**: `begin` `end` `clear` `remove` `isKey` `putChar` `putUChar` `putShort` `putUShort` `putInt` `putUInt` `putLong` `putULong` `putFloat` `putDouble` `putBool` `putString` `getChar` `getUChar` `getShort` `getUShort` `getInt` `getUInt` `getLong` `getULong` `getFloat` `getDouble` `getBool` `getString`
- `<Ticker.h>` **Ticker**: `attach` `attach_ms` `attach_us` `once` `once_ms` `once_us` `detach` `active`
- `<ESP32Servo.h>` **Servo**: `attach` `detach` `attached` `write` `writeMicroseconds` `read` `readMicroseconds` `setPeriodHertz`
- `<DHT.h>` **DHT**: `begin` `readTemperature` `readHumidity` `convertCtoF` `convertFtoC` `computeHeatIndex` `read`
- `<Adafruit_NeoPixel.h>` **Adafruit_NeoPixel**: `begin` `show` `setPin` `updateLength` `numPixels` `setBrightness` `getBrightness` `setPixelColor` `getPixelColor` `fill` `clear` `canShow` `Color` `ColorHSV` `gamma32` `gamma8`
- `<LiquidCrystal_I2C.h>` **LiquidCrystal_I2C**: `init` `begin` `backlight` `noBacklight` `setBacklight` `clear` `home` `setCursor` `display` `noDisplay` `cursor` `noCursor` `blink` `noBlink` `scrollDisplayLeft` `scrollDisplayRight` `createChar` `write`
- `<Adafruit_SSD1306.h>` **Adafruit_SSD1306**: `begin` `display` `clearDisplay` `fillScreen` `invertDisplay` `dim` `width` `height` `setRotation` `cp437` `setTextSize` `setTextColor` `setCursor` `setTextWrap` `getCursorX` `getCursorY` `drawPixel` `drawFastHLine` `drawFastVLine` `drawLine` `drawRect` `fillRect` `drawCircle` `fillCircle` `drawRoundRect` `fillRoundRect` `drawTriangle` `fillTriangle` `drawChar` `write`
- `<RF24.h>` **RF24**: `begin` `isChipConnected` `isPVariant` `setPALevel` `getPALevel` `setChannel` `getChannel` `setDataRate` `getDataRate` `setPayloadSize` `getPayloadSize` `enableDynamicPayloads` `disableDynamicPayloads` `getDynamicPayloadSize` `setAutoAck` `setRetries` `setAddressWidth` `setCRCLength` `disableCRC` `maskIRQ` `powerDown` `powerUp` `testRPD` `testCarrier` `openWritingPipe` `openReadingPipe` `closeReadingPipe` `startListening` `stopListening` `available` `rxFifoFull` `flush_rx` `flush_tx` `read` `write` `writeFast` `txStandBy` `printDetails` `printPrettyDetails`

Not in this list, but there: the constants of these libraries (`HIGH`, `WL_CONNECTED`,
`ARDUINO_EVENT_WIFI_STA_GOT_IP`, `SSD1306_WHITE`, ...), `B101` binary constants,
`<pitches.h>` with the `NOTE_` frequencies, and `<Servo.h>` as another name for
`<ESP32Servo.h>`.

Not there, although a sketch on the page has them: `Adafruit_MPU6050`, `Adafruit_BME280`,
`RTClib`, `Adafruit_ILI9341` and `XPT2046_Touchscreen`, `Keypad`, `TM1637Display`,
`Stepper`, `AccelStepper`, `OneWire`, `DallasTemperature`, `SD`, `LedControl`, `IRremote`,
`MFRC522`, `PCF8574`, `Adafruit_ADS1X15`, `TinyGPS++`, `EEPROM`, `LittleFS`, `SPIFFS`,
`NTPClient` and `PubSubClient`, and of the core the FreeRTOS functions (`xTaskCreate()` and
the rest), the hardware timers and the clock functions (`configTime()`, `getLocalTime()`).
The time server and the MQTT broker behind the router are there for firmware as for a
sketch, through `WiFiUDP` and `WiFiClient`. What the libraries do through
plain pins a firmware can do itself: scan a keypad, light a 7-segment digit, switch the
coils of a stepper motor, clock bits into a 74HC595 or a MAX7219, switch an L298N, time
the pulses of an IR receiver, send with an IR LED by switching a 38 kHz PWM on its pin
(`tone()` or `ledcWrite()`), and read the I2C sensors register by register with `Wire`. The 4-digit display, the DS18B20
thermometer, the SD card, the RFID reader and the touch display are reached through their
libraries only, so a firmware has no way to them yet.

## How a file talks to the page

A firmware file has no JavaScript of its own. Everything it wants from the simulator is an
import of the WebAssembly module, and the name of the import says what it is:

```
module "bb"     f.pinMode|v(ii)            a function
                o.WiFi.status|i()          a method of a global object
                u.begin|v(iuiii)           a method of a serial port; the first argument picks it
                new.WiFiUDP|h()            makes an object on the page's side, returns its handle
                m.WiFiUDP.begin|i(hi)      a method of such an object
module "bbrt"   housekeeping of the SDK
```

After the bar come the result and the arguments, one letter each; `include/blinkbench/abi.h`
has the table. The page checks every import of a file before it starts it and names the
ones it does not know. The file exports `bb_setup`, `bb_loop`, `bb_event` (callbacks),
`bb_alloc`, `bb_free`, and the functions of Asyncify, with which a call such as `delay()`
unwinds the firmware's stack and rewinds it when the wait is over. A custom section named
`blinkbench` carries the interface version, the SDK version and the board.

The link options that make such a file are in `build.py` and in `cmake/Blinkbench.cmake`.
