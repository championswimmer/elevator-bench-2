"""Parser for OpenAI Codex JSONL session logs."""

from __future__ import annotations

import json
import os
import re
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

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
    safe_int,
    update_time_bounds,
)

_EXIT_CODE_JSON_RE = re.compile(r'"exit_code"\s*:\s*(-?\d+)')
_EXIT_CODE_TEXT_RE = re.compile(r'(?i)(?:exit[_ ]code\s*[:=]\s*|exited with (?:code )?)(-?\d+)')
_ERROR_PREFIXES = ("Error:", "Tool error", "Execution error", "Command failed")


def _check_codex_error_dict(d: dict[str, Any]) -> Optional[bool]:
    if "exit_code" in d and isinstance(d["exit_code"], int) and not isinstance(d["exit_code"], bool):
        return d["exit_code"] != 0
    if d.get("is_error") is True or d.get("status") in ("error", "failed") or bool(d.get("error")):
        return True
    return None


def _is_codex_tool_error(output: Any) -> bool:
    if isinstance(output, str):
        stripped_outer = output.strip()
        if stripped_outer.startswith(("[", "{")):
            try:
                decoded = json.loads(stripped_outer)
            except ValueError:
                decoded = None
            if isinstance(decoded, (list, dict)):
                return _is_codex_tool_error(decoded)
        text_parts = [output]
    elif isinstance(output, dict):
        res = _check_codex_error_dict(output)
        return bool(res)
    elif isinstance(output, list):
        text_parts = [
            item.get("text", "")
            for item in output
            if isinstance(item, dict) and isinstance(item.get("text"), str)
        ]
    else:
        return False

    for part in text_parts:
        stripped = part.strip()
        if stripped.startswith("{"):
            try:
                parsed = json.loads(stripped)
            except ValueError:
                parsed = None
            if isinstance(parsed, dict):
                res = _check_codex_error_dict(parsed)
                if res is not None:
                    return res

    joined = "\n".join(text_parts)
    m = _EXIT_CODE_JSON_RE.search(joined) or _EXIT_CODE_TEXT_RE.search(joined)
    if m:
        return int(m.group(1)) != 0

    if joined.strip().startswith(_ERROR_PREFIXES):
        return True

    return False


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
    is_subagent: bool,
    stats: SessionStats,
) -> None:
    mu = by_model.get(model)
    if mu is None:
        mu = ModelUsage(model=model, provider=provider)
        by_model[model] = mu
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
    stats = SessionStats()
    tool_calls: set[str] = set()
    tool_calls_anon = 0
    tool_outputs: dict[str, bool] = {}
    tool_outputs_anon = 0

    for sf in session_files:
        current_model: Optional[str] = None
        file_provider: Optional[str] = None
        file_is_subagent = False
        turn_ids: set[str] = set()
        user_msg_count = 0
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
                        source = payload.get("source")
                        if bool(payload.get("parent_thread_id")) or (
                            isinstance(source, dict) and "subagent" in source
                        ):
                            file_is_subagent = True
                    elif rec_type == "turn_context":
                        m = payload.get("model")
                        if isinstance(m, str) and m.strip():
                            current_model = m.strip()
                        tid = payload.get("turn_id")
                        if isinstance(tid, str) and tid.strip():
                            turn_ids.add(tid.strip())
                    elif rec_type == "response_item":
                        ptype = payload.get("type")
                        if ptype == "message" and payload.get("role") == "user":
                            user_msg_count += 1
                        elif ptype in ("function_call", "custom_tool_call"):
                            cid = payload.get("call_id")
                            if isinstance(cid, str) and cid.strip():
                                call_key = cid.strip()
                            else:
                                tool_calls_anon += 1
                                call_key = f"__anon_call_{tool_calls_anon}"
                            tool_calls.add(call_key)
                        elif ptype in ("function_call_output", "custom_tool_call_output"):
                            cid = payload.get("call_id")
                            if isinstance(cid, str) and cid.strip():
                                out_key = cid.strip()
                            else:
                                tool_outputs_anon += 1
                                out_key = f"__anon_out_{tool_outputs_anon}"
                            is_err = _is_codex_tool_error(payload.get("output"))
                            tool_outputs[out_key] = tool_outputs.get(out_key, False) or is_err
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
                    elif rec_type == "event_msg":
                        ptype = payload.get("type")
                        if ptype == "task_started":
                            tid = payload.get("turn_id")
                            if isinstance(tid, str) and tid.strip():
                                turn_ids.add(tid.strip())
                        elif ptype == "token_count":
                            info = payload.get("info")
                            if isinstance(info, dict):
                                legacy_events.append((current_model or "unknown", info))
        except OSError:
            continue

        if not file_is_subagent:
            stats.turns += len(turn_ids) if turn_ids else user_msg_count

        if usage_records_by_id or usage_records_anon:
            # Newer format present: use token_usage_record exclusively for this file
            for model, usage in list(usage_records_by_id.values()) + usage_records_anon:
                raw_in, cached, cache_write, output, reasoning = _extract_codex_tuple(usage)
                tok = _tuple_to_token_usage(raw_in, cached, cache_write, output, reasoning)
                _add_usage(by_model, model, tok, file_provider, file_is_subagent, stats)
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
                    _add_usage(by_model, model, tok, file_provider, file_is_subagent, stats)
                elif isinstance(last_usage, dict):
                    raw_in, cached, cache_write, output, reasoning = _extract_codex_tuple(last_usage)
                    if (raw_in, cached, cache_write, output, reasoning) == (0, 0, 0, 0, 0):
                        continue
                    tok = _tuple_to_token_usage(raw_in, cached, cache_write, output, reasoning)
                    _add_usage(by_model, model, tok, file_provider, file_is_subagent, stats)

    stats.tool_calls = max(len(tool_calls), len(tool_outputs))
    stats.tool_calls_errored = sum(1 for v in tool_outputs.values() if v)

    analysis = SessionAnalysis(
        harness="codex",
        session_files=[str(p) for p in session_files],
        by_model=by_model,
        start_time=format_iso_utc(bounds[0]),
        end_time=format_iso_utc(bounds[1]),
        stats=stats,
    )
    return finalize_analysis(analysis)
