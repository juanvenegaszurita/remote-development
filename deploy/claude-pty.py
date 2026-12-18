#!/usr/bin/env python3
"""Runs a command inside a pseudo-terminal and relays it through plain pipes (F19).

`claude setup-token` draws its screen only when it has a terminal, so the DevPod server runs
it through this helper: whatever the helper reads on stdin is typed into the terminal, and
everything the terminal prints goes to stdout as it comes. It uses the standard library only
(Python is in the image for Graphify and Spec Kit); nothing here knows about tokens.

Usage: claude-pty.py <command> [args...]
The exit status is the command's; if it dies by a signal, 128 + the signal number.
"""

import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios

# Wide enough that the authorization link and the token are never wrapped.
ROWS, COLS = 50, 2000


def main() -> int:
    command = sys.argv[1:]
    if not command:
        print("usage: claude-pty.py <command> [args...]", file=sys.stderr)
        return 2

    pid, master = pty.fork()
    if pid == 0:
        # Child, with the terminal as stdin/stdout/stderr: size it before the program asks.
        fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", ROWS, COLS, 0, 0))
        try:
            os.execvp(command[0], command)
        except OSError as error:
            print(f"cannot run {command[0]}: {error}", file=sys.stderr)
            os._exit(127)

    def stop(signum, _frame):
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)

    stdin_open = True
    out = sys.stdout.buffer
    while True:
        watched = [master] + ([sys.stdin.fileno()] if stdin_open else [])
        try:
            ready, _, _ = select.select(watched, [], [])
        except InterruptedError:
            continue
        if master in ready:
            try:
                data = os.read(master, 65536)
            except OSError:  # EIO: the program closed the terminal
                break
            if not data:
                break
            out.write(data)
            out.flush()
        if stdin_open and sys.stdin.fileno() in ready:
            data = os.read(sys.stdin.fileno(), 65536)
            if not data:
                stdin_open = False
            else:
                os.write(master, data)

    _, status = os.waitpid(pid, 0)
    if os.WIFSIGNALED(status):
        return 128 + os.WTERMSIG(status)
    return os.WEXITSTATUS(status)


if __name__ == "__main__":
    sys.exit(main())
