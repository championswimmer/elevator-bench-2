"""Parser for Antigravity CLI conversation transcripts."""

from __future__ import annotations

import glob
import json
import os
import sqlite3
from datetime import datetime
from typing import Any, Optional
from urllib.parse import quote, unquote, urlparse

from . import (
    ModelUsage,
    SessionAnalysis,
    SessionStats,
    TokenUsage,
    build_target_set,
    format_iso_utc,
    normalize_path,
    parse_timestamp,
    paths_match,
    safe_int,
    update_time_bounds,
)

HARNESS_NAME = "antigravity-cli"
_NON_TOOL_STEP_TYPES = {
    "USER_INPUT",
    "SYSTEM_MESSAGE",
    "PLANNER_RESPONSE",
    "NOTIFY_USER",
    "CHECKPOINT",
    "EPHEMERAL_MESSAGE",
}


def _root_dir() -> str:
    return os.environ.get("ANTIGRAVITY_CLI_DIR") or os.path.expanduser(
        "~/.gemini/antigravity-cli"
    )


def _open_readonly(db_path: str) -> sqlite3.Connection:
    encoded = quote(os.path.abspath(db_path), safe="/")
    return sqlite3.connect(f"file:{encoded}?mode=ro", uri=True)


def _uri_or_path_to_path(value: str) -> str:
    if value.startswith("file://"):
        parsed = urlparse(value)
        return unquote(parsed.path)
    return value


def _expand_descendants(
    root_ids: set[str],
    children_by_parent: dict[str, set[str]],
) -> set[str]:
    matched = set(root_ids)
    stack = list(root_ids)
    while stack:
        current = stack.pop()
        for child_id in children_by_parent.get(current, ()):
            if child_id not in matched:
                matched.add(child_id)
                stack.append(child_id)
    return matched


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


def _discover_from_db(
    db_path: str,
    targets: set[str],
) -> tuple[set[str], dict[str, set[str]]]:
    root_ids: set[str] = set()
    children_by_parent: dict[str, set[str]] = {}
    if not os.path.isfile(db_path):
        return root_ids, children_by_parent

    conn = _open_readonly(db_path)
    try:
        cur = conn.cursor()
        cur.execute("SELECT name FROM sqlite_master WHERE type='table'")
        tables = {row[0] for row in cur.fetchall()}

        if "conversation_summaries" in tables:
            cur.execute("PRAGMA table_info(conversation_summaries)")
            cols = {row[1] for row in cur.fetchall()}
            parent_expr = (
                "parent_conversation_id"
                if "parent_conversation_id" in cols
                else "NULL"
            )
            ws_expr = "workspace_uris" if "workspace_uris" in cols else "NULL"
            cur.execute(
                f"SELECT conversation_id, {ws_expr}, {parent_expr} FROM conversation_summaries"
            )
            for conv_id, raw_ws_uris, parent_id in cur.fetchall():
                if not conv_id:
                    continue
                conv_str = str(conv_id)
                if parent_id:
                    children_by_parent.setdefault(str(parent_id), set()).add(conv_str)
                if not raw_ws_uris:
                    continue
                ws_list: Any = raw_ws_uris
                if isinstance(raw_ws_uris, str):
                    try:
                        ws_list = json.loads(raw_ws_uris)
                    except json.JSONDecodeError:
                        ws_list = [raw_ws_uris]
                if isinstance(ws_list, str):
                    ws_list = [ws_list]
                if isinstance(ws_list, list):
                    for item in ws_list:
                        if not isinstance(item, str):
                            continue
                        candidate = _uri_or_path_to_path(item)
                        if paths_match(candidate, targets):
                            root_ids.add(conv_str)
                            break

        if "conversation_parents" in tables:
            cur.execute("SELECT conversation_id, parent_id FROM conversation_parents")
            for conv_id, parent_id in cur.fetchall():
                if conv_id and parent_id:
                    children_by_parent.setdefault(str(parent_id), set()).add(str(conv_id))
    finally:
        conn.close()

    return root_ids, children_by_parent


