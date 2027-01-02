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
      'Buttons bounce, and this one does too: one press can register several times within a few milliseconds. Ignore changes that follow each other within about 50 ms. The Inspect tab can switch the bouncing off.',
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

  ntc: {
    what: [
      'A thermistor: a resistor that changes with temperature. This one is an NTC, so its resistance falls as it gets warmer. It has 10 kΩ at 25 °C, about 33 kΩ at 0 °C and about 0.7 kΩ at 100 °C.',
      'A GPIO measures voltage, not resistance. Put the thermistor in series with a fixed 10 kΩ resistor between 3V3 and GND and measure the point where they meet.',
      'Set the temperature with the slider in the bar above the bench.',
    ],
    wiring: [
      ['Lead 1', '3V3'],
      ['Lead 2', 'An ADC pin, and through 10 kΩ to GND'],
    ],
    code: `const int NTC_PIN = 34;
const float R_FIXED = 10000.0;   // the resistor between the pin and GND
const float R_25 = 10000.0;      // the thermistor at 25 degrees
const float BETA = 3950.0;       // how steeply it changes, from its data sheet

void setup() {
  Serial.begin(115200);
}

void loop() {
  float volts = analogReadMilliVolts(NTC_PIN) / 1000.0;
  if (volts > 0.01) {
    float ohms = R_FIXED * (3.3 - volts) / volts;
    float kelvin = 1.0 / (1.0 / 298.15 + log(ohms / R_25) / BETA);
    Serial.print(kelvin - 273.15, 1);
    Serial.println(" C");
  }
  delay(500);
}`,
    tips: [
      'The curve is not a straight line. The formula with BETA follows it to about a degree between 0 and 100 °C; map() does not.',
      'The divider is most sensitive where the thermistor has about the resistance of the fixed resistor, here around 25 °C.',
      'With the thermistor on the 3V3 side the voltage at the pin rises with the temperature. Swap the two and it falls instead.',
      'The legs have no polarity.',
    ],
    example: 'ntc',
  },

  soil: {
    what: [
      'A capacitive soil moisture sensor. The blade is one plate of a capacitor and the soil around it the other side: the wetter the soil, the larger the capacitance, and the lower the voltage at AOUT.',
      'Nothing of it touches the soil as bare metal, so it does not corrode the way the cheaper probes with two bare prongs do.',
      'AOUT gives about 2.5 V in dry air and about 1.0 V in water. Set the moisture with the slider in the bar above the bench.',
    ],
    wiring: [
      ['GND', 'GND'],
      ['VCC', '3V3'],
      ['AOUT', 'An ADC pin, for example GPIO34'],
    ],
    code: `const int SOIL_PIN = 34;
const int DRY = 3190;   // the reading in dry air
const int WET = 1160;   // the reading in a glass of water

void setup() {
  Serial.begin(115200);
}

void loop() {
  int raw = analogRead(SOIL_PIN);
  int percent = constrain(map(raw, DRY, WET, 0, 100), 0, 100);
  Serial.print(raw);
  Serial.print("  ");
  Serial.print(percent);
  Serial.println(" %");
  delay(1000);
}`,
    tips: [
      'The reading falls as the soil gets wetter. That is the wrong way round for a percentage, which is why map() gets the dry value first.',
      'No two of these sensors read alike. Note the reading in dry air and in a glass of water and put the two numbers into the sketch.',
      'The board has a regulator for 3.3 V, so it also runs on 5 V and AOUT still stays below 3.3 V.',
      'On a real one the electronics above the line must stay dry. Here nothing can get wet.',
    ],
    example: 'soil',
  },

  reed: {
    what: [
      'A reed switch: two springy metal blades in a glass tube that a magnet pulls together. Take the magnet away and they spring apart again.',
      'It is the usual door and window contact: the switch on the frame, the magnet on the door.',
      'Click the switch on the bench to bring the magnet near or to take it away.',
    ],
    wiring: [
      ['Lead 1', 'A GPIO configured as INPUT_PULLUP'],
      ['Lead 2', 'GND'],
    ],
    code: `const int REED_PIN = 15;

void setup() {
  Serial.begin(115200);
  pinMode(REED_PIN, INPUT_PULLUP);
}

void loop() {
  // LOW while the magnet holds the contact closed.
  bool closed = digitalRead(REED_PIN) == LOW;
  Serial.println(closed ? "magnet near" : "magnet away");
  delay(300);
}`,
    tips: [
      'The blades bounce when they meet, as the contact of a push button does. Wait a few milliseconds before you believe a change, or count with care.',
      'The legs have no polarity. Bend them well away from the glass on a real one: the seal cracks easily.',
      'It needs no supply of its own, so it suits a board that sleeps and is woken by a pin.',
    ],
    example: 'reed',
  },

  tilt: {
    what: [
      'A tilt switch: a metal ball in a small can. While the can stands upright the ball rests on the two contacts at the bottom and joins them. Tip the can over and the ball rolls away.',
      'Click the switch on the bench to tip it over or to set it upright again.',
    ],
    wiring: [
      ['Leg 1', 'A GPIO configured as INPUT_PULLUP'],
      ['Leg 2', 'GND'],
    ],
    code: `const int TILT_PIN = 15;

void setup() {
  Serial.begin(115200);
  pinMode(TILT_PIN, INPUT_PULLUP);
}

void loop() {
  // LOW while the ball rests on the contacts.
  bool upright = digitalRead(TILT_PIN) == LOW;
  Serial.println(upright ? "upright" : "tipped over");
  delay(300);
}`,
    tips: [
      'A rolling ball is a poor contact. It rattles for many milliseconds whenever the can moves, far longer than a push button bounces, so ask twice before you act on a change.',
      'It tells upright from tipped over and nothing in between. For an angle take the MPU6050.',
      'The legs have no polarity.',
    ],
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

  strip: {
    what: [
      'A strip of WS2812B LEDs: the LEDs of the NeoPixel ring in a straight line. Every LED contains its own controller, takes the first colour that arrives for itself and passes the rest on to the next one.',
      'Choose 8, 16 or 30 LEDs in the bar above the bench. The strip keeps its length and the LEDs move closer together.',
      'DOUT at the far end carries on whatever data is left over. Wire it to the DIN of a second strip or of a matrix, and the sketch addresses both as one long row.',
    ],
    wiring: [
      ['GND', 'GND'],
      ['5V', 'VIN (5 V)'],
      ['DIN', 'Any output-capable GPIO'],
      ['DOUT', 'DIN of the next strip or matrix, or nothing'],
    ],
    code: `#include <Adafruit_NeoPixel.h>

const int NUM_LEDS = 16;
Adafruit_NeoPixel strip(NUM_LEDS, 13, NEO_GRB + NEO_KHZ800);

void setup() {
  strip.begin();
  strip.setBrightness(40);
}

void loop() {
  for (int i = 0; i < NUM_LEDS; i++) {
    strip.clear();
    strip.setPixelColor(i, strip.Color(255, 80, 0));
    strip.show();
    delay(40);
  }
}`,
    tips: [
      'Nothing changes on the LEDs until you call show().',
      'One LED at full white draws about 60 mA, so thirty of them ask for 1.8 A. The USB port behind the board gives about 1 A: the voltage gives way and the Problems tab says so. Keep setBrightness() low.',
      'The number of LEDs in the sketch has to cover the whole chain. A strip of 16 followed by a matrix is 16 + 64 = 80, and the matrix starts at pixel 16.',
      'Every part of a chain needs its own wires to 5V and GND. Only the data goes through DOUT.',
    ],
    example: 'strip',
  },

  neomatrix: {
    what: [
      'Sixty-four WS2812B LEDs in eight rows of eight, all on one data wire. To the sketch it is a strip of 64 LEDs: which of them is where on the panel is something the sketch works out.',
      'Pixel 0 is at the top left. With "Row by row" every row runs from left to right, so the LED in row y and column x has the number y * 8 + x. With "Zigzag" every second row runs back from right to left, as on the flexible panels. The thin line on the panel shows the way the data takes.',
      'DOUT passes the data on to a further panel or strip.',
    ],
    wiring: [
      ['GND', 'GND'],
      ['5V', 'VIN (5 V)'],
      ['DIN', 'Any output-capable GPIO'],
      ['DOUT', 'DIN of the next panel or strip, or nothing'],
    ],
    code: `#include <Adafruit_NeoPixel.h>

Adafruit_NeoPixel panel(64, 13, NEO_GRB + NEO_KHZ800);

// The number of the LED in column x and row y, for a panel wired row by row.
int led(int x, int y) {
  return y * 8 + x;
}

void setup() {
  panel.begin();
  panel.setBrightness(20);
  for (int i = 0; i < 8; i++) {
    panel.setPixelColor(led(i, i), panel.Color(0, 120, 255));
    panel.setPixelColor(led(7 - i, i), panel.Color(255, 60, 0));
  }
  panel.show();
}

void loop() {
}`,
    tips: [
      'For a zigzag panel the helper turns every second row around: return y % 2 ? y * 8 + 7 - x : y * 8 + x;',
      'Sixty-four LEDs at full white ask for almost 4 A, four times what the USB port behind the board gives. With setBrightness(20) and a picture that leaves most LEDs dark it stays within that.',
      'Nothing changes on the LEDs until you call show().',
    ],
    example: 'neomatrix',
  },

  mic: {
    what: [
      'A small microphone with an amplifier and a comparator on one board, the kind sold as KY-037 or KY-038.',
      'AO is a voltage that follows how loud it is: close to 0 V in silence, close to the supply voltage for a loud noise. It is the loudness and not the sound wave itself, so there is nothing to record.',
      'DO is HIGH while the sound is louder than the threshold, and the LED next to it lights up. On a real module the blue trimmer sets the threshold; here it is a slider in the bar above the bench.',
      'The other slider sets how loud it is around the module. Hold the mouse on the microphone for a clap.',
    ],
    wiring: [
      ['AO', 'An analog input, for example GPIO34'],
      ['G', 'GND'],
      ['+', '3V3'],
      ['DO', 'Any GPIO'],
    ],
    code: `const int SOUND_PIN = 27;     // DO of the module

bool lampOn = false;
bool wasLoud = false;

void setup() {
  pinMode(SOUND_PIN, INPUT);
  pinMode(LED_BUILTIN, OUTPUT);
}

void loop() {
  bool loud = digitalRead(SOUND_PIN) == HIGH;
  if (loud && !wasLoud) {        // a noise has just begun
    lampOn = !lampOn;
    digitalWrite(LED_BUILTIN, lampOn);
  }
  wasLoud = loud;
  delay(5);
}`,
    tips: [
      'Power the module from 3V3. On 5 V both outputs reach 5 V, and that is too much for a GPIO.',
      'A clap is short. A loop that looks at DO only now and then misses it: look often, or use attachInterrupt().',
      'On a real KY-037 the AO pin carries the sound wave around a resting level, and a sketch measures how far it swings within a few milliseconds. Here AO already is that loudness.',
    ],
    example: 'clap',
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

  mpu6050: {
    what: [
      'A GY-521 module with an MPU6050: an accelerometer and a gyroscope with three axes each, on the I2C bus at address 0x68.',
      'The accelerometer feels every push, and at rest that is gravity alone: 1 g pointing down. Which of its three axes feels how much of it tells how the module is tilted. The gyroscope does not know any angle; it reads how fast the module is turning at this moment, in degrees a second.',
      'The three sliders in the bar above the bench tilt and turn the module. While a slider moves, the gyroscope reads the speed of that movement. Hold the mouse on the chip to shake the module.',
    ],
    wiring: [
      ['VCC', '3V3'],
      ['GND', 'GND'],
      ['SCL', 'GPIO22'],
      ['SDA', 'GPIO21'],
      ['AD0', 'Open for address 0x68, to 3V3 for 0x69'],
      ['INT', 'Open, or any GPIO for the motion interrupt'],
    ],
    code: `#include <Adafruit_MPU6050.h>
#include <Adafruit_Sensor.h>

Adafruit_MPU6050 mpu;

void setup() {
  Serial.begin(115200);
  if (!mpu.begin()) {
    Serial.println("MPU6050 not found");
    while (true) { delay(1000); }
  }
}

void loop() {
  sensors_event_t a, g, temp;
  mpu.getEvent(&a, &g, &temp);

  float roll = atan2(a.acceleration.y, a.acceleration.z) * RAD_TO_DEG;
  Serial.print("Roll: ");
  Serial.println(roll, 1);
  delay(200);
}`,
    tips: [
      'Acceleration comes in m/s² (9.81 is 1 g), rotation in radians a second. Multiply by RAD_TO_DEG for degrees.',
      'An angle from the accelerometer is only right while the module is at rest. An angle summed up from the gyroscope drifts away within minutes. Real projects mix the two.',
      'The DS3231 clock has the same address, 0x68. To use both on one bus, wire AD0 to 3V3 and call mpu.begin(0x69).',
      'The chip can also be read without a library, register by register over Wire: it sleeps after power-up until 0 is written to register 0x6B.',
    ],
    example: 'gyro',
  },

  bme280: {
    what: [
      'A weather sensor from Bosch on a small breakout board: temperature, relative humidity and air pressure over the I2C bus.',
      'The pressure is fine enough to tell a difference in height of about a metre, so the same chip is used as an altimeter.',
      'Set what it measures with the sliders in the bar above the bench.',
    ],
    wiring: [
      ['VIN', '3V3'],
      ['GND', 'GND'],
      ['SCL', 'GPIO22'],
      ['SDA', 'GPIO21'],
    ],
    code: `#include <Adafruit_Sensor.h>
#include <Adafruit_BME280.h>

Adafruit_BME280 bme;

void setup() {
  Serial.begin(115200);
  if (!bme.begin(0x76)) {
    Serial.println("BME280 not found");
    while (true) { delay(1000); }
  }
}

void loop() {
  Serial.print(bme.readTemperature(), 1);
  Serial.print(" C  ");
  Serial.print(bme.readHumidity(), 0);
  Serial.print(" %  ");
  Serial.print(bme.readPressure() / 100.0, 1);
  Serial.println(" hPa");
  delay(2000);
}`,
    tips: [
      'bme.begin() without a number looks at 0x77, and most of these modules are at 0x76. The address of the part is in the bar above the bench.',
      'This module has no voltage regulator. On 5 V the chip is destroyed.',
      'readPressure() returns pascals. Weather reports use hPa, which is a hundred times as much.',
      'readAltitude() needs the pressure at sea level at this moment. With the average of 1013.25 hPa the height is off by 8 m for every hPa the weather differs.',
    ],
    example: 'weather',
  },

  ds3231: {
    what: [
      'A real-time clock. The DS3231 counts seconds, minutes, hours, the day and the date on a crystal of its own that is corrected for temperature, so it is off by about a minute a year.',
      'With a CR2032 coin cell in the holder it goes on counting while the board is reset, reprogrammed or switched off. An ESP32 alone forgets the time at every reset.',
      'The SQW pin can tick once a second or go LOW when one of the two alarms is due. It can only pull down, so the GPIO that listens needs a pull-up.',
    ],
    wiring: [
      ['VCC', '3V3'],
      ['GND', 'GND'],
      ['SCL', 'GPIO22'],
      ['SDA', 'GPIO21'],
      ['SQW', 'Open, or any GPIO with INPUT_PULLUP'],
      ['32K', 'Open'],
    ],
    code: `#include <RTClib.h>

RTC_DS3231 rtc;

void setup() {
  Serial.begin(115200);
  if (!rtc.begin()) {
    Serial.println("DS3231 not found");
    while (true) { delay(1000); }
  }
  if (rtc.lostPower()) {
    rtc.adjust(DateTime(F(__DATE__), F(__TIME__)));
  }
}

void loop() {
  DateTime now = rtc.now();
  Serial.println(now.timestamp());
  delay(1000);
}`,
    tips: [
      'Set the clock only when rtc.lostPower() says so. A sketch that calls adjust() at every start puts the clock back to the time of compiling at every reset.',
      'Take the coin cell out in the bar above the bench to see what happens without it: the time is lost with the next Compile.',
      'To work with a time, turn it into seconds: DateTime later(now.unixtime() + 3600); is one hour on.',
      'The MPU6050 has the same address, 0x68. Its AD0 pin moves it to 0x69.',
    ],
    example: 'clock',
  },

  keypad: {
    what: [
      'Sixteen keys on a foil, in four rows and four columns. It has no chip in it: under every key a row line crosses a column line, and pressing the key joins the two.',
      'That is why eight wires are enough for sixteen keys. The Keypad library pulls one column LOW after the other and looks which row follows it down.',
      'Hold a key with the mouse to press it. Two keys can be held one after the other on a touch screen.',
    ],
    wiring: [
      ['R1 to R4', 'Four GPIOs, the rows from top to bottom'],
      ['C1 to C4', 'Four more GPIOs, the columns from left to right'],
    ],
    code: `#include <Keypad.h>

const byte ROWS = 4;
const byte COLS = 4;

char keys[ROWS][COLS] = {
  {'1', '2', '3', 'A'},
  {'4', '5', '6', 'B'},
  {'7', '8', '9', 'C'},
  {'*', '0', '#', 'D'}
};
byte rowPins[ROWS] = {13, 12, 14, 27};
byte colPins[COLS] = {26, 25, 33, 32};

Keypad keypad = Keypad(makeKeymap(keys), rowPins, colPins, ROWS, COLS);

void setup() {
  Serial.begin(115200);
}

void loop() {
  char key = keypad.getKey();
  if (key) Serial.println(key);
}`,
    tips: [
      'getKey() returns a key once, at the moment it goes down, and 0 the rest of the time. It does not wait: call it in every loop.',
      'It needs no resistors. The library switches on the pull-ups of the row pins itself.',
      'The row pins must be able to pull up: GPIO34 to GPIO39 of the DevKit V1 are inputs without pull-ups and only work for nothing here.',
      'A long delay() in loop() makes the keypad miss short presses, because nobody looks at the pins meanwhile.',
      'Without the library a key is read like a button: one column pin as OUTPUT and LOW, the row pins as INPUT_PULLUP, and the row that reads LOW has its key in that column pressed.',
      'waitForKey() stops the sketch until a key is pressed. keypad.getState() tells PRESSED, HOLD and RELEASED apart.',
    ],
    example: 'keypad',
  },

  sevenseg: {
    what: [
      'One digit made of eight LEDs: seven bars called A to G and a decimal point, DP. A is the top bar, the others follow clockwise, G is the bar in the middle.',
      'All eight LEDs share one leg. In a common-cathode digit that is the minus side, so the common leg goes to GND and a segment lights while its pin is HIGH. A common-anode digit is the other way round: common leg to 3V3, and LOW lights a segment. Which kind this one is can be set in the bar above the bench.',
      'There is no chip inside. Each segment is an LED like any other and needs a series resistor of its own.',
    ],
    wiring: [
      ['A to G, DP', 'Each through 220 Ω to a GPIO of its own'],
      ['COM (either one)', 'GND for a common cathode, 3V3 for a common anode'],
    ],
    code: `//                       A   B   C   D  E  F   G
const int SEG_PINS[7] = {22, 23, 15, 5, 4, 21, 19};

// bit 0 is segment A, bit 6 is G
const byte DIGITS[10] = {
  0b0111111, 0b0000110, 0b1011011, 0b1001111, 0b1100110,
  0b1101101, 0b1111101, 0b0000111, 0b1111111, 0b1101111
};

void show(int digit) {
  for (int s = 0; s < 7; s++) {
    digitalWrite(SEG_PINS[s], bitRead(DIGITS[digit], s));
  }
}

void setup() {
  for (int s = 0; s < 7; s++) pinMode(SEG_PINS[s], OUTPUT);
}

void loop() {
  for (int n = 0; n <= 9; n++) {
    show(n);
    delay(700);
  }
}`,
    tips: [
      'The two legs in the middle, top and bottom, are the same common leg. One of them is enough.',
      'One resistor in the common leg instead of seven looks like a saving, but then the digit 1 is much brighter than the 8: the segments have to share the current.',
      'With all eight on, the digit draws about 50 mA at 220 Ω. That is fine spread over eight pins.',
      'For a common anode, write !bitRead(...) or swap HIGH and LOW: there a pin that is LOW lets the current through.',
      'Without a resistor a segment burns out, just as a single LED does.',
      'Four digits need twelve pins and a sketch that lights them in turn. The 4-digit display with a TM1637 does that with two wires.',
    ],
    example: 'segments',
  },

  tm1637: {
    what: [
      'Four 7-segment digits with a colon in the middle, on a board with a TM1637 chip. The chip keeps the 28 segments lit by itself; a sketch only tells it what to show.',
      'It takes two wires, CLK and DIO, and any two GPIOs do. The way they talk looks like I2C but is not: the display has no address and is not found by an I2C scan.',
      'The TM1637Display library shows numbers, with or without leading zeros, and single segments for letters and signs.',
    ],
    wiring: [
      ['CLK', 'Any GPIO'],
      ['DIO', 'Any GPIO'],
      ['VCC', '3V3'],
      ['GND', 'GND'],
    ],
    code: `#include <TM1637Display.h>

TM1637Display display(18, 19);          // CLK, DIO

void setup() {
  display.setBrightness(5);             // 0 to 7
  display.showNumberDec(42);            // "  42"
  delay(2000);
  display.showNumberDecEx(1230, 0b01000000, true);   // "12:30"
}

void loop() {
}`,
    tips: [
      'showNumberDec(n) clears nothing by itself but overwrites all four places, so a shorter number leaves no old digits behind.',
      'The colon belongs to the second digit: 0b01000000 as the second argument of showNumberDecEx() switches it on.',
      'showNumberDec(7, true) shows 0007. Without true the places in front stay dark.',
      'Numbers from −999 to 9999 fit. Anything else does not fit on four digits.',
      'setSegments() takes one byte for each digit, made of SEG_A to SEG_G, for anything that is not a number: SEG_A | SEG_D | SEG_E | SEG_F is a C.',
      'setBrightness() only counts with the next thing that is shown. setBrightness(7, false) followed by a new number switches the display off.',
      'The module also runs on 5 V, but then its pull-up resistors lift CLK and DIO to 5 V, which the GPIOs of an ESP32 are not made for.',
    ],
    example: 'stopwatch',
  },

  stepper: {
    what: [
      'A small geared stepper motor, the 28BYJ-48, with its ULN2003 driver board. A stepper does not simply run: it has four coils, and each time the next one is switched on the rotor moves on by one small, exact step. A sketch that counts its steps knows where the shaft is.',
      'A gearbox of 64 to 1 sits behind the rotor. With the Stepper library one turn of the shaft is 2048 steps.',
      'The driver board is there because a coil draws about 100 mA, far more than a GPIO gives. Its four LEDs show which coils are on.',
    ],
    wiring: [
      ['IN1 to IN4', 'Four GPIOs'],
      ['+', 'VIN (5 V)'],
      ['−', 'GND'],
    ],
    code: `#include <Stepper.h>

const int STEPS_PER_TURN = 2048;

// IN1, IN3, IN2, IN4: the two in the middle change places
Stepper motor(STEPS_PER_TURN, 13, 14, 12, 27);

void setup() {
  motor.setSpeed(10);                   // turns a minute
}

void loop() {
  motor.step(STEPS_PER_TURN / 4);       // a quarter turn
  delay(1000);
  motor.step(-STEPS_PER_TURN / 4);      // and back
  delay(1000);
}`,
    tips: [
      'The order of the pins in Stepper(...) is IN1, IN3, IN2, IN4. In the plain order 1, 2, 3, 4 two coils pull against each other, and the motor hums and twitches instead of turning.',
      'It is slow: about 15 turns a minute is all it manages. Told to go faster it loses steps, stutters, and no longer ends up where the sketch thinks it is.',
      'step() only returns once the motor has arrived. A whole turn at setSpeed(10) holds the sketch for six seconds.',
      'AccelStepper is the library for a sketch that has other things to do meanwhile: AccelStepper motor(AccelStepper::HALF4WIRE, in1, in3, in2, in4), then setMaxSpeed(1000), setAcceleration(400), moveTo(position), and motor.run() in every loop(). It also brings the motor up to speed gently instead of at once.',
      'Call setSpeed() before the first step().',
      'After step() the last two coils stay on and hold the shaft, drawing about 200 mA for as long as it stands. Writing all four pins LOW lets go of it and saves the current.',
      'A stepper does not know where it is after a reset. A machine that needs to know drives it against a switch once at the start.',
      'The motor needs 5 V. On 3V3 it is too weak to move.',
      'Without the library: switch the coils on in the order IN1, IN2, IN3, IN4, two neighbours at a time, with at least 2 ms between two steps.',
    ],
    example: 'stepper',
  },

  ds18b20: {
    what: [
      'A digital thermometer in the housing of a transistor. It measures −55 to 125 °C, within half a degree between −10 and 85 °C, in steps of 0.0625 °C.',
      'It talks over a single data wire, the 1-Wire bus. Every DS18B20 has a 64-bit address of its own burnt in, so many of them can share that one wire and one GPIO.',
      'Set the temperature around the sensor with the slider in the bar above the bench.',
    ],
    wiring: [
      ['GND', 'GND'],
      ['DQ', 'Any GPIO, and through 4.7 kΩ to 3V3'],
      ['VDD', '3V3'],
    ],
    code: `#include <OneWire.h>
#include <DallasTemperature.h>

OneWire oneWire(4);
DallasTemperature sensors(&oneWire);

void setup() {
  Serial.begin(115200);
  sensors.begin();
}

void loop() {
  sensors.requestTemperatures();
  float celsius = sensors.getTempCByIndex(0);
  if (celsius == DEVICE_DISCONNECTED_C) {
    Serial.println("No sensor answers");
  } else {
    Serial.println(celsius);
  }
  delay(1000);
}`,
    tips: [
      'The resistor of 4.7 kΩ from the data wire to 3V3 is not optional. Nobody on a 1-Wire bus drives the line HIGH; without the resistor it never gets there and no sensor is found. One resistor serves all sensors on the wire.',
      'With the flat side towards you and the legs down, they are GND, DQ, VDD from left to right. Put in the wrong way round it gets hot and is destroyed.',
      'A measurement takes 750 ms, and requestTemperatures() waits that long. setResolution(9) brings it down to 94 ms, in steps of half a degree.',
      '−127 means that the sensor did not answer. 85 is what the chip holds after power-on, before it has measured anything: reading without requestTemperatures() gives that.',
      'getTempCByIndex(0) is the first sensor found, in the order of their addresses, not of their places on the wire. To know which is which, keep the addresses: getAddress() fetches one, getTempC(address) asks that sensor.',
      'setWaitForConversion(false) makes requestTemperatures() return at once. The sketch then has to come back for the value 750 ms later.',
      'The real chip can also live without its VDD leg, on the current of the data line alone. This bench does not do that: give it all three wires.',
    ],
    example: 'onewire',
  },

  sdcard: {
    what: [
      'A slot for a microSD card with the six pins of the SPI bus. A sketch keeps files on the card with the SD library: it opens them by name, writes to them with print() and println() as to Serial, and reads them back.',
      'What is on the card outlasts a reset, power off and a new sketch. The files are listed further up on this page, whether a sketch runs or not: each can be looked at and saved to this computer, and files from this computer can be put on the card.',
      'The card can be pulled out and pushed in with the switch in the bar above the bench, while the sketch runs.',
    ],
    wiring: [
      ['CS', 'GPIO5'],
      ['SCK', 'GPIO18'],
      ['MOSI', 'GPIO23'],
      ['MISO', 'GPIO19'],
      ['VCC', '3V3'],
      ['GND', 'GND'],
    ],
    code: `#include <SPI.h>
#include <SD.h>

void setup() {
  Serial.begin(115200);
  if (!SD.begin(5)) {                   // the CS pin
    Serial.println("No card found");
    return;
  }

  File file = SD.open("/hello.txt", FILE_WRITE);
  file.println("Hello, card");
  file.close();

  file = SD.open("/hello.txt");
  while (file.available()) {
    Serial.write(file.read());
  }
  file.close();
}

void loop() {
}`,
    tips: [
      'On an ESP32 the name of a file starts with a slash: "/log.txt", not "log.txt".',
      'FILE_WRITE starts the file again from nothing. FILE_APPEND adds to its end, which is what a logger wants. Without a second argument the file is opened for reading.',
      'Nothing is safely on the card before close() or flush(). Open, write, close for every entry is slower but survives the plug being pulled.',
      'A file that could not be opened is false: test it with if (!file).',
      'SCK, MOSI and MISO are the SPI pins of the board and are shared with every other SPI part; each part has a CS pin of its own. On the DevKit V1 they are GPIO18, GPIO23 and GPIO19; SPI.begin(sck, miso, mosi) before SD.begin() moves them.',
      'A folder has to exist before a file can be made in it: SD.mkdir("/data") first.',
      'This is a module without a voltage converter, for 3.3 V. Modules with a regulator on them want 5 V at VCC instead.',
      'The card is saved with the bench, so it is still there after the page is reloaded, and Share takes it along. That holds up to 256 KB of files; a fuller card works, but is empty after a reload.',
    ],
    example: 'sdlog',
  },

  hc595: {
    what: [
      'A 74HC595 shift register: eight outputs for the price of three GPIOs. The bits of a byte go in one after the other on DS, each taken at a rising edge of the clock SHCP. A rising edge on the latch STCP then puts all eight on the outputs Q0 to Q7 at once.',
      'Each output drives an LED with its resistor, HIGH or LOW like a GPIO. What it cannot do is read: the chip only makes outputs.',
      'The bit that falls out at the far end appears on Q7S. Wire it to DS of a second chip, give both the same clock and latch, and sixteen bits go through: the byte sent first ends up in the second chip.',
      'The chip takes every edge as it comes. shiftOut(), SPI.transfer() and pins toggled by hand all work.',
    ],
    wiring: [
      ['VCC', '3V3'],
      ['GND', 'GND'],
      ['DS', 'Any GPIO: the data'],
      ['SHCP', 'Any GPIO: the clock'],
      ['STCP', 'Any GPIO: the latch'],
      ['OE', 'GND, so that the outputs are on'],
      ['MR', '3V3, so that the chip is never cleared'],
      ['Q0 to Q7', 'An LED and 220 Ω each, to GND'],
    ],
    code: `const int DATA_PIN = 23;    // DS
const int CLOCK_PIN = 18;   // SHCP
const int LATCH_PIN = 5;    // STCP

void show(byte bits) {
  digitalWrite(LATCH_PIN, LOW);
  shiftOut(DATA_PIN, CLOCK_PIN, MSBFIRST, bits);
  digitalWrite(LATCH_PIN, HIGH);        // now the outputs change
}

void setup() {
  pinMode(DATA_PIN, OUTPUT);
  pinMode(CLOCK_PIN, OUTPUT);
  pinMode(LATCH_PIN, OUTPUT);
}

void loop() {
  show(B10101010);
  delay(500);
  show(B01010101);
  delay(500);
}`,
    tips: [
      'The notch marks the left end. Pin 1 (Q1) is below it, pin 16 (VCC) above it. Q0 sits on the upper side, next to VCC; the other seven outputs are on the lower side.',
      'With MSBFIRST the highest bit of the byte ends up on Q7 and the lowest on Q0. LSBFIRST turns the order round.',
      'OE and MR must not be left open. An open OE keeps the outputs off here, and an open MR keeps the chip cleared; a real chip does either at random.',
      'For two chips in a row, call shiftOut() twice between the two edges of the latch. The first byte travels through to the second chip.',
      'With the clock on SCK and the data on MOSI, SPI.transfer(bits) does the same as shiftOut() and is much faster on a real board.',
      'An output is good for about 6 mA, and the whole chip for 70 mA. 220 Ω for every LED keeps it there; a motor or a relay needs a transistor.',
      'Feed the chip from 3V3. At 5 V it wants 3.5 V for a HIGH, which a GPIO does not reach.',
    ],
    example: 'shift',
  },

  pcf8574: {
    what: [
      'An I/O expander: eight more pins for the price of the two wires of the I2C bus. Eight of these chips fit on one bus, each with an address of its own, which makes 64 pins.',
      'Its pins are not like GPIOs. Written LOW, a pin is pulled to GND and takes up to 25 mA. Written HIGH, it is let go and held up by no more than 100 µA. So an LED goes from VDD through its resistor into the pin, and it lights when the pin is LOW.',
      'An input is a pin that was written HIGH: a button to GND pulls it down, and a read returns the levels on all eight pins. There is nothing like pinMode() inside the chip.',
      'INT goes LOW when a pin changes and is let go by the next read. It only ever pulls down, so the GPIO it goes to needs INPUT_PULLUP.',
    ],
    wiring: [
      ['VDD', '3V3'],
      ['VSS', 'GND'],
      ['SDA', 'GPIO21'],
      ['SCL', 'GPIO22'],
      ['A0, A1, A2', 'GND for address 0x20. Each one on VDD adds 1, 2 or 4'],
      ['P0 to P7', 'An LED from VDD with its resistor, or a button to GND'],
      ['INT', 'A GPIO with INPUT_PULLUP, if the sketch wants to be told'],
    ],
    code: `#include <Wire.h>
#include <PCF8574.h>

PCF8574 pcf(0x20);

void setup() {
  Serial.begin(115200);
  if (!pcf.begin()) {                 // lets go of all eight pins
    Serial.println("PCF8574 not found");
  }
}

void loop() {
  // a button from P4 to GND: LOW while it is held down
  bool pressed = pcf.read(4) == LOW;

  // an LED from VDD through a resistor into P0: LOW lights it
  pcf.write(0, pressed ? LOW : HIGH);
  delay(20);
}`,
    tips: [
      'The notch marks the left end. Pin 1 (A0) is below it, pin 16 (VDD) above it. P0 to P3 are on the lower side, P4 to P7 on the upper side, counted from the right.',
      'An LED from a pin to GND stays dark: a HIGH pin gives 100 µA, which is a glimmer at best. Wire it from VDD into the pin and write LOW to light it.',
      'A pin that is written LOW always reads LOW. With write8(), keep a 1 in the bit of every pin that has a button on it.',
      'Without a library the chip is two calls: Wire.beginTransmission(0x20), Wire.write(bits) and Wire.endTransmission() write the port, Wire.requestFrom(0x20, 1) and Wire.read() read it.',
      'The address pins must not be left open. An open one counts as LOW here; on a real chip the address then changes with the weather.',
      'A LOW pin takes 25 mA, the whole chip 100 mA. That is an LED with 220 Ω or more on every pin; a motor or a relay needs a transistor.',
      'The library also has pinMode(), digitalWrite() and digitalRead() with the names P0 to P7, for sketches that were written for the other PCF8574 library.',
    ],
    example: 'expander',
  },

  ads1115: {
    what: [
      'An analog-to-digital converter with sixteen bits and four inputs, on the I2C bus. Where analogRead() tells 4096 steps apart and the first and last tenth of a volt not at all, this chip tells 32768 and is straight from one end to the other.',
      'It measures one input against GND, or two inputs against each other, which takes out what both have in common. An amplifier in front sets the range: from 6.144 V for the largest number down to 0.256 V.',
      'The range only says what the numbers stand for. No input may leave the supply of the chip: with VDD on 3V3 that is 3.3 V, whatever the gain.',
    ],
    wiring: [
      ['VDD', '3V3'],
      ['GND', 'GND'],
      ['SCL', 'GPIO22'],
      ['SDA', 'GPIO21'],
      ['ADDR', 'Empty or GND: address 0x48. VDD: 0x49. SDA: 0x4A. SCL: 0x4B'],
      ['ALRT', 'Empty'],
      ['A0 to A3', 'The voltages to measure, between GND and VDD'],
    ],
    code: `#include <Wire.h>
#include <Adafruit_ADS1X15.h>

Adafruit_ADS1115 ads;

void setup() {
  Serial.begin(115200);
  if (!ads.begin()) {
    Serial.println("ADS1115 not found");
    while (true) { delay(1000); }
  }
  ads.setGain(GAIN_ONE);              // up to 4.096 V, 0.125 mV a step
}

void loop() {
  int16_t counts = ads.readADC_SingleEnded(0);
  Serial.print(counts);
  Serial.print("   ");
  Serial.print(ads.computeVolts(counts), 4);
  Serial.println(" V");
  delay(500);
}`,
    tips: [
      'One step is the range divided by 32768: 0.1875 mV with GAIN_TWOTHIRDS, which the library starts with, 0.125 mV with GAIN_ONE, 0.0625 mV with GAIN_TWO.',
      'Half of the sixteen bits are for negative voltages. Against GND there are none, so such a reading goes from 0 to 32767; two inputs against each other use both halves.',
      'A reading is one conversion and takes 8 ms at the 128 a second the library starts with. setDataRate(RATE_ADS1115_860SPS) makes that 1.2 ms.',
      'To measure more than the supply, divide the voltage down with two resistors first. An input above VDD reads wrong and, on a real chip, feeds current into it.',
      'An input with nothing on it reads about zero here. A real one drifts to wherever its last reading left it.',
      'The comparator of the chip and its ALRT pin are not simulated.',
    ],
    example: 'adc16',
  },

  max7219: {
    what: [
      'An 8 × 8 LED matrix with its driver, a MAX7219. The chip remembers which of the 64 LEDs are on and keeps them lit by itself, one row after the other, faster than the eye sees. A sketch only says what has changed.',
      'It listens on three wires: 16 bits go in on DIN with the clock CLK, and a rising edge on CS makes the chip take them. The LedControl library does that; a picture is eight bytes, one for every row.',
      'Modules can stand in a row. DOUT of one goes to DIN of the next, and VCC, GND, CS and CLK are passed through on the far side. LedControl then counts them from 0, starting at the board.',
    ],
    wiring: [
      ['VCC', 'VIN (5 V)'],
      ['GND', 'GND'],
      ['DIN', 'Any GPIO'],
      ['CS', 'Any GPIO'],
      ['CLK', 'Any GPIO'],
    ],
    code: `#include <LedControl.h>

LedControl lc = LedControl(23, 18, 5, 1);   // DIN, CLK, CS, one module

void setup() {
  lc.shutdown(0, false);       // the chip starts asleep
  lc.setIntensity(0, 6);       // 0 to 15
  lc.clearDisplay(0);

  lc.setLed(0, 0, 0, true);    // row 0, column 0: the top left LED
  lc.setRow(0, 7, B11111111);  // the whole bottom row
}

void loop() {
}`,
    tips: [
      'A module that stays dark has usually not been woken up: lc.shutdown(0, false) comes first.',
      'The first number of every call is the module, 0 for the one wired to the board.',
      'In setRow() the highest bit is the leftmost LED, in setColumn() the top one. Written as B00111100 a row can be read off the sketch.',
      'The chip needs 5 V, but it understands the 3.3 V of a GPIO. DOUT swings to 5 V: it goes to the next module, never to a GPIO.',
      'All 64 LEDs at full brightness take about 300 mA. From the USB port that is fine for one or two modules; a long row wants a supply of its own.',
      'Without the library, a register is two bytes between a LOW and a HIGH on CS: its number (1 to 8 for the rows, 10 brightness, 11 scan limit, 12 on or off) and its value. shiftOut() or SPI.transfer() send them.',
    ],
    example: 'matrix',
  },

  irrecv: {
    what: [
      'A VS1838B receiver for infrared remote controls. A remote sends its light in flashes at 38 kHz. The receiver filters those out of everything else that is bright and gives a clean signal: OUT is HIGH at rest and LOW for as long as the remote flashes.',
      'How long the flashes and the pauses between them are spells out a number. The IRremote library measures them and hands the sketch the key that was pressed. It knows the codes of NEC, Samsung, LG, JVC, Panasonic, Sony, RC5 and RC6; times that fit none of them come as UNKNOWN.',
      'Put an IR remote control on the bench to have something to receive, or an IR LED on a board that sends. Every receiver on the bench sees every one of them, wherever they lie.',
    ],
    wiring: [
      ['OUT', 'Any GPIO'],
      ['GND', 'GND'],
      ['VCC', '3V3'],
    ],
    code: `#include <IRremote.hpp>

const int IR_PIN = 15;

void setup() {
  Serial.begin(115200);
  IrReceiver.begin(IR_PIN);
}

void loop() {
  if (IrReceiver.decode()) {
    Serial.print("Key 0x");
    Serial.println(IrReceiver.decodedIRData.command, HEX);
    IrReceiver.resume();          // listen for the next one
  }
}`,
    tips: [
      'With the dome towards you the legs are OUT, GND, VCC from left to right.',
      'After every decode() that returned true comes resume(). Without it the receiver stands still and the same key comes again and again.',
      'While a key is held, an NEC remote only sends "still pressed" every 110 ms; others send the whole code again. Either way IRDATA_FLAGS_IS_REPEAT is set in IrReceiver.decodedIRData.flags, and command is still the key.',
      'IrReceiver.printIRResultShort(&Serial) prints protocol, address and command of whatever came in, and printIRResultRawFormatted(&Serial, true) the times themselves.',
      'Older sketches use IRrecv irrecv(pin); decode_results results; irrecv.enableIRIn(); and irrecv.decode(&results). That works too: results.value is the code as 32 bits, 0xFFA25D for POWER, and 0xFFFFFFFF while a key is held.',
      'Feed it from 3V3. From 5 V its OUT pin rests at 5 V, which is too much for a GPIO.',
      'The pulses are really there on the pin: the scope shows them, and pulseIn() or an interrupt can time them. An NEC frame starts with 9 ms LOW and 4.5 ms HIGH.',
      'It answers light that flashes at 30 to 60 kHz. Steady infrared light, such as an IR LED that is simply switched on, means nothing to it.',
    ],
    example: 'remote',
  },

  irremote: {
    what: [
      'A small remote control with 21 keys, the kind that comes with an IR receiver. It needs no wires. Hold a key with the mouse and it sends; every IR receiver on the bench sees it.',
      'Out of the box it speaks the NEC protocol: every key press sends the address of the remote, which is 0x00, and the command of the key. Held down, a key sends a short "still pressed" every 110 ms.',
      'The setting "Speaks" makes it the remote of another maker: Samsung, LG, JVC, Panasonic, Sony, RC5 or RC6. The commands of the keys stay the same; the address, the timing and the carrier frequency follow the protocol.',
    ],
    code: `// what IrReceiver.decodedIRData.command holds for every key
//
//   POWER 0x45    VOL+  0x46    FUNC  0x47
//   PREV  0x44    PLAY  0x40    NEXT  0x43
//   DOWN  0x07    VOL-  0x15    UP    0x09
//   0     0x16    EQ    0x19    REPT  0x0D
//   1     0x0C    2     0x18    3     0x5E
//   4     0x08    5     0x1C    6     0x5A
//   7     0x42    8     0x52    9     0x4A

#include <IRremote.hpp>

void setup() {
  Serial.begin(115200);
  IrReceiver.begin(15);             // OUT of an IR receiver on GPIO15
}

void loop() {
  if (IrReceiver.decode()) {
    if (IrReceiver.decodedIRData.command == 0x45) Serial.println("POWER");
    IrReceiver.resume();
  }
}`,
    tips: [
      'The Inspect tab shows the command of the key that is held.',
      'The old way of reading, results.value, gives all 32 bits of an NEC frame: 0x00FF, then the command with its bits turned round, then the same inverted. POWER is 0xFFA25D, the digit 1 is 0xFF30CF.',
      'The addresses: NEC 0x00, Samsung 0x0707, LG 0x04, JVC 0x03, Panasonic 0x008, Sony 0x01, RC5 and RC6 0x00. A Sony remote sends every key three times at least, and RC5 and RC6 flip their toggle bit with every new press.',
      'Remote controls of other makes send other addresses and commands. A sketch for a real one is best started by printing what comes in.',
    ],
    example: 'remote',
  },

  irled: {
    what: [
      'An infrared LED, the kind in the front of every remote control. It works like any LED, with light at 940 nm that an eye does not see. The violet glow here is what a phone camera shows of it.',
      'An IR receiver only answers light that flashes at about 38 kHz, and a code is made of such flashes: short and long ones with pauses between them. The IRremote library does both: IrSender.begin(pin), then IrSender.sendNEC(address, command, repeats) or the call of another protocol.',
      'Every IR receiver on the bench sees it, wherever the two lie, also one on the same board.',
    ],
    wiring: [
      ['Anode (+)', 'Through a 100 Ω resistor to a GPIO'],
      ['Cathode (−)', 'GND'],
    ],
    code: `#include <IRremote.hpp>

const int IR_LED_PIN = 4;

void setup() {
  IrSender.begin(IR_LED_PIN);
}

void loop() {
  // NEC: address 0x00, command 0x45, sent once
  IrSender.sendNEC(0x00, 0x45, 0);
  delay(1000);
}`,
    tips: [
      'It needs about 1.2 V and takes up to 100 mA. With 100 Ω on a GPIO about 16 mA flow, which is enough here. For more range a transistor switches it from 5 V.',
      'sendSamsung(), sendLG(), sendJVC(), sendPanasonic(), sendSony(), sendRC5() and sendRC6() send the codes of other makers, and sendRaw(times, count, 38) sends marks and spaces of your own.',
      'Without the library, a carrier is a PWM at 38 kHz: tone(pin, 38000) for a mark, noTone(pin) for a space.',
      'A send call returns when the code is out. An NEC code takes 68 ms.',
      'The older library sends on GPIO4 and takes the bits as one number: IRsend irsend; irsend.sendNEC(0xFFA25D, 32);',
    ],
    example: 'irlink',
  },

  rc522: {
    what: [
      'An RC522 reader for RFID tags at 13.56 MHz. Its antenna, the square coil on the board, feeds a tag with power through the air and talks to it over a few centimetres.',
      'Every tag has a number of its own, four bytes here. Reading it is enough for a lock that knows its cards. The tags are MIFARE Classic 1K and also store data: 64 blocks of 16 bytes, which a sketch can read and write once it has unlocked the sector with its key.',
      'Hold the mouse down on the antenna to hold the tag to the reader, or tick "Lies on the reader" to leave it there. The settings also swap the white card for the blue key fob, which has another number.',
    ],
    wiring: [
      ['SDA', 'GPIO5'],
      ['SCK', 'GPIO18'],
      ['MOSI', 'GPIO23'],
      ['MISO', 'GPIO19'],
      ['RST', 'GPIO22'],
      ['GND', 'GND'],
      ['3.3V', '3V3'],
    ],
    code: `#include <SPI.h>
#include <MFRC522.h>

MFRC522 rfid(5, 22);                 // SDA, RST

void setup() {
  Serial.begin(115200);
  SPI.begin();                       // the library does not do this itself
  rfid.PCD_Init();
}

void loop() {
  if (!rfid.PICC_IsNewCardPresent()) return;
  if (!rfid.PICC_ReadCardSerial()) return;

  for (byte i = 0; i < rfid.uid.size; i++) {
    Serial.print(rfid.uid.uidByte[i], HEX);
    Serial.print(" ");
  }
  Serial.println();

  rfid.PICC_HaltA();                 // done with this tag
  rfid.PCD_StopCrypto1();
}`,
    tips: [
      'The module runs on 3.3 V only. 5 V at its supply pin destroys the chip.',
      'SDA is the chip select of the SPI bus here, not the I2C line of the same name. IRQ stays empty.',
      'Without PICC_HaltA() the same tag is reported over and over for as long as it lies there.',
      'To read or write data: MFRC522::MIFARE_Key key; with all six key.keyByte[] set to 0xFF, then rfid.PCD_Authenticate(MFRC522::PICC_CMD_MF_AUTH_KEY_A, block, &key, &(rfid.uid)), then rfid.MIFARE_Read(block, buffer, &size) with a buffer of 18 bytes, or rfid.MIFARE_Write(block, data, 16).',
      'Block 0 holds the number and cannot be written. Every fourth block (3, 7, 11, ...) holds the keys of its sector: leave those alone. Blocks 1, 2, 4, 5, 6, 8 and so on are free.',
      'Every call returns a status. Compare it with MFRC522::STATUS_OK, and print rfid.GetStatusCodeName(status) to see what went wrong.',
      'rfid.PICC_DumpToSerial(&(rfid.uid)) prints everything that is on a tag.',
      'What a sketch writes to a tag stays there until the page is loaded again.',
    ],
    example: 'rfid',
  },

  l298n: {
    what: [
      'An L298N motor driver: two H-bridges on one board. A bridge can put either wire of a motor on the supply and the other on GND, so the motor turns forwards or backwards. One board runs two DC motors.',
      'Each motor has two inputs. IN1 HIGH and IN2 LOW turns motor A one way, the other way round the other way; both the same and it brakes. IN3 and IN4 do the same for motor B.',
      'ENA and ENB switch the bridges on. With the jumpers on they are tied to 5 V and the motors always enabled. With the jumpers off, PWM from a GPIO on those pins sets the speed.',
      'The motors run on a supply of their own, a battery pack at +12V and GND. The chip is of an old kind and keeps about 2 V for itself: from 6 V a motor gets 4.',
    ],
    wiring: [
      ['+12V', 'Plus of the battery pack'],
      ['GND', 'Minus of the battery pack and GND of the board'],
      ['IN1, IN2', 'Two GPIOs: the direction of motor A'],
      ['IN3, IN4', 'Two GPIOs: the direction of motor B'],
      ['ENA, ENB', 'Jumpers on, or two GPIOs for the speed'],
      ['OUT1, OUT2', 'Motor A'],
      ['OUT3, OUT4', 'Motor B'],
    ],
    code: `const int ENA = 13, IN1 = 14, IN2 = 27;

void setup() {
  pinMode(IN1, OUTPUT);
  pinMode(IN2, OUTPUT);
  pinMode(ENA, OUTPUT);
}

void loop() {
  digitalWrite(IN1, HIGH);       // forwards
  digitalWrite(IN2, LOW);
  analogWrite(ENA, 200);         // at about 80 %
  delay(2000);

  digitalWrite(IN1, LOW);        // backwards
  digitalWrite(IN2, HIGH);
  delay(2000);

  analogWrite(ENA, 0);           // off
  delay(1000);
}`,
    tips: [
      'GND of the driver goes to the battery pack and to GND of the board. Without the second wire the inputs have nothing to compare a HIGH with.',
      'A GPIO on ENA or ENB only works with the jumper off: set that in the settings of the part. With the jumper on, the pin carries 5 V, which a GPIO must not get.',
      'From 7 V of motor supply the regulator on the board makes 5 V at its +5V terminal, enough to feed the ESP32 through VIN. Below that it gives less, and the chip stops working under 5 V of supply.',
      'PWM on an input instead of the enable pin works as well. The other input then decides the direction.',
      'The driver is good for 2 A a motor and gets hot doing it: at 1 A it turns about 2 W into heat.',
      'A stepper motor with two coils runs on it too, one coil on each bridge, with the Stepper or AccelStepper library on IN1 to IN4.',
    ],
    example: 'driver',
  },

  encoder: {
    what: [
      'A KY-040 rotary encoder. Its knob turns without end and clicks into place 20 times in one turn. Unlike a potentiometer it has no position, only movement.',
      'Two contacts, CLK and DT, close to GND one after the other during every click. Which one closes first tells the direction. The module pulls both to VCC through 10 kΩ, so they read HIGH between the clicks.',
      'Drag around the knob to turn it. Hold its middle to press the button under it, which connects SW to GND.',
    ],
    wiring: [
      ['GND', 'GND'],
      ['+', '3V3'],
      ['SW', 'Any GPIO with INPUT_PULLUP'],
      ['DT', 'Any GPIO'],
      ['CLK', 'Any GPIO that can raise an interrupt'],
    ],
    code: `const int CLK = 18, DT = 19;

volatile int position = 0;

void IRAM_ATTR onTurn() {
  if (digitalRead(DT) == HIGH) position++;
  else position--;
}

void setup() {
  Serial.begin(115200);
  pinMode(CLK, INPUT);
  pinMode(DT, INPUT);
  attachInterrupt(digitalPinToInterrupt(CLK), onTurn, FALLING);
}

void loop() {
  Serial.println(position);
  delay(200);
}`,
    tips: [
      'Count with an interrupt. A loop() that is busy elsewhere, or waits in delay(), misses clicks.',
      'Power the module from 3V3, not from 5 V: its pull-ups lead to the + pin, and a GPIO of the ESP32 takes no more than 3.3 V.',
      'SW has no pull-up on the module. Without INPUT_PULLUP it floats while the button is up.',
      'The two contacts of a real encoder bounce for a millisecond or so when the knob turns. The ones here are clean; the button under the knob bounces like any push button.',
    ],
    example: 'encoder',
  },

  tft: {
    what: [
      'A 2.8 inch colour display with 240 × 320 pixels and an ILI9341 controller on the SPI bus, under a resistive touch panel with an XPT2046 chip of its own. It is drawn at about half its real size.',
      'The picture is drawn with the Adafruit GFX functions, the same as on the OLED, but in colour and straight onto the glass: there is no display() to call. A colour is a 16-bit number, such as ILI9341_RED or tft.color565(255, 128, 0).',
      'Press the mouse on the display to touch it. The touch chip answers with two raw numbers from about 200 to 3800 across the glass, which map() turns into pixels.',
    ],
    wiring: [
      ['VCC', '3V3'],
      ['GND', 'GND'],
      ['CS', 'Any GPIO, here GPIO5'],
      ['RESET', 'Any GPIO, here GPIO4'],
      ['DC', 'Any GPIO, here GPIO2'],
      ['MOSI and T_DIN', 'GPIO23 (MOSI)'],
      ['SCK and T_CLK', 'GPIO18 (SCK)'],
      ['MISO and T_DO', 'GPIO19 (MISO)'],
      ['LED', '3V3, or a PWM pin to dim the backlight'],
      ['T_CS', 'Any GPIO, here GPIO15'],
      ['T_IRQ', 'Open'],
    ],
    code: `#include <Adafruit_GFX.h>
#include <Adafruit_ILI9341.h>
#include <XPT2046_Touchscreen.h>

Adafruit_ILI9341 tft(5, 2, 4);      // CS, DC, RESET
XPT2046_Touchscreen ts(15);         // T_CS

void setup() {
  tft.begin();
  ts.begin();
  tft.setRotation(0);
  ts.setRotation(0);
  tft.fillScreen(ILI9341_BLACK);
  tft.setTextColor(ILI9341_YELLOW);
  tft.setTextSize(2);
  tft.setCursor(10, 10);
  tft.print("Touch me");
}

void loop() {
  if (ts.touched()) {
    TS_Point p = ts.getPoint();
    int x = map(p.x, 200, 3800, 0, tft.width() - 1);
    int y = map(p.y, 200, 3800, 0, tft.height() - 1);
    tft.fillCircle(x, y, 3, ILI9341_CYAN);
  }
  delay(10);
}`,
    tips: [
      'The display and the touch chip share SCK, MOSI and MISO. Each has its own select pin, and the two libraries take turns by themselves.',
      'Without the LED pin on 3V3 the backlight is off and the picture cannot be seen.',
      'Every pixel is sent over the bus, and a full screen is 76800 of them: fillScreen() takes about 30 ms. Redraw only what has changed, and print text with a background colour, tft.setTextColor(color, background), instead of clearing first.',
      'Give tft.setRotation() and ts.setRotation() the same number, then x and y of both count from the same corner. 1 and 3 turn the picture on its side: 320 wide, 240 high.',
      'The whole module runs on 3.3 V. The pins on the ESP32 side are 3.3 V anyway, so nothing sits between them.',
    ],
    example: 'paint',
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
      'A relay clicks, and needs about 8 ms to pull its contact over and 4 ms to let it fall back. The contacts of a real one also bounce for a few milliseconds; the ones here do not.',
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
  note: {
    what: [
      'Paper with writing on it. It has no pins, carries no current and the simulator never looks at it.',
      'It is kept with the bench: in a saved bench, in a share link, in a copy and in a picture.',
    ],
    tips: [
      'A double click on the note leads to the text box above. It takes up to 600 characters in 16 lines.',
      'The type gets smaller as the text gets longer. What does not fit even then ends in an ellipsis: a larger size shows more.',
      'The paper lies flat on the bench, under the parts and the wires.',
    ],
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
      ['Uplink', 'On: the router has a way out, to a time server and an MQTT broker. Off: its network ends at the bench'],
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
      'With the uplink on, two things answer behind it under any host name: a time server (NTP, UDP port 123) and an MQTT broker (TCP port 1883). Nothing leaves the page; there are no web sites out there, and every other port refuses.',
      'With the uplink off the router still joins its boards to each other, and names that are not a board are not found.',
    ],
    example: 'wifi',
  },

  gps: {
    what: [
      'A GPS receiver, the u-blox NEO-6M, on a small board with its ceramic antenna on a short cable. It listens to the satellites and works out where it is, how high, how fast it moves and what time it is.',
      'It needs no commands. Once a second it sends a few lines of text out of its TX pin at 9600 baud, the NMEA sentences, and a sketch reads them on a serial port. The TinyGPS++ library picks the numbers out of them.',
      'After power-up it takes a moment to find the satellites. Until then, and whenever it cannot see the sky, its sentences are empty where the position would be. Where it is, how high and how fast it moves is set in the bar above the bench.',
    ],
    wiring: [
      ['VCC', '3V3'],
      ['GND', 'GND'],
      ['TX', 'GPIO16 (RX2)'],
      ['RX', 'not needed'],
    ],
    code: `#include <TinyGPS++.h>

TinyGPSPlus gps;

void setup() {
  Serial.begin(115200);
  Serial2.begin(9600, SERIAL_8N1, 16, 17);
}

void loop() {
  while (Serial2.available() > 0) {
    gps.encode(Serial2.read());
  }
  if (gps.location.isUpdated()) {
    Serial.print(gps.location.lat(), 6);
    Serial.print(", ");
    Serial.println(gps.location.lng(), 6);
  }
}`,
    tips: [
      'TX of the module goes to the RX pin of the board: what one sends, the other receives. TX to TX is the most common mistake, and then nothing arrives.',
      'The light on the module flashes once a second as soon as it has a fix, and stays dark before.',
      'Call gps.encode() all the time. A delay() of a second in loop() lets the serial buffer run over, and half-read sentences fail their checksum.',
      'isValid() stays true after the fix is lost. gps.location.age() tells how many milliseconds ago the last position came in.',
      'The time is UTC. It is there from the first fix on and stays when the fix is lost.',
      'With a speed above zero the receiver travels: the position moves on in the direction of the heading, starting from the latitude and longitude that were typed in.',
      'To see the sentences themselves, print what Serial2.read() returns instead of handing it to the library. Each starts with $ and ends with * and a checksum.',
    ],
    example: 'gps',
  },

  meter: {
    what: [
      'A multimeter with two test leads. It shows what is between its two probes: a voltage, a current or a resistance, as the dial says. Click the dial, or use the list in the bar above the bench, to change it.',
      'V, volts: put the probes on the two points, next to the part, as a second path. The meter has ten megohms between its probes and changes next to nothing.',
      'A, amps: the current has to run through the meter. Take out a wire and put the meter in its place, red probe towards the supply. Its shunt has a tenth of an ohm.',
      'Ω, ohms: for a part that is connected to nothing else. The meter sends a small current of its own through it, at most a milliampere from one volt.',
    ],
    wiring: [
      ['Red probe', 'the point nearer to the supply'],
      ['Black probe (COM)', 'the point nearer to GND'],
    ],
    tips: [
      'The probes take wires like any pin, and they fit into the holes of a breadboard.',
      'Set to amps, the meter is almost a piece of wire. Across a supply or across a part that is a short circuit, and the Problems tab says so.',
      'A pin with PWM switches faster than the display can follow, so the meter shows the average: 1.65 V for 3.3 V at half duty.',
      'A minus sign means the probes are the other way round: the black one is on the higher voltage, or the current enters at the black one.',
      'Resistance inside a circuit that has power is not the resistance of the part: whatever else feeds the two points is measured along with it. OL, over limit, means more than 60 MΩ, which is what open probes show.',
      'With one volt the meter does not open an LED: it reads OL in both directions. A diode opens in one direction and reads as a kilohm or two.',
      'While the bench is stopped nothing has power, and the display shows dashes.',
    ],
  },
};

PG.partdocs = { PART_DOCS };
})(globalThis.PG = globalThis.PG || {});
