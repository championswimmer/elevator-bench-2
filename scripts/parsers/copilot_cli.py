"""Parser for GitHub Copilot CLI session logs."""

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
    build_target_set,
    format_iso_utc,
    normalize_path,
    parse_timestamp,
    paths_match,
    safe_float,
    safe_int,
    update_time_bounds,
)

HARNESS_NAME = "copilot-cli"


def _session_root() -> str:
    copilot_home = os.environ.get("COPILOT_HOME") or os.path.expanduser("~/.copilot")
    return os.path.join(copilot_home, "session-state")


def _discover_files(root: str) -> list[str]:
    if not os.path.isdir(root):
        return []
    nested = glob.glob(os.path.join(root, "*", "events.jsonl"))
    legacy = glob.glob(os.path.join(root, "*.jsonl"))
    return sorted(set(nested) | set(legacy))


def _override_files(session_override: str) -> list[str]:
    expanded = os.path.expanduser(session_override)
    if not os.path.exists(expanded):
        raise FileNotFoundError(
            f"Copilot CLI session override path does not exist: {expanded}"
        )
    if os.path.isfile(expanded):
        return [os.path.abspath(expanded)]
    direct = os.path.join(expanded, "events.jsonl")
    if os.path.isfile(direct):
        return [os.path.abspath(direct)]
    found = _discover_files(expanded)
    if not found:
        # Fall back to recursive *.jsonl search inside the override directory.
        found = sorted(glob.glob(os.path.join(expanded, "**", "*.jsonl"), recursive=True))
    if not found:
        raise FileNotFoundError(
            f"No Copilot CLI JSONL session files found under override directory: {expanded}"
        )
    return [os.path.abspath(p) for p in found]


def _extract_provider(provider_obj: Any) -> Optional[str]:
    if isinstance(provider_obj, dict):
        val = provider_obj.get("id") or provider_obj.get("label")
        return str(val) if val else None
    if isinstance(provider_obj, str) and provider_obj:
        return provider_obj
    return None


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


def _add_premium_requests(entry: ModelUsage, amount: float) -> None:
    prev = safe_float(entry.extra.get("premium_requests")) or 0.0
    entry.extra["premium_requests"] = prev + amount


def _is_subagent_usage(usage: dict[str, Any]) -> bool:
    interaction_type = str(usage.get("interactionType") or "").lower()
    initiator = str(usage.get("initiator") or "").lower()
    return (
        "subagent" in interaction_type
        or "sub-agent" in interaction_type
        or "subagent" in initiator
        or "sub-agent" in initiator
    )


