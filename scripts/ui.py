"""Pure stdlib interactive terminal UI helpers."""

from __future__ import annotations

import os
import re
import select
import shutil
import sys
import termios
import tty
from collections.abc import Sequence

_ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
_ESC_TIMEOUT = 0.05
_MAX_VISIBLE = 15

# ANSI SGR codes
_RESET = "0"
_BOLD = "1"
_DIM = "2"
_RED = "31"
_GREEN = "32"
_YELLOW = "33"
_MAGENTA = "35"
_CYAN = "36"


def supports_color() -> bool:
    """Return True if stdout supports ANSI color codes."""
    if os.environ.get("NO_COLOR"):
        return False
    if os.environ.get("TERM") == "dumb":
        return False
    return sys.stdout.isatty()


def style(text: str, *codes: str) -> str:
    """Wrap text in ANSI SGR escape codes when color is supported."""
    if not codes or not supports_color():
        return text
    return f"\x1b[{';'.join(codes)}m{text}\x1b[{_RESET}m"


def dim(text: str) -> str:
    return style(text, _DIM)


def bold(text: str) -> str:
    return style(text, _BOLD)


def cyan(text: str) -> str:
    return style(text, _CYAN)


def green(text: str) -> str:
    return style(text, _GREEN)


def yellow(text: str) -> str:
    return style(text, _YELLOW)


def red(text: str) -> str:
    return style(text, _RED)


def magenta(text: str) -> str:
    return style(text, _MAGENTA)


def _visible_len(text: str) -> int:
    return len(_ANSI_RE.sub("", text))


def _truncate_ansi(text: str, max_width: int) -> str:
    """Truncate text to at most max_width visible characters, preserving ANSI codes."""
    if max_width <= 0 or _visible_len(text) <= max_width:
        return text

    target = max_width - 1 if max_width > 1 else 1
    out: list[str] = []
    visible = 0
    pos = 0
    had_ansi = False

    while pos < len(text) and visible < target:
        match = _ANSI_RE.match(text, pos)
        if match:
            out.append(match.group(0))
            pos = match.end()
            had_ansi = True
        else:
            out.append(text[pos])
            pos += 1
            visible += 1

    if max_width > 1:
        out.append("…")
    if had_ansi:
        out.append(f"\x1b[{_RESET}m")
    return "".join(out)


def _term_width() -> int:
    cols = shutil.get_terminal_size(fallback=(80, 24)).columns
    return max(20, cols - 1)


def _read_key(fd: int) -> str:
    """Read a single keypress or escape sequence from raw terminal fd."""
    b = os.read(fd, 1)
    if not b:
        return "\x04"  # EOF -> Ctrl-D

    ch = b.decode("utf-8", errors="ignore")
    if ch != "\x1b":
        return ch

    # Distinguish bare Esc from multi-byte escape sequences.
    ready, _, _ = select.select([fd], [], [], _ESC_TIMEOUT)
    if not ready:
        return "\x1b"

    seq = ch
    while True:
        chunk = os.read(fd, 1)
        if not chunk:
            break
        c = chunk.decode("utf-8", errors="ignore")
        seq += c
        # Standard CSI / SS3 sequences terminate on an ASCII letter or '~'.
        if len(seq) >= 3 and (c.isalpha() or c == "~"):
            break
        ready, _, _ = select.select([fd], [], [], _ESC_TIMEOUT)
        if not ready:
            break
    return seq


