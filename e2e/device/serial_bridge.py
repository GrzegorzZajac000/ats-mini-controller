#!/usr/bin/env python3
"""A real serial port for the Playwright device suite, over stdin/stdout.

Web Serial needs a user to pick the port in Chromium's chooser, which a
test runner cannot do, so e2e/device/device.mjs puts a stand-in
navigator.serial in the page and moves its bytes through this process:

  stdin   "w <hex>\\n"  write these bytes to the port
          "q\\n"         (or end of input) quit
  stdout  "ready\\n"     port open
          "r <hex>\\n"  bytes read from the port
          "e <text>\\n" a problem (writes not draining)

Python rather than Node because it can flush the tty queues before close():
a close() with bytes the device never read waits for them in the kernel,
uninterruptibly, and a radio that is off or asleep never reads them.
"""
import os
import select
import sys
import termios
import time

STALL_S = 3.0


def open_port(path):
    fd = os.open(path, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
    iflag, oflag, cflag, lflag, _, _, cc = termios.tcgetattr(fd)
    cflag &= ~(termios.CSIZE | termios.PARENB | termios.CSTOPB | termios.HUPCL | termios.CRTSCTS)
    cflag |= termios.CS8 | termios.CREAD | termios.CLOCAL
    cc[termios.VMIN] = 0
    cc[termios.VTIME] = 0
    termios.tcsetattr(fd, termios.TCSANOW, [0, 0, cflag, 0, termios.B115200, termios.B115200, cc])
    return fd


def main():
    fd = open_port(sys.argv[1])
    stdin = sys.stdin.fileno()
    out = sys.stdout
    out.write('ready\n')
    out.flush()
    pending = b''
    last_progress = time.monotonic()
    line = b''
    try:
        while True:
            writers = [fd] if pending else []
            readable, writable, _ = select.select([stdin, fd], writers, [], 0.05)
            if fd in readable:
                try:
                    data = os.read(fd, 65536)
                except BlockingIOError:
                    data = b''
                if data:
                    out.write('r ' + data.hex() + '\n')
                    out.flush()
            if stdin in readable:
                chunk = os.read(stdin, 65536)
                if not chunk:
                    return
                line += chunk
                while b'\n' in line:
                    cmd, line = line.split(b'\n', 1)
                    if cmd == b'q':
                        return
                    if cmd.startswith(b'w '):
                        # The stall clock starts when there is something to
                        # write, not when the bridge started: the first write
                        # comes once the page has loaded, often > STALL_S later.
                        if not pending:
                            last_progress = time.monotonic()
                        pending += bytes.fromhex(cmd[2:].decode())
            if pending and fd in writable:
                try:
                    n = os.write(fd, pending)
                except BlockingIOError:
                    n = 0
                if n:
                    pending = pending[n:]
                    last_progress = time.monotonic()
            if pending and time.monotonic() - last_progress > STALL_S:
                out.write('e writes are not draining: is the radio on?\n')
                out.flush()
                last_progress = time.monotonic()
    finally:
        try:
            termios.tcflush(fd, termios.TCIOFLUSH)
        finally:
            os.close(fd)


if __name__ == '__main__':
    main()