def _scan_file(path: str) -> dict[str, Any]:
    """Read one JSONL file and extract start metadata, usage records, and shutdown fallback."""
    cwd: Optional[str] = None
    selected_model: Optional[str] = None
    start_time: Optional[datetime] = None
    usage_records: list[dict[str, Any]] = []
    last_shutdown_metrics: Optional[dict[str, Any]] = None
    last_shutdown_providers: dict[str, str] = {}
    user_turns = 0
    tool_starts: list[Optional[str]] = []
    tool_completes: list[tuple[Optional[str], bool]] = []
    bounds: list[Optional[datetime]] = [None, None]

    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                event = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(event, dict):
                continue

            line_ts = parse_timestamp(event.get("timestamp"))
            update_time_bounds(bounds, line_ts)

            etype = event.get("type")
            if etype == "user.message":
                user_turns += 1
                continue

            data = event.get("data")
            if not isinstance(data, dict):
                continue

            if etype == "session.start":
                ctx = data.get("context")
                if isinstance(ctx, dict) and ctx.get("cwd"):
                    cwd = str(ctx["cwd"])
                if data.get("selectedModel"):
                    selected_model = str(data["selectedModel"])
                st = parse_timestamp(data.get("startTime"))
                if st is not None:
                    start_time = st if start_time is None or st < start_time else start_time
                    update_time_bounds(bounds, st)
            elif etype == "session.usage_record":
                usage = data.get("usage")
                if isinstance(usage, dict):
                    usage_records.append(usage)
            elif etype == "session.shutdown":
                mm = data.get("modelMetrics")
                if isinstance(mm, dict) and mm:
                    last_shutdown_metrics = mm
                pmm = data.get("providerModelMetrics")
                if isinstance(pmm, list):
                    for item in pmm:
                        if not isinstance(item, dict):
                            continue
                        mid = item.get("modelId")
                        prov = _extract_provider(item.get("provider"))
                        if mid and prov:
                            last_shutdown_providers[str(mid)] = prov
            elif etype == "tool.execution_start":
                tc_id = data.get("toolCallId")
                tool_starts.append(str(tc_id) if tc_id else None)
            elif etype == "tool.execution_complete":
                tc_id = data.get("toolCallId")
                is_error = (data.get("success") is False) or bool(data.get("error"))
                tool_completes.append((str(tc_id) if tc_id else None, is_error))

    return {
        "path": path,
        "cwd": cwd,
        "selected_model": selected_model,
        "start_time": start_time,
        "usage_records": usage_records,
        "shutdown_metrics": last_shutdown_metrics,
        "shutdown_providers": last_shutdown_providers,
        "user_turns": user_turns,
        "tool_starts": tool_starts,
        "tool_completes": tool_completes,
        "bounds": bounds,
    }


