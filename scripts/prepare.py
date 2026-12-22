#!/usr/bin/env python3
"""Prepare a new elevator-bench run directory with PROMPT.md and data.json."""

from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import shutil
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from ui import bold, cyan, dim, green, prompt_text, red, select_option  # noqa: E402

HARNESS_OPTIONS: list[tuple[str, str]] = [
    ("claude-code", "claude-code"),
    ("codex", "codex"),
    ("pi-coding-agent", "pi-coding-agent"),
    ("copilot-cli", "copilot-cli"),
    ("opencode", "opencode"),
    ("kimi-code", "kimi-code"),
    ("antigravity-cli", "antigravity-cli"),
    ("other", "other (enter custom name)"),
]

_MAX_PREVIEW_LEN = 72
_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?])\s+")


def _extract_preview(path: Path) -> str:
    """Extract a short preview description from a prompt markdown file."""
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return ""

    heading = ""
    first_line = ""
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if line.startswith("#") and not heading:
            heading = line.lstrip("#").strip()
            break
        if not first_line:
            first_line = line

    preview = heading or _SENTENCE_SPLIT_RE.split(first_line, maxsplit=1)[0]
    preview = " ".join(preview.split())
    if len(preview) > _MAX_PREVIEW_LEN:
        preview = preview[: _MAX_PREVIEW_LEN - 1].rstrip() + "…"
    return preview


def _discover_prompts(seed_dir: Path) -> list[tuple[str, Path, str]]:
    """Return sorted list of (prompt_type, path, label) for PROMPT-*.md in seed_dir."""
    if not seed_dir.is_dir():
        raise FileNotFoundError(f"Seed directory not found: {seed_dir}")

    prompts: list[tuple[str, Path, str]] = []
    for path in sorted(seed_dir.glob("PROMPT-*.md"), key=lambda p: p.name):
        if not path.is_file():
            continue
        prompt_type = path.name[len("PROMPT-") : -len(".md")]
        if not prompt_type:
            continue
        preview = _extract_preview(path)
        label = f"{prompt_type}  —  {preview}" if preview else prompt_type
        prompts.append((prompt_type, path, label))

    if not prompts:
        raise FileNotFoundError(f"No PROMPT-*.md templates found in {seed_dir}")
    return prompts


def _resolve_prompt(
    requested: str,
    prompts: list[tuple[str, Path, str]],
) -> tuple[str, Path]:
    """Match a CLI --prompt argument against discovered prompt templates."""
    key = Path(requested).name
    for prompt_type, path, _ in prompts:
        if requested == prompt_type or key == path.name:
            return prompt_type, path

    available = ", ".join(p[0] for p in prompts)
    raise ValueError(f"Unknown prompt '{requested}'. Available prompts: {available}")


def _prompt_source_path(prompt_path: Path) -> str:
    """Format prompt source path relative to repo root when possible."""
    resolved = prompt_path.resolve()
    repo_resolved = REPO_ROOT.resolve()
    try:
        return resolved.relative_to(repo_resolved).as_posix()
    except ValueError:
        return prompt_path.name


def _validate_run_id(run_id: str) -> str:
    value = run_id.strip()
    if not value:
        raise ValueError("Run UUID/folder name must not be empty.")
    if value in (".", "..") or "/" in value or "\\" in value:
        raise ValueError(f"Invalid run UUID/folder name: {run_id!r}")
    return value


def _iso_utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Prepare a new benchmark run directory from a seed prompt template.",
    )
    parser.add_argument(
        "--prompt",
        default=None,
        help="Prompt type name (e.g. abstract, specific) or filename (e.g. PROMPT-abstract.md).",
    )
    parser.add_argument(
        "--harness",
        default=None,
        help="Harness name (standard choice or custom value).",
    )
    parser.add_argument(
        "--notes",
        default=None,
        help="Optional notes or label for the run.",
    )
    parser.add_argument(
        "--uuid",
        dest="run_uuid",
        default=None,
        help="Explicit UUID or folder name for the run (default: generated UUIDv4).",
    )
    parser.add_argument(
        "--runs-dir",
        type=Path,
        default=REPO_ROOT / "runs",
        help="Directory where the run folder will be created (default: <repo>/runs).",
    )
    parser.add_argument(
        "--seed-dir",
        type=Path,
        default=REPO_ROOT / "seed",
        help="Directory containing PROMPT-*.md seed templates (default: <repo>/seed).",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = _parse_args(argv)

    try:
        prompts = _discover_prompts(args.seed_dir)
    except FileNotFoundError as exc:
        print(red(f"Error: {exc}"), file=sys.stderr)
        return 1

    try:
        # 1. Prompt selection
        if args.prompt is not None:
            try:
                prompt_type, prompt_path = _resolve_prompt(args.prompt, prompts)
            except ValueError as exc:
                print(red(f"Error: {exc}"), file=sys.stderr)
                return 1
        else:
            prompt_options = [(ptype, label) for ptype, _, label in prompts]
            prompt_type = select_option("Select prompt template", prompt_options)
            prompt_path = next(path for ptype, path, _ in prompts if ptype == prompt_type)

        # 2. Harness selection
        if args.harness is not None:
            harness = args.harness.strip()
            if not harness:
                print(red("Error: --harness must not be empty."), file=sys.stderr)
                return 1
        else:
            harness = select_option("Select harness", HARNESS_OPTIONS)
            if harness == "other":
                harness = prompt_text("Enter harness name", required=True)

        # 3. Optional notes (avoid blocking when both --prompt and --harness are supplied)
        if args.notes is not None:
            notes = args.notes
        elif args.prompt is None or args.harness is None:
            notes = prompt_text("Notes / label (optional, press Enter to skip)", required=False)
        else:
            notes = ""
    except KeyboardInterrupt:
        print("\nCancelled.", file=sys.stderr)
        return 130

    # 4. Run folder & UUID
    raw_id = args.run_uuid if args.run_uuid is not None else str(uuid.uuid4())
    try:
        run_id = _validate_run_id(raw_id)
    except ValueError as exc:
        print(red(f"Error: {exc}"), file=sys.stderr)
        return 1

    runs_dir = args.runs_dir
    run_dir = runs_dir / run_id
    if run_dir.exists():
        print(red(f"Error: Run directory already exists: {run_dir}"), file=sys.stderr)
        return 1

    try:
        runs_dir.mkdir(parents=True, exist_ok=True)
        run_dir.mkdir(parents=False, exist_ok=False)

        shutil.copy2(prompt_path, run_dir / "PROMPT.md")

        created_at = _iso_utc_now()
        folder = os.path.realpath(run_dir)
        source = _prompt_source_path(prompt_path)

        metadata = {
            "id": run_id,
            "created_at": created_at,
            "folder": folder,
            "prompt": {
                "type": prompt_type,
                "source": source,
            },
            "harness": harness,
            "notes": notes,
            "analysis": None,
        }

        data_path = run_dir / "data.json"
        data_path.write_text(
            json.dumps(metadata, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
    except OSError as exc:
        print(red(f"Error: Failed to create run directory: {exc}"), file=sys.stderr)
        return 1

    # 5. Summary
    print()
    print(green(bold("Run prepared")))
    print(f"  {dim('Run ID:')}     {run_id}")
    print(f"  {dim('Prompt:')}     {prompt_type} ({source})")
    print(f"  {dim('Harness:')}    {harness}")
    if notes:
        print(f"  {dim('Notes:')}      {notes}")
    print(f"  {dim('Folder:')}     {folder}")
    print(f"  {dim('Created At:')} {created_at}")
    print()
    print(f"Next step: {cyan(f'cd {shlex.quote(folder)}')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
