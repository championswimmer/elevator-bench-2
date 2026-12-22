"""Parser for Kimi Code CLI session journals."""

from __future__ import annotations

import json
import os
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

from . import (
    ModelUsage,
    SessionAnalysis,
    SessionStats,
    TokenUsage,
    build_target_set,
    format_iso_utc,
    parse_timestamp,
    paths_match,
    safe_int,
    update_time_bounds,
)

HARNESS_NAME = "kimi-code"


def _sessions_root() -> Path:
    base = os.environ.get("KIMI_HOME") or os.environ.get("KIMI_CODE_HOME")
    home = Path(os.path.expanduser(base) if base else "~/.kimi-code").expanduser()
    return home / "sessions"


def _read_state(path: Path) -> Optional[dict[str, Any]]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    return data if isinstance(data, dict) else None


def _session_dirs(root: Path) -> list[Path]:
    if not root.is_dir():
        return []
    return sorted(
        {
            state_path.parent
            for state_path in root.glob("**/session_*/state.json")
            if state_path.is_file()
        }
    )


def _wire_files(session_dir: Path) -> list[Path]:
    return sorted(
        path
        for path in session_dir.glob("agents/*/wire.jsonl")
        if path.is_file()
    )


def _discover_files(
    target_paths: list[str],
    session_override: Optional[str],
) -> tuple[list[Path], str]:
    if session_override:
        override = Path(os.path.expanduser(session_override))
        if not override.exists():
            raise FileNotFoundError(
                f"Kimi Code session override path does not exist: {override}"
            )
        if override.is_file():
            if override.name == "state.json":
                files = _wire_files(override.parent)
            elif override.name == "wire.jsonl":
                files = [override]
            else:
                files = [override]
            return files, str(override)
        direct = _wire_files(override)
        if direct:
            return direct, str(override)
        files = sorted(
            path
            for session_dir in _session_dirs(override)
            for path in _wire_files(session_dir)
        )
        if not files:
            files = sorted(
                path for path in override.rglob("wire.jsonl") if path.is_file()
            )
        if not files:
            raise FileNotFoundError(
                f"No Kimi Code wire journals found under override directory: {override}"
            )
        return files, str(override)

    root = _sessions_root()
    targets = build_target_set(target_paths)
    files: list[Path] = []
    for session_dir in _session_dirs(root):
        state = _read_state(session_dir / "state.json")
        if state and paths_match(state.get("cwd"), targets):
            files.extend(_wire_files(session_dir))
    return sorted(set(files)), str(root)


def _model_name(value: Any) -> str:
    model = str(value).strip() if value else ""
    if model.startswith("kimi-code/"):
        model = model.removeprefix("kimi-code/")
    return model or "unknown"


def _usage_tokens(usage: dict[str, Any]) -> TokenUsage:
    return TokenUsage(
        input=safe_int(usage.get("inputOther", usage.get("input"))),
        output=safe_int(usage.get("output")),
        cache_read=safe_int(usage.get("inputCacheRead", usage.get("cacheRead"))),
        cache_write=safe_int(
            usage.get("inputCacheCreation", usage.get("cacheWrite"))
        ),
        reasoning=safe_int(usage.get("reasoning")),
    )


def _add_usage(
    by_model: dict[str, ModelUsage],
    model: str,
    provider: Optional[str],
    usage: dict[str, Any],
    is_subagent: bool,
    stats: SessionStats,
) -> None:
    entry = by_model.get(model)
    if entry is None:
        entry = ModelUsage(model=model, provider=provider)
        by_model[model] = entry
    elif entry.provider is None and provider:
        entry.provider = provider

    entry.calls += 1
    entry.tokens.add(_usage_tokens(usage))
    if is_subagent:
        entry.subagent_calls += 1
        stats.llm_calls_subagent += 1
    else:
        entry.main_calls += 1
        stats.llm_calls_main += 1


