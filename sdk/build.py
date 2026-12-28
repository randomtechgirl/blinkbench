#!/usr/bin/env python3
"""Builds firmware for Blinkbench: C and C++ sources in, one .wasm file out.

    python3 sdk/build.py examples/blink/blink.cpp
    python3 sdk/build.py --board esp32c3 -o out/app.wasm src/*.cpp

Needs the Emscripten compiler (em++) on the PATH, or EMSDK set to an Emscripten SDK.
The Dockerfile next to this file has both.
"""

import argparse
import os
import shutil
import subprocess
import sys
import tempfile

SDK = os.path.dirname(os.path.abspath(__file__))
BOARDS = ['esp32', 'esp32s3', 'esp32c3', 'esp32c5', 'esp32c6']
C_SOURCES = ('.c',)
CXX_SOURCES = ('.cpp', '.cc', '.cxx', '.ino')

# What a firmware has to export, and how it is linked: one module with no JavaScript
# around it, whose calls into the page can wait (Asyncify).
EXPORTS = ['_bb_setup', '_bb_loop', '_bb_event', '_bb_alloc', '_bb_free', '_bb_rtc']
LINK = [
    '-sSTANDALONE_WASM', '--no-entry',
    '-sASYNCIFY', '-sASYNCIFY_IMPORTS=["bb.*"]',
    '-sALLOW_MEMORY_GROWTH', '-sINITIAL_MEMORY=4MB', '-sSTACK_SIZE=262144',
    '-sERROR_ON_UNDEFINED_SYMBOLS=1',
    '--profiling-funcs',
]


def fail(message):
    sys.stderr.write('build.py: ' + message + '\n')
    sys.exit(1)


def find_compiler():
    """The path of em++, from the PATH or from the Emscripten SDK that EMSDK names."""
    names = ['em++.bat', 'em++'] if os.name == 'nt' else ['em++']
    for name in names:
        found = shutil.which(name)
        if found:
            return found
    root = os.environ.get('EMSDK')
    if root:
        for name in names:
            path = os.path.join(root, 'upstream', 'emscripten', name)
            if os.path.exists(path):
                return path
    fail('the Emscripten compiler (em++) was not found.\n'
         '  Install the Emscripten SDK and run its emsdk_env script in this shell, or\n'
         '  build inside the Docker image: see sdk/README.md.')


def run(command, verbose):
    if verbose:
        print(' '.join(command))
    done = subprocess.run(command)
    if done.returncode:
        sys.exit(done.returncode)


def main():
    parser = argparse.ArgumentParser(description='Builds firmware for Blinkbench: C and C++ sources in, one .wasm file out.')
    parser.add_argument('sources', nargs='+', help='the .c, .cpp and .ino files of the firmware')
    parser.add_argument('-o', '--output', help='the .wasm file to write (default: the name of the first source, in the current folder)')
    parser.add_argument('--board', default='esp32', choices=BOARDS, help='the board whose pin names the firmware uses (default: esp32)')
    parser.add_argument('--cpu-time', action='store_true', help='count the processor time of the firmware\'s own code as simulated time (an estimate; the build gets slower and larger)')
    parser.add_argument('-I', dest='include', action='append', default=[], metavar='DIR', help='another folder with headers')
    parser.add_argument('-D', dest='define', action='append', default=[], metavar='NAME[=VALUE]', help='a preprocessor definition')
    parser.add_argument('-O', dest='optimize', default='2', choices=['0', '1', '2', '3', 's', 'z'], help='optimization level (default: 2)')
    parser.add_argument('-g', dest='debug', action='store_true', help='keep debug information in the file')
    parser.add_argument('--flag', action='append', default=[], metavar='FLAG', help='another option for the compiler and the linker, such as --flag=-Wextra')
    parser.add_argument('-v', '--verbose', action='store_true', help='show the commands that are run')
    args = parser.parse_args()

    compiler = find_compiler()
    sources = []
    for path in args.sources:
        if not os.path.isfile(path):
            fail('there is no file ' + path)
        if not path.lower().endswith(C_SOURCES + CXX_SOURCES):
            fail(path + ' is not a C or C++ source file (.c, .cpp, .cc, .cxx, .ino)')
        sources.append(path)
    output = args.output or os.path.splitext(os.path.basename(sources[0]))[0] + '.wasm'
    if not output.lower().endswith('.wasm'):
        fail('the output file has to end in .wasm, and ' + output + ' does not')
    if os.path.dirname(output):
        os.makedirs(os.path.dirname(output), exist_ok=True)

    common = ['-O' + args.optimize, '-I' + os.path.join(SDK, 'include'),
              '-DBLINKBENCH_BOARD_' + args.board.upper() + '=1',
              '-fno-exceptions', '-Wall', '-Wno-unused-function', '-Wno-unknown-attributes']
    if args.debug:
        common.append('-g')
    if args.cpu_time:
        common.append('-DBLINKBENCH_CPU_TIME=1')
    common += ['-I' + folder for folder in args.include]
    common += ['-D' + name for name in args.define]
    # an -sNAME=VALUE setting is one of the linker; everything else goes to both steps
    link_only = [flag for flag in args.flag if flag.startswith('-s') and flag[2:3].isupper()]
    common += [flag for flag in args.flag if flag not in link_only]
    cxx = ['-std=gnu++17', '-fno-rtti']

    core = os.path.join(SDK, 'src')
    own = sorted(os.path.join(core, name) for name in os.listdir(core) if name.endswith(C_SOURCES + CXX_SOURCES))

    with tempfile.TemporaryDirectory(prefix='blinkbench-') as work:
        objects = []

        def compile_one(path, extra):
            target = os.path.join(work, '%d-%s.o' % (len(objects), os.path.basename(path)))
            as_cxx = path.lower().endswith(CXX_SOURCES)
            command = [compiler, '-c', path, '-o', target] + common + extra
            if as_cxx:
                command += cxx
            if path.lower().endswith('.ino'):
                # a sketch file is C++ that takes Arduino.h for granted
                command += ['-x', 'c++', '-include', 'Arduino.h']
                command.remove(path)
                command.append(path)
            elif not as_cxx:
                command += ['-x', 'c']
                command.remove(path)
                command.append(path)
            run(command, args.verbose)
            objects.append(target)

        for path in own:
            compile_one(path, [])
        # Only the firmware's own code is counted, not the SDK underneath it. no-prune: every
        # basic block reports, also one the compiler knows is always reached, so that a loop
        # which does nothing but spin still gets back to the page.
        for path in sources:
            compile_one(path, ['-fsanitize-coverage=trace-pc-guard,no-prune'] if args.cpu_time else [])

        link = [compiler] + objects + ['-o', output, '-O' + args.optimize] + LINK
        link.append('-sEXPORTED_FUNCTIONS=' + ','.join(EXPORTS))
        if args.debug:
            link.append('-g')
        link += args.flag
        run(link, args.verbose)

    print('%s: %d bytes, for the %s. Load it in Blinkbench: Code tab, Firmware.' % (output, os.path.getsize(output), args.board))


if __name__ == '__main__':
    main()
