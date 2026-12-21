"""Parser for Claude Code JSONL session logs."""

from __future__ import annotations

import json
import os
import re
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

_ENC_RE_1 = re.compile(r"[^A-Za-z0-9-]")
_ENC_RE_2 = re.compile(r"[^A-Za-z0-9_-]")
_IGNORED_USER_PREFIXES = (
    "<task-notification>",
    "<command-name>",
    "<local-command-",
    "<system-reminder>",
)


def _is_subagent_file(path: Path) -> bool:
    posix = path.as_posix().replace("\\", "/")
    return "/subagents/" in posix or path.parent.name == "subagents"


def _claude_projects_root() -> Path:
    base = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~/.claude")
    return Path(base) / "projects"


def _collect_project_files(project_dir: Path) -> list[Path]:
    files: list[Path] = []
    if not project_dir.is_dir():
        return files
    files.extend(p for p in project_dir.glob("*.jsonl") if p.is_file())
    files.extend(p for p in project_dir.glob("*/subagents/*.jsonl") if p.is_file())
    return files


def _file_matches_cwd(path: Path, targets: set[str], max_lines: int = 50) -> bool:
    try:
        with path.open("r", encoding="utf-8", errors="replace") as fh:
            for idx, line in enumerate(fh):
                if idx >= max_lines:
                    break
                if '"cwd"' not in line:
                    continue
                try:
                    obj = json.loads(line)
                except ValueError:
                    continue
                if isinstance(obj, dict) and paths_match(obj.get("cwd"), targets):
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
            files = [override_path]
            subagents_dir = override_path.parent / override_path.stem / "subagents"
            if subagents_dir.is_dir():
                files.extend(p for p in subagents_dir.glob("*.jsonl") if p.is_file())
            return _dedup_paths(files), str(override_path)
        if override_path.is_dir():
            files = _collect_project_files(override_path)
            return _dedup_paths(files), str(override_path)
        raise FileNotFoundError(
            f"Claude Code session override not found: {override_path}"
        )

    root = _claude_projects_root()
    if not root.is_dir():
        raise FileNotFoundError(
            f"Claude Code projects directory not found: {root}"
        )

    targets = build_target_set(target_paths)
    matched_dirs: list[Path] = []
    seen_dirs: set[str] = set()

    # 1. Direct lookup via encoded project directory names
    encoded_candidates: set[str] = set()
    for p in list(target_paths) + list(targets):
        if not p:
            continue
        expanded = os.path.expanduser(p).rstrip("/") or "/"
        encoded_candidates.add(_ENC_RE_1.sub("-", expanded))
        encoded_candidates.add(_ENC_RE_2.sub("-", expanded))

    for name in sorted(encoded_candidates):
        cand = root / name
        if cand.is_dir():
            key = str(cand.resolve())
            if key not in seen_dirs:
                seen_dirs.add(key)
                matched_dirs.append(cand)

    # 2. Fallback: scan project dirs' *.jsonl first ~50 lines for matching cwd
    if not matched_dirs and targets:
        for proj_dir in sorted(root.iterdir()):
            if not proj_dir.is_dir():
                continue
            for jsonl in proj_dir.glob("*.jsonl"):
                if jsonl.is_file() and _file_matches_cwd(jsonl, targets, max_lines=50):
                    key = str(proj_dir.resolve())
                    if key not in seen_dirs:
                        seen_dirs.add(key)
                        matched_dirs.append(proj_dir)
                    break

    files: list[Path] = []
    for d in matched_dirs:
        files.extend(_collect_project_files(d))
    return _dedup_paths(files), str(root)


def _dedup_paths(paths: list[Path]) -> list[Path]:
    seen: set[str] = set()
    out: list[Path] = []
    for p in sorted(paths, key=lambda x: str(x)):
        key = str(p.resolve())
        if key not in seen:
            seen.add(key)
            out.append(p)
    return out


