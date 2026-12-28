// partdocs.js
// The data-sheet page for each part: what it is, how to wire it, a minimal sketch,
// and the mistakes people usually make with it. Shown in the Inspect tab.

(function (PG) {
'use strict';

const PART_DOCS = {
  esp32: {
    what: [
      'The ESP32 DevKit V1 is a small board built around the ESP32-WROOM-32 module: a dual-core 240 MHz processor with WiFi and Bluetooth, 4 MB of flash memory and 520 kB of RAM. The board adds a USB socket, a 3.3 V regulator, two buttons and two LEDs.',
      'The pins along both edges are how it talks to the outside world. Most of them are GPIOs (general purpose inputs/outputs). The silkscreen labels them D4, D18 and so on; in a sketch you use just the number.',
      'Click any pin on the board to see what it can do. The Pinout section of the Reference tab lists them all.',
    ],
    wiring: [
      ['3V3', '3.3 V out, for sensors, buttons and potentiometers'],
      ['VIN', '5 V from USB, for servos, HC-SR04, NeoPixels and the LCD'],
      ['GND', 'Ground. Every circuit returns here'],
      ['D2', 'Also drives the blue on-board LED'],
      ['D21 / D22', 'Default I2C pins: SDA and SCL'],
      ['D34, D35, VP, VN', 'Inputs only, and without internal pull-ups'],
    ],
    tips: [
      'All GPIOs work at 3.3 V. A 5 V signal on a GPIO can damage the chip.',
      'One pin can supply about 20 mA safely, 40 mA at the absolute limit. Anything bigger than an LED needs its own power.',
      'For analogRead() prefer GPIO32 to GPIO39. The other analog pins stop working while WiFi is on.',
      'GPIO6 to GPIO11 are connected to the flash chip inside the module and cannot be used. That is why they are missing from the header.',
      'The EN button resets the board. The BOOT button is wired to GPIO0 and reads LOW while pressed.',
      'The radio is 2.4 GHz only. A network that exists on 5 GHz alone is invisible to this board; the ESP32-C5 is the one that can join it.',
    ],
    example: 'blink',
  },

  esp32c5: {
    what: [
      'The ESP32-C5-DevKitC-1 is built around the ESP32-C5-WROOM-1 module: one 240 MHz RISC-V core with 8 MB of flash. What sets it apart is the radio. It is the first ESP32 with dual-band WiFi 6, so it joins networks on 2.4 GHz and on 5 GHz. It also has Bluetooth LE 5, Zigbee and Thread.',
      'The silkscreen prints the bare GPIO number next to each pin, and that is the number you use in a sketch. The numbers have nothing to do with those of the DevKit V1: there is no GPIO21 here, and GPIO2 is not an LED.',
      'The LED on the board is an addressable RGB LED. It has no on and off like a plain LED: a sketch sends it a colour with rgbLedWrite(RGB_BUILTIN, red, green, blue).',
      'Click any pin on the board to see what it can do. The Pinout section of the Reference tab lists them all.',
    ],
    wiring: [
      ['3V3', '3.3 V out, for sensors, buttons and potentiometers'],
      ['5V', '5 V from USB, for servos, HC-SR04, NeoPixels and the LCD'],
      ['G', 'Ground. Every circuit returns here'],
      ['0 / 1', 'Default I2C pins: SDA and SCL'],
      ['1 to 6', 'The analog inputs, A0 to A5'],
      ['27', 'Data line of the RGB LED on the board'],
      ['NC', 'Not connected to anything'],
    ],
    code: `// The colour shows which WiFi band the board joined on.

#include <WiFi.h>

void setup() {
  Serial.begin(115200);
  WiFi.mode(WIFI_STA);
  WiFi.setBandMode(WIFI_BAND_MODE_AUTO);   // or _2G_ONLY, _5G_ONLY
  WiFi.begin("Workbench", "password");

  while (WiFi.status() != WL_CONNECTED) {
    rgbLedWrite(RGB_BUILTIN, 40, 20, 0);   // orange: still looking
    delay(250);
    rgbLedWrite(RGB_BUILTIN, 0, 0, 0);
    delay(250);
  }

  if (WiFi.getBand() == WIFI_BAND_5G) {
    rgbLedWrite(RGB_BUILTIN, 0, 0, 60);    // blue: 5 GHz
  } else {
    rgbLedWrite(RGB_BUILTIN, 0, 60, 0);    // green: 2.4 GHz
  }
  Serial.print("Channel ");
  Serial.println(WiFi.channel());
}

void loop() {
}`,
    tips: [
      'All GPIOs work at 3.3 V. A 5 V signal on a GPIO can damage the chip.',
      '5 GHz is faster and far less crowded than 2.4 GHz, but it does not carry as far and gets through walls less well. The same access point arrives a few dB weaker on 5 GHz.',
      'In WIFI_BAND_MODE_AUTO the board here joins on 2.4 GHz when the access point offers both bands. Ask for 5 GHz with WiFi.setBandMode(WIFI_BAND_MODE_5G_ONLY), after WiFi.mode() and before WiFi.begin().',
      'There are no touch pins and no DAC. There is no ADC2 either, so every analog pin keeps working while WiFi is on.',
      'GPIO2, 3, 7, 25, 26, 27 and 28 are strapping pins. Outputs are fine there; avoid circuits that hold them at a level during reset.',
      'The RST button resets the board. The BOOT button is wired to GPIO28 and reads LOW while pressed.',
    ],
    example: 'bands',
  },

  esp32s3: {
    what: [
      'The ESP32-S3-DevKitC-1 is built around the ESP32-S3-WROOM-1 module: two 240 MHz cores, WiFi on 2.4 GHz, Bluetooth LE 5 and 8 MB of flash. It is the board to take when you run out of pins: 36 GPIOs reach the header, 20 of them are analog inputs and 14 are touch pins.',
      'The silkscreen prints the bare GPIO number next to each pin, and that is the number you use in a sketch. The numbers differ from the DevKit V1: there are no GPIO22 to GPIO34, and the default I2C pins are 8 and 9.',
      'The LED on the board is an addressable RGB LED. A sketch sends it a colour with rgbLedWrite(RGB_BUILTIN, red, green, blue).',
      'Click any pin on the board to see what it can do. The Pinout section of the Reference tab lists them all.',
    ],
    wiring: [
      ['3V3', '3.3 V out, for sensors, buttons and potentiometers'],
      ['5V', '5 V from USB, for servos, HC-SR04, NeoPixels and the LCD'],
      ['G', 'Ground. Every circuit returns here'],
      ['8 / 9', 'Default I2C pins: SDA and SCL'],
      ['1 to 10', 'Analog inputs that keep working while WiFi is on (ADC1)'],
      ['1 to 14', 'Touch pins T1 to T14'],
      ['48', 'Data line of the RGB LED on the board'],
    ],
    code: `// The RGB LED on the board walks through three colours.

void setup() {
}

void loop() {
  rgbLedWrite(RGB_BUILTIN, 60, 0, 0);   // red
  delay(500);
  rgbLedWrite(RGB_BUILTIN, 0, 60, 0);   // green
  delay(500);
  rgbLedWrite(RGB_BUILTIN, 0, 0, 60);   // blue
  delay(500);
}`,
    tips: [
      'All GPIOs work at 3.3 V. A 5 V signal on a GPIO can damage the chip.',
      'touchRead() works the other way round than on the classic ESP32: the number goes up when a finger is on the pad, from about 27000 to about 96000.',
      'There is no DAC. analogWrite() gives PWM on any output pin.',
      'The radio is 2.4 GHz only. A network that exists on 5 GHz alone is invisible to this board.',
      'This simulator models board revision v1.0, where the RGB LED is on GPIO48 as the Arduino core expects. On v1.1 boards it sits on GPIO38.',
      'The RST button resets the board. The BOOT button is wired to GPIO0 and reads LOW while pressed.',
    ],
    example: 'blink',
  },

  esp32c3: {
    what: [
      'The ESP32-C3-DevKitM-1 is built around the small ESP32-C3-MINI-1 module: one 160 MHz RISC-V core, WiFi on 2.4 GHz, Bluetooth LE 5 and 4 MB of flash. It is the cheap, low-power choice when a project needs a radio and only a handful of pins.',
      'Of its 30 header pins, 15 are GPIOs; the rest are ground and power. The silkscreen calls them IO0 to IO21, and in a sketch you use just the number.',
      'The LED on the board is an addressable RGB LED on GPIO8. A sketch sends it a colour with rgbLedWrite(RGB_BUILTIN, red, green, blue).',
      'Click any pin on the board to see what it can do. The Pinout section of the Reference tab lists them all.',
    ],
    wiring: [
      ['3V3', '3.3 V out, for sensors, buttons and potentiometers'],
      ['5V', '5 V from USB, for servos, HC-SR04, NeoPixels and the LCD'],
      ['GND', 'Ground. Every circuit returns here'],
      ['IO8 / IO9', 'Default I2C pins: SDA and SCL'],
      ['IO0 to IO4', 'The analog inputs, A0 to A4'],
      ['IO8', 'Also the data line of the RGB LED on the board'],
    ],
    code: `// The RGB LED on the board walks through three colours.

void setup() {
}

void loop() {
  rgbLedWrite(RGB_BUILTIN, 60, 0, 0);   // red
  delay(500);
  rgbLedWrite(RGB_BUILTIN, 0, 60, 0);   // green
  delay(500);
  rgbLedWrite(RGB_BUILTIN, 0, 0, 60);   // blue
  delay(500);
}`,
    tips: [
      'All GPIOs work at 3.3 V. A 5 V signal on a GPIO can damage the chip.',
      'There are no touch pins and no DAC.',
      'The default I2C pins, 8 and 9, are both strapping pins, and 8 is the LED as well. For a display it is calmer to pick two free pins: Wire.begin(6, 7).',
      'The radio is 2.4 GHz only. A network that exists on 5 GHz alone is invisible to this board.',
      'The RST button resets the board. The BOOT button is wired to GPIO9 and reads LOW while pressed.',
    ],
    example: 'blink',
  },

  esp32c6: {
    what: [
      'The ESP32-C6-DevKitC-1 is built around the ESP32-C6-WROOM-1 module: one 160 MHz RISC-V core with 8 MB of flash. Its radio speaks WiFi 6, Bluetooth LE 5, Zigbee and Thread, which makes it a common choice for smart-home devices. The WiFi is on 2.4 GHz only; the dual-band radio is what the ESP32-C5 adds.',
      'The silkscreen prints the bare GPIO number next to each pin, and that is the number you use in a sketch. The numbers differ from the DevKit V1: the default I2C pins are 23 (SDA) and 22 (SCL).',
      'The LED on the board is an addressable RGB LED on GPIO8. A sketch sends it a colour with rgbLedWrite(RGB_BUILTIN, red, green, blue).',
      'Click any pin on the board to see what it can do. The Pinout section of the Reference tab lists them all.',
    ],
    wiring: [
      ['3V3', '3.3 V out, for sensors, buttons and potentiometers'],
      ['5V', '5 V from USB, for servos, HC-SR04, NeoPixels and the LCD'],
      ['G', 'Ground. Every circuit returns here'],
      ['23 / 22', 'Default I2C pins: SDA and SCL'],
      ['0 to 6', 'The analog inputs, A0 to A6'],
      ['8', 'Data line of the RGB LED on the board'],
      ['NC', 'Not connected to anything'],
    ],
    code: `// The RGB LED on the board walks through three colours.

void setup() {
}

void loop() {
  rgbLedWrite(RGB_BUILTIN, 60, 0, 0);   // red
  delay(500);
  rgbLedWrite(RGB_BUILTIN, 0, 60, 0);   // green
  delay(500);
  rgbLedWrite(RGB_BUILTIN, 0, 0, 60);   // blue
  delay(500);
}`,
    tips: [
      'All GPIOs work at 3.3 V. A 5 V signal on a GPIO can damage the chip.',
      'There are no touch pins and no DAC. There is no ADC2 either, so every analog pin keeps working while WiFi is on.',
      'The radio is 2.4 GHz only. A network that exists on 5 GHz alone is invisible to this board.',
      'GPIO4, 5, 8, 9 and 15 are strapping pins. Outputs are fine there; avoid circuits that hold them at a level during reset.',
      'The RST button resets the board. The BOOT button is wired to GPIO9 and reads LOW while pressed.',
    ],
    example: 'blink',
  },

  breadboard: {
    what: [
      'A breadboard lets you build circuits without soldering. Metal clips under the holes grip component legs and join them together.',
      'In the two middle blocks, the five holes of each numbered column (a to e, and f to j) are connected. The gap in the middle separates the two blocks, so a button or chip can straddle it.',
      'The long rows at the top and bottom, marked with a red and a blue line, are power rails. Each rail is connected along its whole length. They are meant for 3.3 V or 5 V (red) and ground (blue).',
      'Hover over any hole to see which holes it is joined to.',
    ],
    wiring: [
      ['Red rail (+)', 'Usually 3V3 or VIN, fed by one wire from the board'],
      ['Blue rail (−)', 'Usually GND, fed by one wire from the board'],
      ['a to e', 'Five joined holes per column, upper block'],
      ['f to j', 'Five joined holes per column, lower block'],
    ],
    tips: [
      'Two legs of the same part in the same column are shorted together. A resistor or LED must span different columns.',
      'The rails are not connected to anything by themselves. Run a wire from the board to each rail you use.',
      'Parts snap into the holes. Drag the breadboard and everything plugged into it comes along.',
      'The top rails and the bottom rails are four separate strips.',
    ],
    example: 'led',
  },

  led: {
    what: [
      'A light-emitting diode. It lights when current flows through it from the anode (longer leg) to the cathode (shorter leg, next to the flat edge of the lens).',
      'An LED does not limit its own current. Above its forward voltage it conducts almost freely, so it must always have a resistor in series.',
      'Different colours need different voltages: about 1.8 V for red, 2.0 V for yellow and green, and 2.8 V or more for blue and white. With a 3.3 V supply that leaves little room for blue and white, so they glow more faintly with the same resistor.',
    ],
    wiring: [
      ['Anode (+)', 'Through a 220 Ω resistor to a GPIO'],
      ['Cathode (−)', 'GND'],
    ],
    code: `const int LED_PIN = 4;

void setup() {
  pinMode(LED_PIN, OUTPUT);
}

void loop() {
  digitalWrite(LED_PIN, HIGH);
  delay(500);
  digitalWrite(LED_PIN, LOW);
  delay(500);
}`,
    tips: [
      'Resistor value: R = (3.3 V − forward voltage) ÷ current. For a red LED at 7 mA: (3.3 − 1.8) ÷ 0.007 ≈ 220 Ω.',
      'The resistor can sit on either side of the LED. The current through both is the same.',
      'An LED that stays dark is usually the wrong way round. Rotate it twice with R.',
      'For brightness control use analogWrite(pin, 0..255).',
    ],
    example: 'led',
  },

  rgbled: {
    what: [
      'Three LEDs (red, green and blue) in one housing. This is the common-cathode type: the three share one negative leg, the longest one.',
      'Driving the three colours with PWM mixes them. Red and green give yellow, all three give white.',
    ],
    wiring: [
      ['R', 'Through 220 Ω to a GPIO'],
      ['Common (−)', 'GND. The longest leg'],
      ['G', 'Through 220 Ω to a GPIO'],
      ['B', 'Through 220 Ω to a GPIO'],
    ],
    code: `const int R_PIN = 19, G_PIN = 18, B_PIN = 5;

void setColor(int r, int g, int b) {
  analogWrite(R_PIN, r);
  analogWrite(G_PIN, g);
  analogWrite(B_PIN, b);
}

void setup() {}

void loop() {
  setColor(255, 0, 0);   delay(500);
  setColor(0, 255, 0);   delay(500);
  setColor(0, 0, 255);   delay(500);
}`,
    tips: [
      'Each colour needs its own resistor. One shared resistor on the common leg makes the colours influence each other.',
      'Green and blue need more voltage than red, so on 3.3 V they are weaker. Smaller resistors for those two balance the mix.',
      'A common-anode RGB LED looks identical but works the other way round: common leg to 3V3 and the logic inverted.',
    ],
    example: 'rgb',
  },

  resistor: {
    what: [
      'A resistor opposes the flow of current. Ohm’s law ties the three quantities together: voltage = current × resistance.',
      'Its two jobs in beginner circuits are limiting current (in front of an LED) and dividing a voltage (two resistors in series, with the tap in the middle).',
      'The coloured bands encode the value. On a four-band resistor the first two bands are digits, the third is the number of zeros, and the gold band means 5 % tolerance. Red, red, brown is 2, 2 and one zero: 220 Ω.',
    ],
    wiring: [
      ['Lead 1', 'Either side. Resistors have no polarity'],
      ['Lead 2', 'The other side'],
    ],
    tips: [
      '220 Ω or 330 Ω for LEDs on 3.3 V.',
      '10 kΩ for pull-ups, pull-downs and as the fixed half of a sensor divider.',
      '1 kΩ plus 2 kΩ divides a 5 V signal down to 3.3 V.',
      'Band colours: black 0, brown 1, red 2, orange 3, yellow 4, green 5, blue 6, violet 7, grey 8, white 9.',
      'Power turned into heat is P = I² × R. A standard resistor handles a quarter of a watt.',
    ],
    example: 'led',
  },

  capacitor: {
    what: [
      'A capacitor stores electric charge. A ceramic one holds little of it, between a nanofarad and a microfarad, takes it up and gives it back within microseconds, and has no polarity.',
      'Its usual place is right next to the supply pins of a chip or a module, between VCC and GND, where it evens out the short dips that switching causes. 100 nF is the standard value for that.',
      'Behind a resistor it slows a signal down. The voltage across it follows with the time constant R × C: 100 kΩ and 1 µF make a tenth of a second.',
      'The three digits printed on it are the value in picofarads: two digits and a number of zeros. 104 is 10 and four zeros, 100 000 pF, which is 100 nF.',
    ],
    wiring: [
      ['Lead 1', 'Either side. A ceramic capacitor has no polarity'],
      ['Lead 2', 'The other side'],
      ['As a bypass', 'From the supply pin of a module straight to GND, as close to the module as it gets'],
    ],
    tips: [
      'It blocks a steady voltage: once it is charged, no current flows through it any more.',
      'After one time constant R × C it has covered 63 % of the way, after five it is as good as there.',
      'A PWM pin counts with its average here. The capacitor shows the smoothed voltage, not the ripple a real one leaves on top of it.',
      'The supply rails on this bench have no dips, so a bypass capacitor changes nothing here. On a real board it does.',
      'It is rated for 50 V, far more than anything on this bench.',
    ],
    example: 'smooth',
  },

  elcap: {
    what: [
      'An electrolytic capacitor stores a lot of charge in a small can: microfarads, up to thousands of them. That is enough to keep an LED alight for a moment, to smooth a pulsing voltage, or to carry a servo or a ring of NeoPixels over the instant in which they ask for more than the supply gives.',
      'It has a polarity. The longer leg is plus, and the light stripe with the minus signs runs down the can on the side of the other leg. The wrong way round it heats up and bursts.',
      'It charges and discharges through whatever resistance is in the way, with the time constant R × C: 10 kΩ and 100 µF make one second.',
    ],
    wiring: [
      ['Plus (longer leg)', 'To the more positive side'],
      ['Minus (stripe)', 'Towards GND'],
      ['Across a supply', 'Plus to VIN or 3V3, minus to GND, next to the part that draws the current'],
    ],
    tips: [
      'Empty, it looks like a short circuit for a moment. A large one straight on a GPIO asks for more than the pin should give: put a resistor in between.',
      'After one time constant R × C it has covered 63 % of the way, after five it is as good as there.',
      'It keeps its charge when the board is reset, and loses it only through the circuit around it. Compile starts with every capacitor empty.',
      'Rated for 16 V. More than that, or more than a volt the wrong way round, and it bursts after a moment.',
      'A PWM pin counts with its average here. The capacitor shows the smoothed voltage, not the ripple a real one leaves on top of it.',
      'The supply rails on this bench have no dips, so a capacitor across them changes nothing here. On a real board with servos or NeoPixels it prevents resets.',
    ],
    example: 'afterglow',
  },

  button: {
    what: [
      'A momentary push button, also called a tactile switch. It connects its two sides only while it is held down.',
      'It has four legs, but they are two pairs. The legs facing each other across the body are joined inside, which lets the button bridge the gap of a breadboard.',
      'Press and hold it with the mouse while the simulation runs.',
    ],
    wiring: [
      ['Side 1', 'A GPIO configured as INPUT_PULLUP'],
      ['Side 2', 'GND'],
    ],
    code: `const int BUTTON_PIN = 15;

void setup() {
  Serial.begin(115200);
  pinMode(BUTTON_PIN, INPUT_PULLUP);
}

void loop() {
  if (digitalRead(BUTTON_PIN) == LOW) {   // LOW = pressed
    Serial.println("pressed");
  }
  delay(50);
}`,
    tips: [
      'With INPUT_PULLUP no external resistor is needed, and the pin reads LOW when pressed.',
      'Plain INPUT without a pull resistor leaves the pin floating while the button is open. It then reads random values.',
      'GPIO34 to GPIO39 have no internal pull-ups. A button there needs an external 10 kΩ resistor.',
      'Real buttons bounce: one press can register several times within a few milliseconds. Ignore changes that follow each other within about 50 ms.',
    ],
    example: 'button',
  },

  slide: {
    what: [
      'A slide switch stays in the position you leave it in. The middle pin (common) is connected to the left pin or to the right pin, depending on the slider.',
      'Click the switch on the bench to flip it.',
    ],
    wiring: [
      ['Throw 1', 'GND, or leave empty'],
      ['Common', 'A GPIO configured as INPUT_PULLUP'],
      ['Throw 2', 'Leave empty, or 3V3'],
    ],
    code: `const int SWITCH_PIN = 15;

void setup() {
  pinMode(SWITCH_PIN, INPUT_PULLUP);
  pinMode(2, OUTPUT);
}

void loop() {
  // LOW while the slider connects the pin to GND.
  digitalWrite(2, digitalRead(SWITCH_PIN) == LOW);
}`,
    tips: [
      'Wired between 3V3 and GND with the common pin on a GPIO, the pin is always driven and needs no pull resistor.',
      'It can also switch a small load directly, for example sit in series with an LED.',
    ],
    example: 'button',
  },

  pot: {
    what: [
      'A potentiometer is a resistor with a third, movable contact. Turning the knob slides that contact (the wiper) along the resistive track.',
      'With the two ends on 3.3 V and GND, the wiper delivers any voltage in between. That makes it the simplest analog input there is.',
      'Drag the knob on the bench, or use the slider in the bar above the bench.',
    ],
    wiring: [
      ['End 1', 'GND'],
      ['Wiper (middle)', 'An ADC pin, for example GPIO34'],
      ['End 2', '3V3'],
    ],
    code: `const int POT_PIN = 34;

void setup() {
  Serial.begin(115200);
}

void loop() {
  int raw = analogRead(POT_PIN);         // 0 ... 4095
  float volts = raw * 3.3 / 4095.0;
  Serial.println(volts);
  delay(200);
}`,
    tips: [
      'The ESP32 ADC has 12 bits: 0 to 4095. Uno tutorials assume 1023.',
      'Use 3V3 for the top end, never VIN. A wiper at 5 V would exceed what the pin tolerates.',
      'Swapping the two outer pins reverses the direction of the knob.',
      'Use map(raw, 0, 4095, low, high) to convert the reading to the range you need.',
    ],
    example: 'pot',
  },

  ldr: {
    what: [
      'A photoresistor, or light-dependent resistor. Its resistance is around 1 MΩ in darkness and drops to roughly 1 kΩ in bright light.',
      'A GPIO cannot measure resistance, only voltage. Put the LDR in series with a fixed 10 kΩ resistor between 3V3 and GND and measure the point where they meet.',
      'Set the light level with the slider in the bar above the bench.',
    ],
    wiring: [
      ['Lead 1', '3V3'],
      ['Lead 2', 'An ADC pin, and through 10 kΩ to GND'],
    ],
    code: `const int LDR_PIN = 34;

void setup() {
  Serial.begin(115200);
}

void loop() {
  int level = analogRead(LDR_PIN);   // higher = brighter
  Serial.println(level);
  delay(300);
}`,
    tips: [
      'With the LDR on the 3V3 side the reading rises with the light. Swap LDR and resistor and it falls instead.',
      'The fixed resistor sets the sensitive range. 10 kΩ suits indoor light; use 1 kΩ for bright sunlight.',
      'Use two thresholds (hysteresis) when switching something, otherwise it flickers near the threshold.',
    ],
    example: 'ldr',
  },

  buzzer: {
    what: [
      'A piezo buzzer turns an electrical signal into sound with a ceramic disc that bends under voltage.',
      'A passive buzzer needs an alternating signal and plays whatever frequency you send with tone(). An active buzzer contains its own oscillator and beeps at one fixed pitch whenever it gets a steady voltage.',
      'Sound in the browser has to be switched on with the speaker button in the toolbar.',
    ],
    wiring: [
      ['Plus (+)', 'A GPIO'],
      ['Minus (−)', 'GND'],
    ],
    code: `const int BUZZER_PIN = 18;

void setup() {}

void loop() {
  tone(BUZZER_PIN, 440);     // A4
  delay(300);
  tone(BUZZER_PIN, 880);     // one octave up
  delay(300);
  noTone(BUZZER_PIN);
  delay(1000);
}`,
    tips: [
      'tone(pin, frequency, duration) stops by itself after the duration in milliseconds.',
      'Human hearing is most sensitive around 2 to 4 kHz, which is why alarms use those frequencies.',
      'The constants NOTE_C4, NOTE_A4 and so on are available for melodies.',
      'A piezo draws very little current, so it can be connected to a GPIO directly.',
    ],
    example: 'buzzer',
  },

  servo: {
    what: [
      'A hobby servo contains a motor, gears, a position sensor and a controller. You send it an angle between 0° and 180° and it moves its arm there and holds it.',
      'The angle is encoded in the width of a pulse that repeats 50 times per second: about 0.5 ms for 0° and 2.4 ms for 180°. The Servo library takes care of that.',
    ],
    wiring: [
      ['GND (brown)', 'GND'],
      ['V+ (red)', 'VIN (5 V)'],
      ['Signal (orange)', 'Any output-capable GPIO'],
    ],
    code: `#include <ESP32Servo.h>

Servo myServo;

void setup() {
  myServo.attach(18);
}

void loop() {
  myServo.write(0);
  delay(1000);
  myServo.write(180);
  delay(1000);
}`,
    tips: [
      'Power the servo from VIN, not from 3V3 and never from a GPIO. A moving servo draws hundreds of milliamps.',
      'On real hardware, more than one small servo needs a separate 5 V supply, with its ground joined to the ESP32 ground.',
      'write() returns at once. The arm needs about 0.3 s for a full swing.',
      'The signal is 3.3 V, which every hobby servo accepts.',
    ],
    example: 'servo',
  },

  dht22: {
    what: [
      'A combined temperature and humidity sensor with a digital output. It measures −40 to 80 °C within about half a degree and 0 to 100 % relative humidity.',
      'It sends its readings as a timed stream of bits on a single wire. The DHT library decodes it.',
      'Set the conditions the sensor is exposed to with the sliders in the bar above the bench.',
    ],
    wiring: [
      ['VCC', '3V3'],
      ['DATA', 'Any GPIO'],
      ['NC', 'Not connected'],
      ['GND', 'GND'],
    ],
    code: `#include <DHT.h>

DHT dht(4, DHT22);

void setup() {
  Serial.begin(115200);
  dht.begin();
}

void loop() {
  delay(2000);
  float t = dht.readTemperature();
  float h = dht.readHumidity();
  if (isnan(t) || isnan(h)) {
    Serial.println("Reading failed");
    return;
  }
  Serial.print(t);
  Serial.print(" C, ");
  Serial.print(h);
  Serial.println(" %");
}`,
    tips: [
      'The sensor delivers a new reading only every two seconds.',
      'A failed reading returns NaN. Always test with isnan() before using the value.',
      'A bare DHT22 needs a 10 kΩ pull-up from DATA to VCC. Breakout boards and this simulated part have it built in.',
      'The cheaper DHT11 uses the same code with DHT11 as the type. It only resolves whole degrees.',
    ],
    example: 'dht',
  },

  hcsr04: {
    what: [
      'An ultrasonic distance sensor. One of the two “eyes” sends a burst of 40 kHz sound, the other listens for the echo. The range is about 2 cm to 4 m.',
      'A 10 µs pulse on TRIG starts a measurement. ECHO then stays HIGH for exactly as long as the sound was in the air.',
      'Set the distance to the obstacle with the slider in the bar above the bench.',
    ],
    wiring: [
      ['VCC', 'VIN (5 V)'],
      ['TRIG', 'A GPIO, directly'],
      ['ECHO', 'Through 1 kΩ to a GPIO, and from that GPIO through 2 kΩ to GND'],
      ['GND', 'GND'],
    ],
    code: `const int TRIG = 5, ECHO = 18;

void setup() {
  Serial.begin(115200);
  pinMode(TRIG, OUTPUT);
  pinMode(ECHO, INPUT);
}

void loop() {
  digitalWrite(TRIG, LOW);
  delayMicroseconds(2);
  digitalWrite(TRIG, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG, LOW);

  long us = pulseIn(ECHO, HIGH, 30000);
  float cm = us * 0.0343 / 2;
  Serial.println(cm);
  delay(300);
}`,
    tips: [
      'ECHO is a 5 V signal. The 1 kΩ / 2 kΩ divider brings it down to 3.3 V. Without it the pin is overstressed.',
      'Sound travels 0.0343 cm per microsecond. Divide by two because it goes there and back.',
      'pulseIn() returns 0 when no echo arrives within the timeout.',
      'Wait at least 60 ms between measurements so old echoes die away.',
    ],
    example: 'ultrasonic',
  },

  pir: {
    what: [
      'A passive infrared motion sensor (HC-SR501). It reacts to the heat radiated by people and animals moving through its field of view.',
      'Its output is a plain digital signal: HIGH while it sees motion and for a couple of seconds afterwards, LOW otherwise.',
      'Press and hold the white dome on the bench to simulate movement.',
    ],
    wiring: [
      ['VCC', 'VIN (5 V)'],
      ['OUT', 'Any GPIO, directly'],
      ['GND', 'GND'],
    ],
    code: `const int PIR_PIN = 19;

void setup() {
  Serial.begin(115200);
  pinMode(PIR_PIN, INPUT);
}

void loop() {
  if (digitalRead(PIR_PIN) == HIGH) {
    Serial.println("Motion!");
  }
  delay(200);
}`,
    tips: [
      'The module needs 5 V, but its output is 3.3 V and safe for a GPIO.',
      'A real module needs up to a minute after power-up to settle and may trigger falsely during that time.',
      'It detects changes, not presence. Someone sitting perfectly still becomes invisible.',
      'An interrupt on RISING is a good fit for catching the start of a movement.',
    ],
    example: 'pir',
  },

  touch: {
    what: [
      'A bare copper pad. The ESP32 can measure the capacitance on ten of its pins, and a finger near the pad changes it measurably.',
      'Press and hold the pad on the bench to touch it.',
    ],
    wiring: [
      ['Pad', 'A touch-capable GPIO: 4, 2, 15, 13, 12, 14, 27, 33 or 32'],
    ],
    code: `const int TOUCH_PIN = 4;   // T0

void setup() {
  Serial.begin(115200);
}

void loop() {
  int value = touchRead(TOUCH_PIN);
  Serial.println(value);         // drops when touched
  delay(200);
}`,
    tips: [
      'No pinMode() is needed. touchRead() configures the pin.',
      'The value falls when touched. Print it first, then pick a threshold between the two levels.',
      'Anything conductive works as a pad: foil, a coin, a piece of fruit.',
      'A touch pin can also wake the chip from deep sleep on real hardware.',
    ],
    example: 'touch',
  },

  neopixel: {
    what: [
      'A ring of WS2812 LEDs, sold by Adafruit as NeoPixels. Every LED contains its own controller, and all of them are chained on one data wire.',
      'The sketch sets a colour for each pixel in memory and then sends everything at once with show().',
    ],
    wiring: [
      ['GND', 'GND'],
      ['5V', 'VIN (5 V)'],
      ['DIN', 'Any output-capable GPIO'],
    ],
    code: `#include <Adafruit_NeoPixel.h>

Adafruit_NeoPixel ring(12, 5, NEO_GRB + NEO_KHZ800);

void setup() {
  ring.begin();
  ring.setBrightness(50);
}

void loop() {
  for (int i = 0; i < 12; i++) {
    ring.clear();
    ring.setPixelColor(i, ring.Color(0, 150, 255));
    ring.show();
    delay(60);
  }
}`,
    tips: [
      'Nothing changes on the LEDs until you call show().',
      'One pixel at full white draws about 60 mA. Twelve at full brightness are more than a USB port should supply through the board, so keep setBrightness() low.',
      'On real hardware a 330 Ω resistor in the data line and a large capacitor across the supply protect the first pixel.',
      'The number of pixels in the sketch must match the ring. Change the ring size in the bar above the bench.',
    ],
    example: 'neopixel',
  },

  lcd1602: {
    what: [
      'A liquid-crystal display with 2 lines of 16 characters. Each character is a 5 × 8 dot matrix.',
      'A small adapter board on the back (a PCF8574) converts the display’s many control lines to I2C, so it needs only two signal wires.',
    ],
    wiring: [
      ['GND', 'GND'],
      ['VCC', 'VIN (5 V)'],
      ['SDA', 'GPIO21'],
      ['SCL', 'GPIO22'],
    ],
    code: `#include <LiquidCrystal_I2C.h>

LiquidCrystal_I2C lcd(0x27, 16, 2);

void setup() {
  lcd.init();
  lcd.backlight();
  lcd.setCursor(0, 0);
  lcd.print("Hello, ESP32!");
}

void loop() {
  lcd.setCursor(0, 1);
  lcd.print(millis() / 1000);
  lcd.print(" s");
  delay(250);
}`,
    tips: [
      'setCursor(column, row) counts from 0 and takes the column first.',
      'The usual addresses are 0x27 and 0x3F. If the display stays blank, run an I2C scanner.',
      'Old text stays until it is overwritten. Print trailing spaces or call lcd.clear().',
      'On real hardware, a blank display with the backlight on usually means the contrast trimmer on the back needs turning.',
      'createChar() defines up to eight custom characters.',
    ],
    example: 'lcd',
  },

  oled: {
    what: [
      'A 0.96 inch graphic display with 128 × 64 pixels, driven by an SSD1306 controller over I2C. Every pixel is its own light source, so contrast is excellent and no backlight is needed.',
      'You draw into a buffer in memory with the Adafruit GFX functions and then send the whole picture with display().',
    ],
    wiring: [
      ['GND', 'GND'],
      ['VCC', '3V3'],
      ['SCL', 'GPIO22'],
      ['SDA', 'GPIO21'],
    ],
    code: `#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>

Adafruit_SSD1306 display(128, 64, &Wire, -1);

void setup() {
  display.begin(SSD1306_SWITCHCAPVCC, 0x3C);
  display.clearDisplay();
  display.setTextSize(2);
  display.setTextColor(SSD1306_WHITE);
  display.setCursor(10, 8);
  display.print("Hello!");
  display.drawRect(0, 0, 128, 64, SSD1306_WHITE);
  display.display();
}

void loop() {}`,
    tips: [
      'Nothing appears until display.display() is called.',
      'Call setTextColor(SSD1306_WHITE) before printing, or the text is drawn in black on black.',
      'The origin (0, 0) is the top-left corner and y grows downwards.',
      'Text size 1 gives 21 × 8 characters, size 2 gives 10 × 4.',
      'The usual address is 0x3C. Some modules use 0x3D.',
    ],
    example: 'oled',
  },

  joystick: {
    what: [
      'A thumb stick as found on game controllers (KY-023). Under the stick sit two potentiometers at right angles, one for left and right and one for up and down, and a push button that closes when the stick is pressed down.',
      'Each axis gives a voltage between GND and the supply: about half of it with the stick in the middle.',
      'Drag the stick on the bench to tilt it. Hold its centre to press the button.',
    ],
    wiring: [
      ['GND', 'GND'],
      ['+5V', '3V3, not 5 V'],
      ['VRx', 'An ADC pin, GPIO32 to GPIO39'],
      ['VRy', 'Another ADC pin'],
      ['SW', 'Any GPIO with INPUT_PULLUP'],
    ],
    code: `const int X_PIN = 34;
const int Y_PIN = 35;
const int SW_PIN = 25;

void setup() {
  Serial.begin(115200);
  pinMode(SW_PIN, INPUT_PULLUP);
}

void loop() {
  int x = analogRead(X_PIN);     // 0 ... 4095, about 2048 in the middle
  int y = analogRead(Y_PIN);
  bool pressed = digitalRead(SW_PIN) == LOW;
  Serial.printf("x=%d y=%d %s\n", x, y, pressed ? "pressed" : "");
  delay(100);
}`,
    tips: [
      'The pin is labelled +5V, but the outputs reach whatever voltage it gets. Feed it 3.3 V so they stay inside the range of the ADC.',
      'A real stick does not rest at exactly 2048. Treat a band around the middle as "no movement".',
      'SW has no resistor of its own. Without INPUT_PULLUP the pin floats while the stick is not pressed.',
      'Which way counts up depends on how the module is turned. Here right and towards the pins give the higher numbers.',
    ],
    example: 'joystick',
  },
  npn: {
    what: [
      'A bipolar transistor of the NPN kind (2N2222). A small current into its base lets a current about 150 times larger flow from collector to emitter. A GPIO can deliver the small one, so the transistor lets a pin switch loads that are too big for it.',
      'As a switch it sits between the load and GND: the load hangs on the positive supply, the collector takes its other end, the emitter goes to GND.',
      'With the flat side towards you the legs are emitter, base, collector.',
    ],
    wiring: [
      ['Emitter', 'GND'],
      ['Base', 'A GPIO, through a resistor of about 1 kΩ'],
      ['Collector', 'The minus side of the load; its plus side goes to the supply'],
    ],
    code: `const int SWITCH_PIN = 4;

void setup() {
  pinMode(SWITCH_PIN, OUTPUT);
}

void loop() {
  digitalWrite(SWITCH_PIN, HIGH);   // load on
  delay(1000);
  digitalWrite(SWITCH_PIN, LOW);    // load off
  delay(1000);
}`,
    tips: [
      'Never connect the base straight to a GPIO. Base to emitter is a diode: without a resistor it pulls as much current as the pin can give.',
      'The base current times about 150 is the most the collector can carry. With 1 kΩ on a 3.3 V pin that is 2.6 mA at the base, enough for some 400 mA. A motor that starts with more needs a smaller resistor, 470 Ω for example.',
      'The load may run on a higher voltage than the board, as long as the grounds are joined.',
      'A 2N2222 is good for 600 mA and gets warm well before that. For more, take the MOSFET.',
      'A motor or a relay coil needs a diode across it, or the spike it produces when switched off destroys the transistor.',
      'analogWrite() on the base pin dims or slows the load.',
    ],
    example: 'motor',
  },
  pnp: {
    what: [
      'A bipolar transistor of the PNP kind (2N3906), the mirror image of the NPN: it conducts from emitter to collector while a small current flows out of its base.',
      'As a switch it sits between the positive supply and the load: emitter to the supply, collector to the load, the other end of the load to GND. LOW at the base switches it on, HIGH switches it off.',
      'With the flat side towards you the legs are emitter, base, collector.',
    ],
    wiring: [
      ['Emitter', '3V3'],
      ['Base', 'A GPIO, through a resistor of about 1 kΩ'],
      ['Collector', 'The plus side of the load; its minus side goes to GND'],
    ],
    code: `const int SWITCH_PIN = 4;

void setup() {
  pinMode(SWITCH_PIN, OUTPUT);
  digitalWrite(SWITCH_PIN, HIGH);   // HIGH means off
}

void loop() {
  digitalWrite(SWITCH_PIN, LOW);    // load on
  delay(1000);
  digitalWrite(SWITCH_PIN, HIGH);   // load off
  delay(1000);
}`,
    tips: [
      'The logic is upside down: LOW is on.',
      'A GPIO can only switch a PNP off when the emitter is on 3.3 V. With the emitter on 5 V, a HIGH pin is still 1.7 V below it, and the transistor stays on.',
      'To switch the plus side of a 5 V or 12 V load, let an NPN pull the base of the PNP down, with a resistor from base to emitter.',
      'The 2N3906 carries 200 mA at most.',
      'Use it where the load must keep its connection to GND, for example a sensor that is to be switched off completely.',
    ],
  },
  nmos: {
    what: [
      'A power MOSFET of the N-channel, logic-level kind (IRLZ44N). The voltage at its gate decides whether current can pass from drain to source. The gate takes no current, so a GPIO drives it directly.',
      'Fully on, it has a resistance of a few hundredths of an ohm and switches several amperes without getting warm. It sits between the load and GND, like an NPN transistor.',
      'With the writing towards you the legs are gate, drain, source. The metal tab is joined to the drain.',
    ],
    wiring: [
      ['Gate', 'A GPIO, and 10 kΩ from the gate to GND'],
      ['Drain', 'The minus side of the load; its plus side goes to the supply'],
      ['Source', 'GND'],
    ],
    code: `const int GATE_PIN = 4;

void setup() {
  pinMode(GATE_PIN, OUTPUT);
}

void loop() {
  for (int duty = 0; duty <= 255; duty += 5) {
    analogWrite(GATE_PIN, duty);    // the load gets more and more
    delay(40);
  }
  analogWrite(GATE_PIN, 0);
  delay(1000);
}`,
    tips: [
      'It has to be a logic-level type. An ordinary power MOSFET such as the IRF540 wants 10 V at its gate and only half opens at 3.3 V.',
      'The 10 kΩ from gate to GND keeps the load off while the board starts and its pins are still inputs.',
      'Inside every power MOSFET is a diode from source to drain. Wired the wrong way round, it conducts all the time.',
      'A MOSFET that is only half on has a large resistance and turns the current into heat. The Inspect tab shows the gate voltage and the temperature.',
      'The supply of the load and the board need a common ground.',
      'A motor or a relay coil needs a diode across it.',
    ],
    example: 'mosfet',
  },
  diode: {
    what: [
      'A rectifier diode (1N4007). Current passes from the anode to the cathode and is blocked the other way. The silver ring marks the cathode.',
      'While it conducts, about 0.7 V are lost across it.',
      'Its most common job on a bench like this one is to sit across a motor or a relay coil and take the voltage spike the coil produces when it is switched off.',
    ],
    wiring: [
      ['Anode', 'Where the current comes from'],
      ['Cathode (ring)', 'Where the current goes'],
      ['Across a motor', 'Ring towards the plus side of the motor, so it blocks in normal running'],
    ],
    tips: [
      'Across a coil the diode is wired "backwards" on purpose: it only conducts for the moment after switching off.',
      'In series with a supply it protects against a battery put in the wrong way round, at the price of 0.7 V.',
      'It is built for 1 A. More than that makes it hot.',
      'It is not an LED: it gives no light and needs no series resistor of its own, but it does not limit the current either.',
    ],
    example: 'motor',
  },
  motor: {
    what: [
      'A small DC motor for 3 to 6 V, the kind found in toys. The higher the voltage across it, the faster it turns; swapping the two wires reverses it.',
      'It draws about 60 mA running free, more with a load on its shaft, and several hundred milliamps at the moment it starts or when it is held. That is far more than a GPIO can give, so a transistor has to switch it.',
      'The slider in the bar above the bench puts a load on the shaft.',
    ],
    wiring: [
      ['Plus (red)', 'VIN (5 V) or the plus pole of a battery pack'],
      ['Minus (black)', 'The collector of an NPN transistor or the drain of a MOSFET'],
      ['Across both', 'A diode, ring towards plus'],
    ],
    code: `const int MOTOR_PIN = 4;   // to the base resistor of the transistor

void setup() {}

void loop() {
  analogWrite(MOTOR_PIN, 255);   // full speed
  delay(2000);
  analogWrite(MOTOR_PIN, 120);   // slower
  delay(2000);
  analogWrite(MOTOR_PIN, 0);     // stop
  delay(2000);
}`,
    tips: [
      'Never wire a motor to a GPIO, not even a small one.',
      'The diode across the motor is not optional on real hardware. The simulator does not model the spike it catches, but reminds you when it is missing.',
      'With PWM below a certain duty cycle the motor only hums and does not start: it needs more current to get going than to keep going.',
      'A motor on the 5 V of the USB port disturbs the board when it starts. A battery pack of its own is the better supply; join its minus pole to GND.',
      'One transistor switches the motor in one direction. To reverse it from a sketch you need four of them, an H-bridge.',
    ],
    example: 'motor',
  },
  relay: {
    what: [
      'A relay is a switch moved by an electromagnet. The module carries the relay, a transistor that drives its coil, and a diode across the coil, so a GPIO can control it directly.',
      'The contact side has nothing to do with the board electrically: COM rests on NC and goes over to NO while the relay is on. What you switch with it may have its own supply and its own voltage.',
      'The lid of the relay on the bench shows where the contact rests.',
    ],
    wiring: [
      ['VCC', 'VIN (5 V)'],
      ['GND', 'GND'],
      ['IN', 'Any output-capable GPIO'],
      ['COM', 'One side of the circuit to switch'],
      ['NO', 'The other side, to close the circuit while the relay is on'],
      ['NC', 'Instead of NO, to open the circuit while the relay is on'],
    ],
    code: `const int RELAY_PIN = 4;

void setup() {
  pinMode(RELAY_PIN, OUTPUT);
}

void loop() {
  digitalWrite(RELAY_PIN, HIGH);   // contact goes over to NO
  delay(2000);
  digitalWrite(RELAY_PIN, LOW);    // back to NC
  delay(2000);
}`,
    tips: [
      'Modules come in two kinds: some switch on with HIGH at IN, some with LOW. The setting in the bar above the bench chooses which one this is.',
      'The coil needs 5 V and about 70 mA. On 3.3 V the relay does not pull.',
      'A relay is slow and wears out: it is for switching something now and then, not for dimming. Never drive it with PWM.',
      'A real relay clicks, and its contacts bounce for a few milliseconds.',
      'Mains voltage on the screw terminals is a job for someone trained to do it, not for a breadboard.',
    ],
    example: 'relay',
  },
  battery: {
    what: [
      'A holder with AA cells, 1.5 V each: a supply that is independent of the USB port. Use it for motors and other loads that draw more than the board should deliver, or that need another voltage.',
      'Cells have an internal resistance, so the voltage at the poles drops a little while current flows.',
    ],
    wiring: [
      ['Plus (red)', 'The plus side of the load'],
      ['Minus (black)', 'GND of the board, and the transistor that switches the load'],
    ],
    tips: [
      'Join the minus pole to GND whenever a transistor on a GPIO switches the battery\'s load. Without a common ground the transistor has no reference.',
      'Never join the plus pole to 3V3, to VIN or to a GPIO.',
      'A circuit switched by a relay is the exception: it can stay completely separate from the board.',
      'A short circuit across a battery pack delivers several amperes and heats cells and wires.',
      'The cells here never run empty.',
    ],
    example: 'mosfet',
  },
  nrf24: {
    what: [
      'A radio module for the 2.4 GHz band, built around the nRF24L01+ chip. Two of them, each on a board of its own, send each other packets of up to 32 bytes. It is not WiFi and not Bluetooth: the two modules only talk to each other.',
      'The board talks to the module over the SPI bus, and the RF24 library does that part. A sketch sets an address, then either listens or sends.',
      'A packet only arrives when both radios use the same address, channel, data rate and packet length, and the receiver is listening.',
      'How far it gets follows from where the two modules lie on the bench. The transmit power is 0 dBm at RF24_PA_MAX and 6 dB less with every step down to RF24_PA_MIN; the receiver needs -82 dBm at 2 Mbit/s, -85 dBm at 1 Mbit/s and -94 dBm at 250 kbit/s. With one centimetre on the bench standing for one metre, that is about 8 m at the lowest power and 1 Mbit/s, about 30 m at the highest, and about 50 m at the highest power and 250 kbit/s.',
      'Channel n is 2400 + n MHz, and a signal is 1 MHz wide (2 MHz at 2 Mbit/s). WiFi uses the same band: WiFi channel 1 covers about 2401 to 2423 MHz, channel 6 2426 to 2448 MHz, channel 11 2451 to 2473 MHz. Channels from 84 up are above all of them.',
    ],
    wiring: [
      ['GND', 'GND'],
      ['VCC', '3V3, never 5 V'],
      ['CE', 'Any output-capable GPIO, for example GPIO4'],
      ['CSN', 'Any output-capable GPIO, for example GPIO5'],
      ['SCK', 'SCK (GPIO18 on the DevKit V1)'],
      ['MOSI', 'MOSI (GPIO23 on the DevKit V1)'],
      ['MISO', 'MISO (GPIO19 on the DevKit V1)'],
      ['IRQ', 'Optional: goes LOW while a received packet waits'],
    ],
    code: `#include <SPI.h>
#include <RF24.h>

RF24 radio(4, 5);                    // CE, CSN
const byte address[6] = "00001";     // the same on both boards

void setup() {
  Serial.begin(115200);
  if (!radio.begin()) Serial.println("No radio found");
  radio.openWritingPipe(address);
  radio.stopListening();             // this one sends
}

void loop() {
  int value = analogRead(34);
  bool arrived = radio.write(&value, sizeof(value));
  Serial.println(arrived ? "sent" : "no answer");
  delay(500);
}

// The receiver:
//   radio.openReadingPipe(0, address);
//   radio.startListening();
//   if (radio.available()) { int value; radio.read(&value, sizeof(value)); }`,
    tips: [
      'The chip runs on 3.3 V and is destroyed by 5 V on VCC. Its signal pins do tolerate 5 V, which does not matter on an ESP32.',
      'The header has two rows and does not fit a breadboard: both pins of each pair would land in the same strip. Use a wire for each pin.',
      'Real modules are sensitive to a weak supply. A capacitor of 10 µF across VCC and GND, close to the module, cures most "it sends nothing" cases.',
      'write() waits for an acknowledgement from the receiver and returns false when none came, after up to 15 repeats. setRetries(wait, count) sets how many, and how long the radio waits for each acknowledgement.',
      'The acknowledgement travels back with the transmit power of the receiver. A receiver on RF24_PA_MIN can hear a sender on RF24_PA_MAX that never hears its answer.',
      'Sender and receiver must use the same type for the value: an int sent is an int read.',
      'One radio cannot send and listen at once. To answer, call stopListening(), write(), then startListening() again.',
      'The Air view of the Network tab lists every module with its channel and power, the distance between them and the level they hear each other at. testRPD() tells a sketch whether a channel is in use.',
    ],
    example: 'radio',
  },
  router: {
    what: [
      'A WiFi router with its own power supply: it needs no wires. Boards join its network with WiFi.begin(name, password), get an address from it, and reach each other through it.',
      'It is a radio on the bench like the boards are. The signal a board gets depends on how far away the router lies; drag one of the two and WiFi.RSSI() follows. How many metres a centimetre of the bench stands for is set in the Network tab.',
      'The computer whose browser the Network tab is hangs on the router by cable, so a page served by a board on this network opens there.',
    ],
    wiring: [
      ['Name', 'The SSID a sketch passes to WiFi.begin(), letter for letter'],
      ['Password', 'WPA2 with 8 to 63 characters, or empty for an open network'],
      ['Band', '2.4 GHz, 5 GHz or both. Only the ESP32-C5 hears 5 GHz'],
      ['Channel', '1 to 13 on 2.4 GHz. Neighbouring channels overlap; 1, 6 and 11 do not'],
      ['Addresses', '192.168.1.1 for the first router, 192.168.2.1 for the second. Boards get 192.168.1.100 and up'],
    ],
    code: `#include <WiFi.h>

const char *ssid = "Workbench";       // the name of the router
const char *password = "soldering";   // and its password

void setup() {
  Serial.begin(115200);
  WiFi.begin(ssid, password);
  while (WiFi.status() != WL_CONNECTED) {
    delay(250);
    Serial.print(".");
  }
  Serial.println();
  Serial.print("Address: ");
  Serial.println(WiFi.localIP());
}

void loop() {
  Serial.print("Signal: ");
  Serial.print(WiFi.RSSI());
  Serial.println(" dBm");
  delay(1000);
}`,
    tips: [
      'Changing the name, the password or the channel sends every station away, as on a real router. The boards find the network again on their own if the sketch still fits.',
      'Switched off, it simply falls silent. A board notices after six seconds without a beacon and reports WL_CONNECTION_LOST.',
      'The router knows the boards by their host name, so http://esp32-A1B2C4/ works in the Network tab, and WiFi.hostByName() in a sketch.',
      'Two routers on the same channel share the air: each waits while the other sends. On neighbouring channels they disturb each other instead.',
      'There is no internet behind it. Addresses outside the bench do not answer.',
    ],
    example: 'wifi',
  },
};

PG.partdocs = { PART_DOCS };
})(globalThis.PG = globalThis.PG || {});
