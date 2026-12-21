"""Parser for pi-coding-agent JSONL session logs."""

from __future__ import annotations

import json
import os
from datetime import datetime
from pathlib import Path
from typing import Optional

from . import (
    ModelUsage,
    SessionAnalysis,
    SessionStats,
    TokenUsage,
    build_target_set,
    finalize_analysis,
    format_iso_utc,
    parse_timestamp,
    paths_match,
    safe_float,
    safe_int,
    update_time_bounds,
)


def _pi_sessions_root() -> Path:
    explicit = os.environ.get("PI_CODING_AGENT_SESSION_DIR")
    if explicit:
        return Path(os.path.expanduser(explicit))
    base = os.environ.get("PI_CODING_AGENT_DIR") or os.path.expanduser("~/.pi/agent")
    return Path(base) / "sessions"


def _encode_dir_name(path_str: str) -> Optional[str]:
    stripped = path_str.rstrip("/")
    if not stripped:
        return None
    inner = stripped.lstrip("/").replace("/", "-")
    if not inner:
        return None
    return f"--{inner}--"


def _file_header_matches_cwd(path: Path, targets: set[str]) -> bool:
    try:
        with path.open("r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                except ValueError:
                    return False
                if isinstance(obj, dict) and obj.get("type") == "session":
                    return paths_match(obj.get("cwd"), targets)
                return False
    except OSError:
        return False
    return False


def _dedup_paths(paths: list[Path]) -> list[Path]:
    seen: set[str] = set()
    out: list[Path] = []
    for p in sorted(paths, key=lambda x: str(x)):
        key = str(p.resolve())
        if key not in seen:
            seen.add(key)
            out.append(p)
    return out


def _find_session_files(
    target_paths: list[str],
    session_override: Optional[str],
) -> tuple[list[Path], str]:
    if session_override:
        override_path = Path(os.path.expanduser(session_override))
        if override_path.is_file():
            return [override_path], str(override_path)
        if override_path.is_dir():
            files = sorted(p for p in override_path.glob("*.jsonl") if p.is_file())
            return files, str(override_path)
        raise FileNotFoundError(
            f"pi-coding-agent session override not found: {override_path}"
        )

    root = _pi_sessions_root()
    if not root.is_dir():
        raise FileNotFoundError(
            f"pi-coding-agent sessions directory not found: {root}"
        )

    targets = build_target_set(target_paths)
    matched_dirs: list[Path] = []
    seen_dirs: set[str] = set()

    encoded_candidates: set[str] = set()
    for p in list(target_paths) + list(targets):
        if not p:
            continue
        enc = _encode_dir_name(os.path.expanduser(p))
        if enc:
            encoded_candidates.add(enc)

    for name in sorted(encoded_candidates):
        cand = root / name
        if cand.is_dir():
            key = str(cand.resolve())
            if key not in seen_dirs:
                seen_dirs.add(key)
                matched_dirs.append(cand)

    files: list[Path] = []
    for d in matched_dirs:
        files.extend(p for p in d.glob("*.jsonl") if p.is_file())

    # Fallback: scan **/*.jsonl first line (type == "session") for cwd match
    if not files and targets:
        for jsonl in sorted(root.rglob("*.jsonl")):
            if jsonl.is_file() and _file_header_matches_cwd(jsonl, targets):
                files.append(jsonl)

    return _dedup_paths(files), str(root)


def parse(
    target_paths: list[str],
    created_at: Optional[str] = None,
    session_override: Optional[str] = None,
) -> SessionAnalysis:
    session_files, searched_location = _find_session_files(target_paths, session_override)
    if not session_files:
        raise FileNotFoundError(
            f"No pi-coding-agent session files found for targets {target_paths!r} under {searched_location}"
        )

    bounds: list[Optional[datetime]] = [None, None]
    by_model: dict[str, ModelUsage] = {}
    stats = SessionStats()
    costed_counts: dict[str, int] = {}
    uncosted_counts: dict[str, int] = {}
    tool_calls: set[str] = set()
    tool_calls_anon = 0
    tool_results: dict[str, bool] = {}
    tool_results_anon = 0

    for sf in session_files:
        try:
            with sf.open("r", encoding="utf-8", errors="replace") as fh:
                for line in fh:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        obj = json.loads(line)
                    except ValueError:
                        continue
                    if not isinstance(obj, dict):
                        continue

                    ts = parse_timestamp(obj.get("timestamp"))
                    update_time_bounds(bounds, ts)

                    rec_type = obj.get("type")
                    model: Optional[str] = None
                    provider: Optional[str] = None
                    usage: Optional[dict] = None
                    is_subagent = False

                    if rec_type == "message":
                        msg = obj.get("message")
                        if not isinstance(msg, dict):
                            continue
                        role = msg.get("role")
                        if role == "user":
                            stats.turns += 1
                            continue
                        if role == "toolResult":
                            tid = msg.get("toolCallId")
                            if isinstance(tid, str) and tid.strip():
                                res_key = tid.strip()
                            else:
                                tool_results_anon += 1
                                res_key = f"__anon_res_{tool_results_anon}"
                            is_err = msg.get("isError") is True
                            tool_results[res_key] = tool_results.get(res_key, False) or is_err
                            continue
                        if role != "assistant":
                            continue
                        content = msg.get("content")
                        if isinstance(content, list):
                            for block in content:
                                if isinstance(block, dict) and block.get("type") == "toolCall":
                                    bid = block.get("id")
                                    if isinstance(bid, str) and bid.strip():
                                        call_key = bid.strip()
                                    else:
                                        tool_calls_anon += 1
                                        call_key = f"__anon_call_{tool_calls_anon}"
                                    tool_calls.add(call_key)
                        raw_usage = msg.get("usage")
                        if not isinstance(raw_usage, dict):
                            continue
                        usage = raw_usage
                        raw_model = msg.get("model")
                        model = raw_model.strip() if isinstance(raw_model, str) and raw_model.strip() else "unknown"
                        raw_provider = msg.get("provider")
                        provider = raw_provider.strip() if isinstance(raw_provider, str) and raw_provider.strip() else None
                        is_subagent = False
                    elif rec_type == "usage":
                        raw_usage = obj.get("usage")
                        if not isinstance(raw_usage, dict):
                            continue
                        usage = raw_usage
                        raw_model = obj.get("model")
                        model = raw_model.strip() if isinstance(raw_model, str) and raw_model.strip() else "unknown"
                        raw_provider = obj.get("provider")
                        provider = raw_provider.strip() if isinstance(raw_provider, str) and raw_provider.strip() else None
                        is_subagent = True
                    else:
                        continue

                    tok = TokenUsage(
                        input=safe_int(usage.get("input")),
                        output=safe_int(usage.get("output")),
                        cache_read=safe_int(usage.get("cacheRead")),
                        cache_write=safe_int(usage.get("cacheWrite")),
                        reasoning=safe_int(usage.get("reasoning")),
                    )

                    cost_obj = usage.get("cost")
                    cost_total: Optional[float] = None
                    if isinstance(cost_obj, dict):
                        cost_total = safe_float(cost_obj.get("total"))

                    mu = by_model.get(model)
                    if mu is None:
                        mu = ModelUsage(model=model, provider=provider)
                        by_model[model] = mu
                        costed_counts[model] = 0
                        uncosted_counts[model] = 0
                    elif mu.provider is None and provider is not None:
                        mu.provider = provider

                    mu.calls += 1
                    if is_subagent:
                        mu.subagent_calls += 1
                        stats.llm_calls_subagent += 1
                    else:
                        mu.main_calls += 1
                        stats.llm_calls_main += 1
                    mu.tokens.add(tok)
                    if cost_total is not None and cost_total > 0:
                        mu.reported_cost_usd += cost_total
                        mu.has_reported_cost = True
                        costed_counts[model] += 1
                    else:
                        uncosted_counts[model] += 1
        except OSError:
            continue

    stats.tool_calls = max(len(tool_calls), len(tool_results))
    stats.tool_calls_errored = sum(1 for v in tool_results.values() if v)

    for model, mu in by_model.items():
        if costed_counts.get(model, 0) > 0 and uncosted_counts.get(model, 0) > 0:
            mu.extra["partial_reported_cost"] = True

    analysis = SessionAnalysis(
        harness="pi-coding-agent",
        session_files=[str(p) for p in session_files],
        by_model=by_model,
        start_time=format_iso_utc(bounds[0]),
        end_time=format_iso_utc(bounds[1]),
        stats=stats,
    )
    return finalize_analysis(analysis)
