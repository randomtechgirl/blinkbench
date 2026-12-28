// ESP32Servo.h
// Hobby servos.

#pragma once

#include <Arduino.h>

extern "C" {
BB_IMPORT("new.Servo|h()") int __bb_servo_new(void);
BB_IMPORT("m.Servo.attach|i(hi)") int __bb_servo_attach(int self, int pin);
BB_IMPORT("m.Servo.attach|i(hiii)") int __bb_servo_attach_range(int self, int pin, int min_us, int max_us);
BB_IMPORT("m.Servo.detach|v(h)") void __bb_servo_detach(int self);
BB_IMPORT("m.Servo.attached|z(h)") bool __bb_servo_attached(int self);
BB_IMPORT("m.Servo.write|v(hi)") void __bb_servo_write(int self, int value);
BB_IMPORT("m.Servo.writeMicroseconds|v(hi)") void __bb_servo_writeMicroseconds(int self, int us);
BB_IMPORT("m.Servo.read|i(h)") int __bb_servo_read(int self);
BB_IMPORT("m.Servo.readMicroseconds|i(h)") int __bb_servo_readMicroseconds(int self);
}

class Servo {
 public:
  Servo() {}

  int attach(int pin) { return __bb_servo_attach(self(), pin); }
  int attach(int pin, int min_us, int max_us) { return __bb_servo_attach_range(self(), pin, min_us, max_us); }
  void detach() { __bb_servo_detach(self()); }
  bool attached() { return __bb_servo_attached(self()); }
  // an angle from 0 to 180; a value from 500 up is taken as a pulse width in microseconds
  void write(int value) { __bb_servo_write(self(), value); }
  void writeMicroseconds(int us) { __bb_servo_writeMicroseconds(self(), us); }
  int read() { return __bb_servo_read(self()); }
  int readMicroseconds() { return __bb_servo_readMicroseconds(self()); }
  void setPeriodHertz(int hertz) { (void)hertz; }

 private:
  bb::Object _obj;
  int self() { if (!_obj.handle()) _obj = bb::Object(__bb_servo_new()); return _obj.handle(); }
};

class ESP32PWM {
 public:
  static void allocateTimer(int timer) { (void)timer; }
};