def parse(
    target_paths: list[str],
    created_at: Optional[str] = None,
    session_override: Optional[str] = None,
) -> SessionAnalysis:
    """Parse GitHub Copilot CLI session logs matching target_paths (or session_override)."""
    del created_at  # Accepted for shared parser signature compatibility.

    if session_override:
        candidate_files = _override_files(session_override)
        matched_scans = [_scan_file(p) for p in candidate_files]
    else:
        root = _session_root()
        targets = build_target_set(target_paths)
        candidate_files = _discover_files(root)
        if not candidate_files:
            raise FileNotFoundError(
                f"No Copilot CLI session files found under {root}"
            )
        matched_scans = []
        for path in candidate_files:
            scan = _scan_file(path)
            if paths_match(scan["cwd"], targets):
                matched_scans.append(scan)
        if not matched_scans:
            searched = ", ".join(normalize_path(p) for p in target_paths)
            raise FileNotFoundError(
                f"No Copilot CLI sessions under {root} matched target path(s): {searched}"
            )

    by_model: dict[str, ModelUsage] = {}
    stats = SessionStats()
    seen_usage_ids: set[str] = set()
    tool_starts: set[str] = set()
    tool_completes: dict[str, bool] = {}
    start_synth = 0
    complete_synth = 0
    bounds: list[Optional[datetime]] = [None, None]
    total_premium_requests = 0.0
    has_premium_requests = False
    used_shutdown_fallback = False
    session_files: list[str] = []

    for scan in matched_scans:
        session_files.append(scan["path"])
        update_time_bounds(bounds, scan["bounds"][0])
        update_time_bounds(bounds, scan["bounds"][1])
        update_time_bounds(bounds, scan["start_time"])

        stats.turns += scan["user_turns"]
        for tc_id in scan["tool_starts"]:
            if tc_id:
                tool_starts.add(tc_id)
            else:
                start_synth += 1
                tool_starts.add(f"__start__{start_synth}")
        for tc_id, is_error in scan["tool_completes"]:
            if tc_id:
                key = tc_id
            else:
                complete_synth += 1
                key = f"__complete__{complete_synth}"
            tool_completes[key] = tool_completes.get(key, False) or is_error

        usage_records: list[dict[str, Any]] = scan["usage_records"]
        if usage_records:
            for usage in usage_records:
                accounting = usage.get("accounting")
                dedup_key: Optional[str] = None
                if isinstance(accounting, dict) and accounting.get("usageId"):
                    dedup_key = f"usageId:{accounting['usageId']}"
                elif usage.get("serviceRequestId"):
                    dedup_key = f"serviceRequestId:{usage['serviceRequestId']}"

                if dedup_key is not None:
                    if dedup_key in seen_usage_ids:
                        continue
                    seen_usage_ids.add(dedup_key)

                model = str(usage.get("model") or scan["selected_model"] or "unknown")
                provider = _extract_provider(usage.get("provider"))
                entry = _get_or_create_model(by_model, model, provider)

                input_tokens = safe_int(usage.get("inputTokens"))
                cache_read = safe_int(usage.get("cacheReadTokens"))
                cache_write = safe_int(usage.get("cacheWriteTokens"))
                output_tokens = safe_int(usage.get("outputTokens"))
                reasoning = safe_int(usage.get("reasoningTokens"))
                # Copilot CLI inputTokens includes cacheReadTokens.
                uncached_input = max(0, input_tokens - cache_read)

                entry.calls += 1
                if _is_subagent_usage(usage):
                    entry.subagent_calls += 1
                    stats.llm_calls_subagent += 1
                else:
                    entry.main_calls += 1
                    stats.llm_calls_main += 1
                entry.tokens.input += uncached_input
                entry.tokens.output += output_tokens
                entry.tokens.cache_read += cache_read
                entry.tokens.cache_write += cache_write
                entry.tokens.reasoning += reasoning

                # Copilot CLI `cost` represents premium requests, NOT USD.
                prem = safe_float(usage.get("cost"))
                if prem is not None:
                    _add_premium_requests(entry, prem)
                    total_premium_requests += prem
                    has_premium_requests = True
        elif scan["shutdown_metrics"]:
            used_shutdown_fallback = True
            shutdown_providers: dict[str, str] = scan["shutdown_providers"]
            for model_name, metrics in scan["shutdown_metrics"].items():
                if not isinstance(metrics, dict):
                    continue
                model = str(model_name or "unknown")
                provider = shutdown_providers.get(model)
                entry = _get_or_create_model(by_model, model, provider)

                req = metrics.get("requests")
                req_dict = req if isinstance(req, dict) else {}
                usg = metrics.get("usage")
                usg_dict = usg if isinstance(usg, dict) else {}

                input_tokens = safe_int(usg_dict.get("inputTokens"))
                cache_read = safe_int(usg_dict.get("cacheReadTokens"))
                cache_write = safe_int(usg_dict.get("cacheWriteTokens"))
                output_tokens = safe_int(usg_dict.get("outputTokens"))
                reasoning = safe_int(usg_dict.get("reasoningTokens"))
                uncached_input = max(0, input_tokens - cache_read)

                req_count = safe_int(req_dict.get("count"))
                entry.calls += req_count
                entry.main_calls += req_count
                stats.llm_calls_main += req_count
                entry.tokens.input += uncached_input
                entry.tokens.output += output_tokens
                entry.tokens.cache_read += cache_read
                entry.tokens.cache_write += cache_write
                entry.tokens.reasoning += reasoning

                prem = safe_float(req_dict.get("cost"))
                if prem is not None:
                    _add_premium_requests(entry, prem)
                    total_premium_requests += prem
                    has_premium_requests = True

    stats.tool_calls = max(len(tool_starts), len(tool_completes))
    stats.tool_calls_errored = sum(1 for v in tool_completes.values() if v)

    extra: dict[str, Any] = {}
    if has_premium_requests:
        extra["premium_requests"] = total_premium_requests
    if used_shutdown_fallback:
        extra["used_shutdown_fallback"] = True

    return SessionAnalysis(
        harness=HARNESS_NAME,
        session_files=session_files,
        by_model=by_model,
        start_time=format_iso_utc(bounds[0]),
        end_time=format_iso_utc(bounds[1]),
        stats=stats,
        extra=extra,
    )