def parse(
    target_paths: list[str],
    created_at: Optional[str] = None,
    session_override: Optional[str] = None,
) -> SessionAnalysis:
    """Parse Kimi Code journals matching target paths or an explicit override."""
    del created_at

    session_files, searched_location = _discover_files(
        target_paths, session_override
    )
    if not session_files:
        raise FileNotFoundError(
            f"No Kimi Code sessions found for targets {target_paths!r} under "
            f"{searched_location}"
        )

    by_model: dict[str, ModelUsage] = {}
    stats = SessionStats()
    bounds: list[Optional[datetime]] = [None, None]
    tool_calls: set[tuple[str, str]] = set()
    tool_results: dict[tuple[str, str], bool] = {}
    session_ids: set[str] = set()

    for wire_path in session_files:
        agent_id = wire_path.parent.name
        is_subagent = agent_id != "main"
        file_id = str(wire_path.resolve())
        explicit_turn_ids: set[Any] = set()
        user_turns = 0
        usage_records: list[dict[str, Any]] = []
        step_usage_records: list[dict[str, Any]] = []

        try:
            with wire_path.open("r", encoding="utf-8", errors="replace") as fh:
                for line in fh:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        record = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if not isinstance(record, dict):
                        continue

                    update_time_bounds(bounds, parse_timestamp(record.get("time")))
                    update_time_bounds(
                        bounds, parse_timestamp(record.get("created_at"))
                    )

                    event_type = record.get("type")
                    if event_type == "turn.prompt":
                        turn_id = record.get("turnId")
                        explicit_turn_ids.add(
                            turn_id
                            if turn_id is not None
                            else f"{file_id}:{len(explicit_turn_ids)}"
                        )
                    elif event_type == "context.append_message":
                        message = record.get("message")
                        if not isinstance(message, dict):
                            continue
                        origin = message.get("origin")
                        if (
                            message.get("role") == "user"
                            and isinstance(origin, dict)
                            and origin.get("kind") == "user"
                        ):
                            user_turns += 1
                    elif event_type == "usage.record":
                        usage = record.get("usage")
                        if isinstance(usage, dict):
                            usage_records.append(
                                {
                                    "model": record.get("model"),
                                    "provider": record.get("provider"),
                                    "usage": usage,
                                }
                            )
                    elif event_type == "context.append_loop_event":
                        event = record.get("event")
                        if not isinstance(event, dict):
                            continue
                        loop_type = event.get("type")
                        if loop_type == "tool.call":
                            call_id = str(
                                event.get("toolCallId")
                                or f"anon:{len(tool_calls)}"
                            )
                            tool_calls.add((file_id, call_id))
                        elif loop_type == "tool.result":
                            call_id = str(
                                event.get("toolCallId")
                                or f"anon:{len(tool_results)}"
                            )
                            result = event.get("result")
                            is_error = (
                                isinstance(result, dict)
                                and result.get("isError") is True
                            )
                            key = (file_id, call_id)
                            tool_results[key] = tool_results.get(key, False) or is_error
                        elif loop_type == "step.end":
                            usage = event.get("usage")
                            if isinstance(usage, dict):
                                step_usage_records.append(
                                    {
                                        "model": event.get("model"),
                                        "provider": event.get("provider"),
                                        "usage": usage,
                                    }
                                )
        except OSError:
            continue

        if not is_subagent:
            stats.turns += len(explicit_turn_ids) if explicit_turn_ids else user_turns

        for item in usage_records or step_usage_records:
            _add_usage(
                by_model,
                _model_name(item["model"]),
                item["provider"],
                item["usage"],
                is_subagent,
                stats,
            )

        try:
            state_path = wire_path.parents[2] / "state.json"
            state = _read_state(state_path)
            if state and state.get("id"):
                session_ids.add(str(state["id"]))
                update_time_bounds(
                    bounds, parse_timestamp(state.get("createdAt"))
                )
                update_time_bounds(
                    bounds, parse_timestamp(state.get("updatedAt"))
                )
        except IndexError:
            pass

    stats.tool_calls = len(tool_calls | set(tool_results))
    stats.tool_calls_errored = sum(
        1 for is_error in tool_results.values() if is_error
    )

    extra: dict[str, Any] = {}
    if session_ids:
        extra["session_ids"] = sorted(session_ids)

    return SessionAnalysis(
        harness=HARNESS_NAME,
        session_files=[str(path.resolve()) for path in session_files],
        by_model=by_model,
        start_time=format_iso_utc(bounds[0]),
        end_time=format_iso_utc(bounds[1]),
        stats=stats,
        extra=extra,
    )
