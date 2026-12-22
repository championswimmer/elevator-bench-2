#!/usr/bin/env python3
"""Analyse a completed elevator-bench-2 run from its harness session logs."""

from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from parsers import (  # noqa: E402
    SessionAnalysis,
    finalize_analysis,
    format_iso_utc,
    get_parser,
    parse_timestamp,
)
from ui import bold, cyan, dim, green, red, select_option, yellow, prompt_text  # noqa: E402


def _format_int(value: int) -> str:
    return f"{value:,}"


def _format_cost(cost: Optional[float], source: str = "") -> str:
    if cost is None:
        return "N/A"
    suffix = ""
    if source == "estimated":
        suffix = "*"
    elif source == "mixed":
        suffix = "~"
    return f"${cost:.4f}{suffix}"


def _format_duration(seconds: Optional[float]) -> tuple[Optional[str], Optional[str]]:
    if seconds is None or seconds < 0:
        return None, None
    total_sec = int(round(seconds))
    hours, rem = divmod(total_sec, 3600)
    minutes, secs = divmod(rem, 60)
    hms = f"{hours:02d}:{minutes:02d}:{secs:02d}"
    parts: list[str] = []
    if hours:
        parts.append(f"{hours}h")
    if minutes or hours:
        parts.append(f"{minutes}m")
    parts.append(f"{secs}s")
    return hms, " ".join(parts)


def _format_short_ts(ts_str: Optional[str], fallback_mtime: float) -> str:
    dt = parse_timestamp(ts_str)
    if dt is None:
        dt = datetime.fromtimestamp(fallback_mtime, tz=timezone.utc)
    return dt.astimezone().strftime("%Y-%m-%d %H:%M")


def discover_runs(runs_dir: Path, include_root: bool = True) -> list[dict[str, Any]]:
    """Find run folders containing data.json and sort newest-first."""
    candidates: list[Path] = []
    seen_real: set[str] = set()

    def _add_dir(d: Path) -> None:
        if not d.is_dir():
            return
        data_file = d / "data.json"
        if not data_file.is_file():
            return
        real = os.path.realpath(str(d))
        if real in seen_real:
            return
        seen_real.add(real)
        candidates.append(d)

    if runs_dir.is_dir():
        for child in runs_dir.iterdir():
            _add_dir(child)

    if include_root and runs_dir.resolve() != REPO_ROOT.resolve():
        for child in REPO_ROOT.iterdir():
            if child.name.startswith(".") or child.name in ("seed", "scripts", "tests", "runs"):
                continue
            _add_dir(child)

    runs: list[dict[str, Any]] = []
    for d in candidates:
        data_file = d / "data.json"
        try:
            with data_file.open("r", encoding="utf-8") as f:
                data = json.load(f)
            if not isinstance(data, dict):
                continue
        except (OSError, json.JSONDecodeError):
            continue
        try:
            mtime = data_file.stat().st_mtime
        except OSError:
            mtime = 0.0
        dt = parse_timestamp(data.get("created_at"))
        sort_ts = dt.timestamp() if dt is not None else mtime
        runs.append(
            {
                "dir": d,
                "data_file": data_file,
                "data": data,
                "sort_ts": sort_ts,
                "mtime": mtime,
            }
        )

    runs.sort(key=lambda item: (item["sort_ts"], item["dir"].name), reverse=True)
    return runs


