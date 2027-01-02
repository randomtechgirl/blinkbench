# Blinkbench

An ESP32 playground: a simulator for five ESP32 boards that runs in the browser. You put
parts on a bench, wire them to a board (or to several), write an Arduino sketch and press Compile. The LED
lights up, or it doesn't, and then the simulator tells you why.

![An LED blinks on the bench. An example is loaded in which a capacitor lets an LED fade out, then one that charges a capacitor while the Scope tab draws the curve, and the bench switches from the 3D view to the flat drawing](demo.gif)

It is a place to try things out: a circuit before you plug anything in, a sketch before you
flash it, or an idea you have no parts for. Nothing can break.

## Running it

Download or clone the folder and open `index.html`. That's all. There is nothing to install,
no server to start, and it works without an internet connection.

Keep `index.html` together with the `css` and `js` folders. If a file goes missing,
the page says which one.

So far it has only been tried in Chrome and Chromium. The 3D view needs WebGL 2. Without it
the bench falls back to a flat drawing, and the 3D button tells you what is wrong.

## What you can do

The page opens with an LED on a breadboard, wired up and blinking. Change it, or start from
one of the 80 examples in the Examples tab, from blinking the on-board LED up to a web page
served by the board and two boards that talk over a wire, over WiFi or with ESP-NOW. Clicking
an example puts its parts and wiring on the bench and its sketch in the editor. The examples
are sorted into ten groups that fold open one at a time, and the field above them finds
an example by a word of its title or by a part it uses. "New empty bench" at the top of that tab leaves only the board.

Parts on the shelf:

- breadboard, LED, RGB LED, resistor, ceramic and electrolytic capacitor
- a paper note for a few lines of your own text next to a circuit
- push button, slide switch, potentiometer, rotary encoder, touch pad, joystick module,
  4×4 membrane keypad, IR receiver with a remote control to press, IR LED to send with
- photoresistor, DHT22, HC-SR04 ultrasonic sensor, PIR motion sensor
- NTC thermistor, capacitive soil moisture sensor, reed switch with its magnet, tilt switch,
  sound sensor module to clap at, NEO-6M GPS receiver on a serial port
- MPU6050 gyro and accelerometer, BME280 weather sensor, DS3231 real-time clock with coin cell
- DS18B20 thermometer on a 1-Wire bus, RC522 RFID reader with a card and a key fob
- piezo buzzer, SG90 servo, DC motor, 28BYJ-48 stepper motor with ULN2003 driver board
- NeoPixel ring, WS2812B LED strip and 8×8 WS2812B matrix, which chain from DOUT to DIN
- 16×2 LCD and 128×64 OLED, both on I2C
- 7-segment digit (common cathode or anode), 4-digit 7-segment display with a TM1637,
  8×8 LED matrix with a MAX7219
- 2.8" colour TFT (ILI9341, 240×320) with a touch panel (XPT2046) on SPI
- microSD card module on SPI
- NPN and PNP transistor, logic-level MOSFET, diode, relay module, battery pack,
  74HC595 shift register, L298N motor driver
- PCF8574 I/O expander and ADS1115 16-bit ADC on I2C
- nRF24L01+ radio module, WiFi router
- a multimeter for volts, amps and ohms, with two probes that take wires like any pin

Press `Shift` twice to search: type a word of a part's name or of what it does (`temp`,
`display`, `hc-sr04`), choose with the arrow keys, and `Enter` puts the part on the bench.
A part added this way, or by a click in the shelf, gets a free place on the bench: next to
the one before, never on top of another part.
The same list finds the examples (by their title and by the parts they use), the functions
and library classes of the Reference tab, and what the page can do, such as Compile, Fit,
Share, Copy and Paste, "Wiring list", "Tidy the code" or "New empty bench": `Enter` loads the example, opens the Reference at that entry or
does the thing. The Search field above the parts list opens the same search.

`Ctrl+C`, `Ctrl+X` and `Ctrl+V` copy, cut and paste the selected parts together with the
wires that run between them, also into another tab or another bench. A copied board brings
its sketch.

The camera button next to Fit saves a picture of the bench as a PNG file, in the 3D view
and in the flat drawing.

Wires are dragged from pin to pin. You can add up to three bends, move the ends to another pin
and change the colour. A part whose pins sit on breadboard holes is plugged in, as on a real board.

Click a pin or a breadboard hole, or select a wire, and everything that is joined to it by
metal is marked: the wires, the breadboard strips and the pins on them, up to the next
part. The Inspect tab names them ("GND, D1 cathode, breadboard top − rail · 4 wires"). It
works while nothing runs, so a wire in the wrong row shows before the first Compile.

While a sketch runs, moving dots show where the current goes: along the wires, along the
breadboard strips between the holes in use, and through every part with two legs, so a loop
can be followed from the pin to GND. Select a part and the Inspect tab
shows its live voltages and currents; the Pins tab lists every GPIO with its mode and
voltage. The Problems tab lists wiring mistakes:
an LED without a resistor, an LED the wrong way round, a short circuit, 5 V on a GPIO, an
input left floating.

Parts behave like their real counterparts within limits. An LED is as bright as its current
makes it: a larger series resistor dims it, a smaller one overdrives it. LEDs, resistors,
potentiometers, diodes and transistors warm up with the power they turn into heat, and an
overloaded one first glows, then burns out after a few seconds. A capacitor charges and
discharges through the resistance around it, in the simulated time of the sketch: 10 kΩ and
100 µF take one second to get 63 % of the way. An electrolytic one that is in backwards
bursts after some seconds. A transistor is off, partly on
or fully on, depending on what drives it. The motor needs a moment to get up to speed, follows
the duty cycle of a PWM signal and stalls when it gets too little current. With a diode across
it, or behind an L298N, its winding keeps the current going in the pauses of the PWM signal,
so it draws what the average voltage makes it draw. Two boards with an
nRF24L01+ each send each other packets, as long as address, channel and data rate agree and
the modules are near enough for their transmit power. A servo draws more current while it turns, and a NeoPixel
ring draws what its colours ask for, so a large ring at full white overloads the USB supply.
The servo and the buzzer also follow a signal that a sketch makes by hand with
`digitalWrite()` and `delayMicroseconds()`, and a servo on 3.3 V turns, but slowly.

Contacts are mechanical. A push button, the slide switch and the buttons under the knob of
the rotary encoder and under the joystick chatter for a millisecond or two when they change
over, so a sketch that counts edges counts too many unless it debounces. The push button has
a switch for this, "Contacts bounce". A relay takes about 8 ms to pull its contact over and
4 ms to let it fall back, and the encoder steps through its two contacts as fast as a hand
turns the knob, both on the clock of the sketch.

