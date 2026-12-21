"""Best-effort generic parser for custom / unsupported harness session logs."""

from __future__ import annotations

import glob
import json
import os
from datetime import datetime
from typing import Any, Optional

from . import (
    ModelUsage,
    SessionAnalysis,
    SessionStats,
    TokenUsage,
    format_iso_utc,
    parse_timestamp,
    safe_float,
    safe_int,
    update_time_bounds,
)

HARNESS_NAME = "other"
_MAX_DEPTH = 16
_TOOL_EVENT_TYPES = ("tool_use", "toolCall", "tool.execution_complete", "toolResult")

_INPUT_KEYS = ("input_tokens", "prompt_tokens", "input", "inputTokens")
_OUTPUT_KEYS = ("output_tokens", "completion_tokens", "output", "outputTokens")
_CACHE_READ_KEYS = (
    "cache_read_input_tokens",
    "cached_input_tokens",
    "cacheRead",
    "cacheReadTokens",
)
_CACHE_WRITE_KEYS = (
    "cache_creation_input_tokens",
    "cache_write_input_tokens",
    "cacheWrite",
    "cacheWriteTokens",
)
_REASONING_KEYS = (
    "reasoning_tokens",
    "reasoning_output_tokens",
    "reasoningTokens",
    "reasoning",
)
_ALL_TOKEN_KEYS = (
    _INPUT_KEYS
    + _OUTPUT_KEYS
    + _CACHE_READ_KEYS
    + _CACHE_WRITE_KEYS
    + _REASONING_KEYS
)


def _first_numeric(mapping: dict[str, Any], keys: tuple[str, ...]) -> int:
    for key in keys:
        if key in mapping and mapping[key] is not None:
            val = mapping[key]
            if isinstance(val, (int, float)) and not isinstance(val, bool):
                return safe_int(val)
            if isinstance(val, str):
                try:
                    return safe_int(val)
                except (TypeError, ValueError):
                    continue
    return 0


def _looks_like_usage(obj: Any) -> bool:
    if not isinstance(obj, dict):
        return False
    for key in _ALL_TOKEN_KEYS:
        val = obj.get(key)
        if isinstance(val, (int, float)) and not isinstance(val, bool):
            return True
    cache = obj.get("cache")
    if isinstance(cache, dict) and (
        isinstance(cache.get("read"), (int, float))
        or isinstance(cache.get("write"), (int, float))
    ):
        return True
    return False


def _extract_cost(dicts: list[dict[str, Any]]) -> Optional[float]:
    for d in dicts:
        for key in ("costUSD", "cost_usd"):
            if d.get(key) is not None:
                val = safe_float(d.get(key))
                if val is not None:
                    return val
        cost = d.get("cost")
        if isinstance(cost, dict) and cost.get("total") is not None:
            val = safe_float(cost.get("total"))
            if val is not None:
                return val
    return None


def _update_timestamps(obj: dict[str, Any], bounds: list[Optional[datetime]]) -> None:
    for key in ("timestamp", "created_at"):
        val = obj.get(key)
        if val is not None:
            update_time_bounds(bounds, parse_timestamp(val))
    tval = obj.get("time")
    if isinstance(tval, dict):
        for subkey in ("created", "completed", "updated", "start", "end"):
            if tval.get(subkey) is not None:
                update_time_bounds(bounds, parse_timestamp(tval.get(subkey)))
    elif tval is not None:
        update_time_bounds(bounds, parse_timestamp(tval))


def _get_or_create_model(by_model: dict[str, ModelUsage], model: str) -> ModelUsage:
    entry = by_model.get(model)
    if entry is None:
        entry = ModelUsage(
            model=model,
            calls=0,
            tokens=TokenUsage(),
            reported_cost_usd=0.0,
            has_reported_cost=False,
            cost_usd=None,
            cost_source="unknown",
            provider=None,
            extra={},
        )
        by_model[model] = entry
    return entry


def _find_usage_dict(obj: dict[str, Any]) -> tuple[Optional[dict[str, Any]], Optional[str]]:
    """Return (usage_dict, consumed_key) if obj directly contains usage or tokens."""
    for key in ("usage", "tokens"):
        candidate = obj.get(key)
        if _looks_like_usage(candidate):
            return candidate, key
    return None, None


def _is_tool_result_message(node: dict[str, Any]) -> bool:
    if node.get("type") in ("tool_result", "toolResult"):
        return True
    content = node.get("content")
    if isinstance(content, list) and content:
        if all(
            isinstance(item, dict) and item.get("type") in ("tool_result", "toolResult")
            for item in content
        ):
            return True
    return False


def _is_tool_error(node: dict[str, Any]) -> bool:
    data = node.get("data") if isinstance(node.get("data"), dict) else {}
    state = node.get("state") if isinstance(node.get("state"), dict) else {}
    for src in (node, data, state):
        if (
            src.get("is_error") is True
            or src.get("isError") is True
            or src.get("success") is False
            or src.get("status") == "error"
        ):
            return True
    return False


def _is_subagent_entry(node: dict[str, Any], msg_dict: Optional[dict[str, Any]]) -> bool:
    if node.get("isSidechain") or (msg_dict and msg_dict.get("isSidechain")):
        return True
    interaction = str(
        node.get("interactionType")
        or (msg_dict.get("interactionType") if msg_dict else "")
        or ""
    ).lower()
    return "subagent" in interaction