def _discover_from_cache(
    root: str,
    targets: set[str],
    children_by_parent: dict[str, set[str]],
) -> set[str]:
    root_ids: set[str] = set()

    last_path = os.path.join(root, "cache", "last_conversations.json")
    if os.path.isfile(last_path):
        try:
            with open(last_path, "r", encoding="utf-8", errors="replace") as fh:
                data = json.load(fh)
            if isinstance(data, dict):
                for ws_key, conv_val in data.items():
                    if not isinstance(ws_key, str):
                        continue
                    candidate = _uri_or_path_to_path(ws_key)
                    if not paths_match(candidate, targets):
                        continue
                    if isinstance(conv_val, str) and conv_val:
                        root_ids.add(conv_val)
                    elif isinstance(conv_val, dict):
                        cid = conv_val.get("conversation_id") or conv_val.get("id")
                        if isinstance(cid, str) and cid:
                            root_ids.add(cid)
                    elif isinstance(conv_val, list):
                        for item in conv_val:
                            if isinstance(item, str) and item:
                                root_ids.add(item)
        except (OSError, json.JSONDecodeError):
            pass

    meta_path = os.path.join(root, "cache", "conversation_metadata.json")
    if os.path.isfile(meta_path):
        try:
            with open(meta_path, "r", encoding="utf-8", errors="replace") as fh:
                data = json.load(fh)
            entries: dict[str, Any] = {}
            if isinstance(data, dict):
                if isinstance(data.get("conversations"), dict):
                    entries = data["conversations"]
                else:
                    entries = data
            for conv_id, meta in entries.items():
                if not isinstance(conv_id, str) or not isinstance(meta, dict):
                    continue
                parent_id = meta.get("parent_conversation_id") or meta.get("parent_id")
                if parent_id:
                    children_by_parent.setdefault(str(parent_id), set()).add(conv_id)

                ws_candidates: list[str] = []
                for key in ("workspace_uris", "workspaces", "workspace", "cwd"):
                    val = meta.get(key)
                    if isinstance(val, str):
                        ws_candidates.append(val)
                    elif isinstance(val, list):
                        ws_candidates.extend(x for x in val if isinstance(x, str))
                for raw in ws_candidates:
                    if paths_match(_uri_or_path_to_path(raw), targets):
                        root_ids.add(conv_id)
                        break
        except (OSError, json.JSONDecodeError):
            pass

    return root_ids


def _override_transcripts(session_override: str) -> list[str]:
    expanded = os.path.expanduser(session_override)
    if not os.path.exists(expanded):
        raise FileNotFoundError(
            f"Antigravity CLI session override path does not exist: {expanded}"
        )
    if os.path.isfile(expanded):
        return [os.path.abspath(expanded)]

    for rel in (
        "transcript.jsonl",
        os.path.join(".system_generated", "logs", "transcript.jsonl"),
    ):
        candidate = os.path.join(expanded, rel)
        if os.path.isfile(candidate):
            return [os.path.abspath(candidate)]

    found = sorted(glob.glob(os.path.join(expanded, "**", "*.jsonl"), recursive=True))
    if not found:
        raise FileNotFoundError(
            f"No JSONL transcript files found under Antigravity override directory: {expanded}"
        )
    return [os.path.abspath(p) for p in found]