The supply of a board has limits: USB gives about 1 A at VIN, and the regulator 600 mA at
3V3. Ask for more and the voltage gives way. Below 2.6 V the chip resets with "Brownout
detector was triggered" and starts again when the voltage is back. From a reset to the
first line of `setup()` a board takes 0.3 seconds, and a strapping pin at the wrong level in
that moment keeps it from starting: the BOOT pin held LOW puts the chip into download mode,
and GPIO12 held HIGH gives the classic ESP32 the wrong flash voltage, as GPIO45 does on the S3. A GPIO does not
stand 5 V. Its protection diodes hold the pin near 3.9 V; through a resistor that does no
harm, and more than 20 mA through them damages the pin for good.

The analog-to-digital converter is the one of the chip, not an ideal one. Its readings
jitter by a few steps. The classic ESP32 sees nothing below about 0.14 V and is at 4095 from
about 3.15 V on. `analogSetAttenuation()` and `analogSetPinAttenuation()` set the range,
`analogReadMilliVolts()` gives the corrected voltage, and the pins of ADC2 return 0 while
WiFi is on. What the pin is wired to should have no more than about 10 kΩ: behind a divider
of two 1 MΩ resistors the readings scatter and come out a few percent low, unless a
capacitor sits at the pin. The DHT22, the DS18B20 and the HC-SR04 do not give the same
figure twice either.

Code takes time: a quarter of a microsecond for a pass through a loop or a call, 40 µs for
an `analogRead()`, more for a square root or a sine, and drawing on a display costs by the
pixel. `Serial.print()` returns at once while the 128 characters of the transmit buffer have
room and waits for the wire beyond that; `Serial.flush()` waits until everything is sent.
Another board on the wire has the characters when they have left the port, not before.

There is a serial monitor (it takes input too), a speed control from 0.1× to 5×, undo and
redo, and a light and a dark theme. Time puts the simulated time in front of every line of
the monitor, Save writes what it shows into a text file, and the list next to Send chooses
what ends a line that is sent: a new line, a carriage return, both or nothing. The serial
monitor has a baud rate of its own, next to Clear. When it is not the number the sketch gives to `Serial.begin()`, rubbish arrives, as
on a real one, and the Problems tab names the two numbers.

The Sound button lets you hear the bench: the piezo buzzer, the click of a relay, the hum of
a DC motor, the whirr of a servo and the ticking of a stepper motor. Notes start and end at
their simulated times, not at the next frame of the picture, so a melody keeps its rhythm.

The editor completes what you type: the functions and constants of the Arduino core, the
functions of an object after a dot (`Serial.`, `dht.`, `WiFi.`), the pin names of the board
the sketch is for, `#include`, `#define` and the other lines that start with `#`, the headers
after `#include <`, and the variables, functions and struct fields of the sketch itself.
`Enter` or `Tab` takes the selected entry and `Esc` closes the list.

Rest the mouse on a name, or press `F1` with the caret in it, and a note says what it is: a
function of the core or of a library with what it takes and does, a constant, a pin of the
board, or the line where the sketch itself declares it. `F1` once more opens its entry in
the Reference tab.

Brackets and quotes come in pairs. Typing `(`, `[`, `{`, `"` or `'` adds its partner behind
the caret, typing the partner steps over it, and `Backspace` between an empty pair removes
both. With text selected, a bracket or a quote goes around it. The bracket next to the caret
is marked together with the one it belongs to, and the line the caret is in has a light tint.

| Key                                  | In the editor                               |
| ------------------------------------ | ------------------------------------------- |
| `Tab`, `Shift+Tab`                   | indent, outdent the selected lines          |
| `Alt+↑`, `Alt+↓`                     | move the line or the selected lines         |
| `Shift+Alt+↑`, `Shift+Alt+↓`         | copy the line or the selected lines         |
| `Home`                               | to the first letter of the line, then to its start |
| `Ctrl+/`                             | comment the lines out, or back in           |
| `Ctrl+Space`                         | list what fits here                         |
| `F1`                                 | what the name at the caret is               |
| `Shift+Alt+F`                        | tidy the file, or the selected lines        |
| `Ctrl+F`                             | find in the open file, or in all files      |
| `Enter` or `F3`, with `Shift`        | next match, previous match                  |
| `Ctrl+H` (`Cmd+Alt+F` on a Mac)      | find and replace                            |
| `F9`                                 | breakpoint on this line                     |
| `Shift+F9`                           | a condition for the breakpoint on this line |

Find and replace works on plain text, without regular expressions. It has a switch for
matching case and one for whole words, and "Replace all" is one step for Undo. In a sketch
with several files "All files" looks through all of them, and with several boards "All
boards" through every sketch: the matches are listed by file and line, and a click opens
the file there. "Replace all" then says how many it replaced in how many files, and the
Undo button in the bar takes that one step back.

Tidy, at the end of the row of file tabs, sets the indentation by the braces, removes
spaces at the ends of lines and puts one space after commas and around `=`. It never joins
or breaks lines and leaves strings, comments and `#` lines alone. It checks that the program
is the same afterwards, word for word, and leaves the file as it is when it is not.

A sketch can be several files, as in the Arduino IDE: more `.ino` tabs, headers and `.cpp`
files. See *A sketch in several files*.

## The boards

The bench starts with one board. **Boards**, at the top of the parts list, adds more, of any
kind: click one, or drag it onto the bench. To swap a board for another kind, select it and
use **Model** in the bar above the bench. A board is removed like any other part, except the
last one.

| Board                | Chip                      | WiFi                     | Header                         | LED         |
| -------------------- | ------------------------- | ------------------------ | ------------------------------ | ----------- |
| ESP32 DevKit V1      | ESP32, two cores, 240 MHz | 2.4 GHz                  | 30 pins, touch pins, two DACs  | blue, GPIO2 |
| ESP32-C5-DevKitC-1   | ESP32-C5, RISC-V, 240 MHz | **2.4 GHz and 5 GHz**    | 32 pins, six analog inputs     | RGB, GPIO27 |
| ESP32-S3-DevKitC-1   | ESP32-S3, two cores       | 2.4 GHz                  | 44 pins, 20 analog, 14 touch   | RGB, GPIO48 |
| ESP32-C3-DevKitM-1   | ESP32-C3, RISC-V, 160 MHz | 2.4 GHz                  | 30 pins, 15 of them GPIOs      | RGB, GPIO8  |
| ESP32-C6-DevKitC-1   | ESP32-C6, RISC-V, 160 MHz | 2.4 GHz (WiFi 6)         | 32 pins, seven analog inputs   | RGB, GPIO8  |

