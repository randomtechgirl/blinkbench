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
  { id: 'show', name: 'Motion and displays' },
  { id: 'power', name: 'Motors and power' },
  { id: 'net', name: 'WiFi, memory and timing' },
  { id: 'boards', name: 'Several boards' },
];

// { id, group, title, about, build(b), code } and, where it is not the DevKit V1, board.
// An example with more than one board has the sketches of the others in sketches: { esp2: … }.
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
volatile unsigned long lastPress = 0;
int reported = 0;

// Runs the moment GPIO15 goes from HIGH to LOW.
void IRAM_ATTR onButton() {
  unsigned long now = millis();
  if (now - lastPress > 200) {            // ignore contact bounce
    presses++;
    lastPress = now;
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
  pinMode(BUTTON_PIN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(BUTTON_PIN), onButton, FALLING);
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
  float volts = raw * 3.3 / 4095.0;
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
    id: 'debug', group: 'input', title: 'A bug for the debugger',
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
// The Plotter tab draws both lines.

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
    id: 'servo', group: 'show', title: 'Sweep a servo',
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
    id: 'lcd', group: 'show', title: 'A thermometer with an LCD',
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
    id: 'oled', group: 'show', title: 'Draw on an OLED',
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
    id: 'i2cscan', group: 'show', title: 'An I2C scanner',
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
    id: 'prefs', group: 'net', title: 'A value that survives a reset',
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
    id: 'ticker', group: 'net', title: 'Two rhythms with Ticker',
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
    id: 'sleep', group: 'net', title: 'Deep sleep and wake up',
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
