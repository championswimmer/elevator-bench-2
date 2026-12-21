"""Parser for OpenCode SQLite and legacy JSON session storage."""

from __future__ import annotations

import glob
import json
import os
import sqlite3
from datetime import datetime
from typing import Any, Optional
from urllib.parse import quote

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
    safe_float,
    safe_int,
    update_time_bounds,
)

HARNESS_NAME = "opencode"
_SQLITE_SUFFIXES = (".db", ".sqlite", ".sqlite3")


def _default_data_dir() -> str:
    return os.environ.get("OPENCODE_DATA") or os.path.expanduser("~/.local/share/opencode")


def _default_db_path() -> str:
    env_db = os.environ.get("OPENCODE_DB")
    if env_db:
        return os.path.expanduser(env_db)
    return os.path.join(_default_data_dir(), "opencode.db")


def _open_readonly(db_path: str) -> sqlite3.Connection:
    encoded = quote(os.path.abspath(db_path), safe="/")
    return sqlite3.connect(f"file:{encoded}?mode=ro", uri=True)


def _get_or_create_model(
    by_model: dict[str, ModelUsage],
    model: str,
    provider: Optional[str] = None,
) -> ModelUsage:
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
            provider=provider,
            extra={},
        )
        by_model[model] = entry
    elif provider and not entry.provider:
        entry.provider = provider
    return entry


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


def _ingest_part(data: dict[str, Any], stats: SessionStats) -> None:
    if data.get("type") != "tool":
        return
    stats.tool_calls += 1
    state = data.get("state")
    if isinstance(state, dict) and state.get("status") == "error":
        stats.tool_calls_errored += 1


def _ingest_message(
    data: dict[str, Any],
    by_model: dict[str, ModelUsage],
    bounds: list[Optional[datetime]],
    stats: SessionStats,
    is_main: bool,
    fallback_ts: Any = None,
) -> None:
    role = data.get("role")
    if role == "user":
        if is_main:
            stats.turns += 1
        return
    if role != "assistant":
        return

    time_info = data.get("time")
    if isinstance(time_info, dict):
        update_time_bounds(bounds, parse_timestamp(time_info.get("created")))
        update_time_bounds(bounds, parse_timestamp(time_info.get("completed")))
    if fallback_ts is not None:
        update_time_bounds(bounds, parse_timestamp(fallback_ts))

    tokens = data.get("tokens")
    if not isinstance(tokens, dict):
        return

    cache = tokens.get("cache")
    cache_dict = cache if isinstance(cache, dict) else {}

    model = str(data.get("modelID") or data.get("model") or "unknown")
    provider_raw = data.get("providerID") or data.get("provider")
    provider = str(provider_raw) if provider_raw else None

    entry = _get_or_create_model(by_model, model, provider)
    entry.calls += 1
    if is_main:
        entry.main_calls += 1
        stats.llm_calls_main += 1
    else:
        entry.subagent_calls += 1
        stats.llm_calls_subagent += 1
    # OpenCode tokens.input is already uncached input tokens.
    entry.tokens.input += safe_int(tokens.get("input"))
    entry.tokens.output += safe_int(tokens.get("output"))
    entry.tokens.cache_read += safe_int(cache_dict.get("read"))
    entry.tokens.cache_write += safe_int(cache_dict.get("write"))
    entry.tokens.reasoning += safe_int(tokens.get("reasoning"))

    cost = safe_float(data.get("cost"))
    if cost is not None and cost > 0:
        entry.reported_cost_usd += cost
        entry.has_reported_cost = True