Each board has its real pinout, taken from the Espressif user guides, and the pin names of
the Arduino core (`SDA`, `A0`, `LED_BUILTIN` and so on) mean what they mean on that board.
A sketch that uses a pin the board does not have, a touch pin on a chip without a touch
sensor or `dacWrite()` on a chip without a DAC is told so. When you change the board, wires
move to the pin with the same GPIO number; a wire whose pin does not exist on the new board
is removed, and Undo brings everything back. The Pinout page in the Reference tab always
shows the board whose sketch is in the editor.

The boards with an RGB LED take `rgbLedWrite(RGB_BUILTIN, red, green, blue)`.

The ESP32-C5 is there for its radio: it is the one board that joins 5 GHz networks. The
WiFi router from the parts shelf sends on 2.4 GHz, on 5 GHz or on both, a sketch picks a band
with `WiFi.setBandMode()`, and `WiFi.scanNetworks()` lists what the board's radio can hear.
Set the router to 5 GHz only and every other board stops finding it. The example
"Two WiFi bands on the ESP32-C5" shows it.

The examples are written for the DevKit V1, apart from that one. Loading an example puts its
board on the bench.

## Several boards

Every board has its own sketch. The list above the editor switches between them (ESP1, ESP2
and so on, the names the boards carry on the bench), and the serial monitor, the Pins tab,
the Scope, the Plotter and the Variables list follow: they show the board that is picked. The
same list sits next to the tabs below the bench. Selecting a board on the bench does the same:
the editor jumps to its sketch.

All boards share one bench and one clock. Compile starts all of them together and Stop cuts
the power for all of them; the EN button resets one board alone. A breakpoint in one sketch
stops time for every board. A board that is added while the others run stays off until the
next Compile. A line in the Problems tab says which board it is about, and a click on it
opens that sketch.

Boards do not have to be connected: a second board with a circuit of its own runs next to
the first. To let them work together, wire them up:

- **Pin to pin.** A wire from a GPIO of one board to a GPIO of another carries HIGH and LOW,
  and PWM. The other board reads it with `digitalRead()` or an interrupt. Example: "A signal
  from pin to pin".
- **Serial.** `Serial1` and `Serial2` are serial ports on pins you choose:
  `Serial2.begin(9600, SERIAL_8N1, rxPin, txPin)`. Wire the TX pin of one board to the RX pin
  of the other, and what one prints the other reads. Both sides need the same baud rate. On
  the DevKit V1 a plain `Serial2.begin(9600)` uses the pins marked RX2 and TX2. The C3, C5
  and C6 have no `Serial2`. Example: "Two boards on a serial wire".

Every board is powered over USB from the same computer, so their grounds are already joined.
The Problems tab still notes a signal wire without a ground wire next to it, because on
separate supplies that wire would be needed.

## Tasks, timers and the flash

**Tasks.** A sketch can start FreeRTOS tasks with `xTaskCreate()` and
`xTaskCreatePinnedToCore()`; `loop()` is one of them, with priority 1. There are queues,
binary and counting semaphores, mutexes with priority inheritance, task notifications and
software timers, each with its `FromISR` form for interrupt handlers. A task that waits, in
`vTaskDelay()`, in `delay()`, at a queue or inside a library call that takes time, lets the
others run. A task of higher priority that wakes up runs at once, and tasks of the same
priority share the time by the millisecond.

The ESP32 and the S3 have two cores, the C3, C5 and C6 one, and that decides who may run:
an empty `loop()` that spins keeps a task of priority 0 waiting for ever on a C3 and does
not on an ESP32, where the task has the other core. Mistakes end as they do on the chip. A
task function that returns crashes the board, and a task that never waits starves the idle
task until the task watchdog resets the board, when it is pinned to core 0 or the chip has
one core; elsewhere the Problems tab says which tasks never get a turn. The Inspect tab of
a board lists its tasks with priority, core and state. A breakpoint inside a task stops the
board, and stepping stays in that task.

**Hardware timers.** `timerBegin()`, `timerAttachInterrupt()` and `timerAlarm()` work in the
form of the 3.x core and in the older one with `timerAlarmWrite()` and
`timerAlarmEnable()`. The handler runs at the time of the alarm, like an interrupt handler.
The ESP32 and S3 have four timers, the C3, C5 and C6 two.

**The flash.** Every board has flash memory for data, in three forms. `Preferences` keeps
named values. `EEPROM` is a block of up to 4096 bytes that `EEPROM.begin(size)` fetches and
`EEPROM.commit()` writes back: what was not committed is gone after a reset, and the
Problems tab says so. `LittleFS` and `SPIFFS` are a file system of about 1.4 MB in the one
data partition, with the `File` object the SD card has. A new board is not formatted, as a
real one: `LittleFS.begin()` fails and `LittleFS.begin(true)` formats. All of it survives a
reset, deep sleep, Stop and Compile, and it is saved with the bench. The Inspect tab of a
board shows the first bytes of the EEPROM and the files; it takes files from the computer,
which is what "upload the data folder" does in the Arduino IDE, and saves or removes them.

Examples: "Two tasks, two LEDs", "A queue from one task to another", "An interrupt wakes a
task", "A hardware timer keeps the beat", "Settings in the EEPROM" and "A file in the flash
of the board".

## WiFi

The radios are simulated frame by frame, and where a part lies on the bench is where its
antenna is.

- **Networks.** The WiFi router on the parts shelf is an access point with a name, a
  password, a band and a channel of your choice; it needs no wires. A board can also open a
  network itself with `WiFi.softAP()`, and other boards join it. There is no network until
  one of the two is on the bench: `WiFi.begin()` on a name nobody sends ends in
  `WL_NO_SSID_AVAIL`, and a wrong password in a failed handshake.
- **Distance.** One centimetre on the bench is one metre for the radios (the Air view of the
  Network tab has other scales). The signal falls with the distance, and it fades: between
  two radios that nobody moves it still wanders by several dB within seconds, more the
  farther apart they are. Drag a board away from its access point while it runs: `WiFi.RSSI()` sinks, frames
  need repeats and slower rates, and far enough out the beacons stop arriving and the board
  reports that it lost the connection. Drag it back and it joins again.
- **Time.** Joining is not clockwork. A scan waits on every channel, each chip takes a
  moment to work out its answers, and DHCP has timers of its own, so next to the router
  `WiFi.begin()` needs between about 1.5 and 2 seconds and never the same time twice. Below
  about -85 dBm messages of the handshake get lost and are repeated: joining can take many
  seconds or fail, and the Problems tab says that the network is at the edge of its range.