def _parse_transcript(
    path: str,
    by_model: dict[str, ModelUsage],
    bounds: list[Optional[datetime]],
    stats: SessionStats,
    is_main: bool,
) -> None:
    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(obj, dict):
                continue

            ts = parse_timestamp(obj.get("created_at") or obj.get("timestamp"))
            update_time_bounds(bounds, ts)

            step_type = obj.get("type")
            if isinstance(step_type, str) and step_type:
                if step_type == "USER_INPUT":
                    if is_main:
                        stats.turns += 1
                elif step_type not in _NON_TOOL_STEP_TYPES:
                    stats.tool_calls += 1
                    exit_code = obj.get("exit_code")
                    if (
                        obj.get("status") == "ERROR"
                        or bool(obj.get("error"))
                        or (
                            isinstance(exit_code, int)
                            and not isinstance(exit_code, bool)
                            and exit_code != 0
                        )
                    ):
                        stats.tool_calls_errored += 1

            model = obj.get("model")
            if not model or not isinstance(model, str):
                continue

            has_tokens = any(
                obj.get(k) is not None
                for k in (
                    "input_tokens",
                    "output_tokens",
                    "cache_read_tokens",
                    "cache_write_tokens",
                )
            )
            if not has_tokens:
                continue

            entry = _get_or_create_model(by_model, model)
            entry.calls += 1
            if is_main:
                entry.main_calls += 1
                stats.llm_calls_main += 1
            else:
                entry.subagent_calls += 1
                stats.llm_calls_subagent += 1
            # Antigravity CLI input_tokens is already uncached input tokens.
            entry.tokens.input += safe_int(obj.get("input_tokens"))
            entry.tokens.output += safe_int(obj.get("output_tokens"))
            entry.tokens.cache_read += safe_int(obj.get("cache_read_tokens"))
            entry.tokens.cache_write += safe_int(obj.get("cache_write_tokens"))
            reasoning_raw = obj.get("reasoning_tokens")
            if reasoning_raw is None:
                reasoning_raw = obj.get("thinking_tokens")
            entry.tokens.reasoning += safe_int(reasoning_raw)


def parse(
    target_paths: list[str],
    created_at: Optional[str] = None,
    session_override: Optional[str] = None,
) -> SessionAnalysis:
    """Parse Antigravity CLI transcripts matching target_paths (or session_override)."""
    del created_at  # Accepted for shared parser signature compatibility.

    if session_override:
        transcript_files = _override_transcripts(session_override)
        by_model: dict[str, ModelUsage] = {}
        stats = SessionStats()
        bounds: list[Optional[datetime]] = [None, None]
        for path in transcript_files:
            _parse_transcript(path, by_model, bounds, stats, is_main=True)
        return SessionAnalysis(
            harness=HARNESS_NAME,
            session_files=transcript_files,
            by_model=by_model,
            start_time=format_iso_utc(bounds[0]),
            end_time=format_iso_utc(bounds[1]),
            stats=stats,
            extra={},
        )

    root = _root_dir()
    db_path = os.path.join(root, "conversation_summaries.db")
    targets = build_target_set(target_paths)

    root_ids, children_by_parent = _discover_from_db(db_path, targets)
    if not root_ids:
        cache_ids = _discover_from_cache(root, targets, children_by_parent)
        root_ids.update(cache_ids)

    if not root_ids:
        searched_targets = ", ".join(normalize_path(p) for p in target_paths)
        raise FileNotFoundError(
            f"No Antigravity CLI conversations matched target path(s) [{searched_targets}]. "
            f"Searched {db_path} and cache metadata under {root}."
        )

    matched_ids = _expand_descendants(root_ids, children_by_parent)
    known_child_ids = {
        child_id
        for children in children_by_parent.values()
        for child_id in children
    }
    true_root_ids = root_ids - known_child_ids
    sorted_ids = sorted(matched_ids)
    transcript_entries: list[tuple[str, str]] = []
    for conv_id in sorted_ids:
        candidate = os.path.join(
            root, "brain", conv_id, ".system_generated", "logs", "transcript.jsonl"
        )
        if os.path.isfile(candidate):
            transcript_entries.append((conv_id, os.path.abspath(candidate)))

    if not transcript_entries:
        raise FileNotFoundError(
            f"Matched Antigravity CLI conversation ID(s) {sorted_ids} under {root}, "
            "but found no transcript.jsonl files under brain/<id>/.system_generated/logs/."
        )

    by_model = {}
    stats = SessionStats()
    bounds = [None, None]
    transcript_files = []
    for conv_id, path in transcript_entries:
        transcript_files.append(path)
        _parse_transcript(
            path, by_model, bounds, stats, is_main=(conv_id in true_root_ids)
        )

    return SessionAnalysis(
        harness=HARNESS_NAME,
        session_files=transcript_files,
        by_model=by_model,
        start_time=format_iso_utc(bounds[0]),
        end_time=format_iso_utc(bounds[1]),
        stats=stats,
        extra={"conversation_ids": sorted_ids},
    )
