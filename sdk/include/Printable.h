// Printable.h
// Something that knows how to print itself: Serial.print(thing) calls thing.printTo(Serial).

#pragma once

#include <stddef.h>

class Print;

class Printable {
 public:
  virtual ~Printable() {}
  virtual size_t printTo(Print &p) const = 0;
};