- **Frames.** Beacons, probe requests on every channel during a scan, authentication,
  association, the four messages of the WPA2 handshake, data frames, acknowledgements,
  repeats, keep-alives and the frames that end a connection. Each one takes its real time in
  the air at its data rate, radios wait for a free channel, two frames at once collide, and
  radios on overlapping channels disturb each other.
- **Packets.** On top of the frames runs a small IP stack: ARP, DHCP (the router hands out
  192.168.1.100 and up, a board with its own network is 192.168.4.1), DNS for the host names
  of the boards, UDP, and TCP with its handshake, sequence numbers, windows, retransmissions
  and the closing FIN. `WiFiUDP`, `WiFiClient`, `WiFiServer`, `WebServer` and `HTTPClient`
  sit on that, so a request from one board to another crosses the air as real segments.
- **Behind the router.** The router has an uplink, which its Uplink switch turns off. A host
  name with a dot in it (`pool.ntp.org`, `test.mosquitto.org`) gets an address out there, and
  the router passes the packets on and translates the addresses, with a few milliseconds
  for the way. Two things answer, both simulated in the page, whatever the name: a time
  server (NTP on UDP port 123) that has the clock of your computer, and an MQTT broker (TCP
  port 1883). A sketch reaches the first with `configTime()`, `getLocalTime()`, `time()`,
  `strftime()` and a time zone as a POSIX text, or with the NTPClient library, and the
  second with PubSubClient. Both speak their real packets, so a sketch that builds the 48
  bytes of an NTP request or the bytes of MQTT itself works too. The broker knows retained
  messages, the wildcards `+` and `#`, the last will, keep-alive and QoS 0 and 1. The MQTT
  view of the Network tab lists what passes the broker, with its clients and their
  subscriptions, and publishes a message by hand, so one board is enough to try it. Every
  other port out there refuses, with a line in the Problems tab. A network that a board
  opens itself has no uplink.
- **ESP-NOW.** `esp_now_send()` puts an action frame on the air for the MAC address of the
  other board, which acknowledges it; the send callback reports what happened. Both boards
  have to be on the same channel, as on real hardware.
- **nRF24L01+.** The radio modules are in the same air. Channel n is 2400 + n MHz, 1 MHz
  wide (2 MHz at 2 Mbit/s). `setPALevel()` sets the transmit power from -18 to 0 dBm and
  `setDataRate()` the sensitivity from -82 dBm at 2 Mbit/s to -94 dBm at 250 kbit/s, so
  both decide how far apart two modules can be. `write()` sends a packet, the receiver
  acknowledges it 130 µs later, and without an acknowledgement the packet is repeated as
  often as `setRetries()` says; each of these is a transmission with its time in the air.
  When `write()` keeps failing, the Problems tab gives the distance and the level the
  packets arrive at.
- **One band for both.** WiFi on 2.4 GHz and the nRF24L01+ cannot read each other, but
  they hear each other as noise where their frequencies overlap. An nRF24L01+ on channel 37
  sits in the middle of WiFi channel 6 and loses packets while the network is busy, and the
  WiFi frames need more repeats; on channel 90 neither notices the other.

Examples: "Connect to WiFi", "A board opens its own WiFi network", "UDP packets between two
boards", "ESP-NOW from board to board", "One board asks another over HTTP", "The time from a
time server", "An LED switched over MQTT" and "A sensor publishes, a second board listens".

## Seeing what happens over time

The tabs below the bench:

- **Scope** draws what the pins did, like a logic analyser: one row per GPIO the sketch uses,
  from 100 µs to 1 s per division. PWM and servo pulses are drawn as real square waves. Hold
  freezes the picture, the mouse wheel zooms, and the cursor reads out pulse widths. Click a
  row in the Pins tab to add or remove a pin.
- **Plotter** draws the numbers a sketch prints, in the format of the Arduino serial plotter
  (`1.5 2.0` or `temp:21.4 hum:40`).
- **Network** has three views of the simulated radio traffic. *Browser* is the browser of a computer
  next to the bench: it hangs on every router by cable and joins a board's own network as a
  station, shows the page a `WebServer` sends, follows its links and forms, and lists every
  request. *Packets* lists the frames that were in the air the way a packet sniffer does,
  WiFi frames and nRF24L01+ packets alike, with a filter, and decodes the one you click:
  radio, 802.11 header, ARP, IP, UDP, TCP, DHCP, DNS and the bytes of the payload. *Air*
  shows every radio, WiFi and nRF24L01+, the distance between them, how well they hear
  each other, and which ones of different kinds share a frequency.

## A sketch in several files

The row of names above the editor lists the files of the sketch that is open. It starts
with `sketch.ino` alone. The small picture in front of a name says what the file is: a chip
for an `.ino` file, an H for a header, C++ or C for a source file.

| Do this                                   | To                                              |
| ----------------------------------------- | ----------------------------------------------- |
| click **+** and type a name               | add a file: `motor.h`, `motor.cpp`, `extra.ino` |
| click a name                              | open that file in the editor                    |
| double-click the name of the open file    | rename it (`F2` does the same)                  |
| click the × next to it                    | remove it; Undo brings it back                  |
| drop `.ino`, `.h`, `.hpp`, `.cpp` or `.c` files on the page | add them to the sketch        |

A name without an ending becomes an `.ino` file, as in the Arduino IDE. A file that is dropped
replaces the one of the same name, and a single `.ino` file with a `setup()` in it replaces
the sketch itself. Every board has its own files; the sketch of a board can have up to 24.

The files are compiled the way the Arduino IDE compiles a sketch folder:

- **`.ino` files** are joined into one, `sketch.ino` first and the others in alphabetical
  order. In them a function can be called above the place it is written at.
- **Headers** (`.h`, `.hpp`) are read wherever `#include "name.h"` stands, once for every file
  that includes them. `#pragma once` or an include guard keeps one file from reading a header
  twice. A header nobody includes is not part of the program; a warning says so.
- **`.cpp` and `.c` files** are compiled each on its own, with their own `#define`s and their
  own types. Such a file knows only what it declares itself or includes: it needs
  `#include <Arduino.h>` for the Arduino functions, and it can call a function only below
  the line that declares it. A `.c` file is C, so the C++ files reach its functions through
  `extern "C"`.

Then the files are linked. A function has its body in one file and a prototype wherever else
it is called. A global variable is defined in one file (`int count = 0;`) and announced to
the others with `extern int count;`, usually in a header. `static` keeps a function or a
variable to its file, and `const` values, `enum`s and `struct`s from a header belong to
every file that includes it. Default values of parameters stand in the prototype.

What goes wrong between files is reported with the files involved, in the words of the
sketch rather than of a linker:

- a function or variable that another file defines but this one was never told about, with
  the line to write (`extern int count;`, or the prototype);