def parse(
    target_paths: list[str],
    created_at: Optional[str] = None,
    session_override: Optional[str] = None,
) -> SessionAnalysis:
    session_files, searched_location = _find_session_files(target_paths, session_override)
    if not session_files:
        raise FileNotFoundError(
            f"No Claude Code session files found for targets {target_paths!r} under {searched_location}"
        )

    bounds: list[Optional[datetime]] = [None, None]
    stats = SessionStats()
    # Deduplicated assistant records: key -> (model, TokenUsage, cost_usd, is_subagent)
    dedup_records: dict[str, tuple[str, TokenUsage, Optional[float], bool]] = {}
    anonymous_records: list[tuple[str, TokenUsage, Optional[float], bool]] = []
    tool_uses: set[str] = set()
    tool_use_anon = 0
    tool_results: dict[str, bool] = {}
    tool_res_anon = 0

    for sf in session_files:
        file_is_subagent = _is_subagent_file(sf)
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
                    entry_is_subagent = (
                        file_is_subagent
                        or obj.get("isSidechain") is True
                        or bool(obj.get("agentId"))
                    )

                    if rec_type == "user":
                        msg = obj.get("message")
                        if not isinstance(msg, dict):
                            continue
                        content = msg.get("content")
                        has_tool_result = False
                        if isinstance(content, list):
                            for block in content:
                                if isinstance(block, dict) and block.get("type") == "tool_result":
                                    has_tool_result = True
                                    tuid = block.get("tool_use_id")
                                    if isinstance(tuid, str) and tuid.strip():
                                        res_key = tuid.strip()
                                    else:
                                        tool_res_anon += 1
                                        res_key = f"__anon_res_{tool_res_anon}"
                                    is_err = block.get("is_error") is True
                                    tool_results[res_key] = tool_results.get(res_key, False) or is_err

                        if (
                            not entry_is_subagent
                            and not obj.get("isMeta")
                            and not obj.get("isCompactSummary")
                            and not has_tool_result
                        ):
                            if isinstance(content, str):
                                text = content.strip()
                            elif isinstance(content, list):
                                parts = [
                                    b.get("text", "")
                                    for b in content
                                    if isinstance(b, dict)
                                    and b.get("type") == "text"
                                    and isinstance(b.get("text"), str)
                                ]
                                text = "\n".join(parts).strip()
                            else:
                                text = ""
                            if text and not text.startswith(_IGNORED_USER_PREFIXES):
                                stats.turns += 1
                        continue

                    if rec_type != "assistant":
                        continue
                    msg = obj.get("message")
                    if not isinstance(msg, dict):
                        continue

                    content = msg.get("content")
                    if isinstance(content, list):
                        for block in content:
                            if isinstance(block, dict) and block.get("type") == "tool_use":
                                bid = block.get("id")
                                if isinstance(bid, str) and bid.strip():
                                    use_key = bid.strip()
                                else:
                                    tool_use_anon += 1
                                    use_key = f"__anon_use_{tool_use_anon}"
                                tool_uses.add(use_key)

                    model = msg.get("model")
                    if not isinstance(model, str) or not model.strip() or model == "<synthetic>":
                        continue
                    usage = msg.get("usage")
                    if not isinstance(usage, dict):
                        continue

                    model = model.strip()
                    out_details = usage.get("output_tokens_details")
                    thinking = (
                        safe_int(out_details.get("thinking_tokens"))
                        if isinstance(out_details, dict)
                        else 0
                    )
                    tok = TokenUsage(
                        input=safe_int(usage.get("input_tokens")),
                        output=safe_int(usage.get("output_tokens")),
                        cache_read=safe_int(usage.get("cache_read_input_tokens")),
                        cache_write=safe_int(usage.get("cache_creation_input_tokens")),
                        reasoning=thinking,
                    )
                    cost_usd = safe_float(obj.get("costUSD"))

                    msg_id = msg.get("id")
                    if isinstance(msg_id, str) and msg_id.strip():
                        key = msg_id.strip()
                        prev = dedup_records.get(key)
                        if prev is None:
                            dedup_records[key] = (model, tok, cost_usd, entry_is_subagent)
                        else:
                            merged_sub = prev[3] or entry_is_subagent
                            # Keep entry with highest output_tokens; ties go to last seen
                            if tok.output >= prev[1].output:
                                if tok.output == prev[1].output and tok.reasoning == 0 and prev[1].reasoning > 0:
                                    tok.reasoning = prev[1].reasoning
                                merged_cost = cost_usd if cost_usd is not None else prev[2]
                                dedup_records[key] = (model, tok, merged_cost, merged_sub)
                            else:
                                merged_cost = prev[2] if prev[2] is not None else cost_usd
                                dedup_records[key] = (prev[0], prev[1], merged_cost, merged_sub)
                    else:
                        anonymous_records.append((model, tok, cost_usd, entry_is_subagent))
        except OSError:
            continue

    by_model: dict[str, ModelUsage] = {}
    costed_counts: dict[str, int] = {}
    uncosted_counts: dict[str, int] = {}

    for model, tok, cost_usd, is_subagent in list(dedup_records.values()) + anonymous_records:
        mu = by_model.get(model)
        if mu is None:
            provider = "anthropic" if model.lower().startswith("claude") else None
            mu = ModelUsage(model=model, provider=provider)
            by_model[model] = mu
            costed_counts[model] = 0
            uncosted_counts[model] = 0
        mu.calls += 1
        if is_subagent:
            mu.subagent_calls += 1
            stats.llm_calls_subagent += 1
        else:
            mu.main_calls += 1
            stats.llm_calls_main += 1
        mu.tokens.add(tok)
        if cost_usd is not None:
            mu.reported_cost_usd += cost_usd
            mu.has_reported_cost = True
            costed_counts[model] += 1
        else:
            uncosted_counts[model] += 1

    stats.tool_calls = max(len(tool_uses), len(tool_results))
    stats.tool_calls_errored = sum(1 for v in tool_results.values() if v)

    for model, mu in by_model.items():
        if costed_counts.get(model, 0) > 0 and uncosted_counts.get(model, 0) > 0:
            mu.extra["partial_reported_cost"] = True

    analysis = SessionAnalysis(
        harness="claude-code",
        session_files=[str(p) for p in session_files],
        by_model=by_model,
        start_time=format_iso_utc(bounds[0]),
        end_time=format_iso_utc(bounds[1]),
        stats=stats,
    )
    return finalize_analysis(analysis)