def _resolve_target_run(
    runs: list[dict[str, Any]],
    dir_arg: Optional[str],
    latest: bool,
    runs_dir: Path,
) -> dict[str, Any]:
    if dir_arg:
        raw = Path(dir_arg).expanduser()
        candidates = [raw, runs_dir / dir_arg, REPO_ROOT / dir_arg]
        for cand in candidates:
            if cand.is_dir() and (cand / "data.json").is_file():
                data_file = cand / "data.json"
                with data_file.open("r", encoding="utf-8") as f:
                    data = json.load(f)
                return {
                    "dir": cand.resolve(),
                    "data_file": data_file.resolve(),
                    "data": data,
                }
        # Match by UUID prefix among discovered runs
        matches = [
            r
            for r in runs
            if str(r["data"].get("id", "")).startswith(dir_arg)
            or r["dir"].name.startswith(dir_arg)
        ]
        if len(matches) == 1:
            return matches[0]
        if len(matches) > 1:
            raise ValueError(
                f"Ambiguous run identifier '{dir_arg}' matched {len(matches)} folders."
            )
        raise FileNotFoundError(
            f"Could not find run folder or UUID matching '{dir_arg}'."
        )

    if not runs:
        raise FileNotFoundError(
            f"No benchmark runs with data.json found in {runs_dir}. Run ./prepare.sh first."
        )

    if latest:
        return runs[0]

    options: list[tuple[str, str]] = []
    for idx, item in enumerate(runs):
        data = item["data"]
        ts_label = _format_short_ts(data.get("created_at"), item["mtime"])
        harness = str(data.get("harness") or "unknown")
        prompt_obj = data.get("prompt")
        if isinstance(prompt_obj, dict):
            prompt_type = str(prompt_obj.get("type") or "?")
        else:
            prompt_type = str(prompt_obj or "?")
        run_id = str(data.get("id") or item["dir"].name)[:8]
        status = "✓ analysed" if data.get("analysis") else "pending"
        notes = str(data.get("notes") or "").strip()
        label = f"{ts_label}  |  {harness:<15}  |  {prompt_type:<8}  |  {run_id}  [{status}]"
        if notes:
            label += f"  {notes}"
        options.append((str(idx), label))

    selected = select_option("Select benchmark run to analyse (newest first):", options, default=0)
    return runs[int(selected)]


def count_source_lines(run_dir: Path) -> dict[str, Any]:
    """Count authored source files, excluding generated and dependency directories."""
    suffix_groups = {
        "js": {".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx"},
        "css": {".css"},
        "html": {".htm", ".html"},
    }
    ignored_dirs = {"dist", "node_modules", "__pycache__"}
    metrics = {group: {"files": 0, "lines": 0} for group in suffix_groups}

    for path in run_dir.rglob("*"):
        relative_parts = path.relative_to(run_dir).parts
        if not path.is_file() or any(
            part in ignored_dirs or part.startswith(".") for part in relative_parts
        ):
            continue
        group = next(
            (
                name
                for name, suffixes in suffix_groups.items()
                if path.suffix.lower() in suffixes
            ),
            None,
        )
        if group is None:
            continue
        metrics[group]["files"] += 1
        metrics[group]["lines"] += len(path.read_text(encoding="utf-8").splitlines())

    return {
        **metrics,
        "total": {
            "files": sum(value["files"] for value in metrics.values()),
            "lines": sum(value["lines"] for value in metrics.values()),
        },
    }


def build_analysis_payload(analysis: SessionAnalysis, run_dir: Path) -> dict[str, Any]:
    """Convert a finalized SessionAnalysis into the JSON structure saved in data.json."""
    start_dt = parse_timestamp(analysis.start_time)
    end_dt = parse_timestamp(analysis.end_time)
    duration_seconds: Optional[float] = None
    if start_dt is not None and end_dt is not None:
        duration_seconds = max(0.0, (end_dt - start_dt).total_seconds())
    hms, human = _format_duration(duration_seconds)

    models_sorted = sorted(analysis.by_model.keys())
    by_model_dict: dict[str, Any] = {}

    total_calls = 0
    total_input = 0
    total_output = 0
    total_cache_read = 0
    total_cache_write = 0
    total_reasoning = 0
    total_tokens = 0

    known_cost = 0.0
    any_known_cost = False
    unknown_cost_models: list[str] = []
    sources_seen: set[str] = set()

    for model_name in models_sorted:
        mu = analysis.by_model[model_name]
        by_model_dict[model_name] = mu.to_dict()
        total_calls += mu.calls
        total_input += mu.tokens.input
        total_output += mu.tokens.output
        total_cache_read += mu.tokens.cache_read
        total_cache_write += mu.tokens.cache_write
        total_reasoning += mu.tokens.reasoning
        total_tokens += mu.tokens.total
        sources_seen.add(mu.cost_source)
        if mu.cost_usd is not None:
            known_cost += mu.cost_usd
            any_known_cost = True
        else:
            unknown_cost_models.append(model_name)

    if any_known_cost and not unknown_cost_models:
        total_cost_usd: Optional[float] = round(known_cost, 6)
        cost_complete = True
    elif any_known_cost and unknown_cost_models:
        total_cost_usd = round(known_cost, 6)
        cost_complete = False
    else:
        total_cost_usd = None
        cost_complete = False

    return {
        "analysed_at": format_iso_utc(datetime.now(timezone.utc)),
        "harness": analysis.harness,
        "session_files": list(analysis.session_files),
        "models_used": models_sorted,
        "timing": {
            "start_time": analysis.start_time,
            "end_time": analysis.end_time,
            "duration_seconds": round(duration_seconds, 3) if duration_seconds is not None else None,
            "duration_hms": hms,
            "duration_human": human,
        },
        "tokens": {
            "input": total_input,
            "output": total_output,
            "cache_read": total_cache_read,
            "cache_write": total_cache_write,
            "reasoning": total_reasoning,
            "total": total_tokens,
        },
        "calls": total_calls,
        "stats": analysis.stats.to_dict(),
        "cost": {
            "total_usd": total_cost_usd,
            "complete": cost_complete,
            "sources": sorted(sources_seen),
            "unknown_models": unknown_cost_models,
        },
        "by_model": by_model_dict,
        "source": count_source_lines(run_dir),
        "extra": dict(analysis.extra),
    }