- something that is defined twice, for example a variable in a header that two files
  include, or a `const char*` text there (the pointer itself is not `const`);
- a prototype or an `extern` that no file fulfils, or that differs from the definition;
- a header that is read twice by one file and has no guard;
- a `.cpp` file that uses Arduino functions without `#include <Arduino.h>` (a warning).

Errors, warnings and the Problems tab name the file with the line, and a click opens it.
The tab of a file with an error carries a red dot. Breakpoints can be set in every file,
stepping follows a call from one file into another, and the Variables list shows the
variables of a `.cpp` file with its name behind them. The editor offers the names that the
other files declare, and the headers of the sketch after `#include "`.

The example "A sketch in several files" has a header with pin numbers and a `.cpp` file with
its header.

## The debugger

Click a line number in the editor to set a breakpoint. The sketch stops before that line, and
the simulated time stops with it.

| Key           | Does                                             |
| ------------- | ------------------------------------------------ |
| `F8`          | pause, or run on                                 |
| `F9`          | set or remove a breakpoint on the cursor's line  |
| `Shift+F9`    | give that breakpoint a condition                 |
| `F10`         | run one line                                     |
| `F11`         | step into a function                             |
| `Shift+F11`   | run until the function returns                   |

While the sketch is stopped, buttons to continue and to step appear next to Compile, above
the editor. The Variables list under the editor shows the global variables all the time and
the local ones while the sketch is stopped.

A breakpoint can have a condition: right-click the line number, or `Shift`+click it, and
type an expression in the language of the sketch, such as `i == 5` or
`reading > 3000 && !sent`. The sketch stops there only when it is true, and "from hit"
makes it wait for the n-th time. A condition that cannot be worked out, because of a name
that does not exist at that line, stops the sketch and says why instead of never stopping.

Watch, at the top of the Variables list, takes expressions of the same kind and shows their
values: while the sketch is stopped, and while it runs when they use global variables only.
Conditions and watches read values and change nothing, so they cannot assign or call a
function of the sketch.

In a sketch with tasks the bar names the task the sketch stopped in, and a list shows every
task with its state and the line it is at; a click on one shows that line.

Breakpoints stay on their line when lines are added or removed above them, and they are
saved with the bench together with their conditions and the watch list.

## Firmware in place of a sketch

A board runs the sketch in the editor, or a firmware file in place of it: your own C or C++,
compiled on your computer to one WebAssembly file with the SDK in the `sdk` folder. The
firmware calls the same simulated Arduino core, WiFi stack and part libraries that a sketch
calls, so the circuit, the radio, the WiFi and the packet capture work as they do for a
sketch. Every board makes the choice for itself: boards with sketches and boards with
different firmware files run side by side.

Build (needs Emscripten; [sdk/README.md](sdk/README.md) has the CMake preset and the Docker
image that do the same without installing it):

```
python3 sdk/build.py --board esp32 -o app.wasm src/main.cpp
```

Load: in the Code tab pick the board, switch it from Sketch to Firmware and choose the
`.wasm` file, or drop the file anywhere on the page. If the simulation is running it starts
again with the new file.

- **Where the file is kept.** In the browser's IndexedDB, under a fingerprint of its
  content. A `.wasm` file is far too big for the cookie, and local storage holds text only
  and about five megabytes of it. The bench that is saved (and shared) only names the file of
  each board. A shared bench therefore arrives without its firmware files: the Problems tab
  says which board is waiting for which file. A file no board uses any more is forgotten
  the next time the page opens.
- **The debugger.** Breakpoints, stepping and the Variables list work from the source of a
  sketch, and a firmware file does not carry its source. For a board that runs firmware the
  page says so and shows nothing in their place. Pause and Continue (`F8`) work. Print what
  you want to watch with `Serial`; the Plotter draws it.
- **Problems.** A file that is no firmware for this page (a `.bin` for the real chip, source
  code, WebAssembly from another toolchain, a file built with another version of the SDK) is
  refused with the reason. A firmware that imports functions the page does not have is
  loaded with a warning that names them, and stops with their name when it calls one. A
  crash (memory outside its own, division by zero, a NULL function pointer, `abort()`, a
  failed `assert`, a stack overflow) stops the board and names the function it happened in.
- **Time.** Simulated time passes in the calls into the library: `delay()`, a `Serial.print`
  at its baud rate, waiting for a connection. The firmware's own calculations take no
  simulated time, and a loop that never calls the library never gives the page its turn
  back: `while (!flag) {}` freezes the tab. Building with `--cpu-time` changes that. The
  compiler then reports every basic block of your code, the page counts 5 processor cycles
  for each, and such a loop both takes time and lets everything else run. It is an estimate,
  not a cycle count, and the file gets larger (up to a quarter in the builds tried) and slower.
- **Only what the SDK declares exists.** No registers, no FreeRTOS, no ESP-IDF drivers, no
  file system. The linker refuses what is undefined. SPI carries no raw bytes: the radio
  module is driven through its library, as in a sketch. I2C carries bytes to the MPU6050,
  the DS3231 and the BME280, which have their registers, and none to the two I2C displays.
  The libraries of these three sensors and of the touch display are for sketches so far
  and are not in the SDK: firmware reads the sensors with `Wire`, register by register,
  and has no touch display. The PCF8574 and the ADS1115 are read with `Wire` in the same
  way, and the sentences of the GPS receiver arrive on a serial port, where firmware has
  to take them apart itself: PCF8574, Adafruit_ADS1X15 and TinyGPS++ are not in the SDK.
  Neither are the FreeRTOS functions, the hardware timers, EEPROM, LittleFS, SPIFFS, the
  clock functions, NTPClient and PubSubClient: those exist for sketches only
  either. The same goes for Keypad, TM1637Display, Stepper, AccelStepper, OneWire,
  DallasTemperature, SD, LedControl, IRremote and MFRC522: firmware can scan a keypad, light
  a 7-segment digit, step a stepper motor, clock bits into a 74HC595 or a MAX7219, time the
  pulses of an IR receiver, flash an IR LED with a 38 kHz PWM and switch an L298N through
  the pins, but has no 4-digit display, no DS18B20, no SD card and no RFID reader.
  A NULL pointer does not crash, because address 0 is ordinary memory in WebAssembly.
- **Between a sketch and a firmware.** WiFi, UDP, TCP, HTTP, ESP-NOW and the serial wires
  carry bytes, so a board with a sketch and a board with firmware talk to each other
  freely. The RF24 library of a sketch carries values instead of bytes; between a sketch and
  a firmware it is good for text and byte arrays only.

What the SDK declares:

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

## The 3D bench

