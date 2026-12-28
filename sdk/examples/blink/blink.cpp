// Blink: the LED on the board, once a second, and a line on the serial monitor each time.

#include <Arduino.h>

static unsigned long count = 0;

void setup() {
  Serial.begin(115200);
  pinMode(LED_BUILTIN, OUTPUT);
  Serial.println("Blink firmware started");
}

void loop() {
  digitalWrite(LED_BUILTIN, HIGH);
  delay(500);
  digitalWrite(LED_BUILTIN, LOW);
  delay(500);
  count++;
  Serial.printf("blink %lu, uptime %lu ms\n", count, millis());
}
