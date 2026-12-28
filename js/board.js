// board.js
// Facts about the boards the bench can hold: which pins sit where on the header, what each
// GPIO can do, and what the chip behind them offers. A bench holds one board or several, of
// the same kind or of different kinds; every part that is a board points at its entry here.
//
// The pin tables follow the Espressif user guides, with the antenna at the top and the
// USB sockets at the bottom. The names behind SDA, A0, LED_BUILTIN and so on are those of
// the Arduino-ESP32 core for each chip.

(function (PG) {
'use strict';

const VDD = 3.3;          // logic supply
const VUSB = 5.0;         // what the 5 V pin offers when powered over USB
const PITCH = 20;         // one header step, the same unit parts.js uses

const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const numbered = (prefix, first, gpios) => Object.fromEntries(gpios.map((g, i) => [prefix + (first + i), g]));

// rating: 'best' = safe for anything, 'ok' = fine with a caveat,
//         'care' = works but can surprise you, 'input' = input only
const GOOD = 'A good general-purpose pin.';
const STRAP = 'Strapping pin: the chip reads its level at reset to decide how to start. It is fine as an output, but a circuit that forces it HIGH or LOW at power-up can keep the board from booting.';
const USB_PIN = 'Wired to the USB socket of the chip itself. Leave it alone if you use that socket for uploading or for the serial monitor.';

const BOARDS = {};
const LIST = [];

/* ------------------------------------------------------------------ */
/* ESP32 DevKit V1 (30 pins, ESP-WROOM-32)                            */
/* ------------------------------------------------------------------ */

define({
  type: 'esp32',
  name: 'ESP32 DevKit V1', short: 'ESP32', chip: 'ESP32', module: 'ESP-WROOM-32',
  blurb: 'The classic: dual core, WiFi on 2.4 GHz, Bluetooth, touch pins and two DACs.',
  style: 'devkitv1', rowGap: 200,
  cpu: { arch: 'Xtensa', cores: 2, mhz: 240, model: 'ESP32-D0WD-V3', revision: 3, flashMB: 4, heap: 362868 },
  radio: { wifi: 'Wi-Fi 4 (802.11 b/g/n)', bands: [2], extra: 'Bluetooth Classic and LE' },
  gpioCount: 40,
  flashPins: range(6, 11),
  led: { gpio: 2, rgb: false, label: 'D2' },
  boot: 0,
  uart0: { tx: 1, rx: 3 },
  uarts: 3,
  uart: { 2: { rx: 16, tx: 17 } },      // the header calls them RX2 and TX2
  dac: [25, 26],
  touch: { pins: [4, 0, 2, 15, 13, 12, 14, 27, 33, 32], rising: false },
  wake: { ext0: true, pins: [0, 2, 4, 12, 13, 14, 15, 25, 26, 27, 32, 33, 34, 35, 36, 39] },
  left: ['EN', 'VP', 'VN', 'D34', 'D35', 'D32', 'D33', 'D25', 'D26', 'D27', 'D14', 'D12', 'D13', 'GND', 'VIN'],
  right: ['D23', 'D22', 'TX0', 'RX0', 'D21', 'D19', 'D18', 'D5', 'TX2', 'RX2', 'D4', 'D2', 'D15', 'GND', '3V3'],
  names: { VP: 36, VN: 39, TX0: 1, RX0: 3, TX2: 17, RX2: 16 },
  // GPIO0 exists inside the chip but has no header pin
  internal: [{ id: 'IO0', gpio: 0, x: 100, y: 300 }],
  consts: {
    LED_BUILTIN: 2, BUILTIN_LED: 2,
    A0: 36, A3: 39, A4: 32, A5: 33, A6: 34, A7: 35,
    A10: 4, A11: 0, A12: 2, A13: 15, A14: 13, A15: 12, A16: 14, A17: 27, A18: 25, A19: 26,
    SDA: 21, SCL: 22, MOSI: 23, MISO: 19, SCK: 18, SS: 5, TX: 1, RX: 3,
    T0: 4, T1: 0, T2: 2, T3: 15, T4: 13, T5: 12, T6: 14, T7: 27, T8: 33, T9: 32,
    DAC1: 25, DAC2: 26,
  },
  hints: {
    adc: 'Analog pins are 32 to 39 (ADC1) and 0, 2, 4, 12 to 15, 25 to 27 (ADC2).',
    out: 'Use a pin below 34 for outputs.',
    pull: 'move the wire to a pin below 34',
  },
  intro: 'The DevKit V1 has 30 pins, 15 on each side.',
  picks: [
    ['LEDs, buttons, buzzers, servos', '4, 13, 14, 16 to 19, 21 to 23, 25 to 27, 32, 33.'],
    ['Analog sensors', '32 to 36 and 39 (ADC1). They keep working when WiFi is on.'],
    ['I2C displays and sensors', '21 (SDA) and 22 (SCL).'],
    ['Better left alone', '1 and 3 (USB serial), 0, 2, 5, 12, 15 (strapping pins that influence how the chip boots).'],
  ],
  GPIO: {
    0:  { adc: 'ADC2_CH1', touch: 'T1', strap: true, rating: 'care',
          note: 'Wired to the BOOT button and pulled up by a 10 kΩ resistor. Holding it LOW during reset puts the chip into upload mode. Not on the 30-pin header, but your sketch can read the BOOT button with digitalRead(0).' },
    1:  { uart: 'TX0', rating: 'care',
          note: 'Serial transmit to the USB bridge. Everything Serial.print() sends leaves through this pin, so leave it alone unless you have run out of pins.' },
    2:  { adc: 'ADC2_CH2', touch: 'T2', strap: true, rating: 'ok', led: true,
          note: 'Drives the blue on-board LED. Also a strapping pin: an external circuit that holds it HIGH at reset can block uploads.' },
    3:  { uart: 'RX0', rating: 'care',
          note: 'Serial receive from the USB bridge. It is HIGH at boot. Leave it alone unless you have run out of pins.' },
    4:  { adc: 'ADC2_CH0', touch: 'T0', rating: 'best',
          note: 'A good general-purpose pin. Analog input, capacitive touch and PWM all work.' },
    5:  { spi: 'VSPI SS', strap: true, rating: 'ok',
          note: 'Outputs a short PWM burst at boot and is a strapping pin. Fine for LEDs, less ideal for a relay that must stay off at power-up.' },
    12: { adc: 'ADC2_CH5', touch: 'T5', spi: 'HSPI MISO', strap: true, rating: 'care',
          note: 'Strapping pin that selects the flash voltage. If your circuit pulls it HIGH at reset the board will not boot. Use it as an output, not for a button with a pull-up.' },
    13: { adc: 'ADC2_CH4', touch: 'T4', spi: 'HSPI MOSI', rating: 'best',
          note: 'A good general-purpose pin. Analog input, capacitive touch and PWM all work.' },
    14: { adc: 'ADC2_CH6', touch: 'T6', spi: 'HSPI CLK', rating: 'ok',
          note: 'Outputs a short PWM burst at boot. Otherwise a normal pin.' },
    15: { adc: 'ADC2_CH3', touch: 'T3', spi: 'HSPI SS', strap: true, rating: 'ok',
          note: 'Strapping pin: holding it LOW at reset silences the boot messages. Otherwise a normal pin.' },
    16: { uart: 'RX2', rating: 'best', note: 'A good general-purpose pin. Default receive pin of the second serial port (Serial2).' },
    17: { uart: 'TX2', rating: 'best', note: 'A good general-purpose pin. Default transmit pin of the second serial port (Serial2).' },
    18: { spi: 'VSPI SCK', rating: 'best', note: 'A good general-purpose pin. Default SPI clock.' },
    19: { spi: 'VSPI MISO', rating: 'best', note: 'A good general-purpose pin. Default SPI data in.' },
    21: { i2c: 'SDA', rating: 'best', note: 'Default I2C data line. Displays and many sensors connect here. Free for anything else when you do not use I2C.' },
    22: { i2c: 'SCL', rating: 'best', note: 'Default I2C clock line. Free for anything else when you do not use I2C.' },
    23: { spi: 'VSPI MOSI', rating: 'best', note: 'A good general-purpose pin. Default SPI data out.' },
    25: { adc: 'ADC2_CH8', dac: 'DAC1', rating: 'best', note: 'One of two pins with a real digital-to-analog converter. dacWrite(25, value) outputs a true voltage, not PWM.' },
    26: { adc: 'ADC2_CH9', dac: 'DAC2', rating: 'best', note: 'The second DAC pin. dacWrite(26, value) outputs a true voltage.' },
    27: { adc: 'ADC2_CH7', touch: 'T7', rating: 'best', note: 'A good general-purpose pin. Analog input, capacitive touch and PWM all work.' },
    32: { adc: 'ADC1_CH4', touch: 'T9', rating: 'best', note: 'ADC1 input that keeps working while WiFi is on. A first choice for analog sensors.' },
    33: { adc: 'ADC1_CH5', touch: 'T8', rating: 'best', note: 'ADC1 input that keeps working while WiFi is on. A first choice for analog sensors.' },
    34: { adc: 'ADC1_CH6', inputOnly: true, rating: 'input', note: 'Input only. It cannot drive an LED and has no internal pull-up or pull-down, so a button here needs an external resistor. Ideal for analog sensors.' },
    35: { adc: 'ADC1_CH7', inputOnly: true, rating: 'input', note: 'Input only, with no internal pull resistors. Ideal for analog sensors.' },
    36: { adc: 'ADC1_CH0', inputOnly: true, rating: 'input', label: 'VP', note: 'Input only, labelled VP (sensor positive) on the board. No internal pull resistors.' },
    39: { adc: 'ADC1_CH3', inputOnly: true, rating: 'input', label: 'VN', note: 'Input only, labelled VN (sensor negative) on the board. No internal pull resistors.' },
  },
});

/* ------------------------------------------------------------------ */
/* ESP32-C5-DevKitC-1 (ESP32-C5-WROOM-1, N8R8), board v1.2            */
/* ------------------------------------------------------------------ */

define({
  type: 'esp32c5',
  name: 'ESP32-C5-DevKitC-1', short: 'ESP32-C5', chip: 'ESP32-C5', module: 'ESP32-C5-WROOM-1',
  blurb: 'Dual-band WiFi 6: the only board here that also joins 5 GHz networks.',
  style: 'devkitc', rowGap: 180,
  look: { mod: 'wroom', usb: [['c', 'UART'], ['c', 'USB']], lines: ['Wi-Fi 6 · 2.4 + 5 GHz', 'BLE 5 · Zigbee · Thread', '240 MHz RISC-V · 8 MB'] },
  cpu: { arch: 'RISC-V', cores: 1, mhz: 240, model: 'ESP32-C5', revision: 100, flashMB: 8, heap: 345216 },
  radio: { wifi: 'Wi-Fi 6 (802.11ax)', bands: [2, 5], extra: 'Bluetooth LE 5, Zigbee and Thread' },
  gpioCount: 29,
  flashPins: range(16, 22),
  led: { gpio: 27, rgb: true, label: 'RGB' },
  boot: 28,
  uart0: { tx: 11, rx: 12 },
  uarts: 2,
  dac: [],
  touch: null,
  wake: { ext0: false, pins: range(0, 6), how: 'through esp_sleep_enable_ext1_wakeup(), on the low-power pins GPIO0 to GPIO6' },
  left: ['3V3', 'RST', '2', '3', '0', '1', '6', '7', '8', '9', '10', '26', '25', '5V', 'G', 'NC'],
  right: ['G', 'TX', 'RX', '24', '23', 'NC', '27', '4', '5', 'NC', '28', 'G', '14', '13', 'G', 'NC'],
  consts: {
    TX: 11, RX: 12, SDA: 0, SCL: 1, SS: 6, MOSI: 8, MISO: 9, SCK: 10,
    ...numbered('A', 0, range(1, 6)),
  },
  hints: {
    adc: 'Analog pins are GPIO1 to GPIO6 (A0 to A5).',
  },
  intro: 'The ESP32-C5-DevKitC-1 has 32 pins, 16 on each side. The silkscreen prints the bare GPIO number next to each pin.',
  picks: [
    ['LEDs, buttons, buzzers, servos', '4, 5, 6, 8, 9, 10, 23, 24.'],
    ['Analog sensors', '1 to 6 (ADC1, A0 to A5). There is no ADC2, so all of them work while WiFi is on.'],
    ['I2C displays and sensors', '0 (SDA) and 1 (SCL).'],
    ['Better left alone', '11 and 12 (USB serial), 13 and 14 (USB), and the strapping pins 2, 3, 7, 25, 26, 27, 28.'],
  ],
  GPIO: {
    0:  { i2c: 'SDA', lp: true, rating: 'best', note: 'Default I2C data line (SDA). One of the low-power pins that can wake the chip from deep sleep. Free for anything else when you do not use I2C.' },
    1:  { adc: 'ADC1_CH0', i2c: 'SCL', lp: true, rating: 'best', note: 'Default I2C clock line (SCL), and analog input A0. Free for anything else when you do not use I2C.' },
    2:  { adc: 'ADC1_CH1', strap: true, lp: true, rating: 'ok', note: 'Analog input A1. ' + STRAP },
    3:  { adc: 'ADC1_CH2', strap: true, lp: true, rating: 'ok', note: 'Analog input A2. ' + STRAP },
    4:  { adc: 'ADC1_CH3', lp: true, rating: 'best', note: GOOD + ' Analog input A3 and PWM both work.' },
    5:  { adc: 'ADC1_CH4', lp: true, rating: 'best', note: GOOD + ' Analog input A4 and PWM both work.' },
    6:  { adc: 'ADC1_CH5', spi: 'SPI SS', lp: true, rating: 'best', note: GOOD + ' Analog input A5. Default SPI chip select.' },
    7:  { strap: true, rating: 'ok', note: STRAP },
    8:  { spi: 'SPI MOSI', rating: 'best', note: GOOD + ' Default SPI data out.' },
    9:  { spi: 'SPI MISO', rating: 'best', note: GOOD + ' Default SPI data in.' },
    10: { spi: 'SPI SCK', rating: 'best', note: GOOD + ' Default SPI clock.' },
    11: { uart: 'TX', rating: 'care', note: 'Serial transmit to the USB bridge. Everything Serial.print() sends leaves through this pin, so leave it alone unless you have run out of pins.' },
    12: { uart: 'RX', rating: 'care', note: 'Serial receive from the USB bridge. Leave it alone unless you have run out of pins.' },
    13: { usb: 'USB D−', rating: 'care', note: USB_PIN },
    14: { usb: 'USB D+', rating: 'care', note: USB_PIN },
    23: { rating: 'best', note: GOOD },
    24: { rating: 'best', note: GOOD },
    25: { strap: true, rating: 'ok', note: STRAP },
    26: { strap: true, rating: 'ok', note: STRAP },
    27: { strap: true, rating: 'ok', led: true, note: 'Data line of the on-board RGB LED, a single addressable pixel. Set its colour with rgbLedWrite(RGB_BUILTIN, red, green, blue). A plain digitalWrite(27, HIGH) does not light it. Also a strapping pin.' },
    28: { strap: true, rating: 'care', note: 'Wired to the BOOT button and pulled up. Holding it LOW during reset puts the chip into upload mode. Your sketch can read the BOOT button with digitalRead(28).' },
  },
});

/* ------------------------------------------------------------------ */
/* ESP32-S3-DevKitC-1 (ESP32-S3-WROOM-1)                              */
/* ------------------------------------------------------------------ */

define({
  type: 'esp32s3',
  name: 'ESP32-S3-DevKitC-1', short: 'ESP32-S3', chip: 'ESP32-S3', module: 'ESP32-S3-WROOM-1',
  blurb: 'Dual core with 36 GPIOs on the header, 20 analog inputs and 14 touch pins.',
  style: 'devkitc', rowGap: 180,
  look: { mod: 'wroom', usb: [['micro', 'USB'], ['micro', 'UART']], lines: ['Wi-Fi 4 · 2.4 GHz', 'Bluetooth LE 5', '240 MHz dual core · 8 MB'] },
  cpu: { arch: 'Xtensa', cores: 2, mhz: 240, model: 'ESP32-S3', revision: 2, flashMB: 8, heap: 384256 },
  radio: { wifi: 'Wi-Fi 4 (802.11 b/g/n)', bands: [2], extra: 'Bluetooth LE 5' },
  gpioCount: 49,
  flashPins: range(26, 32),
  led: { gpio: 48, rgb: true, label: 'RGB' },
  boot: 0,
  uart0: { tx: 43, rx: 44 },
  uarts: 3,
  dac: [],
  touch: { pins: range(1, 14), rising: true },
  wake: { ext0: true, pins: range(0, 21) },
  left: ['3V3', '3V3', 'RST', '4', '5', '6', '7', '15', '16', '17', '18', '8', '3', '46', '9', '10', '11', '12', '13', '14', '5V', 'G'],
  right: ['G', 'TX', 'RX', '1', '2', '42', '41', '40', '39', '38', '37', '36', '35', '0', '45', '48', '47', '21', '20', '19', 'G', 'G'],
  consts: {
    TX: 43, RX: 44, SDA: 8, SCL: 9, SS: 10, MOSI: 11, MISO: 13, SCK: 12,
    ...numbered('A', 0, range(1, 20)),
    ...numbered('T', 1, range(1, 14)),
  },
  hints: {
    adc: 'Analog pins are GPIO1 to GPIO10 (ADC1) and GPIO11 to GPIO20 (ADC2).',
    touch: 'Touch-capable pins are GPIO1 to GPIO14 (T1 to T14).',
  },
  intro: 'The ESP32-S3-DevKitC-1 has 44 pins, 22 on each side. The silkscreen prints the bare GPIO number next to each pin.',
  picks: [
    ['LEDs, buttons, buzzers, servos', '4 to 7, 15 to 18, 21, 38 to 42, 47.'],
    ['Analog sensors', '1 to 10 (ADC1). They keep working when WiFi is on; 11 to 20 (ADC2) do not.'],
    ['Touch pads', '1 to 14. Unlike on the classic ESP32, touchRead() returns a larger number when a finger is on the pad.'],
    ['I2C displays and sensors', '8 (SDA) and 9 (SCL).'],
    ['Better left alone', '43 and 44 (USB serial), 19 and 20 (USB), 0, 3, 45, 46 (strapping pins), and 35 to 37 on boards with octal memory.'],
  ],
  GPIO: {
    0:  { strap: true, rating: 'care', note: 'Wired to the BOOT button and pulled up. Holding it LOW during reset puts the chip into upload mode. Your sketch can read the BOOT button with digitalRead(0).' },
    ...Object.fromEntries(range(1, 10).map((n) => [n, {
      adc: 'ADC1_CH' + (n - 1), touch: 'T' + n, rating: n === 3 ? 'ok' : 'best',
      ...(n === 8 ? { i2c: 'SDA' } : n === 9 ? { i2c: 'SCL' } : n === 10 ? { spi: 'SPI SS' } : {}),
      ...(n === 3 ? { strap: true } : {}),
      note: n === 3 ? 'Analog input and touch pin. Also a strapping pin that selects where the debugger connects; as a normal input or output it causes no trouble.'
        : n === 8 ? 'Default I2C data line (SDA). Also an ADC1 input and a touch pin. Free for anything else when you do not use I2C.'
        : n === 9 ? 'Default I2C clock line (SCL). Also an ADC1 input and a touch pin. Free for anything else when you do not use I2C.'
        : n === 10 ? GOOD + ' ADC1 input, touch pin and default SPI chip select.'
        : GOOD + ' ADC1 input that keeps working while WiFi is on, and a touch pin.',
    }])),
    ...Object.fromEntries(range(11, 14).map((n) => [n, {
      adc: 'ADC2_CH' + (n - 11), touch: 'T' + n, rating: 'best',
      spi: { 11: 'SPI MOSI', 12: 'SPI SCK', 13: 'SPI MISO' }[n],
      note: GOOD + ' Touch pin and ADC2 input' + ({ 11: ', default SPI data out.', 12: ', default SPI clock.', 13: ', default SPI data in.' }[n] || '.') + ' ADC2 does not work while WiFi is on.',
    }])),
    ...Object.fromEntries(range(15, 18).map((n) => [n, {
      adc: 'ADC2_CH' + (n - 11), rating: 'best',
      note: GOOD + ' ADC2 input, which does not work while WiFi is on.',
    }])),
    19: { adc: 'ADC2_CH8', usb: 'USB D−', rating: 'care', note: USB_PIN },
    20: { adc: 'ADC2_CH9', usb: 'USB D+', rating: 'care', note: USB_PIN },
    21: { rating: 'best', note: GOOD },
    35: { rating: 'care', note: 'Free on this board. On modules with octal flash or PSRAM (names ending in R8 or R16V) GPIO35 to GPIO37 are taken by the memory and must not be used.' },
    36: { rating: 'care', note: 'Free on this board. On modules with octal flash or PSRAM (names ending in R8 or R16V) GPIO35 to GPIO37 are taken by the memory and must not be used.' },
    37: { rating: 'care', note: 'Free on this board. On modules with octal flash or PSRAM (names ending in R8 or R16V) GPIO35 to GPIO37 are taken by the memory and must not be used.' },
    38: { rating: 'best', note: GOOD + ' On board revision v1.1 the RGB LED is connected here instead of GPIO48.' },
    39: { rating: 'best', note: GOOD + ' Also a debugger (JTAG) pin, which only matters if you attach one.' },
    40: { rating: 'best', note: GOOD + ' Also a debugger (JTAG) pin, which only matters if you attach one.' },
    41: { rating: 'best', note: GOOD + ' Also a debugger (JTAG) pin, which only matters if you attach one.' },
    42: { rating: 'best', note: GOOD + ' Also a debugger (JTAG) pin, which only matters if you attach one.' },
    43: { uart: 'TX', rating: 'care', note: 'Serial transmit to the USB bridge. Everything Serial.print() sends leaves through this pin, so leave it alone unless you have run out of pins.' },
    44: { uart: 'RX', rating: 'care', note: 'Serial receive from the USB bridge. Leave it alone unless you have run out of pins.' },
    45: { strap: true, rating: 'care', note: 'Strapping pin that selects the voltage of the flash memory. A circuit that pulls it HIGH at reset can keep the board from booting. Use it as an output only.' },
    46: { strap: true, rating: 'care', note: 'Strapping pin that takes part in choosing the boot mode. A circuit that pulls it HIGH at reset can block uploads. Use it as an output only.' },
    47: { rating: 'best', note: GOOD },
    48: { rating: 'ok', led: true, note: 'Data line of the on-board RGB LED, a single addressable pixel. Set its colour with rgbLedWrite(RGB_BUILTIN, red, green, blue). A plain digitalWrite(48, HIGH) does not light it. Board revision v1.1 moved the LED to GPIO38.' },
  },
});

/* ------------------------------------------------------------------ */
/* ESP32-C3-DevKitM-1 (ESP32-C3-MINI-1)                               */
/* ------------------------------------------------------------------ */

define({
  type: 'esp32c3',
  name: 'ESP32-C3-DevKitM-1', short: 'ESP32-C3', chip: 'ESP32-C3', module: 'ESP32-C3-MINI-1',
  blurb: 'Small and cheap: a single RISC-V core and 15 GPIOs.',
  style: 'devkitc', rowGap: 180,
  look: { mod: 'mini', usb: [['micro', 'USB']], lines: ['Wi-Fi 4 · 2.4 GHz', 'BLE 5 · 160 MHz · 4 MB'] },
  cpu: { arch: 'RISC-V', cores: 1, mhz: 160, model: 'ESP32-C3', revision: 4, flashMB: 4, heap: 327680 },
  radio: { wifi: 'Wi-Fi 4 (802.11 b/g/n)', bands: [2], extra: 'Bluetooth LE 5' },
  gpioCount: 22,
  flashPins: range(11, 17),
  led: { gpio: 8, rgb: true, label: 'RGB' },
  boot: 9,
  uart0: { tx: 21, rx: 20 },
  uarts: 2,
  dac: [],
  touch: null,
  wake: { ext0: false, pins: range(0, 5), how: 'through esp_deep_sleep_enable_gpio_wakeup(), on GPIO0 to GPIO5' },
  left: ['GND', '3V3', '3V3', 'IO2', 'IO3', 'GND', 'RST', 'GND', 'IO0', 'IO1', 'IO10', 'GND', '5V', '5V', 'GND'],
  right: ['GND', 'TX', 'RX', 'GND', 'IO9', 'IO8', 'GND', 'IO7', 'IO6', 'IO5', 'IO4', 'GND', 'IO18', 'IO19', 'GND'],
  consts: {
    TX: 21, RX: 20, SDA: 8, SCL: 9, SS: 7, MOSI: 6, MISO: 5, SCK: 4,
    ...numbered('A', 0, range(0, 5)),
  },
  hints: {
    adc: 'Analog pins are GPIO0 to GPIO4 (ADC1, A0 to A4) and GPIO5 (ADC2).',
  },
  intro: 'The ESP32-C3-DevKitM-1 has 30 pins, 15 on each side. Eleven of them are ground or power, which leaves 15 GPIOs.',
  picks: [
    ['LEDs, buttons, buzzers, servos', '3 to 7 and 10.'],
    ['Analog sensors', '0 to 4 (ADC1, A0 to A4). They keep working when WiFi is on.'],
    ['I2C displays and sensors', '8 (SDA) and 9 (SCL). Both are strapping pins, so many people pass two free pins to Wire.begin(sda, scl) instead.'],
    ['Better left alone', '20 and 21 (USB serial), 18 and 19 (USB), and the strapping pins 2, 8 and 9.'],
  ],
  GPIO: {
    0:  { adc: 'ADC1_CH0', rating: 'best', note: GOOD + ' Analog input A0 and PWM both work.' },
    1:  { adc: 'ADC1_CH1', rating: 'best', note: GOOD + ' Analog input A1 and PWM both work.' },
    2:  { adc: 'ADC1_CH2', strap: true, rating: 'ok', note: 'Analog input A2. ' + STRAP },
    3:  { adc: 'ADC1_CH3', rating: 'best', note: GOOD + ' Analog input A3 and PWM both work.' },
    4:  { adc: 'ADC1_CH4', spi: 'SPI SCK', rating: 'best', note: GOOD + ' Analog input A4. Default SPI clock.' },
    5:  { adc: 'ADC2_CH0', spi: 'SPI MISO', rating: 'best', note: GOOD + ' Default SPI data in. Its analog input belongs to ADC2, which is unreliable on this chip; prefer GPIO0 to GPIO4 for analogRead().' },
    6:  { spi: 'SPI MOSI', rating: 'best', note: GOOD + ' Default SPI data out.' },
    7:  { spi: 'SPI SS', rating: 'best', note: GOOD + ' Default SPI chip select.' },
    8:  { i2c: 'SDA', strap: true, rating: 'ok', led: true, note: 'Data line of the on-board RGB LED, a single addressable pixel: rgbLedWrite(RGB_BUILTIN, red, green, blue) sets its colour. Also the default I2C data line (SDA) and a strapping pin that must not be held LOW at reset.' },
    9:  { i2c: 'SCL', strap: true, rating: 'care', note: 'Wired to the BOOT button and pulled up. Holding it LOW during reset puts the chip into upload mode. Also the default I2C clock line (SCL). Your sketch can read the BOOT button with digitalRead(9).' },
    10: { rating: 'best', note: GOOD },
    18: { usb: 'USB D−', rating: 'care', note: 'Wired to the USB port built into the chip. This board uploads through its USB bridge, so the pin is free unless you add a USB socket of your own.' },
    19: { usb: 'USB D+', rating: 'care', note: 'Wired to the USB port built into the chip. This board uploads through its USB bridge, so the pin is free unless you add a USB socket of your own.' },
    20: { uart: 'RX', rating: 'care', note: 'Serial receive from the USB bridge. Leave it alone unless you have run out of pins.' },
    21: { uart: 'TX', rating: 'care', note: 'Serial transmit to the USB bridge. Everything Serial.print() sends leaves through this pin, so leave it alone unless you have run out of pins.' },
  },
});

/* ------------------------------------------------------------------ */
/* ESP32-C6-DevKitC-1 (ESP32-C6-WROOM-1)                              */
/* ------------------------------------------------------------------ */

define({
  type: 'esp32c6',
  name: 'ESP32-C6-DevKitC-1', short: 'ESP32-C6', chip: 'ESP32-C6', module: 'ESP32-C6-WROOM-1',
  blurb: 'WiFi 6 on 2.4 GHz with Zigbee and Thread, on a single RISC-V core.',
  style: 'devkitc', rowGap: 180,
  look: { mod: 'wroom', usb: [['c', 'UART'], ['c', 'USB']], lines: ['Wi-Fi 6 · 2.4 GHz', 'BLE 5 · Zigbee · Thread', '160 MHz RISC-V · 8 MB'] },
  cpu: { arch: 'RISC-V', cores: 1, mhz: 160, model: 'ESP32-C6', revision: 1, flashMB: 8, heap: 451584 },
  radio: { wifi: 'Wi-Fi 6 (802.11ax)', bands: [2], extra: 'Bluetooth LE 5, Zigbee and Thread' },
  gpioCount: 31,
  flashPins: range(24, 30),
  led: { gpio: 8, rgb: true, label: 'RGB' },
  boot: 9,
  uart0: { tx: 16, rx: 17 },
  uarts: 2,
  dac: [],
  touch: null,
  wake: { ext0: false, pins: range(0, 7), how: 'through esp_sleep_enable_ext1_wakeup(), on the low-power pins GPIO0 to GPIO7' },
  left: ['3V3', 'RST', '4', '5', '6', '7', '0', '1', '8', '10', '11', '2', '3', '5V', 'G', 'NC'],
  right: ['G', 'TX', 'RX', '15', '23', '22', '21', '20', '19', '18', '9', 'G', '13', '12', 'G', 'NC'],
  consts: {
    TX: 16, RX: 17, SDA: 23, SCL: 22, SS: 18, MOSI: 19, MISO: 20, SCK: 21,
    ...numbered('A', 0, range(0, 6)),
  },
  hints: {
    adc: 'Analog pins are GPIO0 to GPIO6 (A0 to A6).',
  },
  intro: 'The ESP32-C6-DevKitC-1 has 32 pins, 16 on each side. The silkscreen prints the bare GPIO number next to each pin.',
  picks: [
    ['LEDs, buttons, buzzers, servos', '0 to 3, 6, 7, 10, 11 and 18 to 23.'],
    ['Analog sensors', '0 to 6 (ADC1, A0 to A6). There is no ADC2, so all of them work while WiFi is on.'],
    ['I2C displays and sensors', '23 (SDA) and 22 (SCL).'],
    ['Better left alone', '16 and 17 (USB serial), 12 and 13 (USB), and the strapping pins 4, 5, 8, 9, 15.'],
  ],
  GPIO: {
    0:  { adc: 'ADC1_CH0', lp: true, rating: 'best', note: GOOD + ' Analog input A0 and PWM both work.' },
    1:  { adc: 'ADC1_CH1', lp: true, rating: 'best', note: GOOD + ' Analog input A1 and PWM both work.' },
    2:  { adc: 'ADC1_CH2', lp: true, rating: 'best', note: GOOD + ' Analog input A2 and PWM both work.' },
    3:  { adc: 'ADC1_CH3', lp: true, rating: 'best', note: GOOD + ' Analog input A3 and PWM both work.' },
    4:  { adc: 'ADC1_CH4', strap: true, lp: true, rating: 'ok', note: 'Analog input A4. ' + STRAP },
    5:  { adc: 'ADC1_CH5', strap: true, lp: true, rating: 'ok', note: 'Analog input A5. ' + STRAP },
    6:  { adc: 'ADC1_CH6', lp: true, rating: 'best', note: GOOD + ' Analog input A6 and PWM both work.' },
    7:  { lp: true, rating: 'best', note: GOOD },
    8:  { strap: true, rating: 'ok', led: true, note: 'Data line of the on-board RGB LED, a single addressable pixel. Set its colour with rgbLedWrite(RGB_BUILTIN, red, green, blue). A plain digitalWrite(8, HIGH) does not light it. Also a strapping pin.' },
    9:  { strap: true, rating: 'care', note: 'Wired to the BOOT button and pulled up. Holding it LOW during reset puts the chip into upload mode. Your sketch can read the BOOT button with digitalRead(9).' },
    10: { rating: 'best', note: GOOD },
    11: { rating: 'best', note: GOOD },
    12: { usb: 'USB D−', rating: 'care', note: USB_PIN },
    13: { usb: 'USB D+', rating: 'care', note: USB_PIN },
    15: { strap: true, rating: 'ok', note: STRAP },
    16: { uart: 'TX', rating: 'care', note: 'Serial transmit to the USB bridge. Everything Serial.print() sends leaves through this pin, so leave it alone unless you have run out of pins.' },
    17: { uart: 'RX', rating: 'care', note: 'Serial receive from the USB bridge. Leave it alone unless you have run out of pins.' },
    18: { spi: 'SPI SS', rating: 'best', note: GOOD + ' Default SPI chip select.' },
    19: { spi: 'SPI MOSI', rating: 'best', note: GOOD + ' Default SPI data out.' },
    20: { spi: 'SPI MISO', rating: 'best', note: GOOD + ' Default SPI data in.' },
    21: { spi: 'SPI SCK', rating: 'best', note: GOOD + ' Default SPI clock.' },
    22: { i2c: 'SCL', rating: 'best', note: 'Default I2C clock line. Free for anything else when you do not use I2C.' },
    23: { i2c: 'SDA', rating: 'best', note: 'Default I2C data line. Displays and many sensors connect here. Free for anything else when you do not use I2C.' },
  },
});

/* ------------------------------------------------------------------ */
/* Turning a description into a board                                 */
/* ------------------------------------------------------------------ */

// One header pin. `seen` counts the grounds and supply pins so each gets its own id.
function headerPin(b, label, side, index, seen) {
  const pin = { label, side, index };
  const nth = (kind) => { seen[kind] = (seen[kind] || 0) + 1; return seen[kind]; };
  if (label === 'GND' || label === 'G') { pin.id = 'GND' + nth('gnd'); pin.kind = 'gnd'; }
  else if (label === '3V3') { const n = nth('3v3'); pin.id = n === 1 ? '3V3' : '3V3_' + n; pin.kind = '3v3'; }
  else if (label === 'VIN' || label === '5V') { const n = nth('vin'); pin.id = n === 1 ? 'VIN' : 'VIN_' + n; pin.kind = 'vin'; }
  else if (label === 'EN' || label === 'RST') { pin.id = 'EN'; pin.kind = 'en'; }
  else if (label === 'NC') { pin.id = 'NC' + nth('nc'); pin.kind = 'nc'; }
  else {
    pin.kind = 'gpio';
    if (b.names && label in b.names) pin.gpio = b.names[label];
    else if (label === 'TX') pin.gpio = b.uart0.tx;
    else if (label === 'RX') pin.gpio = b.uart0.rx;
    else pin.gpio = Number(label.replace(/^\D+/, ''));
    // the DevKit V1 keeps the ids its saved projects and examples use: D4, VP, TX0
    pin.id = b.style === 'devkitv1' ? label : 'IO' + pin.gpio;
  }
  return pin;
}

// Where the things on a DevKitC-style board sit, in part units. The flat drawing and the
// 3D model both build on these numbers.
function layout(b) {
  const W = b.rowGap, n = Math.max(b.left.length, b.right.length);
  const L = (n - 1) * PITCH, cx = W / 2;
  const mini = b.look.mod === 'mini';
  const mw = mini ? 104 : 128, mh = mini ? 131 : 190, ant = mini ? 36 : 46;
  const mod = { x0: cx - mw / 2, x1: cx + mw / 2, y0: -60, y1: -60 + mh, can: -60 + ant };
  const usbW = (kind) => (kind === 'c' ? 58 : 52);
  const total = b.look.usb.reduce((s, [kind]) => s + usbW(kind), 0) + (b.look.usb.length - 1) * 14;
  let ux = cx - total / 2;
  const usb = b.look.usb.map(([kind, label]) => {
    const u = { kind, label, x0: ux, x1: ux + usbW(kind), y0: L - 26, y1: L + 22 };
    ux = u.x1 + 14;
    return u;
  });
  const by = L - 92;                       // top edge of the two buttons
  // long labels such as IO10 reach further in, so the buttons make room
  const bx = Math.max(...[...b.left, ...b.right].map((l) => l.length)) > 3 ? 50 : 41;
  const zy = mod.y1 + 12;                  // the free strip under the module
  return {
    W, L, cx,
    pcb: { x0: -14, y0: -52, x1: W + 14, y1: L + 16 },
    mod, usb,
    holes: [[4, -42], [W - 4, -42]],
    btn: { rst: { x: bx, y: by + 15 }, boot: { x: W - bx, y: by + 15 }, size: 30 },
    chip: { x0: cx - 19, y0: zy + 4, x1: cx + 19, y1: zy + 42 },
    reg: { x0: cx - 54, y0: zy + 30, x1: cx - 30, y1: zy + 46 },
    pwr: { x: 36, y: zy + 9 },
    rgb: { x: W - 39, y: zy + 13 },
    box: { x: -16, y: -62, w: W + 32, h: L + 90 },
  };
}

function define(b) {
  const seen = {};
  b.HEADER = [
    ...b.left.map((l, i) => headerPin(b, l, 'L', i, seen)),
    ...b.right.map((l, i) => headerPin(b, l, 'R', i, seen)),
  ];
  b.PIN_BY_ID = Object.fromEntries(b.HEADER.map((p) => [p.id, p]));
  b.PIN_ID_BY_GPIO = Object.fromEntries(b.HEADER.filter((p) => p.kind === 'gpio').map((p) => [p.gpio, p.id]));
  b.internal = b.internal || [];
  for (const p of b.internal) b.PIN_ID_BY_GPIO[p.gpio] = p.id;
  // pins of the same supply are one connection inside the board
  b.links = [];
  for (const kind of ['gnd', '3v3', 'vin']) {
    const same = b.HEADER.filter((p) => p.kind === kind);
    for (const p of same.slice(1)) b.links.push([same[0].id, p.id]);
  }
  b.gnd = b.HEADER.find((p) => p.kind === 'gnd').id;
  b.vinLabel = b.HEADER.find((p) => p.kind === 'vin').label;
  b.enLabel = b.HEADER.find((p) => p.kind === 'en').label;
  b.gpios = b.HEADER.filter((p) => p.kind === 'gpio').sort((x, y) => x.gpio - y.gpio);
  // An addressable LED has a pin number of its own, past the real ones, as in the Arduino core.
  if (b.led.rgb) {
    b.ledPin = b.gpioCount + b.led.gpio;
    b.consts = { ...b.consts, LED_BUILTIN: b.ledPin, BUILTIN_LED: b.ledPin, RGB_BUILTIN: b.ledPin };
  } else b.ledPin = b.led.gpio;
  b.geo = b.style === 'devkitc' ? layout(b) : null;
  b.box = b.geo ? b.geo.box : { x: -16, y: -62, w: 232, h: 426 };
  b.is5G = b.radio.bands.includes(5);
  BOARDS[b.type] = b;
  LIST.push(b);
}

/* ------------------------------------------------------------------ */
/* Questions about a board                                            */
/* ------------------------------------------------------------------ */

function powerPinInfo(b, kind) {
  switch (kind) {
    case 'gnd': return { title: 'GND', text: `Ground, the 0 V reference. Every circuit has to return here: current flows out of a pin, through your parts, and back into GND. ${b.HEADER.filter((p) => p.kind === 'gnd').length > 2 ? 'All the ground pins' : 'Both GND pins'} are the same connection.` };
    case '3v3': return { title: '3V3', text: 'The 3.3 V output of the on-board regulator. Use it to power sensors and as the HIGH side of buttons and potentiometers. It can supply roughly 600 mA in total, and the chip itself already takes a good part of that.' };
    case 'vin': return { title: b.vinLabel, text: `Connected to the 5 V from the USB cable. Use it for parts that need 5 V, such as a servo, an HC-SR04 or NeoPixels. Signals coming back from 5 V parts must be reduced to 3.3 V before they reach a GPIO.${b.vinLabel === '5V' ? ' Other boards call this pin VIN.' : ''}` };
    case 'en': return { title: b.enLabel, text: `${b.enLabel === 'EN' ? 'Enable' : 'Reset'}. Pulling this pin to GND resets the chip, which is exactly what the ${b.enLabel} button on the board does. Normally you leave it unconnected.` };
    default: return { title: 'NC', text: 'Not connected. This header pin leads nowhere on the board; it is only there to keep the two rows the same length.' };
  }
}

function gpioCaps(b, n) {
  const g = b.GPIO[n];
  if (!g) return [];
  const caps = [];
  if (g.inputOnly) caps.push({ k: 'limit', t: 'Input only' });
  if (g.adc) caps.push({ k: 'adc', t: g.adc });
  if (g.dac) caps.push({ k: 'dac', t: g.dac });
  if (g.touch) caps.push({ k: 'touch', t: 'Touch ' + g.touch });
  if (g.i2c) caps.push({ k: 'bus', t: 'I2C ' + g.i2c });
  if (g.spi) caps.push({ k: 'bus', t: g.spi });
  if (g.uart) caps.push({ k: 'bus', t: 'UART ' + g.uart });
  if (g.usb) caps.push({ k: 'bus', t: g.usb });
  if (!g.inputOnly) caps.push({ k: 'pwm', t: 'PWM' });
  if (g.lp) caps.push({ k: 'touch', t: 'Wakes from sleep' });
  if (g.strap) caps.push({ k: 'limit', t: 'Strapping pin' });
  if (g.led) caps.push({ k: 'led', t: b.led.rgb ? 'On-board RGB LED' : 'On-board LED' });
  return caps;
}

// Why a GPIO number that is not in the table cannot be used.
function whyInvalid(b, n) {
  if (!Number.isInteger(n)) return `${n} is not a whole pin number`;
  if (b.flashPins.includes(n)) return `GPIO${n} is wired to the flash memory chip inside the module and is not available`;
  if (n < 0 || n >= b.gpioCount) return `the ${b.chip} has no GPIO${n} (valid numbers go from 0 to ${b.gpioCount - 1})`;
  return `GPIO${n} is not brought out on the ${b.name}`;
}

// A list of pin numbers in words: "4, 0, 2 and 15", or "0 to 6" when they follow each other.
function pinList(pins) {
  if (pins.length > 2 && pins.every((p, i) => i === 0 || p === pins[i - 1] + 1)) return `${pins[0]} to ${pins[pins.length - 1]}`;
  return pins.length < 2 ? pins.join('') : pins.slice(0, -1).join(', ') + ' and ' + pins[pins.length - 1];
}

/* ------------------------------------------------------------------ */
/* What the other files ask                                           */
/* ------------------------------------------------------------------ */

const DEFAULT = 'esp32';

const api = {
  VDD, VUSB, BOARDS, LIST, DEFAULT, pinList,
  powerPinInfo: (kind, b) => powerPinInfo(b, kind),
  gpioCaps: (n, b) => gpioCaps(b, n),
  whyInvalid: (n, b) => whyInvalid(b, n),
};

PG.board = api;
})(globalThis.PG = globalThis.PG || {});