| Do this                              | To                                      |
| ------------------------------------ | --------------------------------------- |
| hold the mouse wheel on a part, drag | turn the part, flat on the bench        |
| right-drag                           | look around                             |
| scroll                               | zoom                                    |
| `V`                                  | switch between 3D and the flat drawing  |
| `R`                                  | rotate the selected part by 90°         |
| `F`                                  | fit everything into view                |
| `Del`                                | remove the selection                    |
| `Ctrl+C`, `Ctrl+X`, `Ctrl+V`         | copy, cut, paste the selected parts     |
| `Ctrl+D`                             | duplicate the selection                 |
| `Shift` `Shift`                      | search parts, examples, functions, actions |
| `Ctrl+Enter`                         | compile and run the sketch              |
| `Ctrl+Space`                         | in the editor: list what fits here      |

No wheel button? `Alt` + drag does the same, and so does the turn button in the bar above a
selected part. A turned part keeps the nearest quarter turn when you let go. Turning works
the same way in the flat drawing.

## Saving

The bench, the wiring and the sketches of all boards, with all their files, are saved in your browser after every change and come
back the next time you open the page. They are stored as a cookie where the browser allows
it, and in local storage as well. Chrome keeps no cookies for a page opened from a folder,
and a cookie is too small for a long sketch anyway, so local storage does most of the work.
Firmware files are kept in IndexedDB; the saved bench names them.

What the boards hold in their flash is saved with the bench: the values of Preferences, the
committed EEPROM, and the files of LittleFS or SPIFFS as long as the files of all boards
stay below 256 KB together. Share and the saved benches carry the same. An example and a
new board start with an empty flash.

The Benches button keeps more than one bench. Its dialog saves the bench under a name, and
lists the saved ones to open, rename or delete. A bench that was saved under a name or
opened from the list goes on saving itself into that entry after every change, and its name
stands in the top bar. Opening an example, a share link or an import never overwrites a
saved bench: the bench on the bench is then one without a name again. Saved benches live in
local storage only, in this browser; Share takes one to another browser or computer. With
the same bench open in two tabs, the tab that saves last wins.

## Sharing

Share gives you the bench with its wiring and sketches, all their files included, in three
forms: a link, text to copy, and a file. Import takes any of the three, and opening a share link puts its bench on the
bench straight away; Undo brings back the one you had. Nothing is uploaded. The link holds
the whole bench, compressed, after the `#`, the part of an address a browser does not send
to the server. That makes links long, and a link to a page opened from a folder only works
on the same computer: there the file or the text is the way to pass a bench on.
Firmware files are not part of any of the three: pass the `.wasm` file on next to the bench.

## Downloading the sketches