def _parse_sqlite(
    db_path: str,
    targets: set[str],
    allow_all_if_no_match: bool = False,
) -> Optional[SessionAnalysis]:
    if not os.path.isfile(db_path):
        return None

    conn = _open_readonly(db_path)
    try:
        cur = conn.cursor()
        cur.execute("SELECT name FROM sqlite_master WHERE type='table'")
        tables = {row[0] for row in cur.fetchall()}
        if "session" not in tables or "message" not in tables:
            return None

        cur.execute("PRAGMA table_info(session)")
        session_cols = {row[1] for row in cur.fetchall()}
        select_cols = [
            "id",
            "parent_id" if "parent_id" in session_cols else "NULL AS parent_id",
            "directory" if "directory" in session_cols else "NULL AS directory",
            "time_created" if "time_created" in session_cols else "NULL AS time_created",
            "time_updated" if "time_updated" in session_cols else "NULL AS time_updated",
        ]
        cur.execute(f"SELECT {', '.join(select_cols)} FROM session")
        sessions = cur.fetchall()

        all_ids: set[str] = set()
        root_ids: set[str] = set()
        parent_by_id: dict[str, Optional[str]] = {}
        children_by_parent: dict[str, set[str]] = {}
        session_times: dict[str, tuple[Any, Any]] = {}

        for sid, parent_id, directory, time_created, time_updated in sessions:
            if not sid:
                continue
            sid_str = str(sid)
            parent_str = str(parent_id) if parent_id else None
            all_ids.add(sid_str)
            parent_by_id[sid_str] = parent_str
            session_times[sid_str] = (time_created, time_updated)
            if parent_str:
                children_by_parent.setdefault(parent_str, set()).add(sid_str)
            if targets and paths_match(directory, targets):
                root_ids.add(sid_str)

        if root_ids:
            matched_ids = _expand_descendants(root_ids, children_by_parent)
        elif allow_all_if_no_match and all_ids:
            matched_ids = all_ids
        else:
            return None

        root_session_ids = {
            sid
            for sid in matched_ids
            if not parent_by_id.get(sid) or parent_by_id[sid] not in matched_ids
        }

        by_model: dict[str, ModelUsage] = {}
        stats = SessionStats()
        bounds: list[Optional[datetime]] = [None, None]

        for sid in matched_ids:
            tc, tu = session_times.get(sid, (None, None))
            update_time_bounds(bounds, parse_timestamp(tc))
            update_time_bounds(bounds, parse_timestamp(tu))

        sorted_ids = sorted(matched_ids)
        chunk_size = 500
        for i in range(0, len(sorted_ids), chunk_size):
            chunk = sorted_ids[i : i + chunk_size]
            placeholders = ",".join("?" for _ in chunk)
            cur.execute(
                f"SELECT session_id, time_created, data FROM message WHERE session_id IN ({placeholders})",
                chunk,
            )
            for msg_sid, msg_time_created, raw_data in cur.fetchall():
                if not raw_data:
                    continue
                try:
                    data = json.loads(raw_data) if isinstance(raw_data, str) else raw_data
                except json.JSONDecodeError:
                    continue
                if isinstance(data, dict):
                    is_main = str(msg_sid) in root_session_ids
                    _ingest_message(
                        data,
                        by_model,
                        bounds,
                        stats,
                        is_main=is_main,
                        fallback_ts=msg_time_created,
                    )

        if "part" in tables:
            for i in range(0, len(sorted_ids), chunk_size):
                chunk = sorted_ids[i : i + chunk_size]
                placeholders = ",".join("?" for _ in chunk)
                cur.execute(
                    f"SELECT data FROM part WHERE session_id IN ({placeholders})",
                    chunk,
                )
                for (raw_part,) in cur.fetchall():
                    if not raw_part:
                        continue
                    try:
                        part_data = json.loads(raw_part) if isinstance(raw_part, str) else raw_part
                    except json.JSONDecodeError:
                        continue
                    if isinstance(part_data, dict):
                        _ingest_part(part_data, stats)

        abs_db = os.path.abspath(db_path)
        return SessionAnalysis(
            harness=HARNESS_NAME,
            session_files=[f"{abs_db}#session={sid}" for sid in sorted_ids],
            by_model=by_model,
            start_time=format_iso_utc(bounds[0]),
            end_time=format_iso_utc(bounds[1]),
            stats=stats,
            extra={"session_ids": sorted_ids, "db_path": abs_db},
        )
    finally:
        conn.close()