def _select_tty(
    title: str,
    options: list[tuple[str, str]],
    default: int,
    hint: str,
) -> str:
    fd = sys.stdin.fileno()
    old_settings = termios.tcgetattr(fd)
    selected = default
    offset = 0
    total = len(options)
    max_visible = min(_MAX_VISIBLE, total)
    rendered_lines = 0
    cursor_hidden = False

    def adjust_offset() -> None:
        nonlocal offset
        if selected < offset:
            offset = selected
        elif selected >= offset + max_visible:
            offset = selected - max_visible + 1
        offset = max(0, min(offset, total - max_visible))

    def move_to_top() -> None:
        if rendered_lines > 0:
            sys.stdout.write(f"\r\x1b[{rendered_lines}A")

    def render() -> None:
        nonlocal rendered_lines
        adjust_offset()
        width = _term_width()

        lines: list[str] = [bold(title)]
        if hint:
            lines.append(dim(hint))

        if offset > 0:
            lines.append(dim(f"  ↑ {offset} more above"))

        end = min(total, offset + max_visible)
        for idx in range(offset, end):
            _, label = options[idx]
            prefix = f"{idx + 1}. " if idx < 9 else "   "
            if idx == selected:
                lines.append(f"{cyan('❯')} {cyan(bold(prefix + label))}")
            else:
                lines.append(f"  {dim(prefix)}{label}")

        remaining = total - end
        if remaining > 0:
            lines.append(dim(f"  ↓ {remaining} more below"))

        move_to_top()
        buf: list[str] = []
        for line in lines:
            buf.append(f"\x1b[2K{_truncate_ansi(line, width)}\r\n")
        buf.append("\x1b[J")
        sys.stdout.write("".join(buf))
        sys.stdout.flush()
        rendered_lines = len(lines)

    def clear_menu() -> None:
        nonlocal rendered_lines
        if rendered_lines > 0:
            move_to_top()
            sys.stdout.write("\x1b[J")
            sys.stdout.flush()
            rendered_lines = 0

    adjust_offset()
    confirmed_label: str | None = None
    try:
        tty.setraw(fd)
        sys.stdout.write("\x1b[?25l")
        sys.stdout.flush()
        cursor_hidden = True

        render()
        while True:
            key = _read_key(fd)
            if key in ("\x03", "\x04", "\x1b", "q", "Q"):
                raise KeyboardInterrupt
            if key in ("\r", "\n"):
                confirmed_label = options[selected][1]
                break
            if key in ("\x1b[A", "\x1bOA", "k", "K"):
                selected = (selected - 1) % total
                render()
            elif key in ("\x1b[B", "\x1bOB", "j", "J"):
                selected = (selected + 1) % total
                render()
            elif key in ("\x1b[H", "\x1bOH", "\x1b[1~"):
                selected = 0
                render()
            elif key in ("\x1b[F", "\x1bOF", "\x1b[4~"):
                selected = total - 1
                render()
            elif key == "\x1b[5~":  # PageUp
                selected = max(0, selected - max_visible)
                render()
            elif key == "\x1b[6~":  # PageDown
                selected = min(total - 1, selected + max_visible)
                render()
            elif len(key) == 1 and "1" <= key <= "9":
                idx = int(key) - 1
                if idx < total:
                    selected = idx
                    confirmed_label = options[selected][1]
                    break
    finally:
        try:
            clear_menu()
            if cursor_hidden:
                sys.stdout.write("\x1b[?25h")
                sys.stdout.flush()
        finally:
            termios.tcsetattr(fd, termios.TCSADRAIN, old_settings)

    if confirmed_label is not None:
        sys.stdout.write(f"{bold(title)}: {green(confirmed_label)}\n")
        sys.stdout.flush()
    return options[selected][0]


def _select_fallback(
    title: str,
    options: list[tuple[str, str]],
    default: int,
) -> str:
    print(bold(title))
    for i, (_, label) in enumerate(options, start=1):
        print(f"  {i}) {label}")

    value_set = {value for value, _ in options}
    default_num = default + 1

    while True:
        try:
            raw = input(f"Select [{default_num}]: ").strip()
        except (EOFError, KeyboardInterrupt) as exc:
            raise KeyboardInterrupt from exc

        if not raw:
            return options[default][0]

        if raw.isdigit():
            idx = int(raw)
            if 1 <= idx <= len(options):
                return options[idx - 1][0]

        if raw in value_set:
            return raw

        print(yellow(f"Invalid selection '{raw}'. Enter 1-{len(options)} or a valid option name."))


def select_option(
    title: str,
    options: Sequence[tuple[str, str]],
    default: int = 0,
    hint: str = "↑/↓ move • Enter select • 1-9 quick pick • Esc/q cancel",
) -> str:
    """Display an interactive selection menu and return the chosen option value."""
    opt_list = list(options)
    if not opt_list:
        raise ValueError("options must not be empty")

    clamped_default = max(0, min(default, len(opt_list) - 1))

    if sys.stdin.isatty() and sys.stdout.isatty():
        return _select_tty(title, opt_list, clamped_default, hint)
    return _select_fallback(title, opt_list, clamped_default)


def prompt_text(label: str, required: bool = False, default: str = "") -> str:
    """Prompt the user for a line of text."""
    suffix = f" {dim(f'[{default}]')}" if default else ""
    prompt = f"{bold(label)}{suffix}: "

    while True:
        try:
            raw = input(prompt)
        except (EOFError, KeyboardInterrupt) as exc:
            raise KeyboardInterrupt from exc

        value = raw.strip()
        if value:
            return value
        if default:
            return default
        if not required:
            return ""
        print(yellow("This field is required. Please enter a value."))