def render_report(run_data: dict[str, Any], run_dir: Path, payload: dict[str, Any]) -> str:
    """Format a clean terminal summary table."""
    lines: list[str] = []
    prompt_obj = run_data.get("prompt")
    prompt_type = prompt_obj.get("type") if isinstance(prompt_obj, dict) else str(prompt_obj or "?")
    run_id = run_data.get("id") or run_dir.name
    notes = str(run_data.get("notes") or "").strip()

    lines.append("")
    lines.append(bold(cyan("=== Elevator Bench 2 — Run Analysis ===")))
    lines.append(f"  Run ID   : {bold(str(run_id))}")
    lines.append(f"  Folder   : {run_dir}")
    lines.append(f"  Harness  : {bold(str(payload['harness']))}")
    lines.append(f"  Prompt   : {prompt_type}")
    if notes:
        lines.append(f"  Notes    : {notes}")

    source = payload.get("source") or {}
    lines.append("")
    lines.append(bold("Source"))
    for group in ("js", "css", "html"):
        metric = source.get(group) or {}
        file_label = "file" if metric.get("files") == 1 else "files"
        lines.append(
            f"  {group.upper():<5}: {_format_int(metric.get('lines', 0))} lines "
            f"across {_format_int(metric.get('files', 0))} {file_label}"
        )

    session_files = payload.get("session_files") or []
    lines.append(f"  Sessions : {len(session_files)} matched")
    for sf in session_files[:5]:
        lines.append(f"    {dim('•')} {dim(sf)}")
    if len(session_files) > 5:
        lines.append(f"    {dim(f'... and {len(session_files) - 5} more')}")

    timing = payload["timing"]
    lines.append("")
    lines.append(bold("Timing"))
    lines.append(f"  Start    : {timing['start_time'] or 'N/A'}")
    lines.append(f"  End      : {timing['end_time'] or 'N/A'}")
    if timing["duration_hms"]:
        lines.append(f"  Duration : {bold(timing['duration_hms'])} ({timing['duration_human']})")
    else:
        lines.append("  Duration : N/A")

    stats = payload.get("stats") or {}
    llm_calls = stats.get("llm_calls") or {}
    tool_calls = stats.get("tool_calls", 0)
    tool_errored = stats.get("tool_calls_errored", 0)
    tool_err_pct = stats.get("tool_call_error_rate_pct", 0.0)
    lines.append("")
    lines.append(bold("Session Stats"))
    lines.append(f"  Turns      : {_format_int(stats.get('turns', 0))}")
    lines.append(
        f"  Tool Calls : {_format_int(tool_calls)} "
        f"({_format_int(tool_errored)} errored — {tool_err_pct:.2f}%)"
    )
    lines.append(
        f"  LLM Calls  : {_format_int(llm_calls.get('total', payload['calls']))} total "
        f"({_format_int(llm_calls.get('main', 0))} main, "
        f"{_format_int(llm_calls.get('subagent', 0))} subagent)"
    )

    models_used = payload["models_used"]
    lines.append("")
    lines.append(bold("Models Used"))
    lines.append(f"  {', '.join(models_used) if models_used else 'None detected'}")

    # Token & Cost table
    headers = [
        "Model",
        "Calls",
        "Main",
        "Sub",
        "Input",
        "Output",
        "Cache Read",
        "Cache Write",
        "Total Tokens",
        "Cost (USD)",
    ]
    rows: list[list[str]] = []
    by_model = payload["by_model"]
    for m in models_used:
        entry = by_model[m]
        t = entry["tokens"]
        rows.append(
            [
                m,
                _format_int(entry["calls"]),
                _format_int(entry.get("main_calls", entry["calls"])),
                _format_int(entry.get("subagent_calls", 0)),
                _format_int(t["input"]),
                _format_int(t["output"]),
                _format_int(t["cache_read"]),
                _format_int(t["cache_write"]),
                _format_int(t["total"]),
                _format_cost(entry["cost_usd"], entry["cost_source"]),
            ]
        )

    tot = payload["tokens"]
    cost_info = payload["cost"]
    total_cost_str = _format_cost(cost_info["total_usd"])
    if cost_info["total_usd"] is not None and not cost_info["complete"]:
        total_cost_str += " (partial)"
    total_row = [
        "TOTAL",
        _format_int(payload["calls"]),
        _format_int(llm_calls.get("main", 0)),
        _format_int(llm_calls.get("subagent", 0)),
        _format_int(tot["input"]),
        _format_int(tot["output"]),
        _format_int(tot["cache_read"]),
        _format_int(tot["cache_write"]),
        _format_int(tot["total"]),
        total_cost_str,
    ]

    widths = [len(h) for h in headers]
    for r in rows + [total_row]:
        for i, cell in enumerate(r):
            widths[i] = max(widths[i], len(cell))

    def _fmt_row(cells: list[str]) -> str:
        out = [cells[0].ljust(widths[0])]
        for i in range(1, len(cells)):
            out.append(cells[i].rjust(widths[i]))
        return "  ".join(out)

    sep = "  ".join("-" * w for w in widths)
    lines.append("")
    lines.append(bold("Token & Cost Breakdown"))
    lines.append("  " + bold(_fmt_row(headers)))
    lines.append("  " + dim(sep))
    for r in rows:
        lines.append("  " + _fmt_row(r))
    lines.append("  " + dim(sep))
    lines.append("  " + bold(green(_fmt_row(total_row))))

    if tot.get("reasoning", 0) > 0:
        lines.append(f"  {dim('Reasoning tokens (informational): ' + _format_int(tot['reasoning']))}")

    notes_legend: list[str] = []
    sources = set(cost_info.get("sources") or [])
    if "estimated" in sources:
        notes_legend.append("* estimated from pricing table")
    if "mixed" in sources:
        notes_legend.append("~ partial reported cost")
    if cost_info.get("unknown_models"):
        notes_legend.append(
            f"N/A unknown pricing for: {', '.join(cost_info['unknown_models'])} (add to pricing.json)"
        )
    if notes_legend:
        lines.append("")
        for note in notes_legend:
            lines.append("  " + dim(note))

    prem = (payload.get("extra") or {}).get("premium_requests")
    if prem is not None:
        lines.append(f"  {dim(f'Copilot premium requests (non-USD): {prem}')}")

    lines.append("")
    return "\n".join(lines)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Analyse session logs for an elevator-bench-2 run."
    )
    parser.add_argument(
        "--dir",
        dest="run_dir",
        default=None,
        help="Path or UUID (or unique prefix) of the run folder to analyse.",
    )
    parser.add_argument(
        "--latest",
        action="store_true",
        help="Automatically select the newest run folder without prompting.",
    )
    parser.add_argument(
        "--session",
        default=None,
        help="Explicit session JSON/JSONL/SQLite file or directory override.",
    )
    parser.add_argument(
        "--runs-dir",
        default=None,
        help="Directory containing benchmark run folders (default: <repo>/runs).",
    )
    parser.add_argument(
        "--json",
        dest="as_json",
        action="store_true",
        help="Output analysis payload as JSON to stdout.",
    )
    parser.add_argument(
        "--no-save",
        action="store_true",
        help="Do not write the analysis result back into data.json.",
    )
    parser.add_argument(
        "--sync-pricing",
        action="store_true",
        help="Refresh scripts/gemini_pricing.json from Google's official API pricing docs before analysing.",
    )
    return parser


