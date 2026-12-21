"""Parser for OpenAI Codex JSONL session logs."""

from __future__ import annotations

import json
import os
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

from . import (
    ModelUsage,
    SessionAnalysis,
    TokenUsage,
    build_target_set,
    finalize_analysis,
    format_iso_utc,
    parse_timestamp,
    paths_match,
    safe_int,
    update_time_bounds,
)


def _codex_roots() -> list[Path]:
    home = Path(os.environ.get("CODEX_HOME") or os.path.expanduser("~/.codex"))
    return [home / "sessions", home / "archived_sessions"]


def _file_matches_cwd(path: Path, targets: set[str]) -> bool:
    try:
        with path.open("r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if "session_meta" not in line and "turn_context" not in line:
                    continue
                try:
                    obj = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(obj, dict):
                    continue
                rec_type = obj.get("type")
                if rec_type in ("session_meta", "turn_context"):
                    payload = obj.get("payload")
                    if isinstance(payload, dict) and paths_match(payload.get("cwd"), targets):
                        return True
    except OSError:
        return False
    return False


def _find_session_files(
    target_paths: list[str],
    session_override: Optional[str],
) -> tuple[list[Path], str]:
    if session_override:
        override_path = Path(os.path.expanduser(session_override))
        if override_path.is_file():
            return [override_path], str(override_path)
        if override_path.is_dir():
            files = sorted(p for p in override_path.rglob("*.jsonl") if p.is_file())
            return files, str(override_path)
        raise FileNotFoundError(
            f"Codex session override not found: {override_path}"
        )

    roots = _codex_roots()
    existing_roots = [r for r in roots if r.is_dir()]
    searched = ", ".join(str(r) for r in roots)
    if not existing_roots:
        raise FileNotFoundError(
            f"Codex sessions directories not found (searched: {searched})"
        )

    targets = build_target_set(target_paths)
    matched: list[Path] = []
    seen: set[str] = set()
    for root in existing_roots:
        for jsonl in sorted(root.rglob("*.jsonl")):
            if not jsonl.is_file():
                continue
            if targets and _file_matches_cwd(jsonl, targets):
                key = str(jsonl.resolve())
                if key not in seen:
                    seen.add(key)
                    matched.append(jsonl)
    return matched, searched


def _extract_codex_tuple(usage: dict[str, Any]) -> tuple[int, int, int, int, int]:
    """Return (raw_input, cached_input, cache_write, output, reasoning)."""
    return (
        safe_int(usage.get("input_tokens")),
        safe_int(usage.get("cached_input_tokens")),
        safe_int(usage.get("cache_write_input_tokens")),
        safe_int(usage.get("output_tokens")),
        safe_int(usage.get("reasoning_output_tokens")),
    )


def _tuple_to_token_usage(raw_in: int, cached: int, cache_write: int, output: int, reasoning: int) -> TokenUsage:
    # In both Codex formats, input_tokens INCLUDES cached_input_tokens.
    return TokenUsage(
        input=max(0, raw_in - cached),
        output=output,
        cache_read=cached,
        cache_write=cache_write,
        reasoning=reasoning,
    )


def _add_usage(
    by_model: dict[str, ModelUsage],
    model: str,
    tok: TokenUsage,
    provider: Optional[str],
) -> None:
    mu = by_model.get(model)
    if mu is None:
        mu = ModelUsage(model=model, provider=provider)
        by_model[model] = mu
    elif mu.provider is None and provider is not None:
        mu.provider = provider
    mu.calls += 1
    mu.tokens.add(tok)


def parse(
    target_paths: list[str],
    created_at: Optional[str] = None,
    session_override: Optional[str] = None,
) -> SessionAnalysis:
    session_files, searched_location = _find_session_files(target_paths, session_override)
    if not session_files:
        raise FileNotFoundError(
            f"No Codex session files found for targets {target_paths!r} in {searched_location}"
        )

    bounds: list[Optional[datetime]] = [None, None]
    by_model: dict[str, ModelUsage] = {}

    for sf in session_files:
        current_model: Optional[str] = None
        file_provider: Optional[str] = None
        usage_records_by_id: dict[str, tuple[str, dict[str, Any]]] = {}
        usage_records_anon: list[tuple[str, dict[str, Any]]] = []
        legacy_events: list[tuple[str, dict[str, Any]]] = []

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
                    payload = obj.get("payload")
                    if not isinstance(payload, dict):
                        continue

                    if rec_type == "session_meta":
                        mp = payload.get("model_provider")
                        if isinstance(mp, str) and mp.strip():
                            file_provider = mp.strip()
                    elif rec_type == "turn_context":
                        m = payload.get("model")
                        if isinstance(m, str) and m.strip():
                            current_model = m.strip()
                    elif rec_type == "token_usage_record":
                        usage = payload.get("usage")
                        if not isinstance(usage, dict):
                            continue
                        raw_m = payload.get("model")
                        model = (
                            raw_m.strip()
                            if isinstance(raw_m, str) and raw_m.strip()
                            else (current_model or "unknown")
                        )
                        resp_id = payload.get("response_id")
                        if isinstance(resp_id, str) and resp_id.strip():
                            usage_records_by_id[resp_id.strip()] = (model, usage)
                        else:
                            usage_records_anon.append((model, usage))
                    elif rec_type == "event_msg" and payload.get("type") == "token_count":
                        info = payload.get("info")
                        if isinstance(info, dict):
                            legacy_events.append((current_model or "unknown", info))
        except OSError:
            continue

        if usage_records_by_id or usage_records_anon:
            # Newer format present: use token_usage_record exclusively for this file
            for model, usage in list(usage_records_by_id.values()) + usage_records_anon:
                raw_in, cached, cache_write, output, reasoning = _extract_codex_tuple(usage)
                tok = _tuple_to_token_usage(raw_in, cached, cache_write, output, reasoning)
                _add_usage(by_model, model, tok, file_provider)
        else:
            # Legacy fallback: token_count events with total_token_usage deltas or last_token_usage
            prev_total: Optional[tuple[int, int, int, int, int]] = None
            for model, info in legacy_events:
                total_usage = info.get("total_token_usage")
                last_usage = info.get("last_token_usage")
                if isinstance(total_usage, dict):
                    cur = _extract_codex_tuple(total_usage)
                    if prev_total is not None and cur == prev_total:
                        continue
                    if prev_total is None:
                        delta = cur
                    elif any(cur[i] < prev_total[i] for i in range(5)):
                        # Cumulative counter reset
                        if isinstance(last_usage, dict):
                            delta = _extract_codex_tuple(last_usage)
                        else:
                            delta = cur
                    else:
                        delta = tuple(cur[i] - prev_total[i] for i in range(5))  # type: ignore[assignment]
                    prev_total = cur
                    if delta == (0, 0, 0, 0, 0):
                        continue
                    tok = _tuple_to_token_usage(*delta)
                    _add_usage(by_model, model, tok, file_provider)
                elif isinstance(last_usage, dict):
                    raw_in, cached, cache_write, output, reasoning = _extract_codex_tuple(last_usage)
                    if (raw_in, cached, cache_write, output, reasoning) == (0, 0, 0, 0, 0):
                        continue
                    tok = _tuple_to_token_usage(raw_in, cached, cache_write, output, reasoning)
                    _add_usage(by_model, model, tok, file_provider)

    analysis = SessionAnalysis(
        harness="codex",
        session_files=[str(p) for p in session_files],
        by_model=by_model,
        start_time=format_iso_utc(bounds[0]),
        end_time=format_iso_utc(bounds[1]),
    )
    return finalize_analysis(analysis)
