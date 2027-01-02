// examples.js
// Ready-made benches to start from. Each one brings its own circuit and sketch.
// Circuits are described with a tiny builder so positions stay readable:
//
//   b.board()                        adds a breadboard to the right of the ESP32
//   b.plug('led', 'led1', 'a12')     puts a part's first pin into breadboard hole a12
//   b.place('servo', 'm1', 360, 330) puts a free-standing part at bench coordinates
//   b.router()                       puts a WiFi router to the left of the ESP32
//   b.wire('esp:D4', 'bb:e8', 'yellow', [bends])

(function (PG) {
'use strict';

const { DEFS, BB_ROWS, PITCH, defaultProps, rotate } = PG.parts;

// `board` is the type of the board the example uses; most are written for the DevKit V1.
function builder(board = 'esp32') {
  const parts = [{ id: 'esp', type: board, x: 0, y: 0, rot: 0, props: {} }];
  const wires = [];
  let bb = null;
  const ref = (s) => {
    const i = s.indexOf(':');
    const part = s.slice(0, i), pin = s.slice(i + 1);
    return { part: part === 'bb' ? 'bb1' : part, pin };
  };
  const b = {
    parts, wires,
    board(x = 340, y = -20) {
      bb = { id: 'bb1', type: 'breadboard', x, y, rot: 0, props: {} };
      parts.push(bb);
      return b;
    },
    hole(name) {
      const m = /^([a-z]+)(\d+)$/.exec(name);
      return { x: bb.x + (Number(m[2]) - 1) * PITCH, y: bb.y + BB_ROWS[m[1]] };
    },
    plug(type, id, hole, { pin, rot = 0, props = {} } = {}) {
      const def = DEFS[type];
      const p = def.pinMap[pin || def.pins[0].id];
      const h = b.hole(hole);
      const r = rotate(p.x, p.y, rot);
      parts.push({ id, type, x: h.x - r.x, y: h.y - r.y, rot, props: { ...defaultProps(type), ...props } });
      return b;
    },
    // one more ESP32 board next to the first; its pins are 'esp2:D4' and so on
    second(type = 'esp32', x = 420, y = 0, id = 'esp2') {
      parts.push({ id, type, x, y, rot: 0, props: {} });
      return b;
    },
    place(type, id, x, y, { rot = 0, props = {} } = {}) {
      parts.push({ id, type, x, y, rot, props: { ...defaultProps(type), ...props } });
      return b;
    },
    // the network "Workbench" with the password "soldering", unless props say otherwise
    router(x = -330, y = 200, props = {}) {
      return b.place('router', 'ap1', x, y, { props });
    },
    wire(from, to, color = 'green', points = []) {
      wires.push({ id: 'w' + (wires.length + 1), from: ref(from), to: ref(to), color, points: points.map(([x, y]) => ({ x, y })) });
      return b;
    },
  };
  return b;
}

// From VIN (left edge of the board) under the USB socket and up the gap between the
// board and the breadboard, to the first hole of the top + rail.
const VIN_TO_RAIL = [[-48, 360], [100, 404], [262, 360], [286, 60]];
// Over the antenna and down the left side: how a part on the right reaches GND1 and VIN.
const TOP_GND = [[330, -124], [100, -140], [-78, -84], [-86, 190]];
const TOP_VIN = [[346, -98], [100, -114], [-52, -74], [-58, 214]];
// The same idea over the antenna, for the ADC1 pins on the left edge.
const OVER = [[300, -100], [100, -112], [-56, -64]];

function ledOnD4(b) {
  return b.board()
    .plug('resistor', 'r1', 'c8')
    .plug('led', 'led1', 'a12')
    .wire('esp:D4', 'bb:e8', 'yellow');
}

// GPIO4 through a resistor to a capacitor, and GPIO34 measuring what the capacitor holds.
function rcOnD4(b, ohms, type, nf) {
  return b.board()
    .plug('resistor', 'r1', 'c8', { props: { ohms } })
    .plug(type, 'c1', 'a12', { props: { nf } })
    .wire('esp:D4', 'bb:e8', 'yellow')
    .wire('bb:b12', 'esp:D34', 'green', OVER)
    .wire('bb:e13', 'esp:GND2', 'black');
}

function ledAndButton(b) {
  return ledOnD4(b)
    .plug('button', 'sw1', 'e20')
    .wire('esp:GND2', 'bb:tn1', 'black')
    .wire('bb:b13', 'bb:tn14', 'black')
    .wire('bb:h20', 'esp:D15', 'blue')
    .wire('bb:c22', 'bb:tn22', 'black');
}

const EXAMPLE_GROUPS = [
  { id: 'basics', name: 'Basics' },
  { id: 'input', name: 'Inputs' },
  { id: 'light', name: 'Light and sound' },
  { id: 'sense', name: 'Sensors' },
  { id: 'display', name: 'Displays' },
  { id: 'power', name: 'Motors and power' },
  { id: 'time', name: 'Time and memory' },
  { id: 'tasks', name: 'Tasks and timers' },
  { id: 'net', name: 'WiFi' },
  { id: 'boards', name: 'Several boards' },
];

// { id, group, title, about, build(b), code } and, where it is not the DevKit V1, board.
// An example with more than one board has the sketches of the others in sketches: { esp2: … }.
// A sketch of more than one file has the others in files: { esp: [{ name, code }] }.
const EXAMPLES = [
  /* ------------------------------------------------------------ */
  {
    id: 'blink', group: 'basics', title: 'Blink the on-board LED',
    about: 'The blue LED on GPIO2, on and off once a second. No wiring.',
    build: (b) => b,
    code: `// Blink: the on-board LED is wired to GPIO2.

const int LED_PIN = 2;

void setup() {
  // Runs once after power-up or reset.
  pinMode(LED_PIN, OUTPUT);
}

void loop() {
  // Runs over and over.
  digitalWrite(LED_PIN, HIGH);   // 3.3 V on the pin: LED on
  delay(500);                    // wait half a second
  digitalWrite(LED_PIN, LOW);    // 0 V on the pin: LED off
  delay(500);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'led', group: 'basics', title: 'An LED on a breadboard',
    about: 'GPIO4 drives an LED through a 220 Ω series resistor.',
    build: (b) => ledOnD4(b).wire('bb:e13', 'esp:GND2', 'black'),
    code: `// External LED on GPIO4, through a 220 ohm series resistor.

const int LED_PIN = 4;

void setup() {
  pinMode(LED_PIN, OUTPUT);
}

void loop() {
  digitalWrite(LED_PIN, HIGH);
  delay(800);
  digitalWrite(LED_PIN, LOW);
  delay(800);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'serial', group: 'basics', title: 'Commands over Serial',
    about: 'Type on, off or blink in the Serial tab to drive the on-board LED.',
    build: (b) => b,
    code: `// Control the on-board LED by typing commands in the Serial tab.

const int LED_PIN = 2;
unsigned long lastReport = 0;

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
  Serial.println("Ready. Type on, off or blink and press Enter.");
}

void loop() {
  if (Serial.available() > 0) {
    String command = Serial.readStringUntil('\\n');
    command.trim();              // remove spaces and line endings
    command.toLowerCase();

    if (command == "on") {
      digitalWrite(LED_PIN, HIGH);
      Serial.println("LED is on");
    } else if (command == "off") {
      digitalWrite(LED_PIN, LOW);
      Serial.println("LED is off");
    } else if (command == "blink") {
      for (int i = 0; i < 5; i++) {
        digitalWrite(LED_PIN, HIGH);
        delay(120);
        digitalWrite(LED_PIN, LOW);
        delay(120);
      }
      Serial.println("Blinked 5 times");
    } else {
      Serial.print("Unknown command: ");
      Serial.println(command);
    }
  }

  // Report the uptime every five seconds without blocking the loop.
  if (millis() - lastReport >= 5000) {
    lastReport = millis();
    Serial.print("Uptime: ");
    Serial.print(millis() / 1000);
    Serial.println(" s");
  }
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'capacitor', group: 'basics', title: 'A capacitor charges and discharges',
    about: 'GPIO4 fills a capacitor through a resistor and empties it again. The Scope and the Plotter draw the curve.',
    build: (b) => rcOnD4(b, 10000, 'elcap', 100000),
    code: `// A capacitor fills up through a resistor and empties through it again.
// The Scope and the Plotter tabs draw the curve.
//
// 10 kOhm times 100 uF is one second: after that time the capacitor
// has covered 63 % of the way.
//
// The converter of the ESP32 sees about 0.15 V to 3.1 V, so the measured
// curve is flat at both ends.

const int CHARGE_PIN = 4;
const int SENSE_PIN = 34;       // ADC1, input only

void setup() {
  Serial.begin(115200);
  pinMode(CHARGE_PIN, OUTPUT);
}

void loop() {
  // five seconds to fill, five seconds to empty
  bool charging = (millis() / 5000) % 2 == 0;
  digitalWrite(CHARGE_PIN, charging ? HIGH : LOW);

  float volts = analogReadMilliVolts(SENSE_PIN) / 1000.0;

  Serial.print("pin:");
  Serial.print(charging ? 3.3 : 0.0);
  Serial.print(" capacitor:");
  Serial.println(volts);

  delay(50);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'button', group: 'input', title: 'A push button',
    about: 'The LED is lit while the button is held. digitalRead() with INPUT_PULLUP.',
    build: (b) => ledAndButton(b),
    code: `// Light the LED while the button is held down.

const int LED_PIN = 4;
const int BUTTON_PIN = 15;

int lastState = HIGH;

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
  // The internal pull-up keeps the pin HIGH while the button is open.
  pinMode(BUTTON_PIN, INPUT_PULLUP);
}

void loop() {
  int state = digitalRead(BUTTON_PIN);   // LOW means pressed

  if (state == LOW) {
    digitalWrite(LED_PIN, HIGH);
  } else {
    digitalWrite(LED_PIN, LOW);
  }

  // Print only when something changed.
  if (state != lastState) {
    Serial.println(state == LOW ? "pressed" : "released");
    lastState = state;
  }

  delay(10);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'interrupt', group: 'input', title: 'Button presses by interrupt',
    about: 'attachInterrupt() counts presses while loop() sits in delay().',
    build: (b) => ledAndButton(b),
    code: `// Count button presses with an interrupt while loop() is busy sleeping.

const int LED_PIN = 4;
const int BUTTON_PIN = 15;

volatile int presses = 0;                 // changed inside the handler
volatile unsigned long lastEdge = 0;
int reported = 0;

// Runs at every change of GPIO15. The contact bounces for a millisecond or two
// when it closes and again when it opens, so a change that follows another one
// within 50 ms is not counted.
void IRAM_ATTR onButton() {
  unsigned long now = millis();
  if (now - lastEdge > 50 && digitalRead(BUTTON_PIN) == LOW) presses++;
  lastEdge = now;
}

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
  pinMode(BUTTON_PIN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(BUTTON_PIN), onButton, CHANGE);
  Serial.println("Press the button at any time.");
}

void loop() {
  if (presses != reported) {
    reported = presses;
    Serial.print("Presses so far: ");
    Serial.println(reported);
  }

  // A slow blink with long delays. The interrupt still fires during them.
  digitalWrite(LED_PIN, HIGH);
  delay(1000);
  digitalWrite(LED_PIN, LOW);
  delay(1000);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'pot', group: 'input', title: 'A potentiometer as a dimmer',
    about: 'analogRead() on GPIO34 sets the brightness of the LED.',
    build: (b) => ledOnD4(b).wire('bb:e13', 'esp:GND2', 'black')
      .place('pot', 'pot1', -170, 150)
      .wire('pot1:W', 'esp:D34', 'green')
      .wire('pot1:1', 'esp:GND1', 'black')
      .wire('pot1:3', 'esp:3V3', 'red', [[-70, 330], [50, 402], [190, 398], [256, 344]]),
    code: `// The potentiometer on GPIO34 sets the brightness of the LED on GPIO4.

const int POT_PIN = 34;   // ADC1, input only
const int LED_PIN = 4;

void setup() {
  Serial.begin(115200);
}

void loop() {
  int raw = analogRead(POT_PIN);             // 0 ... 4095
  // The converter is not exact and does not reach all the way to 0 V and
  // 3.3 V. This function knows its curve and gives the voltage it stands for.
  float volts = analogReadMilliVolts(POT_PIN) / 1000.0;
  int brightness = map(raw, 0, 4095, 0, 255);

  analogWrite(LED_PIN, brightness);

  Serial.print("raw=");
  Serial.print(raw);
  Serial.print("  volts=");
  Serial.print(volts);
  Serial.print("  brightness=");
  Serial.println(brightness);

  delay(200);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'joystick', group: 'input', title: 'A joystick steers a servo',
    about: 'Left and right turn the arm, up and down dim the on-board LED, and a press on the stick parks the arm in the middle.',
    build: (b) => b.board()
      .plug('joystick', 'js1', 'a14')
      .wire('esp:GND2', 'bb:e14', 'black')
      .wire('esp:3V3', 'bb:d15', 'red')
      .wire('bb:c16', 'esp:D34', 'green', OVER)
      .wire('bb:b17', 'esp:D35', 'blue', [[308, -116], [100, -128], [-70, -76]])
      .wire('bb:e18', 'esp:D15', 'yellow')
      .place('servo', 'servo1', -220, 236)
      .wire('servo1:SIG', 'esp:D13', 'orange')
      .wire('servo1:GND', 'esp:GND1', 'black')
      .wire('servo1:V+', 'esp:VIN', 'red', [[-190, 292], [-70, 306]]),
    code: `// A joystick steers a servo.
//
// Drag the stick on the bench: left and right turn the arm, up and down set the
// brightness of the on-board LED. Hold the centre of the stick to press it.

#include <ESP32Servo.h>

const int X_PIN = 34;       // VRx: ADC1, input only
const int Y_PIN = 35;       // VRy
const int SW_PIN = 15;      // the button under the stick, LOW while pressed
const int SERVO_PIN = 13;
const int LED_PIN = 2;      // the on-board LED

Servo arm;

void setup() {
  Serial.begin(115200);
  pinMode(SW_PIN, INPUT_PULLUP);
  arm.attach(SERVO_PIN);
}

void loop() {
  int x = analogRead(X_PIN);                  // 0 ... 4095, about 2048 in the middle
  int y = analogRead(Y_PIN);
  bool pressed = digitalRead(SW_PIN) == LOW;

  int angle = map(x, 0, 4095, 0, 180);
  if (pressed) angle = 90;                    // a press parks the arm
  arm.write(angle);

  analogWrite(LED_PIN, map(y, 0, 4095, 0, 255));

  Serial.print("x=");
  Serial.print(x);
  Serial.print("  y=");
  Serial.print(y);
  Serial.print("  angle=");
  Serial.println(angle);

  delay(50);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'encoder', group: 'input', title: 'A rotary encoder as a dimmer',
    about: 'Every click of the knob is counted by an interrupt and sets the brightness of an LED.',
    build: (b) => ledOnD4(b)
      .plug('encoder', 'enc1', 'a18')
      .wire('esp:GND2', 'bb:tn1', 'black')
      .wire('bb:b13', 'bb:tn14', 'black')
      .wire('bb:e18', 'esp:GND2', 'black')
      .wire('esp:3V3', 'bb:e19', 'red')
      .wire('bb:d20', 'esp:D5', 'blue')
      .wire('bb:c21', 'esp:D19', 'green')
      .wire('bb:b22', 'esp:D18', 'yellow'),
    code: `// A rotary encoder sets the brightness of an LED.
// Drag around the knob to turn it, hold its middle to press it.

const int CLK = 18;             // first contact: falls once for every click
const int DT = 19;              // second contact: tells the direction
const int SW = 5;               // the push button in the knob
const int LED = 4;

const int STEPS = 20;           // one turn of the knob has 20 clicks

volatile int position = 0;

// Runs at every falling edge of CLK. Turning clockwise, CLK closes before DT,
// so DT is still HIGH at that moment. The other way round it is already LOW.
void IRAM_ATTR onTurn() {
  if (digitalRead(DT) == HIGH) position++;
  else position--;
}

void setup() {
  Serial.begin(115200);
  pinMode(CLK, INPUT);          // the module has its own pull-ups on CLK and DT
  pinMode(DT, INPUT);
  pinMode(SW, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(CLK), onTurn, FALLING);
}

int shown = -1;

void loop() {
  if (digitalRead(SW) == LOW) position = 0;

  // Keep the count inside 0 to STEPS, so the knob has an end on both sides.
  if (position < 0) position = 0;
  if (position > STEPS) position = STEPS;

  int level = position;
  if (level != shown) {
    shown = level;
    analogWrite(LED, level * 255 / STEPS);
    Serial.print("Position ");
    Serial.print(level);
    Serial.print(" of ");
    Serial.println(STEPS);
  }
  delay(5);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'keypad', group: 'input', title: 'A code lock with a keypad',
    about: 'Type 2580 and # on the keypad: the blue LED of the board lights for three seconds. * starts over.',
    build: (b) => b.place('keypad', 'kp1', -420, 300)
      .wire('kp1:R1', 'esp:D13', 'yellow').wire('kp1:R2', 'esp:D12', 'yellow').wire('kp1:R3', 'esp:D14', 'yellow').wire('kp1:R4', 'esp:D27', 'yellow')
      .wire('kp1:C1', 'esp:D26', 'blue').wire('kp1:C2', 'esp:D25', 'blue').wire('kp1:C3', 'esp:D33', 'blue').wire('kp1:C4', 'esp:D32', 'blue'),
    code: `// A code lock. Hold a key of the keypad with the mouse to press it.
// 2580 and then # opens the lock for three seconds; * clears what was typed.

#include <Keypad.h>

const byte ROWS = 4;
const byte COLS = 4;

// what is printed on the keys
char keys[ROWS][COLS] = {
  {'1', '2', '3', 'A'},
  {'4', '5', '6', 'B'},
  {'7', '8', '9', 'C'},
  {'*', '0', '#', 'D'}
};

byte rowPins[ROWS] = {13, 12, 14, 27};      // R1 to R4
byte colPins[COLS] = {26, 25, 33, 32};      // C1 to C4

Keypad keypad = Keypad(makeKeymap(keys), rowPins, colPins, ROWS, COLS);

const int LOCK_PIN = LED_BUILTIN;           // stands for the lock
const String CODE = "2580";

String typed = "";

void setup() {
  Serial.begin(115200);
  pinMode(LOCK_PIN, OUTPUT);
  Serial.println("Type the code, then #");
}

void loop() {
  char key = keypad.getKey();               // 0 while no key was pressed
  if (!key) return;

  if (key == '*') {
    typed = "";
    Serial.println("cleared");
  } else if (key == '#') {
    if (typed == CODE) {
      Serial.println("open");
      digitalWrite(LOCK_PIN, HIGH);
      delay(3000);
      digitalWrite(LOCK_PIN, LOW);
      Serial.println("locked again");
    } else {
      Serial.println("wrong code");
    }
    typed = "";
  } else {
    typed += key;
    Serial.print("typed: ");
    Serial.println(typed);
  }
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'remote', group: 'input', title: 'An IR remote control',
    about: 'The keys of a remote control switch and dim an LED. The Serial Monitor names every key that comes in.',
    build: (b) => ledOnD4(b)
      .plug('irrecv', 'ir1', 'a20')
      .place('irremote', 'rc1', 1060, 150)
      .wire('esp:3V3', 'bb:tp1', 'red').wire('esp:GND2', 'bb:tn1', 'black')
      .wire('bb:b13', 'bb:tn14', 'black')
      .wire('bb:b21', 'bb:tn20', 'black').wire('bb:b22', 'bb:tp22', 'red')
      .wire('bb:e20', 'esp:D15', 'blue'),
    code: `// An IR remote control: POWER switches the LED, VOL+ and VOL- dim it,
// and the digits 0 to 9 set the brightness directly.
// Hold a key of the remote with the mouse.

#include <IRremote.hpp>

const int IR_PIN = 15;
const int LED_PIN = 4;

bool on = false;
int level = 5;                              // 0 to 9

void show() {
  analogWrite(LED_PIN, on ? 5 + level * 250 / 9 : 0);
}

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
  IrReceiver.begin(IR_PIN);
  Serial.println("Press a key on the remote control.");
}

void loop() {
  if (!IrReceiver.decode()) return;         // nothing came in

  int key = IrReceiver.decodedIRData.command;
  bool held = IrReceiver.decodedIRData.flags & IRDATA_FLAGS_IS_REPEAT;
  IrReceiver.resume();                      // listen for the next one

  Serial.print("Key 0x");
  Serial.print(key, HEX);
  Serial.println(held ? " (held)" : "");

  switch (key) {
    case 0x45:                              // POWER: once for every press
      if (!held) on = !on;
      break;
    case 0x46:                              // VOL+: goes on while it is held
      if (level < 9) level++;
      break;
    case 0x15:                              // VOL-
      if (level > 0) level--;
      break;
    case 0x16: level = 0; break;            // the digits
    case 0x0C: level = 1; break;
    case 0x18: level = 2; break;
    case 0x5E: level = 3; break;
    case 0x08: level = 4; break;
    case 0x1C: level = 5; break;
    case 0x5A: level = 6; break;
    case 0x42: level = 7; break;
    case 0x52: level = 8; break;
    case 0x4A: level = 9; break;
  }
  show();
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'touch', group: 'input', title: 'Capacitive touch',
    about: 'touchRead() on a copper pad switches the on-board LED.',
    build: (b) => b.place('touch', 'tp1', 340, 200).wire('tp1:PAD', 'esp:D4', 'orange'),
    code: `// Touch the copper pad to light the on-board LED.

const int TOUCH_PIN = 4;     // T0
const int LED_PIN = 2;
const int THRESHOLD = 40;    // below this counts as touched

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
}

void loop() {
  int value = touchRead(TOUCH_PIN);
  bool touched = value < THRESHOLD;

  digitalWrite(LED_PIN, touched ? HIGH : LOW);

  Serial.print("touch value: ");
  Serial.print(value);
  Serial.println(touched ? "  (touched)" : "");

  delay(150);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'expander', group: 'input', title: 'Eight more pins with a PCF8574',
    about: 'An I/O expander on the I2C bus runs a light over four LEDs, reads a button and says with its INT pin when to look.',
    // The LEDs stand right of the chip. Each gets its current from the + rail and has a
    // resistor that bridges the gap of the breadboard; P0 to P3 come to those from the lower
    // side of the chip. The button hangs on P4, on the upper side.
    build: (b) => {
      b.board().plug('pcf8574', 'u1', 'f2');
      for (let i = 0; i < 4; i++) {
        const col = 13 + 2 * i;
        b.plug('led', 'led' + (i + 1), 'a' + col, { props: { color: ['red', 'yellow', 'green', 'red'][i] } })
          .plug('resistor', 'r' + (i + 1), 'd' + (col + 1), { rot: 90, props: { ohms: 220 } })
          .wire('bb:b' + col, 'bb:tp' + col, 'red')
          .wire('bb:j' + (5 + i), 'bb:g' + (col + 1), 'yellow');
      }
      return b.plug('button', 'sw1', 'e23')
        .wire('esp:3V3', 'bb:bp1', 'red').wire('esp:GND2', 'bb:bn1', 'black')
        .wire('bb:tp28', 'bb:bp28', 'red').wire('bb:tn29', 'bb:bn29', 'black')
        .wire('bb:a2', 'bb:tp2', 'red').wire('bb:j9', 'bb:bn9', 'black')
        .wire('bb:j2', 'bb:bn2', 'black').wire('bb:j3', 'bb:bn3', 'black').wire('bb:j4', 'bb:bn4', 'black')
        .wire('esp:D21', 'bb:b3', 'blue').wire('esp:D22', 'bb:c4', 'orange').wire('esp:D19', 'bb:d5', 'green')
        .wire('bb:c9', 'bb:c23', 'white').wire('bb:c25', 'bb:tn25', 'black');
    },
    code: `// A PCF8574 gives eight more pins for the two wires of the I2C bus.
// Four of them light LEDs here, and one reads the button.
//
// A pin of this chip is not like a GPIO. LOW pulls it to GND, and that lights an LED
// which comes from 3V3 through its resistor. HIGH only lets the pin go, and that is
// also the state in which a button to GND is read.

#include <Wire.h>
#include <PCF8574.h>

PCF8574 pcf(0x20);                    // A0, A1 and A2 are on GND

const int INT_PIN = 19;               // the chip pulls it LOW when one of its pins has changed
const int BUTTON = 4;                 // P4

volatile bool pinChanged = false;
int lit = 0;                          // which of the four LEDs is on
int step = 1;

void onChange() {
  pinChanged = true;
}

// One LED on: its bit LOW and the other three HIGH. The upper four bits stay HIGH,
// so that the pin of the button is let go and can be read.
void show(int led) {
  pcf.write8(0xFF & ~(1 << led));
}

void setup() {
  Serial.begin(115200);
  pinMode(INT_PIN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(INT_PIN), onChange, FALLING);

  if (!pcf.begin()) {
    Serial.println("PCF8574 not found");
  }
  show(lit);
}

void loop() {
  if (pinChanged) {
    pinChanged = false;
    // Reading lets go of the INT pin. LOW means the button is held down.
    if (pcf.read(BUTTON) == LOW) {
      step = -step;
      if (step > 0) {
        Serial.println("The light runs to the right");
      } else {
        Serial.println("The light runs to the left");
      }
    }
  }

  lit = (lit + step + 4) % 4;
  show(lit);
  delay(200);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'debug', group: 'basics', title: 'A bug for the debugger',
    about: 'Should flash the LED on every third press, and does not. Something to try breakpoints and stepping on.',
    build: (b) => ledAndButton(b),
    code: `// Should flash the LED on every third press of the button.
// It flashes on the wrong presses. Find out why with the debugger.

const int LED_PIN = 4;
const int BUTTON_PIN = 15;

int presses = 0;
int lastState = HIGH;

// True for 3, 6, 9, ...
bool isThird(int count) {
  int rest = count / 3;
  return rest == 0;
}

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
  pinMode(BUTTON_PIN, INPUT_PULLUP);
}

void loop() {
  int state = digitalRead(BUTTON_PIN);

  if (state == LOW && lastState == HIGH) {      // the moment the button goes down
    presses++;
    Serial.print("press ");
    Serial.println(presses);

    if (isThird(presses)) {
      digitalWrite(LED_PIN, HIGH);
      delay(400);
      digitalWrite(LED_PIN, LOW);
    }
  }

  lastState = state;
  delay(10);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'files', group: 'basics', title: 'A sketch in several files',
    about: 'The blinking lives in blinker.cpp, a header says what it offers, and the sketch includes it. Hold the button to blink faster.',
    build: (b) => ledAndButton(b),
    code: `// A sketch in several files: they are the tabs above the editor.
// pins.h holds the pin numbers; blinker.h says what blinker.cpp offers.

#include "pins.h"
#include "blinker.h"

void setup() {
  Serial.begin(115200);
  pinMode(BUTTON_PIN, INPUT_PULLUP);
  blinkerBegin(LED_PIN);
}

void loop() {
  // fast while the button is held, slow otherwise
  blinkerSetPeriod(digitalRead(BUTTON_PIN) == LOW ? 100 : 500);

  if (blinkerUpdate()) {
    Serial.print("flashes: ");
    Serial.println(flashes);
  }
}
`,
    files: {
      esp: [
        {
          name: 'pins.h',
          code: `#pragma once

// A const value belongs to every file that includes this header.
const int LED_PIN = 4;
const int BUTTON_PIN = 15;     // to GND when pressed
`,
        },
        {
          name: 'blinker.h',
          code: `#pragma once

// What blinker.cpp offers to the other files.

extern int flashes;                     // how often the LED came on; it lives in blinker.cpp

void blinkerBegin(int pin);
void blinkerSetPeriod(int ms = 500);
bool blinkerUpdate();                   // call it often; true when the LED has just come on
`,
        },
        {
          name: 'blinker.cpp',
          code: `#include <Arduino.h>                    // only the .ino file gets this line by itself
#include "blinker.h"

int flashes = 0;

// static: these belong to this file alone
static int ledPin = -1;
static int period = 500;
static unsigned long lastChange = 0;
static bool lit = false;

void blinkerBegin(int pin) {
  ledPin = pin;
  pinMode(ledPin, OUTPUT);
}

void blinkerSetPeriod(int ms) {
  period = ms;
}

bool blinkerUpdate() {
  if (millis() - lastChange < (unsigned long)period) return false;
  lastChange = millis();
  lit = !lit;
  digitalWrite(ledPin, lit ? HIGH : LOW);
  if (lit) flashes++;
  return lit;
}
`,
        },
      ],
    },
  },

  /* ------------------------------------------------------------ */
  {
    id: 'fade', group: 'light', title: 'Fade an LED with PWM',
    about: 'ledcAttach() and ledcWrite() fade the LED up and down.',
    build: (b) => ledOnD4(b).wire('bb:e13', 'esp:GND2', 'black'),
    code: `// Fade the LED on GPIO4 up and down using the LEDC PWM peripheral.

const int LED_PIN = 4;
const int FREQUENCY = 5000;     // 5 kHz: far too fast to see
const int RESOLUTION = 8;       // 8 bits: duty from 0 to 255

int brightness = 0;
int step = 5;

void setup() {
  ledcAttach(LED_PIN, FREQUENCY, RESOLUTION);
}

void loop() {
  ledcWrite(LED_PIN, brightness);

  brightness += step;
  if (brightness <= 0 || brightness >= 255) {
    step = -step;               // turn around at both ends
  }

  delay(20);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'afterglow', group: 'light', title: 'An LED that fades out by itself',
    about: 'A capacitor next to the LED keeps it alight for a moment after the pin has let go.',
    build: (b) => b.board()
      .plug('resistor', 'r1', 'c4', { props: { ohms: 100 } })
      .plug('elcap', 'c1', 'a8', { props: { nf: 2200000 } })
      .plug('resistor', 'r2', 'd8')
      .plug('led', 'led1', 'a12')
      .wire('esp:D4', 'bb:e4', 'yellow')
      .wire('bb:b9', 'bb:b13', 'black')
      .wire('bb:c13', 'bb:tn15', 'black')
      .wire('esp:GND2', 'bb:tn1', 'black'),
    code: `// The LED goes out slowly: when the pin lets go, the capacitor
// still holds enough charge to feed it for a moment.

const int PIN = 4;

void setup() {
}

void loop() {
  pinMode(PIN, OUTPUT);
  digitalWrite(PIN, HIGH);    // lights the LED and fills the capacitor
  delay(1500);

  pinMode(PIN, INPUT);        // lets go: the pin neither feeds nor drains
  delay(2500);                // the LED lives on what the capacitor holds
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'smooth', group: 'light', title: 'PWM smoothed into a voltage',
    about: 'A resistor and a capacitor turn the pulses of a PWM pin into a steady voltage, and analogRead() measures it.',
    build: (b) => rcOnD4(b, 100000, 'capacitor', 1000),
    code: `// A PWM pin only knows 0 V and 3.3 V and switches between them very fast.
// A resistor and a capacitor behind it even the pulses out: what is left
// is a voltage in between, set by the duty cycle.
//
// The Plotter tab draws both lines. The converter of the ESP32 sees about
// 0.15 V to 3.1 V, so the measured line stops short at both ends.

const int PWM_PIN = 4;
const int SENSE_PIN = 34;       // ADC1, input only

int duty = 0;                   // 0 ... 255

void setup() {
  Serial.begin(115200);
  ledcAttach(PWM_PIN, 5000, 8);
}

void loop() {
  ledcWrite(PWM_PIN, duty);

  // one second on every step
  for (int i = 0; i < 20; i++) {
    Serial.print("set:");
    Serial.print(duty * 3.3 / 255.0);
    Serial.print(" measured:");
    Serial.println(analogReadMilliVolts(SENSE_PIN) / 1000.0);
    delay(50);
  }

  duty += 51;
  if (duty > 255) duty = 0;
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'traffic', group: 'light', title: 'Traffic light without delay()',
    about: 'Three LEDs run as a state machine timed with millis().',
    build: (b) => b.board()
      .plug('resistor', 'r1', 'c4').plug('led', 'led1', 'a8', { props: { color: 'red' } })
      .plug('resistor', 'r2', 'c10').plug('led', 'led2', 'a14', { props: { color: 'yellow' } })
      .plug('resistor', 'r3', 'c16').plug('led', 'led3', 'a20', { props: { color: 'green' } })
      .wire('esp:D19', 'bb:e4', 'orange').wire('esp:D18', 'bb:e10', 'yellow').wire('esp:D5', 'bb:e16', 'green')
      .wire('bb:b9', 'bb:tn9', 'black').wire('bb:b15', 'bb:tn15', 'black').wire('bb:b21', 'bb:tn21', 'black')
      .wire('esp:GND2', 'bb:tn1', 'black'),
    code: `// A traffic light as a state machine, timed with millis().

const int RED_PIN = 19;
const int YELLOW_PIN = 18;
const int GREEN_PIN = 5;

enum Phase { STOP, GET_READY, GO, CAUTION };

Phase phase = STOP;
unsigned long phaseStart = 0;
unsigned long lastDot = 0;

// How long each phase lasts, in milliseconds.
unsigned long durationOf(Phase p) {
  switch (p) {
    case STOP:      return 3000;
    case GET_READY: return 1000;
    case GO:        return 3000;
    default:        return 1000;   // CAUTION
  }
}

void showPhase() {
  digitalWrite(RED_PIN,    phase == STOP || phase == GET_READY);
  digitalWrite(YELLOW_PIN, phase == GET_READY || phase == CAUTION);
  digitalWrite(GREEN_PIN,  phase == GO);
}

void setup() {
  Serial.begin(115200);
  pinMode(RED_PIN, OUTPUT);
  pinMode(YELLOW_PIN, OUTPUT);
  pinMode(GREEN_PIN, OUTPUT);
  showPhase();
}

void loop() {
  unsigned long now = millis();

  // Has the current phase run its time?
  if (now - phaseStart >= durationOf(phase)) {
    phaseStart = now;
    switch (phase) {
      case STOP:      phase = GET_READY; break;
      case GET_READY: phase = GO;        break;
      case GO:        phase = CAUTION;   break;
      case CAUTION:   phase = STOP;      break;
    }
    showPhase();
    Serial.println();
    Serial.print("phase ");
    Serial.print(phase);
    Serial.print(' ');
  }

  // The loop is never blocked, so other work can happen here.
  if (now - lastDot >= 100) {
    lastDot = now;
    Serial.print('.');
  }
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'rgb', group: 'light', title: 'Colours on an RGB LED',
    about: 'Three PWM pins mix the colours of a common-cathode RGB LED.',
    build: (b) => b.board()
      .plug('rgbled', 'rgb1', 'a10')
      .plug('resistor', 'r1', 'c6').plug('resistor', 'r2', 'b12').plug('resistor', 'r3', 'd13')
      .wire('esp:D19', 'bb:e6', 'orange').wire('esp:D18', 'bb:e16', 'green').wire('esp:D5', 'bb:e17', 'blue')
      .wire('bb:e11', 'esp:GND2', 'black'),
    code: `// Colour mixing with a common-cathode RGB LED.

const int RED_PIN = 19;
const int GREEN_PIN = 18;
const int BLUE_PIN = 5;

// Each value runs from 0 (off) to 255 (full).
void setColor(int red, int green, int blue) {
  analogWrite(RED_PIN, red);
  analogWrite(GREEN_PIN, green);
  analogWrite(BLUE_PIN, blue);
}

void setup() {
  setColor(0, 0, 0);
}

void loop() {
  setColor(255, 0, 0);     delay(700);   // red
  setColor(0, 255, 0);     delay(700);   // green
  setColor(0, 0, 255);     delay(700);   // blue
  setColor(255, 255, 0);   delay(700);   // yellow
  setColor(0, 255, 255);   delay(700);   // cyan
  setColor(255, 0, 255);   delay(700);   // magenta
  setColor(255, 255, 255); delay(700);   // white

  // Smooth trip around the colour wheel.
  for (int i = 0; i <= 255; i += 3) { setColor(255 - i, i, 0); delay(12); }
  for (int i = 0; i <= 255; i += 3) { setColor(0, 255 - i, i); delay(12); }
  for (int i = 0; i <= 255; i += 3) { setColor(i, 0, 255 - i); delay(12); }
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'buzzer', group: 'light', title: 'A melody on a buzzer',
    about: 'tone() plays notes from an array on a piezo buzzer.',
    build: (b) => b.board().plug('buzzer', 'bz1', 'a10')
      .wire('esp:D18', 'bb:c10', 'yellow').wire('bb:c12', 'esp:GND2', 'black'),
    code: `// Play a short melody on a passive piezo buzzer.

const int BUZZER_PIN = 18;
const int TEMPO = 140;      // beats per minute

// 0 is a rest.
int melody[] = {
  NOTE_E5, NOTE_E5, 0, NOTE_E5, 0, NOTE_C5, NOTE_E5, 0,
  NOTE_G5, 0, 0, 0, NOTE_G4, 0, 0, 0
};

// Length of each note in sixteenths.
int lengths[] = {
  1, 1, 1, 1, 1, 1, 1, 1,
  1, 1, 1, 1, 1, 1, 1, 1
};

void setup() {
  pinMode(BUZZER_PIN, OUTPUT);
}

void loop() {
  int count = sizeof(melody) / sizeof(melody[0]);
  int sixteenth = 60000 / TEMPO / 4;      // milliseconds

  for (int i = 0; i < count; i++) {
    int duration = lengths[i] * sixteenth;
    if (melody[i] > 0) {
      tone(BUZZER_PIN, melody[i], duration * 0.9);   // short gap between notes
    }
    delay(duration);
  }

  noTone(BUZZER_PIN);
  delay(1500);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'neopixel', group: 'light', title: 'A NeoPixel rainbow',
    about: 'A rainbow turns around a ring of twelve addressable LEDs.',
    build: (b) => b.place('neopixel', 'ring1', -220, 236)
      .wire('ring1:DIN', 'esp:D13', 'green')
      .wire('ring1:GND', 'esp:GND1', 'black')
      .wire('ring1:VCC', 'esp:VIN', 'red', [[-190, 292], [-70, 306]]),
    code: `// A rotating rainbow on a 12-pixel NeoPixel ring.

#include <Adafruit_NeoPixel.h>

const int DATA_PIN = 13;
const int NUM_PIXELS = 12;

Adafruit_NeoPixel ring(NUM_PIXELS, DATA_PIN, NEO_GRB + NEO_KHZ800);

unsigned int firstHue = 0;

void setup() {
  ring.begin();
  ring.setBrightness(60);    // 0 to 255. Keep it low: full power is blinding.
  ring.show();               // all pixels off
}

void loop() {
  for (int i = 0; i < NUM_PIXELS; i++) {
    // Spread the full colour wheel (0 to 65535) around the ring.
    unsigned int hue = firstHue + i * (65536 / NUM_PIXELS);
    ring.setPixelColor(i, ring.ColorHSV(hue, 255, 255));
  }
  ring.show();               // send the colours to the LEDs

  firstHue += 512;           // rotate a little
  delay(30);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'strip', group: 'light', title: 'A comet on an LED strip',
    about: 'A light runs back and forth along a strip of sixteen addressable LEDs and leaves a trail that fades.',
    build: (b) => b.place('strip', 'strip1', -110, -96)
      .wire('strip1:DIN', 'esp:D13', 'green', [[-64, 150]])
      .wire('strip1:GND', 'esp:GND1', 'black', [[-108, 180]])
      .wire('strip1:VCC', 'esp:VIN', 'red', [[-86, 190]]),
    code: `// A comet on a strip of 16 addressable LEDs: a bright head that runs back
// and forth, and a trail behind it that fades out.

#include <Adafruit_NeoPixel.h>

const int DATA_PIN = 13;
const int NUM_LEDS = 16;      // the same number as the strip on the bench has

Adafruit_NeoPixel strip(NUM_LEDS, DATA_PIN, NEO_GRB + NEO_KHZ800);

int level[NUM_LEDS];          // how bright each LED is, 0 to 255
int head = 0;
int step = 1;

void setup() {
  strip.begin();
  strip.setBrightness(80);    // 0 to 255
  strip.show();               // all LEDs off
}

void loop() {
  // Every LED loses some of its light, then the head gets all of it.
  for (int i = 0; i < NUM_LEDS; i++) {
    level[i] = level[i] * 6 / 10;
  }
  level[head] = 255;

  for (int i = 0; i < NUM_LEDS; i++) {
    strip.setPixelColor(i, strip.Color(level[i], level[i] / 4, 0));
  }
  strip.show();               // send the colours to the LEDs

  head += step;
  if (head == 0 || head == NUM_LEDS - 1) step = -step;   // turn around at both ends
  delay(45);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'neomatrix', group: 'light', title: 'A rainbow on an LED panel',
    about: 'Sixty-four addressable LEDs in a square: a rainbow moves across them along the diagonal.',
    build: (b) => b.place('neomatrix', 'panel1', -236, 236)
      .wire('panel1:DIN', 'esp:D13', 'green')
      .wire('panel1:GND', 'esp:GND1', 'black', [[-200, 296], [-70, 300]])
      .wire('panel1:VCC', 'esp:VIN', 'red', [[-190, 316], [-60, 322]]),
    code: `// A rainbow that moves across a panel of 8 x 8 addressable LEDs.
// To the sketch the panel is a strip of 64 LEDs. led() works out which
// of them sits in a given column and row.

#include <Adafruit_NeoPixel.h>

const int DATA_PIN = 13;
const int SIZE = 8;

Adafruit_NeoPixel panel(SIZE * SIZE, DATA_PIN, NEO_GRB + NEO_KHZ800);

unsigned int firstHue = 0;

// The panel on the bench counts row by row, from the top left.
// Set it to "Zigzag" and every second row runs the other way:
//   return y % 2 ? y * SIZE + SIZE - 1 - x : y * SIZE + x;
int led(int x, int y) {
  return y * SIZE + x;
}

void setup() {
  panel.begin();
  panel.setBrightness(25);    // 64 LEDs at full power are too much for a USB port
  panel.show();
}

void loop() {
  for (int y = 0; y < SIZE; y++) {
    for (int x = 0; x < SIZE; x++) {
      // LEDs on the same diagonal share a colour.
      unsigned int hue = firstHue + (x + y) * 4000;
      panel.setPixelColor(led(x, y), panel.ColorHSV(hue, 255, 255));
    }
  }
  panel.show();

  firstHue += 700;            // move the colours on
  delay(30);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'clap', group: 'light', title: 'A clap switch',
    about: 'A sound sensor module turns the on-board LED on and off with every loud noise. Hold the mouse on the microphone to clap.',
    build: (b) => b.board().plug('mic', 'mic1', 'a10')
      .wire('bb:e10', 'esp:D34', 'green', OVER)
      .wire('bb:e11', 'esp:GND2', 'black')
      .wire('esp:3V3', 'bb:e12', 'red')
      .wire('bb:e13', 'esp:D4', 'yellow'),
    code: `// A clap switch: every loud noise turns the on-board LED on or off.
// Hold the mouse on the microphone of the module to clap, or move the
// "Sound level" slider above the bench past the threshold.

const int LOUD_PIN = 4;       // DO: HIGH while it is louder than the threshold
const int LEVEL_PIN = 34;     // AO: how loud it is, as a voltage

bool lampOn = false;
bool wasLoud = false;
unsigned long lastPrint = 0;

void setup() {
  Serial.begin(115200);
  pinMode(LOUD_PIN, INPUT);
  pinMode(LED_BUILTIN, OUTPUT);
}

void loop() {
  bool loud = digitalRead(LOUD_PIN) == HIGH;
  if (loud && !wasLoud) {     // a noise has just begun
    lampOn = !lampOn;
    digitalWrite(LED_BUILTIN, lampOn ? HIGH : LOW);
  }
  wasLoud = loud;

  // The loudness five times a second: the Plotter tab draws it.
  if (millis() - lastPrint >= 200) {
    lastPrint = millis();
    Serial.print("level:");
    Serial.println(analogRead(LEVEL_PIN));
  }
  delay(5);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'shift', group: 'light', title: 'Eight LEDs on three pins',
    about: 'A 74HC595 shift register takes eight bits in on one wire and puts them on eight outputs: a light that runs back and forth.',
    // The LEDs stand in a row right of the chip. Each has a resistor that bridges the gap of
    // the breadboard below it, and Q1 to Q7 fan out to those from the lower side of the chip;
    // Q0 comes from the upper side and goes round the chip.
    build: (b) => {
      b.board().plug('hc595', 'u1', 'f2');
      for (let i = 0; i < 8; i++) {
        const col = 12 + 2 * i;
        b.plug('led', 'led' + (i + 1), 'a' + col, { props: { color: 'red' } })
          .plug('resistor', 'r' + (i + 1), 'd' + col, { rot: 90 })
          .wire('bb:b' + (col + 1), 'bb:tn' + (col + 1), 'black');
        if (i) b.wire('bb:j' + (1 + i), 'bb:g' + col, 'yellow');
      }
      const turn = b.hole('d10');
      return b.wire('bb:d3', 'bb:g12', 'yellow', [[turn.x + 10, turn.y]])
        .wire('esp:3V3', 'bb:bp1', 'red').wire('esp:GND2', 'bb:bn1', 'black')
        .wire('bb:tp28', 'bb:bp28', 'red').wire('bb:tn29', 'bb:bn29', 'black')
        .wire('bb:a2', 'bb:tp2', 'red').wire('bb:a8', 'bb:tp8', 'red')
        .wire('bb:a5', 'bb:tn5', 'black').wire('bb:j9', 'bb:bn9', 'black')
        .wire('esp:D23', 'bb:b4', 'blue').wire('esp:D18', 'bb:b7', 'orange').wire('esp:D5', 'bb:c6', 'green');
    },
    code: `// A 74HC595 shift register: eight LEDs on three GPIOs.
// The eight bits go in one after the other on DATA, one with every pulse on CLOCK.
// A rising edge on LATCH then puts all eight on the outputs at the same moment.

const int DATA_PIN = 23;                    // DS
const int CLOCK_PIN = 18;                   // SHCP
const int LATCH_PIN = 5;                    // STCP

void show(byte bits) {
  digitalWrite(LATCH_PIN, LOW);
  shiftOut(DATA_PIN, CLOCK_PIN, MSBFIRST, bits);
  digitalWrite(LATCH_PIN, HIGH);            // now the outputs change
}

void setup() {
  pinMode(DATA_PIN, OUTPUT);
  pinMode(CLOCK_PIN, OUTPUT);
  pinMode(LATCH_PIN, OUTPUT);
  show(0);
}

void loop() {
  // one light from Q0 to Q7 and back
  for (int i = 0; i < 8; i++) {
    show(1 << i);
    delay(120);
  }
  for (int i = 6; i > 0; i--) {
    show(1 << i);
    delay(120);
  }

  // and the numbers 0 to 255 in binary
  for (int n = 0; n < 256; n++) {
    show(n);
    delay(40);
  }
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'ldr', group: 'sense', title: 'A night light',
    about: 'A photoresistor in a voltage divider switches an LED on when it gets dark.',
    build: (b) => b.board()
      .plug('ldr', 'ldr1', 'a10').plug('resistor', 'r1', 'c11', { props: { ohms: 10000 } })
      .plug('resistor', 'r2', 'c17').plug('led', 'led1', 'a21', { props: { color: 'white' } })
      .wire('esp:3V3', 'bb:e10', 'red')
      .wire('bb:d11', 'esp:D34', 'green', OVER)
      .wire('bb:b15', 'bb:tn15', 'black')
      .wire('esp:D4', 'bb:e17', 'yellow')
      .wire('bb:b22', 'bb:tn22', 'black')
      .wire('esp:GND2', 'bb:tn1', 'black'),
    code: `// Switch a light on when it gets dark.

const int LDR_PIN = 34;
const int LED_PIN = 4;

const int DARK = 1200;      // turn on below this reading
const int BRIGHT = 1800;    // turn off above this reading

bool lightOn = false;

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
}

void loop() {
  int level = analogRead(LDR_PIN);     // high in bright light

  if (!lightOn && level < DARK) {
    lightOn = true;
  } else if (lightOn && level > BRIGHT) {
    lightOn = false;
  }
  digitalWrite(LED_PIN, lightOn);

  Serial.print("light level: ");
  Serial.print(level);
  Serial.println(lightOn ? "  -> lamp on" : "");

  delay(300);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'ntc', group: 'sense', title: 'A thermometer from a thermistor',
    about: 'A 10 kΩ NTC in a voltage divider, and the formula that turns its resistance into degrees.',
    build: (b) => b.board()
      .plug('ntc', 'rt1', 'a10').plug('resistor', 'r1', 'c11', { props: { ohms: 10000 } })
      .wire('esp:3V3', 'bb:e10', 'red')
      .wire('bb:d11', 'esp:D34', 'green', OVER)
      .wire('bb:b15', 'bb:tn15', 'black')
      .wire('esp:GND2', 'bb:tn1', 'black'),
    code: `// A thermometer made of a thermistor and a resistor.
// Move the temperature slider of the thermistor and watch the numbers follow.

const int NTC_PIN = 34;

const float R_FIXED = 10000.0;   // the resistor between the pin and GND
const float R_25 = 10000.0;      // the thermistor at 25 degrees
const float BETA = 3950.0;       // how steeply it changes, from its data sheet

void setup() {
  Serial.begin(115200);
}

void loop() {
  // The thermistor is on the 3V3 side, so the voltage rises as it gets warmer.
  float volts = analogReadMilliVolts(NTC_PIN) / 1000.0;

  if (volts < 0.01) {
    Serial.println("no voltage at the pin: check the wiring");
  } else {
    float ohms = R_FIXED * (3.3 - volts) / volts;
    float kelvin = 1.0 / (1.0 / 298.15 + log(ohms / R_25) / BETA);

    Serial.print(volts, 2);
    Serial.print(" V   ");
    Serial.print(ohms / 1000.0, 1);
    Serial.print(" kOhm   ");
    Serial.print(kelvin - 273.15, 1);
    Serial.println(" C");
  }

  delay(500);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'soil', group: 'sense', title: 'Does the plant need water?',
    about: 'A soil moisture sensor as a percentage, and the on-board LED as a reminder to water.',
    build: (b) => b.board().plug('soil', 'soil1', 'a10')
      .wire('esp:GND2', 'bb:c10', 'black')
      .wire('esp:3V3', 'bb:e11', 'red')
      .wire('bb:d12', 'esp:D34', 'green', OVER),
    code: `// A soil moisture sensor. The on-board LED lights up when the soil is too dry.
// Move the moisture slider of the sensor to water the plant, or to let it dry out.

const int SOIL_PIN = 34;
const int LED_PIN = 2;

// What analogRead() gives in dry air and in a glass of water.
// No two sensors are alike: measure both with yours and put the numbers here.
const int DRY = 3190;
const int WET = 1160;

const int THIRSTY = 30;   // below this many percent the LED goes on
const int FINE = 40;      // above this many percent it goes off again

bool thirsty = false;

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
}

void loop() {
  int raw = analogRead(SOIL_PIN);       // high when dry, low when wet
  int percent = constrain(map(raw, DRY, WET, 0, 100), 0, 100);

  if (percent < THIRSTY) {
    thirsty = true;
  } else if (percent > FINE) {
    thirsty = false;
  }
  digitalWrite(LED_PIN, thirsty);

  Serial.print("reading ");
  Serial.print(raw);
  Serial.print("   moisture ");
  Serial.print(percent);
  Serial.println(thirsty ? " %   -> water me" : " %");

  delay(1000);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'reed', group: 'sense', title: 'A door contact',
    about: 'A reed switch and a magnet tell whether a door is open, and count how often it was opened.',
    build: (b) => b.board().plug('reed', 'sw1', 'a10', { props: { pos: 1 } })
      .wire('bb:e10', 'esp:D15', 'blue')
      .wire('bb:e14', 'esp:GND2', 'black'),
    code: `// A door contact: the reed switch sits on the frame, the magnet on the door.
// Click the switch to move the magnet away (door open) and back (door closed).

const int REED_PIN = 15;
const int LED_PIN = 2;

bool doorOpen = false;
int openings = 0;

void setup() {
  Serial.begin(115200);
  pinMode(REED_PIN, INPUT_PULLUP);   // HIGH while the blades are apart
  pinMode(LED_PIN, OUTPUT);
}

void loop() {
  bool apart = digitalRead(REED_PIN) == HIGH;

  if (apart != doorOpen) {
    delay(20);                        // the blades bounce: look again when they rest
    apart = digitalRead(REED_PIN) == HIGH;
  }

  if (apart != doorOpen) {
    doorOpen = apart;
    digitalWrite(LED_PIN, doorOpen);
    if (doorOpen) {
      openings++;
      Serial.print("door open, for the ");
      Serial.print(openings);
      Serial.println(". time");
    } else {
      Serial.println("door closed");
    }
  }
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'dht', group: 'sense', title: 'Temperature and humidity',
    about: 'Reads a DHT22 every two seconds and prints the values.',
    build: (b) => b.board().plug('dht22', 'dht1', 'a10')
      .wire('esp:3V3', 'bb:e10', 'red').wire('bb:e11', 'esp:D4', 'yellow').wire('bb:e13', 'esp:GND2', 'black'),
    code: `// Read a DHT22 every two seconds and print the result.

#include <DHT.h>

const int DHT_PIN = 4;

DHT dht(DHT_PIN, DHT22);

void setup() {
  Serial.begin(115200);
  dht.begin();
  Serial.println("DHT22 ready");
}

void loop() {
  delay(2000);                              // the sensor needs 2 s per reading

  float humidity = dht.readHumidity();
  float celsius = dht.readTemperature();

  if (isnan(humidity) || isnan(celsius)) {
    Serial.println("Reading failed. Check the wiring.");
    return;                                 // try again on the next loop
  }

  Serial.print("Temperature: ");
  Serial.print(celsius, 1);
  Serial.print(" C   Humidity: ");
  Serial.print(humidity, 0);
  Serial.println(" %");
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'ultrasonic', group: 'sense', title: 'Distance with an HC-SR04',
    about: 'pulseIn() times the echo. Two resistors bring the 5 V echo down to 3.3 V.',
    build: (b) => b.board().plug('hcsr04', 'us1', 'a10', { props: { distance: 60 } })
      .plug('resistor', 'r1', 'c12', { props: { ohms: 1000 } })
      .plug('resistor', 'r2', 'd16', { props: { ohms: 2000 } })
      .wire('esp:VIN', 'bb:tp1', 'red', VIN_TO_RAIL)
      .wire('bb:tp3', 'bb:d10', 'red', [[420, 70]])
      .wire('esp:D5', 'bb:e11', 'yellow')
      .wire('esp:D18', 'bb:e16', 'green')
      .wire('bb:e13', 'esp:GND2', 'black')
      .wire('bb:c20', 'bb:d13', 'black'),
    code: `// Distance measurement with an HC-SR04 ultrasonic sensor.

const int TRIG_PIN = 5;
const int ECHO_PIN = 18;    // through a 1k / 2k voltage divider

void setup() {
  Serial.begin(115200);
  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
}

float readDistanceCm() {
  // A clean 10 microsecond trigger pulse.
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(2);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);

  // How long does ECHO stay HIGH? Give up after 30 ms (about 5 m).
  unsigned long duration = pulseIn(ECHO_PIN, HIGH, 30000);
  if (duration == 0) {
    return -1;                       // no echo
  }
  return duration * 0.0343 / 2;      // there and back
}

void loop() {
  float distance = readDistanceCm();

  if (distance < 0) {
    Serial.println("No echo");
  } else {
    Serial.print("Distance: ");
    Serial.print(distance, 1);
    Serial.println(" cm");
  }

  delay(500);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'pir', group: 'sense', title: 'A motion alarm',
    about: 'A PIR sensor sets off the on-board LED and a buzzer.',
    build: (b) => b.place('pir', 'pir1', -200, 140).place('buzzer', 'bz1', 320, 236)
      .wire('pir1:VCC', 'esp:VIN', 'red', [[-196, 236], [-80, 300]])
      .wire('pir1:OUT', 'esp:D27', 'green')
      .wire('pir1:GND', 'esp:GND1', 'black')
      .wire('bz1:P', 'esp:D4', 'yellow')
      .wire('bz1:N', 'esp:GND2', 'black', [[352, 276]]),
    code: `// Motion alarm: PIR sensor in, LED and buzzer out.

const int PIR_PIN = 27;
const int BUZZER_PIN = 4;
const int LED_PIN = 2;

bool wasMotion = false;

void setup() {
  Serial.begin(115200);
  pinMode(PIR_PIN, INPUT);
  pinMode(LED_PIN, OUTPUT);
  pinMode(BUZZER_PIN, OUTPUT);
  Serial.println("Alarm armed");
}

void loop() {
  bool motion = digitalRead(PIR_PIN) == HIGH;

  if (motion && !wasMotion) Serial.println("Motion detected!");
  if (!motion && wasMotion) Serial.println("All quiet again");
  wasMotion = motion;

  digitalWrite(LED_PIN, motion);

  if (motion) {
    // Beep for the first 150 ms of every 300 ms.
    if (millis() % 300 < 150) {
      tone(BUZZER_PIN, 2000);
    } else {
      noTone(BUZZER_PIN);
    }
  } else {
    noTone(BUZZER_PIN);
  }

  delay(10);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'gyro', group: 'sense', title: 'Tilt angles from an MPU6050',
    about: 'Roll and pitch worked out from gravity, and how fast the module turns.',
    build: (b) => b.board().plug('mpu6050', 'mpu1', 'a10', { props: { roll: 12, pitch: -6 } })
      .wire('esp:3V3', 'bb:e10', 'red')
      .wire('bb:e11', 'esp:GND2', 'black')
      .wire('bb:d12', 'esp:D22', 'yellow')
      .wire('bb:c13', 'esp:D21', 'blue'),
    code: `// Tilt angles from an MPU6050.
// Move the Roll, Pitch and Turn sliders of the part, or hold the mouse on its chip to shake it.

#include <Wire.h>
#include <Adafruit_MPU6050.h>
#include <Adafruit_Sensor.h>

Adafruit_MPU6050 mpu;

const float LIMIT = 30;         // degrees of tilt that switch the LED on

void setup() {
  Serial.begin(115200);
  pinMode(LED_BUILTIN, OUTPUT);

  if (!mpu.begin()) {
    Serial.println("MPU6050 not found");
    while (true) { delay(1000); }
  }
  mpu.setAccelerometerRange(MPU6050_RANGE_8_G);
  mpu.setGyroRange(MPU6050_RANGE_500_DEG);
  mpu.setFilterBandwidth(MPU6050_BAND_21_HZ);
}

void loop() {
  sensors_event_t a, g, temp;
  mpu.getEvent(&a, &g, &temp);

  // At rest the only acceleration is gravity, and its direction tells the tilt.
  float ax = a.acceleration.x, ay = a.acceleration.y, az = a.acceleration.z;
  float roll = atan2(ay, az) * RAD_TO_DEG;
  float pitch = atan2(-ax, sqrt(ay * ay + az * az)) * RAD_TO_DEG;

  Serial.print("Roll ");
  Serial.print(roll, 1);
  Serial.print("  Pitch ");
  Serial.print(pitch, 1);

  // The gyro does not know the angle, only how fast it changes at this moment.
  Serial.print("  Turning ");
  Serial.print(g.gyro.z * RAD_TO_DEG, 0);
  Serial.println(" deg/s");

  digitalWrite(LED_BUILTIN, fabs(roll) > LIMIT || fabs(pitch) > LIMIT);
  delay(200);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'registers', group: 'sense', title: 'A sensor read register by register',
    about: 'The MPU6050 without a library: raw bytes over the I2C bus, as its data sheet describes them.',
    build: (b) => b.board().plug('mpu6050', 'mpu1', 'a10', { props: { roll: -25, pitch: 10 } })
      .wire('esp:3V3', 'bb:e10', 'red')
      .wire('bb:e11', 'esp:GND2', 'black')
      .wire('bb:d12', 'esp:D22', 'yellow')
      .wire('bb:c13', 'esp:D21', 'blue'),
    code: `// The MPU6050 without a library: its registers, read byte by byte over I2C.

#include <Wire.h>

const int MPU = 0x68;           // 0x69 when the AD0 pin is on 3V3

// register numbers from the data sheet
const int WHO_AM_I = 0x75;
const int PWR_MGMT_1 = 0x6B;
const int ACCEL_XOUT_H = 0x3B;

int readRegister(int reg) {
  Wire.beginTransmission(MPU);
  Wire.write(reg);                  // which register comes next
  Wire.endTransmission(false);      // false: keep the bus for the read
  Wire.requestFrom(MPU, 1);
  return Wire.read();
}

void writeRegister(int reg, int value) {
  Wire.beginTransmission(MPU);
  Wire.write(reg);
  Wire.write(value);
  Wire.endTransmission();
}

void setup() {
  Serial.begin(115200);
  Wire.begin();

  Serial.print("WHO_AM_I = 0x");
  Serial.println(readRegister(WHO_AM_I), HEX);

  // The chip sleeps after power-up and reads zero. Clearing this register wakes it.
  writeRegister(PWR_MGMT_1, 0);
}

void loop() {
  // 14 bytes in a row: acceleration x y z, temperature, rotation x y z.
  // Each value is two bytes, the high one first.
  Wire.beginTransmission(MPU);
  Wire.write(ACCEL_XOUT_H);
  Wire.endTransmission(false);
  Wire.requestFrom(MPU, 14);

  int16_t ax = Wire.read() << 8 | Wire.read();
  int16_t ay = Wire.read() << 8 | Wire.read();
  int16_t az = Wire.read() << 8 | Wire.read();
  int16_t rawTemp = Wire.read() << 8 | Wire.read();
  int16_t gx = Wire.read() << 8 | Wire.read();
  int16_t gy = Wire.read() << 8 | Wire.read();
  int16_t gz = Wire.read() << 8 | Wire.read();

  // In the range of 2 g that the chip starts with, 16384 steps are 1 g,
  // and 131 steps are one degree a second.
  Serial.print("g: ");
  Serial.print(ax / 16384.0, 2);
  Serial.print(" ");
  Serial.print(ay / 16384.0, 2);
  Serial.print(" ");
  Serial.print(az / 16384.0, 2);
  Serial.print("   deg/s: ");
  Serial.print(gx / 131.0, 0);
  Serial.print(" ");
  Serial.print(gy / 131.0, 0);
  Serial.print(" ");
  Serial.print(gz / 131.0, 0);
  Serial.print("   ");
  Serial.print(rawTemp / 340.0 + 36.53, 1);
  Serial.println(" C");

  delay(500);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'weather', group: 'sense', title: 'Air pressure with a BME280',
    about: 'Temperature, humidity, pressure and the height that follows from it.',
    build: (b) => b.board().plug('bme280', 'bme1', 'a10')
      .wire('esp:3V3', 'bb:e10', 'red')
      .wire('bb:e11', 'esp:GND2', 'black')
      .wire('bb:d12', 'esp:D22', 'yellow')
      .wire('bb:c13', 'esp:D21', 'blue'),
    code: `// Temperature, humidity and air pressure from a BME280.
// Change what the sensor measures with the sliders of the part.

#include <Wire.h>
#include <Adafruit_Sensor.h>
#include <Adafruit_BME280.h>

Adafruit_BME280 bme;

const float SEA_LEVEL_HPA = 1013.25;    // pressure at sea level on an average day

void setup() {
  Serial.begin(115200);

  // Most modules answer at 0x76, a few at 0x77.
  if (!bme.begin(0x76)) {
    Serial.println("BME280 not found");
    while (true) { delay(1000); }
  }
}

void loop() {
  float temperature = bme.readTemperature();
  float pressure = bme.readPressure() / 100.0;    // pascals to hPa
  float humidity = bme.readHumidity();

  Serial.print(temperature, 1);
  Serial.print(" C   ");
  Serial.print(humidity, 0);
  Serial.print(" %   ");
  Serial.print(pressure, 1);
  Serial.print(" hPa   ");

  // The air gets thinner with height: about 1 hPa less for every 8 metres.
  Serial.print(bme.readAltitude(SEA_LEVEL_HPA), 0);
  Serial.println(" m above sea level");

  delay(2000);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'gps', group: 'sense', title: 'Where am I? A GPS receiver',
    about: 'A NEO-6M sends its position once a second over a serial wire, and TinyGPS++ reads it.',
    build: (b) => b.board().plug('gps', 'gps1', 'a10')
      .wire('esp:3V3', 'bb:e10', 'red')
      .wire('bb:d12', 'esp:RX2', 'green')
      .wire('bb:e13', 'esp:GND2', 'black'),
    code: `// Position, height and time from a NEO-6M GPS receiver.
// Select the receiver to say where it is, or to take away its view of the sky.

#include <TinyGPS++.h>

const int RX_PIN = 16;    // RX2: here the TX pin of the receiver comes in
const int TX_PIN = 17;    // TX2: not wired, the receiver needs nothing from us

TinyGPSPlus gps;
unsigned long lastPrint = 0;

void setup() {
  Serial.begin(115200);
  // A NEO-6M talks at 9600 baud.
  Serial2.begin(9600, SERIAL_8N1, RX_PIN, TX_PIN);
  Serial.println("Waiting for the receiver...");
}

void loop() {
  // Hand every character to the library. It puts the sentences together.
  while (Serial2.available() > 0) {
    gps.encode(Serial2.read());
  }

  if (millis() - lastPrint < 1000) return;
  lastPrint = millis();

  if (gps.charsProcessed() < 10) {
    Serial.println("Nothing from the receiver yet: check the wire from TX to RX2.");
    return;
  }

  // No older than two seconds: the receiver still has its fix.
  if (gps.location.isValid() && gps.location.age() < 2000) {
    Serial.print(gps.location.lat(), 6);
    Serial.print(", ");
    Serial.print(gps.location.lng(), 6);
    Serial.print("   ");
    Serial.print(gps.altitude.meters(), 1);
    Serial.print(" m   ");
    Serial.print(gps.speed.kmph(), 1);
    Serial.print(" km/h   ");
    Serial.print(gps.satellites.value());
    Serial.print(" satellites   ");
  } else {
    Serial.print("No fix yet   ");
  }

  // The time comes with the first fix, and it is UTC.
  if (gps.time.isValid() && gps.date.year() > 2000) {
    Serial.printf("%04d-%02d-%02d %02d:%02d:%02d UTC",
      gps.date.year(), gps.date.month(), gps.date.day(),
      gps.time.hour(), gps.time.minute(), gps.time.second());
  }
  Serial.println();
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'adc16', group: 'sense', title: 'Sixteen bits with an ADS1115',
    about: 'An ADS1115 and analogRead() measure the same potentiometer: one tells 32768 steps apart, the other 4096 and not the two ends.',
    build: (b) => b.board().plug('ads1115', 'adc1', 'a10')
      .plug('pot', 'pot1', 'h21')
      .wire('esp:3V3', 'bb:bp1', 'red').wire('esp:GND2', 'bb:bn1', 'black')
      .wire('bb:e10', 'bb:bp10', 'red').wire('bb:e11', 'bb:bn11', 'black')
      .wire('bb:d12', 'esp:D22', 'yellow').wire('bb:c13', 'esp:D21', 'blue')
      .wire('bb:j21', 'bb:bn21', 'black').wire('bb:j23', 'bb:bp23', 'red')
      .wire('bb:i22', 'bb:e16', 'green')
      .wire('bb:b16', 'esp:D34', 'green', [[486, 62], ...OVER]),
    code: `// An ADS1115 measures the voltage of a potentiometer with sixteen bits, and GPIO34
// measures the same voltage with analogRead().
// Turn the knob of the potentiometer to both ends and compare: the ESP32 does not tell
// the lowest and the highest tenth of a volt apart, the ADS1115 does.

#include <Wire.h>
#include <Adafruit_ADS1X15.h>

Adafruit_ADS1115 ads;

const int ADC_PIN = 34;

void setup() {
  Serial.begin(115200);

  // ADDR is left empty, which makes the address 0x48.
  if (!ads.begin()) {
    Serial.println("ADS1115 not found");
    while (true) { delay(1000); }
  }

  // What the numbers stand for: 32767 is 4.096 V, so one step is 0.125 mV.
  // The input itself has to stay below the supply of the chip, which is 3.3 V here.
  ads.setGain(GAIN_ONE);
}

void loop() {
  int16_t counts = ads.readADC_SingleEnded(0);      // A0 against GND
  float volts = ads.computeVolts(counts);

  Serial.print("ADS1115: ");
  Serial.print(counts);
  Serial.print(" = ");
  Serial.print(volts, 4);
  Serial.print(" V     analogRead: ");
  Serial.print(analogReadMilliVolts(ADC_PIN) / 1000.0, 2);
  Serial.println(" V");

  delay(500);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'onewire', group: 'sense', title: 'Two thermometers on one wire',
    about: 'Two DS18B20 share one data wire and one resistor. The sketch finds both and reads each by its address.',
    build: (b) => b.board().plug('ds18b20', 't1', 'a10').plug('ds18b20', 't2', 'a16', { props: { temperature: 4 } })
      .plug('resistor', 'r1', 'c11', { props: { ohms: 4700 } })
      .wire('esp:3V3', 'bb:tp1', 'red').wire('esp:GND2', 'bb:tn1', 'black')
      .wire('bb:b10', 'bb:tn9', 'black').wire('bb:b12', 'bb:tp10', 'red')
      .wire('bb:b16', 'bb:tn14', 'black').wire('bb:b18', 'bb:tp15', 'red')
      .wire('bb:d11', 'bb:d17', 'yellow').wire('bb:e15', 'bb:tp13', 'red')
      .wire('bb:e11', 'esp:D4', 'yellow'),
    code: `// Two DS18B20 thermometers on one data wire.
// The 4.7 kOhm resistor from the data wire to 3V3 is what holds the line HIGH:
// take it out and no sensor answers.

#include <OneWire.h>
#include <DallasTemperature.h>

const int DATA_PIN = 4;

OneWire oneWire(DATA_PIN);
DallasTemperature sensors(&oneWire);

DeviceAddress address;                      // eight bytes

void printAddress(DeviceAddress a) {
  for (int i = 0; i < 8; i++) {
    if (a[i] < 16) Serial.print("0");
    Serial.print(a[i], HEX);
  }
}

void setup() {
  Serial.begin(115200);
  sensors.begin();                          // looks who is on the line

  Serial.print(sensors.getDeviceCount());
  Serial.println(" sensors found");
  for (int i = 0; i < sensors.getDeviceCount(); i++) {
    sensors.getAddress(address, i);
    Serial.print("  ");
    Serial.print(i);
    Serial.print(": ");
    printAddress(address);
    Serial.println();
  }
}

void loop() {
  sensors.requestTemperatures();            // all measure at once: 750 ms

  for (int i = 0; i < sensors.getDeviceCount(); i++) {
    float celsius = sensors.getTempCByIndex(i);
    Serial.print("Sensor ");
    Serial.print(i);
    Serial.print(": ");
    if (celsius == DEVICE_DISCONNECTED_C) {
      Serial.println("no answer");
    } else {
      Serial.print(celsius, 2);
      Serial.println(" C");
    }
  }
  Serial.println();
  delay(1250);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'rfid', group: 'sense', title: 'A lock that knows one card',
    about: 'An RC522 reader reads the number of a tag held to it. The white card is let in, the blue key fob is not.',
    build: (b) => b.place('rc522', 'rf1', 440, 330)
      .wire('rf1:SDA', 'esp:D5', 'yellow').wire('rf1:SCK', 'esp:D18', 'orange').wire('rf1:MOSI', 'esp:D23', 'blue').wire('rf1:MISO', 'esp:D19', 'green')
      .wire('rf1:RST', 'esp:D22', 'white').wire('rf1:3V3', 'esp:3V3', 'red').wire('rf1:GND', 'esp:GND2', 'black'),
    code: `// An RFID reader as a lock: one card is known, everything else is turned away.
// Hold the mouse down on the antenna of the reader to hold the tag to it. The white
// card and the blue key fob can be swapped in the settings of the reader.

#include <SPI.h>
#include <MFRC522.h>

const int SS_PIN = 5;                       // SDA on the module
const int RST_PIN = 22;
const int LED_PIN = LED_BUILTIN;            // the blue LED of the board: the lock

MFRC522 rfid(SS_PIN, RST_PIN);

// the number of the white card
const byte KNOWN[4] = {0x9F, 0xBD, 0x3F, 0xAE};

bool isKnown() {
  if (rfid.uid.size != 4) return false;
  for (byte i = 0; i < 4; i++) {
    if (rfid.uid.uidByte[i] != KNOWN[i]) return false;
  }
  return true;
}

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
  SPI.begin();                              // the library does not do this itself
  rfid.PCD_Init();
  Serial.println("Hold a tag to the reader.");
}

void loop() {
  if (!rfid.PICC_IsNewCardPresent()) return;    // no tag there
  if (!rfid.PICC_ReadCardSerial()) return;      // its number could not be read

  Serial.print("Tag");
  for (byte i = 0; i < rfid.uid.size; i++) {
    Serial.print(rfid.uid.uidByte[i] < 0x10 ? " 0" : " ");
    Serial.print(rfid.uid.uidByte[i], HEX);
  }

  if (isKnown()) {
    Serial.println(": come in");
    digitalWrite(LED_PIN, HIGH);            // open for two seconds
    delay(2000);
    digitalWrite(LED_PIN, LOW);
  } else {
    Serial.println(": not known");
    for (int i = 0; i < 3; i++) {           // three short flashes
      digitalWrite(LED_PIN, HIGH);
      delay(80);
      digitalWrite(LED_PIN, LOW);
      delay(80);
    }
  }

  rfid.PICC_HaltA();                        // this tag is done: wait for the next one
  rfid.PCD_StopCrypto1();
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'servo', group: 'power', title: 'Sweep a servo',
    about: 'An SG90 turns back and forth between 0° and 180°.',
    build: (b) => b.place('servo', 'servo1', -220, 236)
      .wire('servo1:SIG', 'esp:D13', 'orange')
      .wire('servo1:GND', 'esp:GND1', 'black')
      .wire('servo1:V+', 'esp:VIN', 'red', [[-190, 292], [-70, 306]]),
    code: `// Sweep a servo back and forth.

#include <ESP32Servo.h>

const int SERVO_PIN = 13;

Servo myServo;

void setup() {
  myServo.attach(SERVO_PIN);     // start sending pulses
  myServo.write(90);             // go to the middle first
  delay(500);
}

void loop() {
  for (int angle = 0; angle <= 180; angle++) {
    myServo.write(angle);
    delay(15);                   // give the arm time to follow
  }
  for (int angle = 180; angle >= 0; angle--) {
    myServo.write(angle);
    delay(15);
  }
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'lcd', group: 'display', title: 'A thermometer with an LCD',
    about: 'A DHT22 and a 16×2 character LCD on I2C.',
    build: (b) => b.place('lcd1602', 'lcd1', 400, -60).place('dht22', 'dht1', 330, 330)
      .wire('lcd1:GND', 'esp:GND1', 'black', TOP_GND)
      .wire('lcd1:VCC', 'esp:VIN', 'red', TOP_VIN)
      .wire('lcd1:SDA', 'esp:D21', 'blue')
      .wire('lcd1:SCL', 'esp:D22', 'yellow')
      .wire('dht1:VCC', 'esp:3V3', 'red')
      .wire('dht1:DATA', 'esp:D4', 'green', [[296, 318]])
      .wire('dht1:GND', 'esp:GND2', 'black', [[390, 364], [290, 352]]),
    code: `// Show temperature and humidity on a 16x2 character LCD.

#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <DHT.h>

LiquidCrystal_I2C lcd(0x27, 16, 2);    // address, columns, rows
DHT dht(4, DHT22);

// A degree sign, drawn dot by dot. Each B line is one row of five dots.
byte degree[8] = {
  B00110,
  B01001,
  B01001,
  B00110,
  B00000,
  B00000,
  B00000,
  B00000
};

void setup() {
  dht.begin();

  lcd.init();
  lcd.backlight();
  lcd.createChar(0, degree);

  lcd.setCursor(0, 0);
  lcd.print("Temp:");
  lcd.setCursor(0, 1);
  lcd.print("Humidity:");
}

void loop() {
  float celsius = dht.readTemperature();
  float humidity = dht.readHumidity();

  if (isnan(celsius) || isnan(humidity)) {
    lcd.setCursor(10, 0);
    lcd.print("--    ");
    lcd.setCursor(10, 1);
    lcd.print("--    ");
  } else {
    lcd.setCursor(10, 0);
    lcd.print(celsius, 1);
    lcd.write(0);              // our custom degree sign
    lcd.print("C ");

    lcd.setCursor(10, 1);
    lcd.print(humidity, 0);
    lcd.print(" %  ");
  }

  delay(2000);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'oled', group: 'display', title: 'Draw on an OLED',
    about: 'Text and a bouncing ball on a 128×64 display.',
    build: (b) => b.place('oled', 'oled1', 360, 130)
      .wire('oled1:GND', 'esp:GND2', 'black', [[300, 136]])
      .wire('oled1:VCC', 'esp:3V3', 'red', [[366, 104], [280, 112], [262, 240]])
      .wire('oled1:SCL', 'esp:D22', 'yellow')
      .wire('oled1:SDA', 'esp:D21', 'blue', [[404, 96]]),
    code: `// Text and a bouncing ball on a 128x64 OLED.

#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>

const int SCREEN_WIDTH = 128;
const int SCREEN_HEIGHT = 64;

Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, -1);

const int RADIUS = 5;
const int TOP = 12;            // the ball stays below the text line

float x = 30, y = 30;
float speedX = 2.2, speedY = 1.4;
unsigned long frames = 0;

void setup() {
  Serial.begin(115200);
  if (!display.begin(SSD1306_SWITCHCAPVCC, 0x3C)) {
    Serial.println("Display not found");
    while (true) { delay(1000); }
  }
  display.setTextSize(1);
  display.setTextColor(SSD1306_WHITE);
}

void loop() {
  // Move the ball and bounce off the edges.
  x += speedX;
  y += speedY;
  if (x < RADIUS || x > SCREEN_WIDTH - 1 - RADIUS) speedX = -speedX;
  if (y < TOP + RADIUS || y > SCREEN_HEIGHT - 1 - RADIUS) speedY = -speedY;

  // Build the next frame in memory.
  display.clearDisplay();
  display.setCursor(0, 0);
  display.print("ESP32  frame ");
  display.print(frames++);
  display.drawLine(0, 10, SCREEN_WIDTH - 1, 10, SSD1306_WHITE);
  display.drawRect(0, TOP, SCREEN_WIDTH, SCREEN_HEIGHT - TOP, SSD1306_WHITE);
  display.fillCircle(x, y, RADIUS, SSD1306_WHITE);

  display.display();           // show it
  delay(33);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'i2cscan', group: 'display', title: 'An I2C scanner',
    about: 'Two displays on one bus, and a sketch that lists the addresses that answer.',
    build: (b) => b.place('lcd1602', 'lcd1', 400, -80).place('oled', 'oled1', 380, 170)
      .wire('lcd1:GND', 'esp:GND1', 'black', TOP_GND.map(([x, y]) => [x, y - 20]))
      .wire('lcd1:VCC', 'esp:VIN', 'red', TOP_VIN.map(([x, y]) => [x, y - 20]))
      .wire('lcd1:SDA', 'esp:D21', 'blue')
      .wire('lcd1:SCL', 'esp:D22', 'yellow')
      .wire('oled1:GND', 'esp:GND2', 'black', [[310, 178]])
      .wire('oled1:VCC', 'esp:3V3', 'red', [[386, 142], [286, 150], [264, 250]])
      .wire('oled1:SCL', 'esp:D22', 'yellow', [[400, 120]])
      .wire('oled1:SDA', 'esp:D21', 'blue', [[440, 130], [400, 100]]),
    code: `// I2C scanner: which addresses answer?

#include <Wire.h>

void setup() {
  Serial.begin(115200);
  Wire.begin();                 // SDA = GPIO21, SCL = GPIO22
}

void loop() {
  Serial.println("Scanning the I2C bus...");
  int found = 0;

  for (byte address = 1; address < 127; address++) {
    Wire.beginTransmission(address);
    byte error = Wire.endTransmission();

    if (error == 0) {
      Serial.print("  device at 0x");
      if (address < 16) Serial.print("0");
      Serial.println(address, HEX);
      found++;
    }
  }

  Serial.print("Done. Devices found: ");
  Serial.println(found);
  Serial.println();
  delay(5000);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'paint', group: 'display', title: 'Paint on a touch display',
    about: 'A colour display with a touch panel: pick a colour and draw with the mouse.',
    build: (b) => b.board().plug('tft', 'tft1', 'a8')
      .wire('esp:3V3', 'bb:e8', 'red')
      .wire('bb:e9', 'esp:GND2', 'black')
      .wire('bb:e10', 'esp:D5', 'orange')
      .wire('bb:e11', 'esp:D4', 'white')
      .wire('bb:e12', 'esp:D2', 'purple')
      .wire('bb:e13', 'esp:D23', 'blue')
      .wire('bb:e14', 'esp:D18', 'yellow')
      .wire('bb:d8', 'bb:d15', 'red')
      .wire('bb:e16', 'esp:D19', 'green')
      .wire('bb:c14', 'bb:c17', 'yellow')
      .wire('bb:e18', 'esp:D15', 'orange')
      .wire('bb:b13', 'bb:b19', 'blue')
      .wire('bb:b16', 'bb:b20', 'green'),
    code: `// Paint on a 2.8" touch display.
// Press the mouse on the display to draw. The bar at the top picks the colour, X wipes the picture.

#include <SPI.h>
#include <Adafruit_GFX.h>
#include <Adafruit_ILI9341.h>
#include <XPT2046_Touchscreen.h>

// The display and the touch chip share the SPI bus: SCK 18, MOSI 23, MISO 19.
// Each has a select pin of its own.
const int TFT_CS = 5;
const int TFT_DC = 2;
const int TFT_RST = 4;
const int TOUCH_CS = 15;

Adafruit_ILI9341 tft(TFT_CS, TFT_DC, TFT_RST);
XPT2046_Touchscreen ts(TOUCH_CS);

// what the touch chip reads at the two edges of the glass
const int RAW_MIN = 200;
const int RAW_MAX = 3800;

const int BAR = 40;             // height of the colour bar
const int SWATCHES = 6;         // five colours and the X
uint16_t colors[5] = { ILI9341_RED, ILI9341_YELLOW, ILI9341_GREEN, ILI9341_CYAN, ILI9341_WHITE };

int chosen = 0;
int lastX = -1, lastY = -1;     // -1: the finger was up

void drawBar() {
  int w = tft.width() / SWATCHES;
  for (int i = 0; i < 5; i++) {
    tft.fillRect(i * w, 0, w, BAR, colors[i]);
    if (i == chosen) {
      tft.drawRect(i * w + 3, 3, w - 6, BAR - 6, ILI9341_BLACK);
      tft.drawRect(i * w + 4, 4, w - 8, BAR - 8, ILI9341_BLACK);
    }
  }
  tft.fillRect(5 * w, 0, w, BAR, ILI9341_DARKGREY);
  tft.setTextSize(3);
  tft.setTextColor(ILI9341_WHITE);
  tft.setCursor(5 * w + 12, 9);
  tft.print("X");
}

void clearPicture() {
  tft.fillRect(0, BAR, tft.width(), tft.height() - BAR, ILI9341_BLACK);
  tft.setTextSize(1);
  tft.setTextColor(ILI9341_DARKGREY);
  tft.setCursor(8, tft.height() - 14);
  tft.print("press and drag to draw");
}

void setup() {
  Serial.begin(115200);
  tft.begin();
  ts.begin();
  tft.setRotation(0);           // upright, the pins at the bottom
  ts.setRotation(0);            // the same number: x and y count from the same corner
  drawBar();
  clearPicture();
}

void loop() {
  if (!ts.touched()) {
    lastX = -1;
    delay(5);
    return;
  }

  TS_Point p = ts.getPoint();
  int x = map(p.x, RAW_MIN, RAW_MAX, 0, tft.width() - 1);
  int y = map(p.y, RAW_MIN, RAW_MAX, 0, tft.height() - 1);
  x = constrain(x, 0, tft.width() - 1);
  y = constrain(y, 0, tft.height() - 1);

  if (y < BAR) {
    // a press on the bar
    if (lastX < 0) {
      int i = x / (tft.width() / SWATCHES);
      if (i >= 5) clearPicture();
      else chosen = i;
      drawBar();
      Serial.print("Touched the bar at x = ");
      Serial.println(x);
    }
  } else if (lastX >= 0 && lastY >= BAR) {
    // a line from where the finger was, three pixels thick
    tft.drawLine(lastX, lastY, x, y, colors[chosen]);
    tft.drawLine(lastX + 1, lastY, x + 1, y, colors[chosen]);
    tft.drawLine(lastX, lastY + 1, x, y + 1, colors[chosen]);
  } else {
    tft.fillCircle(x, y, 1, colors[chosen]);
  }

  lastX = x;
  lastY = y;
  delay(5);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'segments', group: 'display', title: 'Count on a 7-segment digit',
    about: 'A digit made of seven LEDs counts from 0 to 9. Every segment has a pin and a resistor of its own.',
    // The resistors of the segments on the left of the digit lead to the left, the two of A
    // and B to the right; every wire comes straight from the header that faces the breadboard.
    build: (b) => b.board().plug('sevenseg', 'ds1', 'g13')
      .plug('resistor', 'r1', 'e9').plug('resistor', 'r2', 'd10').plug('resistor', 'r3', 'd16').plug('resistor', 'r4', 'e17')
      .plug('resistor', 'r5', 'i9').plug('resistor', 'r6', 'h10').plug('resistor', 'r7', 'j12')
      .wire('esp:D23', 'bb:a21', 'green').wire('esp:D22', 'bb:a20', 'green')
      .wire('esp:D21', 'bb:b10', 'green').wire('esp:D19', 'bb:c9', 'green')
      .wire('esp:D5', 'bb:f10', 'blue').wire('esp:D4', 'bb:g9', 'blue').wire('esp:D15', 'bb:g12', 'blue')
      .wire('bb:a15', 'bb:tn15', 'black').wire('bb:tn29', 'bb:bn29', 'black').wire('esp:GND2', 'bb:bn1', 'black'),
    code: `// Count from 0 to 9 on a 7-segment digit.
// The segments are called A to G: A at the top, then clockwise, G in the middle.
// This digit has a common cathode: its common leg is on GND, and HIGH lights a segment.

//                       A   B   C   D  E  F   G
const int SEG_PINS[7] = {22, 23, 15, 5, 4, 21, 19};

// which segments make a digit: bit 0 is A, bit 6 is G
const byte DIGITS[10] = {
  0b0111111,   // 0
  0b0000110,   // 1
  0b1011011,   // 2
  0b1001111,   // 3
  0b1100110,   // 4
  0b1101101,   // 5
  0b1111101,   // 6
  0b0000111,   // 7
  0b1111111,   // 8
  0b1101111    // 9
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
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'stopwatch', group: 'display', title: 'A stopwatch on a 4-digit display',
    about: 'Minutes and seconds on a TM1637 display, with the colon blinking. The BOOT button of the board sets it back to zero.',
    build: (b) => b.place('tm1637', 'ds1', 420, 200)
      .wire('ds1:CLK', 'esp:D18', 'yellow').wire('ds1:DIO', 'esp:D19', 'green')
      .wire('ds1:VCC', 'esp:3V3', 'red').wire('ds1:GND', 'esp:GND2', 'black'),
    code: `// A stopwatch on a 4-digit display with a TM1637 chip.
// It shows minutes and seconds; the BOOT button of the board starts it again at zero.

#include <TM1637Display.h>

const int CLK_PIN = 18;
const int DIO_PIN = 19;
const int BUTTON_PIN = 0;                   // the BOOT button: LOW while pressed

TM1637Display display(CLK_PIN, DIO_PIN);

unsigned long startedAt = 0;

void setup() {
  pinMode(BUTTON_PIN, INPUT_PULLUP);
  display.setBrightness(5);                 // 0 to 7
}

void loop() {
  if (digitalRead(BUTTON_PIN) == LOW) startedAt = millis();

  unsigned long ms = millis() - startedAt;
  int seconds = (ms / 1000) % 60;
  int minutes = (ms / 60000) % 100;

  // the colon is on for the first half of every second
  uint8_t dots = (ms % 1000 < 500) ? 0b01000000 : 0;
  display.showNumberDecEx(minutes * 100 + seconds, dots, true);

  delay(50);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'matrix', group: 'display', title: 'Pictures on an LED matrix',
    about: 'Sixty-four LEDs behind a MAX7219 show a face that winks, and then a ball that bounces off the edges.',
    build: (b) => b.place('max7219', 'ds1', 440, 60)
      .wire('ds1:VCC', 'esp:VIN', 'red', TOP_VIN).wire('ds1:GND', 'esp:GND2', 'black')
      .wire('ds1:DIN', 'esp:D23', 'blue').wire('ds1:CS', 'esp:D5', 'green').wire('ds1:CLK', 'esp:D18', 'orange'),
    code: `// An 8 x 8 LED matrix with a MAX7219, driven by the LedControl library.
// A picture is eight bytes, one for every row; the highest bit is the leftmost LED.

#include <LedControl.h>

const int DIN_PIN = 23;
const int CLK_PIN = 18;
const int CS_PIN = 5;

LedControl lc = LedControl(DIN_PIN, CLK_PIN, CS_PIN, 1);    // one module

const byte SMILE[8] = {
  B00111100,
  B01000010,
  B10100101,
  B10000001,
  B10100101,
  B10011001,
  B01000010,
  B00111100
};

const byte WINK[8] = {
  B00111100,
  B01000010,
  B10101101,
  B10000001,
  B10100101,
  B10011001,
  B01000010,
  B00111100
};

void draw(const byte picture[8]) {
  for (int row = 0; row < 8; row++) {
    lc.setRow(0, row, picture[row]);
  }
}

void setup() {
  lc.shutdown(0, false);                    // the chip starts asleep
  lc.setIntensity(0, 6);                    // 0 to 15
  lc.clearDisplay(0);
}

void loop() {
  // the face, winking three times
  for (int i = 0; i < 3; i++) {
    draw(SMILE);
    delay(900);
    draw(WINK);
    delay(250);
  }
  lc.clearDisplay(0);

  // a ball that bounces off the edges
  int x = 1, y = 3, dx = 1, dy = 1;
  for (int step = 0; step < 60; step++) {
    lc.setLed(0, y, x, true);
    delay(70);
    lc.setLed(0, y, x, false);
    if (x + dx < 0 || x + dx > 7) dx = -dx;
    if (y + dy < 0 || y + dy > 7) dy = -dy;
    x += dx;
    y += dy;
  }
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'motor', group: 'power', title: 'A motor switched by a transistor',
    about: 'GPIO4 drives the base of an NPN transistor, and the transistor carries the current of the motor. PWM sets the speed.',
    build: (b) => b.board()
      .plug('npn', 'q1', 'a12')
      .plug('resistor', 'r1', 'd13', { rot: 90, props: { ohms: 470 } })
      .plug('diode', 'd1', 'c14', { rot: 180 })
      .place('motor', 'm1', 520, -90)
      .wire('esp:VIN', 'bb:tp1', 'red', VIN_TO_RAIL)
      .wire('esp:GND2', 'bb:tn1', 'black')
      .wire('bb:a10', 'bb:tp9', 'red')
      .wire('m1:P', 'bb:b10', 'red')
      .wire('m1:N', 'bb:b14', 'black')
      .wire('bb:b12', 'bb:tn11', 'black')
      .wire('esp:D4', 'bb:h13', 'yellow'),
    code: `// A transistor lets a GPIO switch a motor.
//
// The motor draws half an ampere when it starts, a pin gives 20 mA. So the
// pin only feeds the base of the transistor, through 470 Ohm, and the
// transistor switches the motor current. The diode across the motor takes
// the voltage spike a real motor produces when it is switched off.

const int MOTOR_PIN = 4;

void setup() {
  Serial.begin(115200);
  pinMode(MOTOR_PIN, OUTPUT);
}

void loop() {
  // speed up: the duty cycle of the PWM signal sets the speed
  for (int duty = 60; duty <= 255; duty += 5) {
    analogWrite(MOTOR_PIN, duty);
    delay(60);
  }
  Serial.println("full speed");
  delay(2000);

  analogWrite(MOTOR_PIN, 0);
  Serial.println("stop");
  delay(2000);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'mosfet', group: 'power', title: 'Motor speed from a knob, on batteries',
    about: 'A MOSFET switches a motor that runs on its own battery pack. The potentiometer sets the PWM duty cycle.',
    build: (b) => b.board()
      .plug('nmos', 'q1', 'a20')
      .plug('resistor', 'r1', 'd16', { props: { ohms: 10000 } })
      .plug('diode', 'd1', 'c21', { rot: 180 })
      .place('motor', 'm1', 660, -100)
      .place('battery', 'bt1', 860, -100, { props: { volts: 6 } })
      .wire('bt1:P', 'bb:tp27', 'red')
      .wire('bt1:N', 'bb:tn28', 'black')
      .wire('esp:GND2', 'bb:tn1', 'black')
      .wire('bb:a17', 'bb:tp16', 'red')
      .wire('m1:P', 'bb:b17', 'red')
      .wire('m1:N', 'bb:b21', 'black')
      .wire('bb:b22', 'bb:tn23', 'black')
      .wire('bb:a16', 'bb:tn15', 'black')
      .wire('esp:D4', 'bb:e20', 'yellow')
      .place('pot', 'pot1', -170, 150)
      .wire('pot1:W', 'esp:D34', 'green')
      .wire('pot1:1', 'esp:GND1', 'black')
      .wire('pot1:3', 'esp:3V3', 'red', [[-70, 330], [50, 402], [190, 398], [256, 344]]),
    code: `// The knob sets the speed of a motor that runs on its own batteries.
//
// The top rail of the breadboard carries the 6 V of the battery pack, not the
// 5 V of the board. The two supplies only share their ground. The gate of the
// MOSFET takes no current, so GPIO4 drives it directly; the 10 kOhm resistor
// keeps the motor off while the board starts.

const int POT_PIN = 34;     // ADC1, input only
const int GATE_PIN = 4;

void setup() {
  Serial.begin(115200);
  pinMode(GATE_PIN, OUTPUT);
}

void loop() {
  int raw = analogRead(POT_PIN);              // 0 ... 4095
  int duty = map(raw, 0, 4095, 0, 255);

  analogWrite(GATE_PIN, duty);

  Serial.print("duty=");
  Serial.println(duty);
  delay(100);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'relay', group: 'power', title: 'A relay switches a second circuit',
    about: 'The BOOT button flips a relay. Its contact closes a circuit of its own: an LED on a 9 V battery pack.',
    build: (b) => b.board()
      .place('relay', 'k1', 1030, 210)
      .place('battery', 'bt1', 1020, -100, { props: { volts: 9 } })
      .plug('resistor', 'r1', 'c22', { props: { ohms: 470 } })
      .plug('led', 'led1', 'a26', { props: { color: 'green' } })
      .wire('esp:VIN', 'bb:bp1', 'red', [[-48, 360], [100, 404], [280, 372]])
      .wire('esp:GND2', 'bb:bn1', 'black')
      .wire('k1:VCC', 'bb:bp29', 'red')
      .wire('k1:GND', 'bb:bn28', 'black')
      .wire('esp:D4', 'k1:IN', 'yellow', [[290, 376], [990, 376]])
      .wire('bt1:P', 'k1:COM', 'red')
      .wire('k1:NO', 'bb:e22', 'orange')
      .wire('bb:e27', 'bt1:N', 'black', [[960, 60]]),
    code: `// A relay keeps two circuits apart.
//
// On one side the board: GPIO4 switches the relay. On the other side an LED
// with its own 9 V battery pack, which has no connection to the board at all.
// The relay contact (COM and NO) closes that second circuit.

const int RELAY_PIN = 4;
const int BUTTON_PIN = 0;   // the BOOT button: LOW while pressed

bool relayOn = false;
int lastState = HIGH;

void setup() {
  Serial.begin(115200);
  pinMode(RELAY_PIN, OUTPUT);
  pinMode(BUTTON_PIN, INPUT_PULLUP);
  Serial.println("Press the BOOT button.");
}

void loop() {
  int state = digitalRead(BUTTON_PIN);

  if (state == LOW && lastState == HIGH) {    // the moment it goes down
    relayOn = !relayOn;
    digitalWrite(RELAY_PIN, relayOn ? HIGH : LOW);
    Serial.println(relayOn ? "relay on" : "relay off");
  }

  lastState = state;
  delay(20);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'stepper', group: 'power', title: 'A stepper motor turns by exact steps',
    about: 'A 28BYJ-48 with its driver board goes a quarter turn forward, then back. 2048 steps are one turn.',
    build: (b) => b.place('stepper', 'm1', 420, 300)
      .wire('m1:IN1', 'esp:D13', 'blue').wire('m1:IN2', 'esp:D12', 'purple').wire('m1:IN3', 'esp:D14', 'yellow').wire('m1:IN4', 'esp:D27', 'orange')
      .wire('m1:VCC', 'esp:VIN', 'red').wire('m1:GND', 'esp:GND1', 'black'),
    code: `// A stepper motor (28BYJ-48 with its ULN2003 driver board).
// It does not just run: it goes exactly as many steps as it is told.

#include <Stepper.h>

const int STEPS_PER_TURN = 2048;

const int IN1 = 13;
const int IN2 = 12;
const int IN3 = 14;
const int IN4 = 27;

// mind the order: IN1, IN3, IN2, IN4
Stepper motor(STEPS_PER_TURN, IN1, IN3, IN2, IN4);

void setup() {
  Serial.begin(115200);
  motor.setSpeed(10);                       // turns a minute; above 15 it loses steps
}

void loop() {
  Serial.println("a quarter turn clockwise");
  motor.step(STEPS_PER_TURN / 4);
  delay(1000);

  Serial.println("and back");
  motor.step(-STEPS_PER_TURN / 4);
  delay(1000);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'accel', group: 'power', title: 'A stepper motor that speeds up and slows down',
    about: 'AccelStepper swings the motor half a turn to and fro, gently, while the LED of the board blinks: nothing in the sketch waits.',
    build: (b) => b.place('stepper', 'm1', 420, 300)
      .wire('m1:IN1', 'esp:D13', 'blue').wire('m1:IN2', 'esp:D12', 'purple').wire('m1:IN3', 'esp:D14', 'yellow').wire('m1:IN4', 'esp:D27', 'orange')
      .wire('m1:VCC', 'esp:VIN', 'red').wire('m1:GND', 'esp:GND1', 'black'),
    code: `// A stepper motor with AccelStepper: it speeds up, runs, and slows down before it stops.
// Nothing here waits. loop() comes round thousands of times a second, and each time
// motor.run() makes a step if one is due. That is why the LED can blink meanwhile.

#include <AccelStepper.h>

const int IN1 = 13;
const int IN2 = 12;
const int IN3 = 14;
const int IN4 = 27;

// half steps: 4096 for one turn. Mind the order: IN1, IN3, IN2, IN4
AccelStepper motor(AccelStepper::HALF4WIRE, IN1, IN3, IN2, IN4);

const long HALF_TURN = 2048;

unsigned long lastBlink = 0;

void setup() {
  Serial.begin(115200);
  pinMode(LED_BUILTIN, OUTPUT);

  motor.setMaxSpeed(1000);                  // steps a second; more and it loses steps
  motor.setAcceleration(400);               // steps a second, gained every second
  motor.moveTo(HALF_TURN);
}

void loop() {
  motor.run();                              // at most one step, never a wait

  if (motor.distanceToGo() == 0) {          // arrived: turn round
    Serial.print("at ");
    Serial.println(motor.currentPosition());
    motor.moveTo(motor.currentPosition() == 0 ? HALF_TURN : 0);
  }

  if (millis() - lastBlink >= 250) {
    lastBlink = millis();
    digitalWrite(LED_BUILTIN, !digitalRead(LED_BUILTIN));
  }
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'driver', group: 'power', title: 'Two motors, forwards and backwards',
    about: 'An L298N driver turns two motors either way from a battery pack of their own. PWM on its enable pins sets the speed.',
    // The driver stands left of the board, its header towards the left header of the
    // board; the wires leave it downwards and fan out without crossing. The battery pack
    // lies below it: its plus wire goes round it on the left and its minus wire on the right.
    build: (b) => {
      b.place('l298n', 'u1', -420, 60, { props: { jumpers: false } })
        .place('motor', 'm1', -570, -150).place('motor', 'm2', -100, -150)
        .place('battery', 'bt1', -410, 310, { props: { volts: 6 } })
        .wire('u1:OUT1', 'm1:P', 'red').wire('u1:OUT2', 'm1:N', 'black')
        .wire('u1:OUT3', 'm2:P', 'red').wire('u1:OUT4', 'm2:N', 'black')
        .wire('bt1:P', 'u1:VS', 'red', [[-430, 336], [-490, 310], [-490, 130]])
        .wire('bt1:N', 'u1:GND', 'black', [[-370, 336], [-322, 310], [-322, 130]])
        .wire('bt1:N', 'esp:GND1', 'black', [[-380, 362], [-60, 362]]);
      const pins = [['ENA', 'D13', 'white'], ['IN1', 'D14', 'yellow'], ['IN2', 'D27', 'orange'], ['IN3', 'D26', 'green'], ['IN4', 'D25', 'blue'], ['ENB', 'D33', 'white']];
      pins.forEach(([pin, gpio, color], i) => b.wire('u1:' + pin, 'esp:' + gpio, color, [[-300 + i * 20, 240 - i * 20 - (i ? 20 : 0)]]));
      return b;
    },
    code: `// An L298N motor driver with two DC motors on a battery pack of their own.
// IN1 and IN2 choose the direction of motor A, IN3 and IN4 that of motor B.
// The jumpers on ENA and ENB are off: PWM on those pins sets the speed.

const int ENA = 13, IN1 = 14, IN2 = 27;     // motor A
const int IN3 = 26, IN4 = 25, ENB = 33;     // motor B

// each speed from -255 (full speed backwards) to 255 (full speed forwards)
void drive(int a, int b) {
  digitalWrite(IN1, a > 0);
  digitalWrite(IN2, a < 0);
  analogWrite(ENA, abs(a));
  digitalWrite(IN3, b > 0);
  digitalWrite(IN4, b < 0);
  analogWrite(ENB, abs(b));
}

void setup() {
  Serial.begin(115200);
  pinMode(IN1, OUTPUT);
  pinMode(IN2, OUTPUT);
  pinMode(IN3, OUTPUT);
  pinMode(IN4, OUTPUT);
  pinMode(ENA, OUTPUT);
  pinMode(ENB, OUTPUT);
}

void loop() {
  Serial.println("forwards");
  drive(255, 255);
  delay(2500);

  Serial.println("slower");
  drive(150, 150);
  delay(2500);

  Serial.println("turning on the spot");
  drive(220, -220);
  delay(2500);

  Serial.println("backwards");
  drive(-255, -255);
  delay(2500);

  Serial.println("stop");
  drive(0, 0);
  delay(1500);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'wifi', group: 'net', title: 'Connect to WiFi',
    about: 'WiFi.begin() and the usual wait for the connection. Drag the router away and the signal sinks.',
    build: (b) => b.router(),
    code: `// The standard WiFi connection sequence.
// The network is the router next to the board: select it to see its name and password.
// Drag it away from the board while the sketch runs and watch the signal strength.

#include <WiFi.h>

const char* WIFI_NAME = "Workbench";
const char* WIFI_PASSWORD = "soldering";

const int LED_PIN = 2;

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);

  Serial.print("Connecting to ");
  Serial.println(WIFI_NAME);

  WiFi.mode(WIFI_STA);                     // station: join an existing network
  WiFi.begin(WIFI_NAME, WIFI_PASSWORD);

  while (WiFi.status() != WL_CONNECTED) {
    digitalWrite(LED_PIN, !digitalRead(LED_PIN));   // blink while waiting
    Serial.print(".");
    delay(250);
  }

  digitalWrite(LED_PIN, HIGH);
  Serial.println();
  Serial.println("Connected!");
  Serial.print("IP address: ");
  Serial.println(WiFi.localIP());
}

void loop() {
  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("Signal strength: ");
    Serial.print(WiFi.RSSI());
    Serial.println(" dBm");
  } else {
    Serial.println("No connection");       // out of range, or the router is off
  }
  delay(1000);
}
`,
  },
  /* ------------------------------------------------------------ */
  {
    id: 'bands', group: 'net', board: 'esp32c5', title: 'Two WiFi bands on the ESP32-C5',
    about: 'Scans 2.4 GHz and 5 GHz, joins the router and shows the band with the RGB LED.',
    build: (b) => b.router(),
    code: `// Scan both WiFi bands, join the network and show the band with the LED.

#include <WiFi.h>

const char* WIFI_NAME = "Workbench";
const char* WIFI_PASSWORD = "soldering";

// Prints every network the radio can hear.
void listNetworks() {
  Serial.println("Scanning...");
  int count = WiFi.scanNetworks();           // takes a few seconds
  Serial.print(count);
  Serial.println(" networks found:");

  for (int i = 0; i < count; i++) {
    int channel = WiFi.channel(i);
    if (channel > 14) {
      Serial.print("  5 GHz    ch ");
    } else {
      Serial.print("  2.4 GHz  ch ");
    }
    Serial.print(channel);
    Serial.print("   ");
    Serial.print(WiFi.RSSI(i));
    Serial.print(" dBm   ");
    Serial.println(WiFi.SSID(i));
  }
}

void setup() {
  Serial.begin(115200);

  WiFi.mode(WIFI_STA);                       // switch the radio on
  WiFi.setBandMode(WIFI_BAND_MODE_AUTO);     // listen on both bands

  listNetworks();

  Serial.print("Connecting to ");
  Serial.println(WIFI_NAME);
  WiFi.begin(WIFI_NAME, WIFI_PASSWORD);

  while (WiFi.status() != WL_CONNECTED) {
    rgbLedWrite(RGB_BUILTIN, 40, 20, 0);     // blink orange while waiting
    delay(150);
    rgbLedWrite(RGB_BUILTIN, 0, 0, 0);
    delay(150);
  }

  Serial.print("Connected on channel ");
  Serial.print(WiFi.channel());
  if (WiFi.getBand() == WIFI_BAND_5G) {
    Serial.println(", which is 5 GHz");
    rgbLedWrite(RGB_BUILTIN, 0, 0, 60);      // blue
  } else {
    Serial.println(", which is 2.4 GHz");
    rgbLedWrite(RGB_BUILTIN, 0, 60, 0);      // green
  }
}

void loop() {
  Serial.print("Signal strength: ");
  Serial.print(WiFi.RSSI());
  Serial.println(" dBm");
  delay(3000);
}
`,
  },
  /* ------------------------------------------------------------ */
  {
    id: 'prefs', group: 'time', title: 'A value that survives a reset',
    about: 'Preferences keeps a boot counter in flash memory.',
    build: (b) => b,
    code: `// Counts how often this board has started, and remembers the number without power.

#include <Preferences.h>

Preferences prefs;

const int LED_PIN = 2;

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);

  prefs.begin("counter", false);          // open the group "counter" for reading and writing
  int boots = prefs.getInt("boots", 0);   // 0 if nothing has been stored yet
  boots++;
  prefs.putInt("boots", boots);           // written to flash: survives a reset
  prefs.end();

  Serial.print("Start number ");
  Serial.println(boots);

  // blink once per start, ten times at most
  for (int i = 0; i < boots && i < 10; i++) {
    digitalWrite(LED_PIN, HIGH);
    delay(150);
    digitalWrite(LED_PIN, LOW);
    delay(250);
  }
}

void loop() {
  // nothing to do: everything happens once, at the start
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'eeprom', group: 'time', title: 'Settings in the EEPROM',
    about: 'A struct with the blink rate is stored with EEPROM.put() and commit(), and read back at every start.',
    build: (b) => b,
    code: `// How fast the LED blinks is a setting, and settings should survive a reset.
// Type a number of milliseconds into the serial monitor, then press EN on the board.

#include <EEPROM.h>

struct Settings {
  uint32_t magic;        // tells a stored struct from flash that was never written
  uint16_t blinkMs;
  uint32_t starts;
};

const uint32_t MAGIC = 0xB11C0001;
const int LED_PIN = 2;

Settings settings;

void save() {
  EEPROM.put(0, settings);       // into the copy in the memory ...
  EEPROM.commit();               // ... and from there into the flash
}

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);

  EEPROM.begin(64);              // 64 bytes are plenty for the struct
  EEPROM.get(0, settings);
  if (settings.magic != MAGIC) { // erased flash reads 0xFF everywhere
    Serial.println("Nothing stored yet: starting with the defaults");
    settings.magic = MAGIC;
    settings.blinkMs = 500;
    settings.starts = 0;
  }
  settings.starts++;
  save();

  Serial.printf("Start number %u, blinking every %u ms\\n", settings.starts, settings.blinkMs);
  Serial.println("Type a number from 50 to 2000 to change that.");
}

void loop() {
  if (Serial.available()) {
    int ms = Serial.parseInt();
    if (ms >= 50 && ms <= 2000) {
      settings.blinkMs = ms;
      save();
      Serial.printf("Stored %d ms. It is still there after a reset.\\n", ms);
    }
  }
  digitalWrite(LED_PIN, HIGH);
  delay(settings.blinkMs / 2);
  digitalWrite(LED_PIN, LOW);
  delay(settings.blinkMs / 2);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'littlefs', group: 'time', title: 'A file in the flash of the board',
    about: 'LittleFS keeps files in the flash memory: every start adds a line to one and prints them all.',
    build: (b) => b,
    code: `// A notebook in the flash of the board, with no card and no wires.
// Every start adds a line to a file. Press EN on the board a few times, then
// select the board: the Inspect tab lists the file.

#include <LittleFS.h>

const char *NOTES = "/starts.txt";

void setup() {
  Serial.begin(115200);

  // true: format the flash when it has no file system yet, as on a new board
  if (!LittleFS.begin(true)) {
    Serial.println("LittleFS could not be mounted");
    return;
  }

  File file = LittleFS.open(NOTES, FILE_APPEND);
  if (file) {
    file.printf("started, chip at %.1f C\\n", temperatureRead());
    file.close();                // only now the line is safely in the flash
  }

  Serial.println("--- /starts.txt ---");
  file = LittleFS.open(NOTES);   // without a mode: for reading
  while (file.available()) {
    Serial.write(file.read());
  }
  file.close();

  Serial.printf("%u of %u bytes are taken\\n", LittleFS.usedBytes(), LittleFS.totalBytes());
}

void loop() {
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'ticker', group: 'time', title: 'Two rhythms with Ticker',
    about: 'A Ticker blinks one LED while loop() blinks another with delay().',
    build: (b) => ledOnD4(b).wire('bb:e13', 'esp:GND2', 'black'),
    code: `// Two LEDs, two rhythms. loop() only looks after the slow one.

#include <Ticker.h>

const int FAST_LED = 2;     // the blue LED on the board
const int SLOW_LED = 4;     // the LED on the breadboard

Ticker fastBlink;

// Called by the Ticker. Short, and without delay().
void toggleFast() {
  digitalWrite(FAST_LED, !digitalRead(FAST_LED));
}

void setup() {
  Serial.begin(115200);
  pinMode(FAST_LED, OUTPUT);
  pinMode(SLOW_LED, OUTPUT);

  fastBlink.attach(0.1, toggleFast);    // every 0.1 s, from now on
}

void loop() {
  digitalWrite(SLOW_LED, HIGH);
  delay(1000);
  digitalWrite(SLOW_LED, LOW);
  delay(1000);
  Serial.println("loop() has come around once");
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'clock', group: 'time', title: 'The time from a DS3231 clock',
    about: 'A clock chip with a coin cell keeps the date and the time, and ticks once a second.',
    build: (b) => b.board().plug('ds3231', 'rtc1', 'a10')
      .wire('bb:e11', 'esp:D4', 'green')
      .wire('bb:d12', 'esp:D22', 'yellow')
      .wire('bb:c13', 'esp:D21', 'blue')
      .wire('esp:3V3', 'bb:e14', 'red')
      .wire('bb:e15', 'esp:GND2', 'black'),
    code: `// The date and the time from a DS3231 clock.
// The clock goes on while the board is reset or off: its coin cell keeps it running.

#include <Wire.h>
#include <RTClib.h>

RTC_DS3231 rtc;

const int SQW_PIN = 4;          // the clock pulls this LOW once a second

volatile bool tick = false;

void IRAM_ATTR onSecond() {
  tick = true;
}

void setup() {
  Serial.begin(115200);
  pinMode(LED_BUILTIN, OUTPUT);

  if (!rtc.begin()) {
    Serial.println("DS3231 not found");
    while (true) { delay(1000); }
  }

  // A new clock, or one that was without its cell, has lost the time.
  if (rtc.lostPower()) {
    Serial.println("The clock had stopped. Setting it to the time this sketch was compiled.");
    rtc.adjust(DateTime(F(__DATE__), F(__TIME__)));
  }

  // A square wave of 1 Hz on SQW: its falling edge is the start of a second.
  rtc.writeSqwPinMode(DS3231_SquareWave1Hz);
  pinMode(SQW_PIN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(SQW_PIN), onSecond, FALLING);
}

void loop() {
  if (!tick) return;
  tick = false;

  DateTime now = rtc.now();

  // The letters of the pattern are replaced by the numbers.
  char line[] = "DDD DD.MM.YYYY hh:mm:ss";
  Serial.print(now.toString(line));

  Serial.print("   ");
  Serial.print(rtc.getTemperature(), 2);
  Serial.println(" C in the chip");

  // a short flash for every second
  digitalWrite(LED_BUILTIN, HIGH);
  delay(40);
  digitalWrite(LED_BUILTIN, LOW);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'sdlog', group: 'time', title: 'A data logger on an SD card',
    about: 'Adds a line to a file on the card every two seconds. Press EN or Compile: the file is still there and goes on growing.',
    build: (b) => b.place('sdcard', 'sd1', 420, 330)
      .wire('sd1:CS', 'esp:D5', 'yellow').wire('sd1:SCK', 'esp:D18', 'orange').wire('sd1:MOSI', 'esp:D23', 'blue').wire('sd1:MISO', 'esp:D19', 'green')
      .wire('sd1:VCC', 'esp:3V3', 'red').wire('sd1:GND', 'esp:GND2', 'black'),
    code: `// A data logger: one line every two seconds into a file on the SD card.
// The card keeps its files. Select the card module and open the Inspect tab to see them.

#include <SPI.h>
#include <SD.h>

const int CS_PIN = 5;
const char* FILE_NAME = "/log.csv";         // on an ESP32 a name starts with a slash

void printFile() {
  File file = SD.open(FILE_NAME);           // for reading
  if (!file) {
    Serial.println("There is no log yet.");
    return;
  }
  Serial.print("The log so far, ");
  Serial.print(file.size());
  Serial.println(" bytes:");
  while (file.available()) {
    String line = file.readStringUntil('\\n');
    line.trim();
    Serial.print("  ");
    Serial.println(line);
  }
  file.close();
}

void setup() {
  Serial.begin(115200);

  if (!SD.begin(CS_PIN)) {
    Serial.println("No card found. Check the wiring, and that a card is in the slot.");
    while (true) delay(1000);
  }

  printFile();

  if (!SD.exists(FILE_NAME)) {
    File file = SD.open(FILE_NAME, FILE_WRITE);     // makes the file
    file.println("seconds,chip temperature");
    file.close();
  }
}

void loop() {
  File file = SD.open(FILE_NAME, FILE_APPEND);      // adds to its end
  if (file) {
    file.print(millis() / 1000);
    file.print(",");
    file.println(temperatureRead(), 1);
    file.close();                                   // now the line is safely on the card
    Serial.println("line written");
  } else {
    Serial.println("The file could not be opened.");
  }
  delay(2000);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'sleep', group: 'time', title: 'Deep sleep and wake up',
    about: 'Sleeps, and wakes every ten seconds or when the button is pressed.',
    build: (b) => ledAndButton(b)
      .plug('resistor', 'r2', 'i20', { props: { ohms: 10000 } })
      .wire('bb:j24', 'bb:bp23', 'red')
      .wire('esp:3V3', 'bb:bp1', 'red'),
    code: `// Sleep most of the time. Wake every 10 seconds, or at once when the button is pressed.

const int LED_PIN = 4;
const int SLEEP_SECONDS = 10;

RTC_DATA_ATTR int wakeCount = 0;    // kept through deep sleep, unlike a normal variable

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
  wakeCount++;

  switch (esp_sleep_get_wakeup_cause()) {
    case ESP_SLEEP_WAKEUP_TIMER:
      Serial.println("Woken by the timer.");
      break;
    case ESP_SLEEP_WAKEUP_EXT0:
      Serial.println("Woken by the button.");
      break;
    default:
      Serial.println("A fresh start: power on or reset.");
      break;
  }
  Serial.print("Wake-up number ");
  Serial.println(wakeCount);

  // the work to do while awake: here just one flash
  digitalWrite(LED_PIN, HIGH);
  delay(1000);
  digitalWrite(LED_PIN, LOW);

  // choose what may end the sleep, then sleep
  esp_sleep_enable_timer_wakeup(SLEEP_SECONDS * 1000000ULL);
  esp_sleep_enable_ext0_wakeup(GPIO_NUM_15, 0);    // 0: wake while the pin is LOW
  Serial.println("Going to sleep.");
  Serial.flush();
  esp_deep_sleep_start();
}

void loop() {
  // never reached: every wake-up starts again in setup()
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'tasks', group: 'tasks', title: 'Two tasks, two LEDs',
    about: 'xTaskCreate() starts two tasks that each blink an LED at their own pace, next to loop().',
    build: (b) => ledOnD4(b).wire('bb:e13', 'esp:GND2', 'black'),
    code: `// Two tasks blink two LEDs, each in its own rhythm, and loop() reports.
// Select the board while it runs: the Inspect tab lists the tasks.

const int FAST_LED = 2;     // the blue LED on the board
const int SLOW_LED = 4;     // the LED on the breadboard

TaskHandle_t fastTask = NULL;

// One function serves both tasks: the pin comes in as the parameter.
void blinkFast(void *parameter) {
  int pin = (int) parameter;
  pinMode(pin, OUTPUT);
  for (;;) {                               // a task never returns
    digitalWrite(pin, !digitalRead(pin));
    vTaskDelay(pdMS_TO_TICKS(150));        // waits, and lets the others run
  }
}

void blinkSlow(void *parameter) {
  int pin = (int) parameter;
  pinMode(pin, OUTPUT);
  for (;;) {
    digitalWrite(pin, HIGH);
    vTaskDelay(pdMS_TO_TICKS(700));
    digitalWrite(pin, LOW);
    vTaskDelay(pdMS_TO_TICKS(700));
  }
}

void setup() {
  Serial.begin(115200);
  //          function   name    stack  parameter          priority  handle
  xTaskCreate(blinkFast, "fast", 2048, (void *) FAST_LED, 1,        &fastTask);
  xTaskCreate(blinkSlow, "slow", 2048, (void *) SLOW_LED, 1,        NULL);
}

void loop() {
  Serial.print("loop() runs in ");
  Serial.print(pcTaskGetName(NULL));
  Serial.print(" on core ");
  Serial.print(xPortGetCoreID());
  Serial.print(", the fast task has ");
  Serial.print(uxTaskGetStackHighWaterMark(fastTask));
  Serial.println(" bytes of stack to spare");
  delay(2000);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'taskqueue', group: 'tasks', title: 'A queue from one task to another',
    about: 'One task measures a potentiometer, a queue carries the readings, a second task dims the LED with them.',
    build: (b) => ledOnD4(b).wire('bb:e13', 'esp:GND2', 'black')
      .place('pot', 'pot1', -170, 150)
      .wire('pot1:W', 'esp:D34', 'green')
      .wire('pot1:1', 'esp:GND1', 'black')
      .wire('pot1:3', 'esp:3V3', 'red', [[-70, 330], [50, 402], [190, 398], [256, 344]]),
    code: `// A task measures, a queue carries, a task acts.
// Turn the potentiometer: the LED follows, and the readings appear below.

const int POT_PIN = 34;
const int LED_PIN = 4;

struct Reading {
  int raw;                  // 0 ... 4095
  unsigned long at;         // millis() of the measurement
};

QueueHandle_t readings;

// Measures ten times a second and puts each reading into the queue.
void measure(void *parameter) {
  Reading r;
  for (;;) {
    r.raw = analogRead(POT_PIN);
    r.at = millis();
    if (xQueueSend(readings, &r, 0) != pdTRUE) {
      Serial.println("The queue is full: a reading was dropped.");
    }
    vTaskDelay(pdMS_TO_TICKS(100));
  }
}

// Sleeps until a reading arrives. It uses no processor time while it waits.
void dim(void *parameter) {
  Reading r;
  int shown = -100;
  for (;;) {
    if (xQueueReceive(readings, &r, portMAX_DELAY) == pdTRUE) {
      analogWrite(LED_PIN, map(r.raw, 0, 4095, 0, 255));
      if (abs(r.raw - shown) > 40) {
        shown = r.raw;
        Serial.print("raw=");
        Serial.print(r.raw);
        Serial.print(" measured at ");
        Serial.print(r.at);
        Serial.print(" ms, used at ");
        Serial.println(millis());
      }
    }
  }
}

void setup() {
  Serial.begin(115200);
  readings = xQueueCreate(8, sizeof(Reading));     // room for eight readings
  xTaskCreate(measure, "measure", 2048, NULL, 1, NULL);
  xTaskCreate(dim, "dim", 2048, NULL, 2, NULL);
}

void loop() {
  delay(1000);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'semaphore', group: 'tasks', title: 'An interrupt wakes a task',
    about: 'The button interrupt only gives a semaphore. A task that waits for it does the work.',
    build: (b) => ledAndButton(b),
    code: `// The interrupt handler does next to nothing: it gives a semaphore.
// A task waits for that semaphore and does the real work, at task level,
// where Serial and delays are allowed. Press the button.

const int LED_PIN = 4;
const int BUTTON_PIN = 15;

SemaphoreHandle_t pressed;

void IRAM_ATTR onButton() {
  BaseType_t woken = pdFALSE;
  xSemaphoreGiveFromISR(pressed, &woken);
  if (woken) portYIELD_FROM_ISR();
}

void handlePresses(void *parameter) {
  int count = 0;
  for (;;) {
    xSemaphoreTake(pressed, portMAX_DELAY);          // sleeps until the handler gives it
    vTaskDelay(pdMS_TO_TICKS(30));                   // the contact bounces: wait until it rests
    xSemaphoreTake(pressed, 0);                      // and forget what the bouncing gave
    if (digitalRead(BUTTON_PIN) == LOW) {            // still down: a press, not a release
      count++;
      digitalWrite(LED_PIN, !digitalRead(LED_PIN));
      Serial.print("Press ");
      Serial.print(count);
      Serial.print(" at ");
      Serial.print(millis());
      Serial.println(" ms");
    }
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
  pinMode(BUTTON_PIN, INPUT_PULLUP);
  pressed = xSemaphoreCreateBinary();
  xTaskCreate(handlePresses, "presses", 2048, NULL, 2, NULL);
  attachInterrupt(digitalPinToInterrupt(BUTTON_PIN), onButton, FALLING);
}

void loop() {
  delay(1000);          // loop() has nothing to do here
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'hwtimer', group: 'tasks', title: 'A hardware timer keeps the beat',
    about: 'A timer of the chip calls a handler four times a second, exactly, whatever loop() is doing.',
    build: (b) => ledOnD4(b).wire('bb:e13', 'esp:GND2', 'black'),
    code: `// A hardware timer counts microseconds and calls onTimer() every 250 ms.
// The handler toggles the LED and counts; loop() is slow and does not matter.
// This is the form of the ESP32 core 3.x. Core 2.x writes
//   timer = timerBegin(0, 80, true);  timerAttachInterrupt(timer, &onTimer, true);
//   timerAlarmWrite(timer, 250000, true);  timerAlarmEnable(timer);

const int LED_PIN = 4;

hw_timer_t *timer = NULL;
portMUX_TYPE timerMux = portMUX_INITIALIZER_UNLOCKED;
volatile uint32_t beats = 0;

void ARDUINO_ISR_ATTR onTimer() {
  portENTER_CRITICAL_ISR(&timerMux);
  beats++;
  portEXIT_CRITICAL_ISR(&timerMux);
  digitalWrite(LED_PIN, !digitalRead(LED_PIN));
}

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
  timer = timerBegin(1000000);               // one count for every microsecond
  timerAttachInterrupt(timer, &onTimer);
  timerAlarm(timer, 250000, true, 0);        // every 250000 counts, again and again
}

void loop() {
  portENTER_CRITICAL(&timerMux);             // read the counter without the handler cutting in
  uint32_t seen = beats;
  portEXIT_CRITICAL(&timerMux);

  Serial.print(seen);
  Serial.print(" beats after ");
  Serial.print(millis());
  Serial.println(" ms");
  delay(1700);                               // a long, odd pause: the beat stays even
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'webled', group: 'net', title: 'An LED switched from a web page',
    about: 'A WebServer on the board with two links. Open it in the Network tab.',
    build: (b) => ledOnD4(b).wire('bb:e13', 'esp:GND2', 'black').router(),
    code: `// A web page on the board with two links that switch an LED.
// Open the Network tab below the bench to visit it.

#include <WiFi.h>
#include <WebServer.h>

const char* WIFI_NAME = "Workbench";      // the router on the bench
const char* WIFI_PASSWORD = "soldering";

const int LED_PIN = 4;

WebServer server(80);       // 80 is the standard port for web pages

// Builds the page with the current state of the LED and sends it.
void sendPage() {
  String page = "<!DOCTYPE html><html><head><title>ESP32 LED</title>";
  page += "<style>";
  page += "body { font-family: sans-serif; text-align: center; margin-top: 28px; }";
  page += "a { display: inline-block; margin: 6px; padding: 12px 24px; border-radius: 8px;";
  page += " background: #1f6feb; color: white; text-decoration: none; }";
  page += "</style></head><body>";
  page += "<h1>ESP32 LED</h1>";
  if (digitalRead(LED_PIN) == HIGH) {
    page += "<p>The LED is <b>on</b>.</p>";
  } else {
    page += "<p>The LED is <b>off</b>.</p>";
  }
  page += "<a href=\\"/on\\">Switch on</a>";
  page += "<a href=\\"/off\\">Switch off</a>";
  page += "</body></html>";
  server.send(200, "text/html", page);
}

void handleOn() {
  digitalWrite(LED_PIN, HIGH);
  sendPage();
}

void handleOff() {
  digitalWrite(LED_PIN, LOW);
  sendPage();
}

void handleNotFound() {
  server.send(404, "text/plain", "There is no page at " + server.uri());
}

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);

  WiFi.begin(WIFI_NAME, WIFI_PASSWORD);
  Serial.print("Joining the WiFi");
  while (WiFi.status() != WL_CONNECTED) {
    Serial.print(".");
    delay(250);
  }
  Serial.println();

  server.on("/", sendPage);            // which function answers which address
  server.on("/on", handleOn);
  server.on("/off", handleOff);
  server.onNotFound(handleNotFound);
  server.begin();

  Serial.print("Open http://");
  Serial.print(WiFi.localIP());
  Serial.println("/ in the Network tab");
}

void loop() {
  server.handleClient();      // answers a waiting request, if there is one
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'websensor', group: 'net', title: 'A sensor value in the browser',
    about: 'A DHT22 on a web page that reloads itself, and as JSON.',
    build: (b) => b.board().plug('dht22', 'dht1', 'a10')
      .wire('esp:3V3', 'bb:e10', 'red').wire('bb:e11', 'esp:D4', 'yellow').wire('bb:e13', 'esp:GND2', 'black').router(),
    code: `// Temperature and humidity on a web page that reloads itself.
// Open the Network tab below the bench to visit it.

#include <WiFi.h>
#include <WebServer.h>
#include <DHT.h>

const char* WIFI_NAME = "Workbench";      // the router on the bench
const char* WIFI_PASSWORD = "soldering";

DHT dht(4, DHT22);
WebServer server(80);

float temperature = 0;
float humidity = 0;
unsigned long lastRead = 0;

// A raw string: everything up to )rawliteral" is taken exactly as it is written.
// %TEMP% and %HUM% are placeholders that the sketch fills in.
const char PAGE[] = R"rawliteral(
<!DOCTYPE html>
<html>
<head>
  <title>Room climate</title>
  <meta http-equiv="refresh" content="2">
  <style>
    body { font-family: sans-serif; text-align: center; margin-top: 20px; }
    .value { font-size: 40px; font-weight: bold; }
    .unit { color: #666666; }
  </style>
</head>
<body>
  <h1>Room climate</h1>
  <p><span class="value">%TEMP%</span> <span class="unit">&deg;C</span></p>
  <p><span class="value">%HUM%</span> <span class="unit">% humidity</span></p>
  <p><a href="/data">The same as data</a></p>
</body>
</html>
)rawliteral";

void handleRoot() {
  String page = PAGE;
  page.replace("%TEMP%", String(temperature, 1));
  page.replace("%HUM%", String(humidity, 0));
  server.send(200, "text/html", page);
}

void handleData() {
  String json = "{\\"temperature\\":" + String(temperature, 1);
  json += ",\\"humidity\\":" + String(humidity, 0) + "}";
  server.send(200, "application/json", json);
}

void setup() {
  Serial.begin(115200);
  dht.begin();

  WiFi.begin(WIFI_NAME, WIFI_PASSWORD);
  while (WiFi.status() != WL_CONNECTED) {
    delay(250);
  }

  server.on("/", handleRoot);
  server.on("/data", handleData);
  server.begin();

  Serial.print("Open http://");
  Serial.print(WiFi.localIP());
  Serial.println("/ in the Network tab");
}

void loop() {
  server.handleClient();

  // measure every two seconds, not on every request
  if (millis() - lastRead >= 2000 || lastRead == 0) {
    lastRead = millis();
    temperature = dht.readTemperature();
    humidity = dht.readHumidity();
  }
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'ntp', group: 'net', title: 'The time from a time server',
    about: 'configTzTime() asks a time server behind the router, and getLocalTime() reads the clock of the chip. Switch the uplink of the router off and the clock stays at 1970.',
    build: (b) => b.router(),
    code: `// The clock of the chip, set by a time server behind the router.
// Until the first answer arrives it counts from the year 1970.

#include <WiFi.h>
#include <time.h>

const char* WIFI_NAME = "Workbench";      // the router on the bench
const char* WIFI_PASSWORD = "soldering";

// Central European Time: one hour ahead of UTC, two in summer, which lasts
// from the last Sunday of March to the last Sunday of October.
const char* TIME_ZONE = "CET-1CEST,M3.5.0,M10.5.0/3";

void setup() {
  Serial.begin(115200);
  pinMode(LED_BUILTIN, OUTPUT);

  WiFi.begin(WIFI_NAME, WIFI_PASSWORD);
  while (WiFi.status() != WL_CONNECTED) {
    delay(250);
  }
  configTzTime(TIME_ZONE, "pool.ntp.org");    // from here on the chip asks every hour
}

void loop() {
  struct tm now;
  if (!getLocalTime(&now)) {                  // waits up to five seconds for the first answer
    Serial.println("The clock is not set yet");
    return;
  }

  Serial.println(&now, "%A, %d %B %Y  %H:%M:%S");

  if (now.tm_sec == 0) {
    char line[40];
    strftime(line, sizeof(line), "Week %V, day %j of the year", &now);
    Serial.println(line);
    Serial.print("Seconds since 1970: ");
    Serial.println(time(NULL));
  }

  digitalWrite(LED_BUILTIN, now.tm_sec % 2);  // the LED ticks with the seconds
  delay(1000);
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'mqtt', group: 'net', title: 'An LED switched over MQTT',
    about: 'The board subscribes to bench/led at the MQTT broker behind the router. Publish "on" or "off" there from the MQTT view of the Network tab.',
    build: (b) => ledOnD4(b).wire('bb:e13', 'esp:GND2', 'black').router(),
    code: `// The board connects to an MQTT broker and listens on the topic bench/led.
// Open the Network tab below the bench, choose MQTT, and publish "on" or "off"
// on bench/led. Every five seconds the board reports how long it has been running.

#include <WiFi.h>
#include <PubSubClient.h>

const char* WIFI_NAME = "Workbench";      // the router on the bench
const char* WIFI_PASSWORD = "soldering";
const char* BROKER = "test.mosquitto.org";  // behind the router every name leads to the broker of this page

const int LED_PIN = 4;

WiFiClient wifi;
PubSubClient client(wifi);
unsigned long lastReport = 0;

// Called by client.loop() for every message on a subscribed topic.
void onMessage(char* topic, byte* payload, unsigned int length) {
  String text;
  for (unsigned int i = 0; i < length; i++) {
    text += (char) payload[i];
  }
  Serial.print(topic);
  Serial.print(": ");
  Serial.println(text);

  if (text == "on") {
    digitalWrite(LED_PIN, HIGH);
  } else if (text == "off") {
    digitalWrite(LED_PIN, LOW);
  }
  // retained: the broker keeps it for everybody who subscribes later
  client.publish("bench/led/state", digitalRead(LED_PIN) ? "on" : "off", true);
}

void connectToBroker() {
  while (!client.connected()) {
    Serial.print("Connecting to the broker... ");
    if (client.connect("bench-lamp")) {       // the client id: every board needs its own
      Serial.println("connected");
      client.subscribe("bench/led");
    } else {
      Serial.print("failed, state ");
      Serial.println(client.state());
      delay(2000);
    }
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);

  WiFi.begin(WIFI_NAME, WIFI_PASSWORD);
  while (WiFi.status() != WL_CONNECTED) {
    delay(250);
  }

  client.setServer(BROKER, 1883);
  client.setCallback(onMessage);
}

void loop() {
  if (!client.connected()) {
    connectToBroker();
  }
  client.loop();                              // takes in messages and keeps the connection alive

  if (millis() - lastReport >= 5000) {
    lastReport = millis();
    String text = String(millis() / 1000) + " s";
    client.publish("bench/uptime", text.c_str());
  }
}
`,
  },

  /* ------------------------------------------------------------ */
  {
    id: 'link', group: 'boards', title: 'Two boards on a serial wire',
    about: 'ESP1 sends a word over Serial2 when its BOOT button is pressed. ESP2 switches its LED and answers.',
    build: (b) => b.second()
      .wire('esp:TX2', 'esp2:D26', 'yellow')
      .wire('esp:RX2', 'esp2:D27', 'green')
      .wire('esp:GND2', 'esp2:GND1', 'black'),
    code: `// ESP1: sends "toggle" to the other board when the BOOT button is pressed,
// and prints what comes back.
//
// TX2 (GPIO17) goes to the RX pin of ESP2, RX2 (GPIO16) to its TX pin.

const int BUTTON_PIN = 0;   // the BOOT button: LOW while pressed

int lastState = HIGH;

void setup() {
  Serial.begin(115200);     // to the Serial tab
  Serial2.begin(9600);      // to the other board
  pinMode(BUTTON_PIN, INPUT_PULLUP);
  Serial.println("Press the BOOT button of ESP1.");
}

void loop() {
  int state = digitalRead(BUTTON_PIN);
  if (state == LOW && lastState == HIGH) {
    Serial2.println("toggle");
    Serial.println("sent: toggle");
  }
  lastState = state;

  if (Serial2.available()) {
    String answer = Serial2.readStringUntil('\\n');
    answer.trim();
    Serial.println("ESP2 says: " + answer);
  }

  delay(10);
}
`,
    sketches: {
      esp2: `// ESP2: waits for a word from the other board, switches the on-board LED
// and answers.
//
// Serial2 is put on GPIO26 (RX) and GPIO27 (TX), the pins the wires end on.

const int LED_PIN = 2;
const int RX_PIN = 26;
const int TX_PIN = 27;

bool ledOn = false;

void setup() {
  Serial.begin(115200);
  Serial2.begin(9600, SERIAL_8N1, RX_PIN, TX_PIN);
  pinMode(LED_PIN, OUTPUT);
  Serial.println("Waiting for ESP1.");
}

void loop() {
  if (Serial2.available()) {
    String text = Serial2.readStringUntil('\\n');
    text.trim();
    Serial.println("received: " + text);

    if (text == "toggle") {
      ledOn = !ledOn;
      digitalWrite(LED_PIN, ledOn ? HIGH : LOW);
      Serial2.println(ledOn ? "LED is on" : "LED is off");
    } else {
      Serial2.println("unknown word");
    }
  }
}
`,
    },
  },

  /* ------------------------------------------------------------ */
  {
    id: 'pulse', group: 'boards', title: 'A signal from pin to pin',
    about: 'ESP1 sends pulses on GPIO4. ESP2 catches them with an interrupt on GPIO14 and measures their rhythm.',
    build: (b) => b.second()
      .wire('esp:D4', 'esp2:D14', 'yellow')
      .wire('esp:GND2', 'esp2:GND1', 'black'),
    code: `// ESP1: a short pulse on GPIO4, at a rhythm that gets faster and then
// starts over.

const int OUT_PIN = 4;

int pause = 800;   // milliseconds between two pulses

void setup() {
  pinMode(OUT_PIN, OUTPUT);
}

void loop() {
  digitalWrite(OUT_PIN, HIGH);
  delay(20);
  digitalWrite(OUT_PIN, LOW);
  delay(pause - 20);

  pause = pause - 100;
  if (pause < 200) pause = 800;
}
`,
    sketches: {
      esp2: `// ESP2: every rising edge on GPIO14 calls onPulse(). loop() prints the time
// between the last two pulses and flashes the on-board LED.

const int IN_PIN = 14;
const int LED_PIN = 2;

volatile unsigned long lastPulse = 0;
volatile unsigned long gap = 0;
volatile bool fresh = false;

void IRAM_ATTR onPulse() {
  unsigned long now = millis();
  gap = now - lastPulse;
  lastPulse = now;
  fresh = true;
}

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
  // The pull-down keeps the pin LOW while nothing drives the wire.
  pinMode(IN_PIN, INPUT_PULLDOWN);
  attachInterrupt(digitalPinToInterrupt(IN_PIN), onPulse, RISING);
}

void loop() {
  if (fresh) {
    fresh = false;
    Serial.print("pulse after ");
    Serial.print(gap);
    Serial.println(" ms");
    digitalWrite(LED_PIN, HIGH);
    delay(40);
    digitalWrite(LED_PIN, LOW);
  }
}
`,
    },
  },

  /* ------------------------------------------------------------ */
  {
    id: 'irlink', group: 'boards', title: 'Infrared from board to board',
    about: 'ESP1 sends a code with an IR LED once a second, as a remote control does. ESP2 has an IR receiver, reads the code and switches its on-board LED. Nothing but light is between the two.',
    build: (b) => b.second('esp32', 600, 0)
      .place('resistor', 'r1', 280, 200, { props: { ohms: 100 } })
      .place('irled', 'led1', 400, 200)
      .wire('esp:D4', 'r1:1', 'yellow')
      .wire('r1:2', 'led1:A', 'yellow')
      .wire('led1:K', 'esp:GND2', 'black', [[420, 260]])
      .place('irrecv', 'ir1', 880, 200)
      .wire('ir1:OUT', 'esp2:D15', 'yellow', [[880, 240]])
      .wire('ir1:GND', 'esp2:GND2', 'black', [[900, 260]])
      .wire('ir1:VCC', 'esp2:3V3', 'red', [[920, 280]]),
    code: `// ESP1: the sender.
//
// An IR receiver only sees light that flashes at about 38 kHz. A code is a
// row of such flashes with pauses between them; the library makes them.
// This one speaks NEC: an address, so that only the right device listens,
// and a command.

#include <IRremote.hpp>

const int IR_LED_PIN = 4;

const int ADDRESS = 0x10;
const int LIGHT_ON = 0x01;
const int LIGHT_OFF = 0x02;

bool on = false;

void setup() {
  Serial.begin(115200);
  IrSender.begin(IR_LED_PIN);
}

void loop() {
  on = !on;
  IrSender.sendNEC(ADDRESS, on ? LIGHT_ON : LIGHT_OFF, 0);
  Serial.println(on ? "sent: on" : "sent: off");
  delay(1000);
}
`,
    sketches: {
      esp2: `// ESP2: the receiver.
//
// decode() is true when a code has come in. The library has worked out the
// protocol, the address and the command from how long the flashes were.

#include <IRremote.hpp>

const int IR_PIN = 15;
const int LED_PIN = 2;

const int ADDRESS = 0x10;
const int LIGHT_ON = 0x01;
const int LIGHT_OFF = 0x02;

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
  IrReceiver.begin(IR_PIN);
}

void loop() {
  if (IrReceiver.decode()) {
    IrReceiver.printIRResultShort(&Serial);

    if (IrReceiver.decodedIRData.address == ADDRESS) {
      int command = IrReceiver.decodedIRData.command;
      if (command == LIGHT_ON) digitalWrite(LED_PIN, HIGH);
      if (command == LIGHT_OFF) digitalWrite(LED_PIN, LOW);
    }
    IrReceiver.resume();          // listen for the next one
  }
}
`,
    },
  },

  /* ------------------------------------------------------------ */
  {
    id: 'softap', group: 'boards', title: 'A board opens its own WiFi network',
    about: 'ESP1 is an access point, ESP2 joins it and prints the signal strength. Drag a board away and it sinks.',
    build: (b) => b.second(),
    code: `// ESP1: opens a WiFi network of its own and counts who has joined.
// ESP2 joins it and prints how strong the signal is. Drag one of the two boards
// away while they run: the signal sinks with the distance, and far enough away
// the connection breaks. The Air view of the Network tab shows the distance.

#include <WiFi.h>

const char* AP_NAME = "bench-net";
const char* AP_PASSWORD = "12345678";      // 8 characters or more

const int LED_PIN = 2;
int stations = -1;

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);

  WiFi.softAP(AP_NAME, AP_PASSWORD);

  Serial.print("Network ");
  Serial.print(AP_NAME);
  Serial.print(" is open, this board is at ");
  Serial.println(WiFi.softAPIP());
}

void loop() {
  int now = WiFi.softAPgetStationNum();
  if (now != stations) {
    stations = now;
    Serial.print("Stations joined: ");
    Serial.println(stations);
    digitalWrite(LED_PIN, stations > 0);   // the LED is on while somebody is there
  }
  delay(200);
}
`,
    sketches: {
      esp2: `// ESP2: joins the network of ESP1 and prints the signal strength.

#include <WiFi.h>

const char* WIFI_NAME = "bench-net";
const char* WIFI_PASSWORD = "12345678";

const int LED_PIN = 2;

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
  WiFi.begin(WIFI_NAME, WIFI_PASSWORD);
}

void loop() {
  if (WiFi.status() == WL_CONNECTED) {
    digitalWrite(LED_PIN, HIGH);
    Serial.print("Signal: ");
    Serial.print(WiFi.RSSI());
    Serial.print(" dBm   my address: ");
    Serial.println(WiFi.localIP());
  } else {
    digitalWrite(LED_PIN, !digitalRead(LED_PIN));   // blinks while there is no connection
    Serial.println("No connection");
  }
  delay(1000);
}
`,
    },
  },

  /* ------------------------------------------------------------ */
  {
    id: 'udp', group: 'boards', title: 'UDP packets between two boards',
    about: 'ESP2 sends a small struct to ESP1 once a second, and ESP1 answers. The Packets view shows every frame.',
    build: (b) => b.second(),
    code: `// ESP1: opens a network and listens for UDP packets on port 4210.
// Every packet carries a Reading; the board prints it and answers with a line of text.
// The Packets view of the Network tab lists what is in the air.

#include <WiFi.h>
#include <WiFiUdp.h>

struct Reading {            // the same struct on both boards
  uint32_t number;
  float seconds;
};

const int PORT = 4210;
WiFiUDP udp;

void setup() {
  Serial.begin(115200);
  WiFi.softAP("bench-net", "12345678");
  udp.begin(PORT);
  Serial.print("Listening on ");
  Serial.print(WiFi.softAPIP());
  Serial.print(" port ");
  Serial.println(PORT);
}

void loop() {
  int size = udp.parsePacket();
  if (size == sizeof(Reading)) {
    Reading reading;
    udp.read((uint8_t *) &reading, sizeof(reading));

    Serial.print("Packet ");
    Serial.print(reading.number);
    Serial.print(" from ");
    Serial.print(udp.remoteIP());
    Serial.print(": ");
    Serial.print(reading.seconds);
    Serial.println(" s");

    // the answer goes back to where the packet came from
    udp.beginPacket(udp.remoteIP(), udp.remotePort());
    udp.print("got ");
    udp.print(reading.number);
    udp.endPacket();
  }
}
`,
    sketches: {
      esp2: `// ESP2: joins the network of ESP1 and sends it a Reading once a second.
// UDP does not tell whether a packet arrived, so the answers are counted.

#include <WiFi.h>
#include <WiFiUdp.h>

struct Reading {
  uint32_t number;
  float seconds;
};

const int PORT = 4210;
WiFiUDP udp;
Reading reading;
int answers = 0;

void setup() {
  Serial.begin(115200);
  WiFi.begin("bench-net", "12345678");
  while (WiFi.status() != WL_CONNECTED) {
    delay(100);
  }
  udp.begin(PORT);
  Serial.print("Joined, my address is ");
  Serial.println(WiFi.localIP());
}

void loop() {
  reading.number++;
  reading.seconds = millis() / 1000.0;

  udp.beginPacket(WiFi.gatewayIP(), PORT);          // the access point is the gateway
  udp.write((uint8_t *) &reading, sizeof(reading));
  udp.endPacket();

  delay(200);                                       // time for the answer
  if (udp.parsePacket()) {
    answers++;
    Serial.print("Answer: ");
    Serial.print(udp.readString());
    Serial.print("   (");
    Serial.print(answers);
    Serial.print(" of ");
    Serial.print(reading.number);
    Serial.println(" answered)");
  } else {
    Serial.println("No answer");
  }
  delay(800);
}
`,
    },
  },

  /* ------------------------------------------------------------ */
  {
    id: 'espnow', group: 'boards', title: 'ESP-NOW from board to board',
    about: 'ESP1 sends a message straight to the address of ESP2, without any network. ESP2 switches its LED.',
    build: (b) => b.second(),
    code: `// ESP1: sends a message to ESP2 once a second with ESP-NOW.
// There is no access point: the message goes from radio to radio, to the MAC address
// of the other board. ESP2 acknowledges it, and onSent() is told whether that worked.
// Drag the boards far apart and "not delivered" appears.

#include <WiFi.h>
#include <esp_now.h>

// The MAC address of ESP2. Its sketch prints it when it starts.
uint8_t receiver[] = {0x24, 0x6F, 0x28, 0xA1, 0xB2, 0xC8};

struct Message {            // the same struct on both boards
  int count;
  bool ledOn;
};

Message message;

void onSent(const uint8_t *mac, esp_now_send_status_t status) {
  if (status == ESP_NOW_SEND_SUCCESS) {
    Serial.println("delivered");
  } else {
    Serial.println("not delivered");
  }
}

void setup() {
  Serial.begin(115200);
  WiFi.mode(WIFI_STA);                 // ESP-NOW uses the WiFi radio

  if (esp_now_init() != ESP_OK) {
    Serial.println("ESP-NOW did not start");
    return;
  }
  esp_now_register_send_cb(onSent);

  esp_now_peer_info_t peer = {};
  memcpy(peer.peer_addr, receiver, 6);
  peer.channel = 0;                    // 0: the channel the radio is on
  peer.encrypt = false;
  esp_now_add_peer(&peer);
}

void loop() {
  message.count++;
  message.ledOn = !message.ledOn;

  Serial.print("Message ");
  Serial.print(message.count);
  Serial.print(": ");
  esp_now_send(receiver, (uint8_t *) &message, sizeof(message));

  delay(1000);
}
`,
    sketches: {
      esp2: `// ESP2: receives the messages of ESP1 and switches its LED with them.

#include <WiFi.h>
#include <esp_now.h>

struct Message {
  int count;
  bool ledOn;
};

const int LED_PIN = 2;
Message message;
bool fresh = false;

// Called for every message that arrives. It only copies the data;
// printing happens in loop().
void onReceive(const uint8_t *mac, const uint8_t *data, int len) {
  memcpy(&message, data, sizeof(message));
  fresh = true;
}

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
  WiFi.mode(WIFI_STA);

  Serial.print("My MAC address: ");
  Serial.println(WiFi.macAddress());

  if (esp_now_init() != ESP_OK) {
    Serial.println("ESP-NOW did not start");
    return;
  }
  esp_now_register_recv_cb(onReceive);
}

void loop() {
  if (fresh) {
    fresh = false;
    digitalWrite(LED_PIN, message.ledOn);
    Serial.print("Message ");
    Serial.print(message.count);
    Serial.println(message.ledOn ? ": LED on" : ": LED off");
  }
}
`,
    },
  },

  /* ------------------------------------------------------------ */
  {
    id: 'webclient', group: 'boards', title: 'One board asks another over HTTP',
    about: 'Both boards join the router. ESP1 serves a page, ESP2 calls it every two seconds with HTTPClient.',
    build: (b) => b.second().router(-330, 200),
    code: `// ESP1: a small web server with a lamp, the LED on the board.
// ESP2 calls /toggle every two seconds. The Network tab can do the same:
// open http://lamp/ there. The router knows this board by its host name.

#include <WiFi.h>
#include <WebServer.h>

const char* WIFI_NAME = "Workbench";      // the router on the bench
const char* WIFI_PASSWORD = "soldering";

const int LED_PIN = 2;
bool lampOn = false;
WebServer server(80);

void handleRoot() {
  String page = "<h1>Lamp</h1><p>The lamp is ";
  page += lampOn ? "on" : "off";
  page += ".</p><p><a href='/toggle'>Toggle</a></p>";
  server.send(200, "text/html", page);
}

void handleToggle() {
  lampOn = !lampOn;
  digitalWrite(LED_PIN, lampOn);
  server.send(200, "text/plain", lampOn ? "on" : "off");
}

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);

  WiFi.setHostname("lamp");               // before WiFi.begin()
  WiFi.begin(WIFI_NAME, WIFI_PASSWORD);
  while (WiFi.status() != WL_CONNECTED) {
    delay(250);
  }

  server.on("/", handleRoot);
  server.on("/toggle", handleToggle);
  server.begin();

  Serial.print("Serving at http://");
  Serial.print(WiFi.localIP());
  Serial.println("/ and http://lamp/");
}

void loop() {
  server.handleClient();
}
`,
    sketches: {
      esp2: `// ESP2: asks the web server on ESP1 to toggle its lamp, every two seconds.

#include <WiFi.h>
#include <HTTPClient.h>

const char* WIFI_NAME = "Workbench";
const char* WIFI_PASSWORD = "soldering";

void setup() {
  Serial.begin(115200);
  WiFi.begin(WIFI_NAME, WIFI_PASSWORD);
  while (WiFi.status() != WL_CONNECTED) {
    delay(250);
  }
  Serial.print("Joined, my address is ");
  Serial.println(WiFi.localIP());
}

void loop() {
  delay(2000);

  HTTPClient http;
  http.begin("http://lamp/toggle");       // the router looks the name up
  int code = http.GET();

  if (code == 200) {
    Serial.print("The lamp is now ");
    Serial.println(http.getString());
  } else if (code > 0) {
    Serial.print("The server answered with code ");
    Serial.println(code);
  } else {
    Serial.print("No answer: ");
    Serial.println(http.errorToString(code));
  }
  http.end();
}
`,
    },
  },

  /* ------------------------------------------------------------ */
  {
    id: 'mqttpair', group: 'boards', title: 'A sensor publishes, a second board listens',
    about: 'ESP1 publishes the readings of a DHT22 at the MQTT broker behind the router. ESP2 subscribes to them and switches its LED when it gets warm. The MQTT view of the Network tab lists every message.',
    build: (b) => b.second('esp32', 600, 0).router(-330, 200).place('dht22', 'dht1', 330, 330)
      .wire('dht1:VCC', 'esp:3V3', 'red')
      .wire('dht1:DATA', 'esp:D4', 'green', [[296, 318]])
      .wire('dht1:GND', 'esp:GND2', 'black', [[390, 364], [290, 352]]),
    code: `// ESP1: publishes temperature and humidity every two seconds.
// Select the DHT22 and change its temperature: above 25 degrees the LED of ESP2 goes on.
// The will is what the broker says for this board when it disappears without a goodbye.

#include <WiFi.h>
#include <PubSubClient.h>
#include <DHT.h>

const char* WIFI_NAME = "Workbench";      // the router on the bench
const char* WIFI_PASSWORD = "soldering";
const char* BROKER = "test.mosquitto.org";  // behind the router every name leads to the broker of this page

DHT dht(4, DHT22);
WiFiClient wifi;
PubSubClient client(wifi);
unsigned long lastRead = 0;

void connectToBroker() {
  while (!client.connected()) {
    // id, will topic, will QoS, will retained, will message
    if (client.connect("bench-sensor", "bench/climate/status", 0, true, "offline")) {
      client.publish("bench/climate/status", "online", true);
    } else {
      Serial.print("No broker, state ");
      Serial.println(client.state());
      delay(2000);
    }
  }
}

void setup() {
  Serial.begin(115200);
  dht.begin();

  WiFi.begin(WIFI_NAME, WIFI_PASSWORD);
  while (WiFi.status() != WL_CONNECTED) {
    delay(250);
  }
  client.setServer(BROKER, 1883);
}

void loop() {
  if (!client.connected()) {
    connectToBroker();
  }
  client.loop();

  if (millis() - lastRead >= 2000) {
    lastRead = millis();
    float celsius = dht.readTemperature();
    float humidity = dht.readHumidity();
    if (isnan(celsius) || isnan(humidity)) {
      return;
    }
    client.publish("bench/climate/temperature", String(celsius, 1).c_str(), true);
    client.publish("bench/climate/humidity", String(humidity, 0).c_str(), true);
    Serial.print("Published ");
    Serial.print(celsius, 1);
    Serial.println(" C");
  }
}
`,
    sketches: {
      esp2: `// ESP2: subscribes to everything under bench/climate and switches its LED
// when the temperature is above 25 degrees.

#include <WiFi.h>
#include <PubSubClient.h>

const char* WIFI_NAME = "Workbench";
const char* WIFI_PASSWORD = "soldering";
const char* BROKER = "test.mosquitto.org";

WiFiClient wifi;
PubSubClient client(wifi);

void onMessage(char* topic, byte* payload, unsigned int length) {
  String text;
  for (unsigned int i = 0; i < length; i++) {
    text += (char) payload[i];
  }
  Serial.print(topic);
  Serial.print(" = ");
  Serial.println(text);

  if (String(topic) == "bench/climate/temperature") {
    digitalWrite(LED_BUILTIN, text.toFloat() > 25.0 ? HIGH : LOW);
  }
}

void connectToBroker() {
  while (!client.connected()) {
    if (client.connect("bench-display")) {
      client.subscribe("bench/climate/#");    // # stands for every topic below
    } else {
      Serial.print("No broker, state ");
      Serial.println(client.state());
      delay(2000);
    }
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(LED_BUILTIN, OUTPUT);

  WiFi.begin(WIFI_NAME, WIFI_PASSWORD);
  while (WiFi.status() != WL_CONNECTED) {
    delay(250);
  }
  client.setServer(BROKER, 1883);
  client.setCallback(onMessage);
}

void loop() {
  if (!client.connected()) {
    connectToBroker();
  }
  client.loop();
}
`,
    },
  },

  /* ------------------------------------------------------------ */
  {
    id: 'radio', group: 'boards', title: 'A radio remote with two nRF24L01',
    about: 'Each board has a 2.4 GHz radio module. The BOOT button of ESP1 sends a packet, and ESP2 switches its LED. Drag one module away, or change the power in setPALevel(), and the packets stop arriving: the Air view of the Network tab shows the distance and the signal.',
    build: (b) => {
      b.second('esp32', 600, 0);
      for (const [esp, rf, x] of [['esp', 'rf1', 300], ['esp2', 'rf2', 900]]) {
        b.place('nrf24', rf, x, 180, { rot: 90 })
          .wire(`${rf}:MISO`, `${esp}:D19`, 'blue')
          .wire(`${rf}:SCK`, `${esp}:D18`, 'yellow')
          .wire(`${rf}:MOSI`, `${esp}:D23`, 'green')
          .wire(`${rf}:CSN`, `${esp}:D5`, 'orange')
          .wire(`${rf}:CE`, `${esp}:D4`, 'white')
          .wire(`${rf}:GND`, `${esp}:GND2`, 'black')
          .wire(`${rf}:VCC`, `${esp}:3V3`, 'red', [[x + 20, 262]]);
      }
      return b;
    },
    code: `// ESP1: the remote control.
//
// Every press of the BOOT button sends a packet with a number to the other
// board. write() waits for the other radio to confirm the packet.

#include <SPI.h>
#include <RF24.h>

const int BUTTON_PIN = 0;          // the BOOT button: LOW while pressed

RF24 radio(4, 5);                  // CE on GPIO4, CSN on GPIO5
const byte address[6] = "00001";   // the receiver listens on the same address

int presses = 0;
int lastState = HIGH;

void setup() {
  Serial.begin(115200);
  pinMode(BUTTON_PIN, INPUT_PULLUP);

  if (!radio.begin()) {
    Serial.println("No radio found. Check the wiring.");
  }
  radio.setPALevel(RF24_PA_LOW);   // -12 dBm: enough for the few metres between the modules
  radio.openWritingPipe(address);
  radio.stopListening();           // this board only sends

  Serial.println("Press the BOOT button of ESP1.");
}

void loop() {
  int state = digitalRead(BUTTON_PIN);

  if (state == LOW && lastState == HIGH) {
    presses++;
    bool arrived = radio.write(&presses, sizeof(presses));
    Serial.print("sent ");
    Serial.print(presses);
    Serial.println(arrived ? ": confirmed" : ": no answer");
  }

  lastState = state;
  delay(20);
}
`,
    sketches: {
      esp2: `// ESP2: the receiver. Every packet switches the on-board LED over.

#include <SPI.h>
#include <RF24.h>

const int LED_PIN = 2;

RF24 radio(4, 5);                  // CE on GPIO4, CSN on GPIO5
const byte address[6] = "00001";   // the same address as the sender

bool ledOn = false;

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);

  if (!radio.begin()) {
    Serial.println("No radio found. Check the wiring.");
  }
  radio.setPALevel(RF24_PA_LOW);   // the acknowledgement goes back with this power
  radio.openReadingPipe(0, address);
  radio.startListening();          // this board only listens
}

void loop() {
  if (radio.available()) {
    int presses = 0;
    radio.read(&presses, sizeof(presses));   // the same type the sender used

    ledOn = !ledOn;
    digitalWrite(LED_PIN, ledOn ? HIGH : LOW);

    Serial.print("received press number ");
    Serial.println(presses);
  }
}
`,
    },
  },
];

function buildExample(example) {
  const b = builder(example.board);
  example.build(b);
  return { parts: b.parts, wires: b.wires };
}

const exampleById = (id) => EXAMPLES.find((x) => x.id === id);

PG.examples = { builder, EXAMPLE_GROUPS, EXAMPLES, buildExample, exampleById };
})(globalThis.PG = globalThis.PG || {});