Download saves the sketch files of the boards as one `.zip` archive. Its dialog lists the
boards with their files; untick a board and its files are left out. The archive also gets
`wiring.txt`, for building the circuit for real: the parts with their values and how many
of each, and what is joined to what, with the breadboard taken out of the way ("ESP1 GPIO4
-- R1 lead 1, yellow wire"). The dialog shows both lists, copies them and saves them as a
text file on their own. Every board gets a
folder of its own, and the sketch itself is named after the folder, `ESP1/ESP1.ino`, which
is how the Arduino IDE wants a sketch folder. The other files keep their names. The archive
holds the sketches and the wiring list, not the bench or a firmware file: Share is for the
bench.

## How it works, briefly

The sketch is not compiled for a real chip. `js/compiler.js` translates a subset of Arduino
C++ into JavaScript, and `js/runtime.js` supplies the Arduino functions (`pinMode`,
`analogRead`, `millis` and so on) on top of a simulated clock, so `delay(1000)` really is one
simulated second at any speed setting.

A sketch of several files is compiled in units, as a C++ compiler does it: the `.ino` files
together are one unit, every `.cpp` or `.c` file is another, and a header is part of each
unit that includes it. Every unit is read with its own macros, types and declarations. A
small linker then joins them into one JavaScript program: names that other files can reach
are shared, and what belongs to one file (`static`, `const`, enum values) gets the number of
its unit attached, so two files can use the same name. A place in the source is a single
number, the position of the file times 100000 plus the line, which is what the debugger,
the crash report and the Problems tab pass around.

The radios come in layers. `js/radio.js` is the air and knows nothing of what is sent in
it: where every antenna is, path loss, which transmissions are in the air on which frequency
and how wide, carrier sense, and how strong one of them arrives next to the others.
`js/wifi.js` is the 802.11 side on top of that: data rates, contention, acknowledgements,
and the frames an access point and a station exchange. `js/nrf24.js` is the nRF24L01+ in
the same air. `js/ip.js` is the IP stack on top of the WiFi links. `js/devices.js` builds the things that
have a radio (a board, the router, the computer behind the Network tab), and `js/netlib.js`
is what a sketch sees: `WiFi`, `WiFiUDP`, `WiFiClient`, `WebServer`, `HTTPClient` and the
ESP-NOW functions. Every radio event has its time on the same clock the sketches run on.

The circuit side is a small DC solver in `js/circuit.js`. After every change it works out the
voltage on each net and the current through each part. That is where LED brightness, ADC
readings and the short-circuit warnings come from. A capacitor is a voltage source in such a
solution, holding whatever it is charged to; between two solutions its charge moves on along
the exponential curve the circuit around it gives. With PWM on a pin the circuit is solved
once for every stretch of the cycle, pins at the same frequency switching together, and a
part gets each of these for its share of the time. The supply of a board is a source that
gives what it is asked for up to its limit and lets the voltage fall beyond that.

The rest:

```
index.html
css/app.css
js/parts.js        the parts: pins, electrical behaviour, state
js/sensors.js      the chips behind the I2C sensors, register by register, and the DS18B20
js/board.js        the boards: their pinouts and what each GPIO can do
js/sim.js          ties sketches, runtimes, circuit and air together; one Chip per board
js/radio.js        the air: positions, path loss, fading, transmissions, carrier sense, interference
js/wifi.js         the WiFi radios and the 802.11 frames
js/nrf24.js        the nRF24L01+ transceiver and its packets
js/ip.js           ARP, DHCP, DNS, UDP and TCP
js/devices.js      what has a radio: board, router, the computer of the Network tab
js/inet.js         what is behind the router: the time server and the MQTT broker
js/netlib.js       the WiFi libraries a sketch uses, ESP-NOW, structs as bytes
js/rtos.js         FreeRTOS for sketches: the scheduler, queues, semaphores, and the hardware timers
js/flash.js        the flash of a board: EEPROM, LittleFS and SPIFFS
js/timelib.js      the clock of the chip, SNTP, NTPClient and PubSubClient
js/firmware.js     runs a firmware file (.wasm) on a board in place of a sketch; keeps the files
js/trace.js        records what the pins and the serial port did
js/scope.js        the Scope and Plotter tabs
js/net.js          the Network tab: browser, packet list, air, MQTT
js/workbench.js    the bench: selecting, dragging, wiring
js/art.js          the flat drawings
js/find.js         the search: which parts, examples, functions and actions fit the words typed
js/bench3d.js      the 3D scene
js/models3d.js     the 3D models of the parts
js/examples.js     the 80 examples: their circuits and sketches
js/storage.js      saving to cookie and local storage, the saved benches, share links
js/zip.js          the .zip archive that Download saves
js/wiring.js       the wiring list and the parts list of a bench
js/format.js       Tidy: indentation and spaces of a sketch, with a check that nothing else changed
js/debug.js        the expressions of conditional breakpoints and of the watch list
js/vendor/         three.js
sdk/               headers, sources and build files for firmware; not used by the page itself
```

All of it is plain script files that hang their exports on one `PG` object. There is no build
step and no bundler, which is what makes opening the page straight from a folder possible.
Only building firmware with the SDK needs a tool, Emscripten; the page loads the result as a
file and needs nothing for it.

A firmware file is one WebAssembly module without JavaScript of its own. Every function of
the simulated core is an import whose name says what it is and what it takes, for example
`f.pinMode|v(ii)` or `m.WiFiClient.connect|i(hsi)`, and `js/firmware.js` binds each one to
the function a sketch would call. Calls that wait are the hard part: a sketch is a generator
that can pause anywhere, WebAssembly cannot. The firmware is therefore linked with Asyncify,
which lets a call into the page unwind the firmware's call stack into its memory and rewind
it when the wait is over, or when it is the next board's turn.

## What it does not do

This is a simulator, not an emulator.

- It does not run firmware that was built for the chip: no `.bin`, no machine code. Firmware
  runs when it is built for the page with the SDK (see *Firmware in place of a sketch*), and
  then against the simulated libraries, not against registers.
- In a sketch only the built-in subset of the language is understood:
  plain structs work (with `sizeof`, `memcpy` and `->`), and a pointer can stand for a
  variable, a struct or an array and be read through with `*`, but there are no classes of
  your own, no pointer arithmetic and no templates. The compiler says so in plain words when it
  meets one of these. Several files do not change that: a header cannot hold a class, and a
  sketch is a flat list of files without folders such as `src/`. Firmware is compiled by a
  real compiler and has all of C++17 except exceptions.
- Only the bundled libraries exist: Wire, SPI, RF24, WiFi, WiFiUdp, WiFiClient, WiFiServer,
  WebServer, HTTPClient, esp_now, Preferences, Ticker,
  ESP32Servo, DHT, Adafruit_NeoPixel, LiquidCrystal_I2C, Adafruit_GFX, Adafruit_SSD1306,
  Adafruit_ILI9341, XPT2046_Touchscreen, Adafruit_MPU6050, Adafruit_BME280, RTClib
  (`RTC_DS3231` and `DateTime`, without `TimeSpan`), Keypad, TM1637Display, Stepper,
  AccelStepper, OneWire, DallasTemperature, SD, LedControl, IRremote (`IrReceiver` and
  `IrSender`, and the older `IRrecv` with `decode_results` and `IRsend`), MFRC522, PCF8574,
  Adafruit_ADS1X15 (`Adafruit_ADS1115`), TinyGPS++ (without `TinyGPSCustom`), EEPROM,
  LittleFS, SPIFFS, NTPClient and PubSubClient, next to the FreeRTOS functions, the hardware
  timers and the clock functions of the core. Deep sleep works with the timer and with one
  wake-up pin (`ext0`).
- The keypad and the 7-segment digit are plain circuits: the Keypad library really scans
  the pins, and a sketch can do the same by hand. The stepper motor follows the four coil
  pins, whoever switches them, and loses steps when they change too fast. The other new
  parts are driven at the level of their libraries. The TM1637 display takes what
  `TM1637Display` sends and nothing from pins toggled by hand. The 1-Wire bus carries
  whole bytes, not timed bits: `OneWire` and `DallasTemperature` work, a bit-banged
  protocol of your own does not, and neither does parasite power or the alarm search.
  The SD card is a list of files, not SPI sectors: no FAT, no long-name rules, at most
  16 MB. Its files are saved with the bench and travel with Share as long as they stay
  below 256 KB together; a fuller card is empty after the page is reloaded. The Inspect
  tab of the module shows the files, saves them to the computer and takes files from it.
- The 74HC595 and the MAX7219 take their bits edge by edge from the pins, so `shiftOut()`,
  `SPI.transfer()`, LedControl and pins toggled by hand all reach them, and chips in a row
  pass the bits on. Of the MAX7219 the digit decoding for 7-segment displays is left out.
- LEDs, RGB LEDs and 7-segment digits show the light of a whole frame, not of the moment
  it is drawn: a sketch that switches them faster than that, to multiplex digits or to
  charlieplex, gets each LED as bright as the share of time it was on. Every state that
  stood for 0.1 ms or longer counts, up to 32 of them in one drawn frame; a sketch that
  switches faster or more often than that gets the states in between lumped together.
- Infrared is light that is on or off for the whole bench: every receiver sees every remote
  and every IR LED, with no range, no direction and no daylight to disturb it. An IR LED
  sends while its pin carries a PWM of 30 to 60 kHz (IRremote, `tone()`, `ledcWrite()`); a
  carrier made by toggling the pin with `digitalWrite()` is not seen. The receiver puts the
  pulses on its pin with their real times, and IRremote reads the code out of the times the
  receiver measured, not by sampling the pin with a timer of its own. It knows NEC, Onkyo,
  Samsung, LG, JVC, Panasonic (Kaseikyo), Sony, RC5 and RC6 in both directions and raw
  times; the other protocols of the library and its universal pulse-distance decoder are
  left out.
- The RC522 is driven at the level of the MFRC522 library, not as SPI registers. Its tags
  are MIFARE Classic 1K with four-byte numbers: keys A and B, the access bits of every
  block, value blocks and the order of request, select, authenticate and halt are as on a
  real tag, a sector with broken access bits is locked for good, and what a sketch writes
  is saved with the bench. The encryption itself is not modelled, there is one tag on a
  reader at a time, and there are no Ultralight or NTAG tags.
- The LED strip and the LED matrix are driven at the level of Adafruit_NeoPixel, like the
  ring, not as timed bits. In a chain DOUT carries the data only: every link needs its own
  5 V and GND wires, and LEDs further down than the sketch sends data for go dark instead
  of keeping their last colour. The strip has one length, whatever its number of LEDs.
- The sound sensor gives the loudness as a level on AO, not the waveform, and DO switches
  at the threshold without hysteresis. The thermistor follows the plain B equation without
  self-heating or tolerance. The soil sensor is a level set by a slider. The magnet of the
  reed switch is near or away, and the tilt switch upright or tipped over: no distance, no
  angle, and turning the part on the bench does not tip it.
- Of the PCF8574 the A variant with its other addresses (0x38 to 0x3F) is left out. Of the
  ADS1115 the comparator and the ALRT pin are left out; its thresholds are stored only.
  An input sees the average of a PWM signal, and an open one reads about 0.
- The GPS receiver sends RMC, VTG, GGA, GSA and GLL once a second at 9600 baud and takes
  no commands: no `$GPGSV`, no UBX, no other rate, no PPS pin, always eight satellites. It
  has its first fix after three seconds instead of half a minute, and no backup battery.
- The multimeter measures DC: volts, amps and ohms with ranges it picks itself, and the
  average of a PWM signal. No AC, no diode test, no capacitance, no frequency, and no fuse
  to blow in the amps range.
- The L298N is two switches to the motor supply that lose about a volt each. With PWM on
  its pins the outputs switch with the pin. The solver has no inductors. A motor is the one
  exception, and only by its result: with a diode across it, or at an L298N, its current is
  the smoothed one a winding would give, without the ripple on top. A motor that is switched
  without a diode sees the full current in the on part of each cycle.
- Checked in Chromium and in WebKit, the engine of Safari, in both views, and in Firefox in
  the flat view, with a mouse, and with touch input as Chromium emulates it. Not checked:
  the 3D view in Firefox, and a phone or tablet in the hand. The search, find and replace,
  copy and paste, the saved benches, the picture of the bench and the parts that came with
  them (LED strip and matrix, the I2C expander and ADC, GPS, multimeter and the small
  sensors) were checked in Chromium only, and so were the tasks, the hardware timers, the
  flash, the time server and MQTT, the notes, the marking of what is joined, the wiring
  list, the additions to the serial monitor, the hover notes, Tidy, find in all files,
  conditional breakpoints and the watch list.
- Nothing leaves the page. Behind the router there is a time server and an MQTT broker and
  nothing else: no web site to fetch, no other port, no ping, and no TLS, so no HTTPS, no
  `WiFiClientSecure` and no MQTT on port 8883. There is one broker and one clock whatever
  the host name, and the broker is empty at every run. It speaks MQTT 3.1.1 without MQTT 5,
  user accounts (any name and password is taken), `$SYS` topics or WebSockets, and it hands
  QoS 2 on as QoS 1. PubSubClient publishes with QoS 0 only, as the real library does; other
  MQTT libraries are not bundled. The time server has the clock of the computer, without
  leap seconds, and the clock of a chip does not drift. A time zone is a POSIX text, not a
  name such as "Europe/Berlin", and `strftime()` writes English. There is no Bluetooth,
  Zigbee or Thread. The radio is modelled per frame, not per symbol: whether a frame arrives follows
  from signal, noise and interference through a loss curve, not from a demodulator. The
  bench is open air with no walls, WPA2 checks the password with a real four-message
  handshake but does not encrypt the bytes, and frames are neither aggregated nor split.
  The TCP has windows, slow start and retransmission timers, but no fast retransmit and no
  selective acknowledgements. Power save, WPA3, WPS, mesh and encrypted ESP-NOW are left out.
- The nRF24L01+ radio is simulated as whole packets, not as SPI bytes. There are no
  acknowledgement payloads, addresses are always five bytes, and its settings live in the
  sketch rather than in the module. Every kind of signal has the same smooth spectrum,
  scaled to its bandwidth, so how much two neighbouring channels disturb each other is an
  estimate and not the figure of a data sheet; a narrow nRF24L01+ signal inside a WiFi
  channel counts as noise with its whole power. A serial wire carries whole characters, not
  bits, so the Scope shows nothing moving on it. Boards take turns in steps of 100
  microseconds, so a pulse shorter than that can be missed by the board that listens. No
  board can be an I2C device for another.
- The boards differ in their pins, their pin names, their LED and their WiFi bands. The
  chips are not emulated beyond that, and waking from deep sleep by a pin only works on the two chips that have `ext0` (ESP32, S3).
- The ESP32-S3-DevKitC-1 is modelled as board revision v1.0, with the RGB LED on GPIO48 as
  the Arduino core expects. Revision v1.1 has it on GPIO38. Scripts in a page that the sketch serves are not
  run, and its images are left out.
- Tasks share the one clock of their board. The cores decide which tasks may run, and those
  take turns in slices of a millisecond, so two tasks that are busy at the same moment each
  run at half speed and a wait that follows can begin up to a millisecond late. Stacks and
  the heap are not counted: a stack that is too small overflows on the chip and does no harm
  here, and `xTaskCreate()` never fails for want of memory. The functions of a software
  timer, of a Ticker and of a WiFi event run in one go, and a call in them that would wait
  returns at once. There are no event groups, stream or message buffers, queue sets,
  `…Static` forms, `esp_timer` or light sleep. The idle watchdog watches the tasks a sketch
  made, not a `loop()` that spins, and its crash stops the sketch instead of restarting it
  over and over. A hardware timer counts up only, and an alarm faster than every 20 µs is
  slowed to that.
- The flash is a list of files and a block of bytes, not pages that wear: no real LittleFS
  or SPIFFS structures, so the room a file takes is an estimate, one partition size on every
  board, no other partition table and no FAT. A file opened with "w" loses its old contents
  at once, not when it is closed. A `double` stored with `EEPROM.put()` takes four bytes, as
  everywhere in a sketch here. Undo does not bring back the flash of a board that was
  removed.
- The debugger does not stop inside an interrupt handler, a timer alarm or a Ticker
  function. "Step out" of the function of a task runs on, because that function never
  returns.
- The circuit solver works out one moment at a time. Capacitors charge and discharge between
  those moments, but there are no inductors, and a capacitor sees a PWM pin as its average voltage
  (no ripple). The supply gives way under a load that lasts, but it has no short dips for a
  capacitor to smooth, for example at the moment a motor starts. Contact bounce, converter
  noise and fading are random, so two runs of one sketch are not alike to the microsecond. The
  signals on a data wire are not modelled bit by bit: a DHT22, a NeoPixel ring or an
  nRF24L01+ is simulated at the level of its library. A motor or relay coil that is switched
  off produces no voltage spike; the Problems tab reminds you of the diode a real one needs.

If a sketch works here, it is a good sign. It is not a guarantee for the real board.

## Credits

- [three.js](https://threejs.org/) 0.170 for the 3D view (MIT licence)