def _traverse(
    node: Any,
    by_model: dict[str, ModelUsage],
    bounds: list[Optional[datetime]],
    stats: SessionStats,
    depth: int,
    seen: set[int],
) -> None:
    if depth > _MAX_DEPTH:
        return
    obj_id = id(node)
    if obj_id in seen:
        return

    if isinstance(node, list):
        seen.add(obj_id)
        for item in node:
            _traverse(item, by_model, bounds, stats, depth + 1, seen)
        return

    if not isinstance(node, dict):
        return

    seen.add(obj_id)
    _update_timestamps(node, bounds)

    etype = node.get("type")
    if etype in ("user.message", "USER_INPUT") or (
        node.get("role") == "user" and not _is_tool_result_message(node)
    ):
        stats.turns += 1

    if etype in _TOOL_EVENT_TYPES:
        stats.tool_calls += 1
        if _is_tool_error(node):
            stats.tool_calls_errored += 1

    usage_dict, consumed_key = _find_usage_dict(node)
    msg_dict = node.get("message") if isinstance(node.get("message"), dict) else None
    consumed_msg_key: Optional[str] = None
    skip_keys: set[str] = set()

    if usage_dict is not None and consumed_key is not None:
        skip_keys.add(consumed_key)
    elif msg_dict is not None:
        msg_usage, msg_usage_key = _find_usage_dict(msg_dict)
        if msg_usage is not None and msg_usage_key is not None:
            usage_dict = msg_usage
            consumed_msg_key = msg_usage_key
            skip_keys.add("message")
            _update_timestamps(msg_dict, bounds)

    if usage_dict is not None:
        _update_timestamps(usage_dict, bounds)
        model_raw = (
            node.get("model")
            or node.get("modelID")
            or (msg_dict.get("model") if msg_dict else None)
            or (msg_dict.get("modelID") if msg_dict else None)
            or "unknown"
        )
        model = str(model_raw)
        entry = _get_or_create_model(by_model, model)

        cache = usage_dict.get("cache")
        cache_dict = cache if isinstance(cache, dict) else {}
        cache_read = _first_numeric(usage_dict, _CACHE_READ_KEYS)
        cache_write = _first_numeric(usage_dict, _CACHE_WRITE_KEYS)
        if cache_read == 0 and cache_dict.get("read") is not None:
            cache_read = safe_int(cache_dict.get("read"))
        if cache_write == 0 and cache_dict.get("write") is not None:
            cache_write = safe_int(cache_dict.get("write"))

        entry.calls += 1
        if _is_subagent_entry(node, msg_dict):
            entry.subagent_calls += 1
            stats.llm_calls_subagent += 1
        else:
            entry.main_calls += 1
            stats.llm_calls_main += 1
        entry.tokens.input += _first_numeric(usage_dict, _INPUT_KEYS)
        entry.tokens.output += _first_numeric(usage_dict, _OUTPUT_KEYS)
        entry.tokens.cache_read += cache_read
        entry.tokens.cache_write += cache_write
        entry.tokens.reasoning += _first_numeric(usage_dict, _REASONING_KEYS)

        cost_sources = [node]
        if consumed_msg_key is not None and msg_dict is not None:
            cost_sources.append(msg_dict)
        cost_sources.append(usage_dict)
        cost = _extract_cost(cost_sources)
        if cost is not None and cost > 0:
            entry.reported_cost_usd += cost
            entry.has_reported_cost = True

    for key, val in node.items():
        if key in skip_keys:
            continue
        if isinstance(val, (dict, list)):
            _traverse(val, by_model, bounds, stats, depth + 1, seen)


def _collect_files(session_override: str) -> list[str]:
    expanded = os.path.expanduser(session_override)
    if not os.path.exists(expanded):
        raise FileNotFoundError(
            f"Custom harness session path does not exist: {expanded}"
        )
    if os.path.isfile(expanded):
        return [os.path.abspath(expanded)]

    jsonl_files = glob.glob(os.path.join(expanded, "**", "*.jsonl"), recursive=True)
    json_files = glob.glob(os.path.join(expanded, "**", "*.json"), recursive=True)
    files = sorted({os.path.abspath(p) for p in jsonl_files + json_files})
    if not files:
        raise FileNotFoundError(
            f"No JSON or JSONL session files found under: {expanded}"
        )
    return files


def _parse_file(
    path: str,
    by_model: dict[str, ModelUsage],
    bounds: list[Optional[datetime]],
    stats: SessionStats,
) -> None:
    if path.lower().endswith(".jsonl"):
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                except json.JSONDecodeError:
                    continue
                _traverse(obj, by_model, bounds, stats, 0, set())
        return

    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        raw = fh.read()

    try:
        obj = json.loads(raw)
        _traverse(obj, by_model, bounds, stats, 0, set())
        return
    except json.JSONDecodeError:
        pass

    # Best-effort fallback for JSONL content saved with a non-.jsonl extension.
    for line in raw.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            continue
        _traverse(obj, by_model, bounds, stats, 0, set())


def parse(
    target_paths: list[str],
    created_at: Optional[str] = None,
    session_override: Optional[str] = None,
) -> SessionAnalysis:
    """Best-effort parser for custom harness JSON/JSONL session files."""
    del target_paths, created_at  # Generic parser requires explicit --session.

    if not session_override:
        raise FileNotFoundError(
            "No session path provided for custom harness. "
            "Pass --session <path> to a JSON or JSONL session file/directory."
        )

    files = _collect_files(session_override)
    by_model: dict[str, ModelUsage] = {}
    stats = SessionStats()
    bounds: list[Optional[datetime]] = [None, None]
    for path in files:
        _parse_file(path, by_model, bounds, stats)

    return SessionAnalysis(
        harness=HARNESS_NAME,
        session_files=files,
        by_model=by_model,
        start_time=format_iso_utc(bounds[0]),
        end_time=format_iso_utc(bounds[1]),
        stats=stats,
        extra={},
    )