def _parse_legacy_storage(
    storage_dir: str,
    targets: set[str],
    allow_all_if_no_match: bool = False,
) -> Optional[SessionAnalysis]:
    session_root = os.path.join(storage_dir, "session")
    message_root = os.path.join(storage_dir, "message")
    if not os.path.isdir(session_root):
        return None

    session_files = sorted(glob.glob(os.path.join(session_root, "*", "*.json")))
    if not session_files:
        session_files = sorted(glob.glob(os.path.join(session_root, "*.json")))
    if not session_files:
        return None

    all_ids: set[str] = set()
    root_ids: set[str] = set()
    parent_by_id: dict[str, Optional[str]] = {}
    children_by_parent: dict[str, set[str]] = {}
    session_meta: dict[str, dict[str, Any]] = {}

    for path in session_files:
        try:
            with open(path, "r", encoding="utf-8", errors="replace") as fh:
                meta = json.load(fh)
        except (OSError, json.JSONDecodeError):
            continue
        if not isinstance(meta, dict):
            continue
        sid = meta.get("id")
        if not sid:
            continue
        sid_str = str(sid)
        all_ids.add(sid_str)
        session_meta[sid_str] = meta

        parent_id = meta.get("parentID") or meta.get("parent_id")
        parent_str = str(parent_id) if parent_id else None
        parent_by_id[sid_str] = parent_str
        if parent_str:
            children_by_parent.setdefault(parent_str, set()).add(sid_str)
        if targets and paths_match(meta.get("directory"), targets):
            root_ids.add(sid_str)

    if root_ids:
        matched_ids = _expand_descendants(root_ids, children_by_parent)
    elif allow_all_if_no_match and all_ids:
        matched_ids = all_ids
    else:
        return None

    root_session_ids = {
        sid
        for sid in matched_ids
        if not parent_by_id.get(sid) or parent_by_id[sid] not in matched_ids
    }

    by_model: dict[str, ModelUsage] = {}
    stats = SessionStats()
    bounds: list[Optional[datetime]] = [None, None]
    collected_files: list[str] = []
    seen_message_ids: set[str] = set()
    sorted_ids = sorted(matched_ids)

    for sid in sorted_ids:
        meta = session_meta.get(sid, {})
        time_info = meta.get("time")
        if isinstance(time_info, dict):
            update_time_bounds(bounds, parse_timestamp(time_info.get("created")))
            update_time_bounds(bounds, parse_timestamp(time_info.get("updated")))
        update_time_bounds(bounds, parse_timestamp(meta.get("time_created")))
        update_time_bounds(bounds, parse_timestamp(meta.get("time_updated")))

        is_main = sid in root_session_ids
        msg_dir = os.path.join(message_root, sid)
        if not os.path.isdir(msg_dir):
            continue
        for msg_path in sorted(glob.glob(os.path.join(msg_dir, "*.json"))):
            collected_files.append(os.path.abspath(msg_path))
            try:
                with open(msg_path, "r", encoding="utf-8", errors="replace") as fh:
                    data = json.load(fh)
            except (OSError, json.JSONDecodeError):
                continue
            if isinstance(data, dict):
                _ingest_message(data, by_model, bounds, stats, is_main=is_main)
                msg_id = data.get("id")
                if msg_id:
                    seen_message_ids.add(str(msg_id))
                else:
                    seen_message_ids.add(os.path.splitext(os.path.basename(msg_path))[0])

    part_root = os.path.join(storage_dir, "part")
    if os.path.isdir(part_root):
        for msg_id in sorted(seen_message_ids):
            part_dir = os.path.join(part_root, msg_id)
            if not os.path.isdir(part_dir):
                continue
            for part_path in sorted(glob.glob(os.path.join(part_dir, "*.json"))):
                try:
                    with open(part_path, "r", encoding="utf-8", errors="replace") as fh:
                        part_data = json.load(fh)
                except (OSError, json.JSONDecodeError):
                    continue
                if isinstance(part_data, dict):
                    _ingest_part(part_data, stats)

    return SessionAnalysis(
        harness=HARNESS_NAME,
        session_files=collected_files or [os.path.abspath(storage_dir)],
        by_model=by_model,
        start_time=format_iso_utc(bounds[0]),
        end_time=format_iso_utc(bounds[1]),
        stats=stats,
        extra={"session_ids": sorted_ids, "storage_dir": os.path.abspath(storage_dir)},
    )