def main(argv: Optional[list[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    if args.sync_pricing:
        stream = sys.stderr if args.as_json else sys.stdout
        try:
            import sync_gemini_pricing

            synced = sync_gemini_pricing.sync_gemini_pricing()
            print(
                dim(
                    f"Synced {len(synced['models'])} Gemini models (as_of={synced['as_of']}) "
                    "from Google pricing docs."
                ),
                file=stream,
            )
        except Exception as exc:
            print(
                yellow(f"Warning: failed to sync Gemini pricing ({exc}); using cached/built-in rates."),
                file=sys.stderr,
            )

    runs_dir = Path(args.runs_dir).expanduser().resolve() if args.runs_dir else (REPO_ROOT / "runs")

    try:
        runs = discover_runs(runs_dir, include_root=(args.runs_dir is None))
        chosen = _resolve_target_run(runs, args.run_dir, args.latest, runs_dir)
    except KeyboardInterrupt:
        print("\nCancelled.", file=sys.stderr)
        return 130
    except (FileNotFoundError, ValueError, json.JSONDecodeError) as exc:
        print(red(f"Error: {exc}"), file=sys.stderr)
        return 1

    run_dir: Path = chosen["dir"]
    data_file: Path = chosen["data_file"]
    data: dict[str, Any] = chosen["data"]
    harness = str(data.get("harness") or "other")
    created_at = data.get("created_at")

    target_paths: list[str] = [os.path.realpath(str(run_dir))]
    recorded_folder = data.get("folder")
    if isinstance(recorded_folder, str) and recorded_folder.strip():
        target_paths.append(recorded_folder.strip())
    # Deduplicate while preserving order
    target_paths = list(dict.fromkeys(target_paths))

    session_override = os.path.expanduser(args.session) if args.session else None
    parser_fn = get_parser(harness)

    analysis: Optional[SessionAnalysis] = None
    try:
        if session_override is None and harness not in (
            "claude-code",
            "codex",
            "pi-coding-agent",
            "copilot-cli",
            "opencode",
            "kimi-code",
            "antigravity-cli",
        ):
            if sys.stdin.isatty() and not args.as_json:
                print(yellow(f"Custom harness '{harness}' requires a session file or directory path."))
                entered = prompt_text("Session file or directory path", required=True)
                session_override = os.path.expanduser(entered)
        analysis = parser_fn(target_paths, created_at=created_at, session_override=session_override)
    except FileNotFoundError as exc:
        if session_override is None and sys.stdin.isatty() and not args.as_json:
            print(yellow(f"Auto-discovery failed: {exc}"))
            try:
                entered = prompt_text(
                    "Enter session file/directory path manually (Ctrl-C to cancel)",
                    required=True,
                )
                session_override = os.path.expanduser(entered)
                analysis = parser_fn(
                    target_paths, created_at=created_at, session_override=session_override
                )
            except KeyboardInterrupt:
                print("\nCancelled.", file=sys.stderr)
                return 130
            except Exception as retry_exc:
                print(red(f"Error: {retry_exc}"), file=sys.stderr)
                return 1
        else:
            print(red(f"Error: {exc}"), file=sys.stderr)
            return 1
    except KeyboardInterrupt:
        print("\nCancelled.", file=sys.stderr)
        return 130
    except Exception as exc:
        print(red(f"Error parsing session for '{harness}': {exc}"), file=sys.stderr)
        return 1

    analysis = finalize_analysis(analysis)
    payload = build_analysis_payload(analysis, run_dir)

    if not args.no_save:
        updated = dict(data)
        updated["analysis"] = payload
        with data_file.open("w", encoding="utf-8") as f:
            json.dump(updated, f, indent=2, ensure_ascii=False)
            f.write("\n")

    if args.as_json:
        print(json.dumps(payload, indent=2, ensure_ascii=False))
    else:
        print(render_report(data, run_dir, payload))
        if not args.no_save:
            print(dim(f"Saved analysis to {data_file}"))
        else:
            print(dim("Skipped saving to data.json (--no-save)."))

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