def _parse_json_file(path: str) -> SessionAnalysis:
    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        payload = json.load(fh)

    by_model: dict[str, ModelUsage] = {}
    stats = SessionStats()
    bounds: list[Optional[datetime]] = [None, None]
    session_ids: list[str] = []

    if isinstance(payload, dict):
        if payload.get("role") == "assistant" or isinstance(payload.get("tokens"), dict):
            _ingest_message(payload, by_model, bounds, stats, is_main=True)
        else:
            if payload.get("id"):
                session_ids.append(str(payload["id"]))
            time_info = payload.get("time")
            if isinstance(time_info, dict):
                update_time_bounds(bounds, parse_timestamp(time_info.get("created")))
                update_time_bounds(bounds, parse_timestamp(time_info.get("updated")))
            messages = payload.get("messages")
            if isinstance(messages, list):
                for item in messages:
                    if isinstance(item, dict):
                        _ingest_message(item, by_model, bounds, stats, is_main=True)
    elif isinstance(payload, list):
        for item in payload:
            if isinstance(item, dict):
                _ingest_message(item, by_model, bounds, stats, is_main=True)

    extra: dict[str, Any] = {}
    if session_ids:
        extra["session_ids"] = sorted(set(session_ids))

    return SessionAnalysis(
        harness=HARNESS_NAME,
        session_files=[os.path.abspath(path)],
        by_model=by_model,
        start_time=format_iso_utc(bounds[0]),
        end_time=format_iso_utc(bounds[1]),
        stats=stats,
        extra=extra,
    )


def parse(
    target_paths: list[str],
    created_at: Optional[str] = None,
    session_override: Optional[str] = None,
) -> SessionAnalysis:
    """Parse OpenCode sessions from SQLite DB or legacy JSON storage."""
    del created_at  # Accepted for shared parser signature compatibility.

    targets = build_target_set(target_paths)

    if session_override:
        override_path = os.path.expanduser(session_override)
        if not os.path.exists(override_path):
            raise FileNotFoundError(
                f"OpenCode session override path does not exist: {override_path}"
            )
        if os.path.isfile(override_path):
            lower = override_path.lower()
            if lower.endswith(_SQLITE_SUFFIXES):
                result = _parse_sqlite(override_path, targets, allow_all_if_no_match=True)
                if result is None:
                    raise FileNotFoundError(
                        f"No OpenCode sessions found in SQLite database: {override_path}"
                    )
                return result
            return _parse_json_file(override_path)

        # Override is a directory: check opencode.db first, then legacy storage.
        dir_db = os.path.join(override_path, "opencode.db")
        if os.path.isfile(dir_db):
            result = _parse_sqlite(dir_db, targets, allow_all_if_no_match=True)
            if result is not None:
                return result
        for candidate in (os.path.join(override_path, "storage"), override_path):
            result = _parse_legacy_storage(candidate, targets, allow_all_if_no_match=True)
            if result is not None:
                return result
        raise FileNotFoundError(
            f"No OpenCode DB or legacy JSON storage found under override directory: {override_path}"
        )

    db_path = _default_db_path()
    storage_dir = os.path.join(_default_data_dir(), "storage")

    result = _parse_sqlite(db_path, targets, allow_all_if_no_match=False)
    if result is not None:
        return result

    result = _parse_legacy_storage(storage_dir, targets, allow_all_if_no_match=False)
    if result is not None:
        return result

    searched_targets = ", ".join(normalize_path(p) for p in target_paths)
    raise FileNotFoundError(
        f"No OpenCode sessions matched target path(s) [{searched_targets}]. "
        f"Searched SQLite DB ({db_path}) and legacy storage ({storage_dir})."
    )
