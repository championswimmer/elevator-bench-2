"""Model pricing table, normalization, override loading, and cost estimation."""

from __future__ import annotations

import json
import math
import os
import re
from pathlib import Path
from typing import Any, Optional

# USD per 1M tokens: input, output, cache_read, cache_write
MODEL_PRICING: dict[str, dict[str, float]] = {
    # Anthropic
    "claude-opus-4-7": {"input": 5.0, "output": 25.0, "cache_read": 0.5, "cache_write": 6.25},
    "claude-opus-4-6": {"input": 5.0, "output": 25.0, "cache_read": 0.5, "cache_write": 6.25},
    "claude-opus-4-5": {"input": 5.0, "output": 25.0, "cache_read": 0.5, "cache_write": 6.25},
    "claude-opus-4-1": {"input": 15.0, "output": 75.0, "cache_read": 1.5, "cache_write": 18.75},
    "claude-opus-4": {"input": 15.0, "output": 75.0, "cache_read": 1.5, "cache_write": 18.75},
    "claude-sonnet-4-6": {"input": 3.0, "output": 15.0, "cache_read": 0.3, "cache_write": 3.75},
    "claude-sonnet-4-5": {"input": 3.0, "output": 15.0, "cache_read": 0.3, "cache_write": 3.75},
    "claude-sonnet-4": {"input": 3.0, "output": 15.0, "cache_read": 0.3, "cache_write": 3.75},
    "claude-haiku-4-5": {"input": 1.0, "output": 5.0, "cache_read": 0.1, "cache_write": 1.25},
    "claude-3-5-sonnet": {"input": 3.0, "output": 15.0, "cache_read": 0.3, "cache_write": 3.75},
    "claude-3-5-haiku": {"input": 0.8, "output": 4.0, "cache_read": 0.08, "cache_write": 1.0},
    # OpenAI
    "gpt-5.4": {"input": 2.5, "output": 15.0, "cache_read": 0.25, "cache_write": 0.0},
    "gpt-5.3-codex": {"input": 1.75, "output": 14.0, "cache_read": 0.175, "cache_write": 0.0},
    "gpt-5.2-codex": {"input": 1.75, "output": 14.0, "cache_read": 0.175, "cache_write": 0.0},
    "gpt-5.2": {"input": 1.75, "output": 14.0, "cache_read": 0.175, "cache_write": 0.0},
    "gpt-5.1-codex": {"input": 1.25, "output": 10.0, "cache_read": 0.125, "cache_write": 0.0},
    "gpt-5.1": {"input": 1.25, "output": 10.0, "cache_read": 0.125, "cache_write": 0.0},
    "gpt-5-mini": {"input": 0.25, "output": 2.0, "cache_read": 0.025, "cache_write": 0.0},
    "gpt-5-nano": {"input": 0.05, "output": 0.4, "cache_read": 0.005, "cache_write": 0.0},
    "gpt-5": {"input": 1.25, "output": 10.0, "cache_read": 0.125, "cache_write": 0.0},
    "gpt-4.1": {"input": 2.0, "output": 8.0, "cache_read": 0.5, "cache_write": 0.0},
    "gpt-4.1-mini": {"input": 0.4, "output": 1.6, "cache_read": 0.1, "cache_write": 0.0},
    "gpt-4o": {"input": 2.5, "output": 10.0, "cache_read": 1.25, "cache_write": 0.0},
    "gpt-4o-mini": {"input": 0.15, "output": 0.6, "cache_read": 0.075, "cache_write": 0.0},
    "o3": {"input": 2.0, "output": 8.0, "cache_read": 0.5, "cache_write": 0.0},
    "o3-mini": {"input": 1.1, "output": 4.4, "cache_read": 0.55, "cache_write": 0.0},
    "o4-mini": {"input": 1.1, "output": 4.4, "cache_read": 0.275, "cache_write": 0.0},
    "gpt-oss-120b": {"input": 0.15, "output": 0.6, "cache_read": 0.075, "cache_write": 0.0},
    # Google Gemini (fallback; kept in sync with scripts/gemini_pricing.json)
    "gemini-4-carbon": {"input": 4.0, "output": 20.0, "cache_read": 0.2, "cache_write": 0.0},
    "gemini-4-neon": {"input": 3.0, "output": 15.0, "cache_read": 0.15, "cache_write": 0.0},
    "gemini-helium": {"input": 1.5, "output": 7.5, "cache_read": 0.075, "cache_write": 0.0},
    "gemini-4-helium": {"input": 1.5, "output": 7.5, "cache_read": 0.075, "cache_write": 0.0},
    "gemini-4-hydrogen": {"input": 1.5, "output": 7.5, "cache_read": 0.075, "cache_write": 0.0},
    "gemini-3.8-flash": {"input": 0.75, "output": 3.75, "cache_read": 0.075, "cache_write": 0.0},
    "gemini-3.6-flash": {"input": 0.75, "output": 3.75, "cache_read": 0.075, "cache_write": 0.0},
    "gemini-3.5-flash-lite": {"input": 0.3, "output": 2.5, "cache_read": 0.03, "cache_write": 0.0},
    "gemini-3.1-flash-lite": {"input": 0.25, "output": 1.5, "cache_read": 0.025, "cache_write": 0.0},
    "gemini-3.1-pro": {"input": 2.0, "output": 12.0, "cache_read": 0.2, "cache_write": 0.0},
    "gemini-3-pro": {"input": 2.0, "output": 12.0, "cache_read": 0.2, "cache_write": 0.0},
    "gemini-3-flash": {"input": 0.5, "output": 3.0, "cache_read": 0.05, "cache_write": 0.0},
    "gemini-2.5-pro": {"input": 1.25, "output": 10.0, "cache_read": 0.125, "cache_write": 0.0},
    "gemini-2.5-flash": {"input": 0.3, "output": 2.5, "cache_read": 0.03, "cache_write": 0.0},
    "gemini-2.5-flash-lite": {"input": 0.1, "output": 0.4, "cache_read": 0.01, "cache_write": 0.0},
    # Open / Other
    "deepseek-r1": {"input": 0.55, "output": 2.19, "cache_read": 0.14, "cache_write": 0.0},
    "deepseek-v3": {"input": 0.27, "output": 1.1, "cache_read": 0.07, "cache_write": 0.0},
    "deepseek-chat": {"input": 0.27, "output": 1.1, "cache_read": 0.07, "cache_write": 0.0},
    "qwen3-coder": {"input": 0.3, "output": 1.2, "cache_read": 0.06, "cache_write": 0.0},
    "qwen3.5": {"input": 0.3, "output": 1.2, "cache_read": 0.06, "cache_write": 0.0},
    "qwen3.6": {"input": 0.3, "output": 1.2, "cache_read": 0.06, "cache_write": 0.0},
    "kimi-k2": {"input": 0.6, "output": 2.5, "cache_read": 0.15, "cache_write": 0.0},
    "minimax-m2": {"input": 0.3, "output": 1.2, "cache_read": 0.03, "cache_write": 0.0},
    "glm-4.7": {"input": 0.6, "output": 2.2, "cache_read": 0.11, "cache_write": 0.0},
}

_COLON_SUFFIX_RE = re.compile(r":(?:thinking|high|medium|low|xhigh|default)$")
_DASH_SUFFIX_RE = re.compile(r"-(?:high|medium|low|xhigh|preview|latest|free)$")
_DATE_SUFFIX_RE = re.compile(r"-(?:\d{4}-\d{2}-\d{2}|\d{8})$")
_DIGIT_DOT_DIGIT_RE = re.compile(r"(\d)\.(\d)")
_BOUNDARY_CHARS = ("-", ".", ":", "_")

_REPO_ROOT = Path(__file__).resolve().parent.parent
GEMINI_PRICING_PATH = Path(__file__).resolve().parent / "gemini_pricing.json"


def _coerce_rate(value: Any) -> Optional[float]:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        f = float(value)
        return f if math.isfinite(f) and f >= 0.0 else None
    if isinstance(value, str):
        try:
            f = float(value.strip())
            return f if math.isfinite(f) and f >= 0.0 else None
        except ValueError:
            return None
    return None


def _normalize_rate_dict(raw: Any) -> Optional[dict[str, float]]:
    if not isinstance(raw, dict):
        return None
    r_in = _coerce_rate(raw.get("input"))
    r_out = _coerce_rate(raw.get("output"))
    if r_in is None or r_out is None:
        return None
    r_cr = _coerce_rate(raw.get("cache_read", raw.get("cacheRead", 0.0)))
    r_cw = _coerce_rate(raw.get("cache_write", raw.get("cacheWrite", 0.0)))
    return {
        "input": r_in,
        "output": r_out,
        "cache_read": r_cr if r_cr is not None else 0.0,
        "cache_write": r_cw if r_cw is not None else 0.0,
    }


def _read_override_file(path: Path) -> dict[str, dict[str, float]]:
    result: dict[str, dict[str, float]] = {}
    if not path.is_file():
        return result
    try:
        with path.open("r", encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError, TypeError):
        return result
    if not isinstance(data, dict):
        return result
    mapping = data.get("models") if isinstance(data.get("models"), dict) else data
    for key, val in mapping.items():
        if not isinstance(key, str) or not key.strip():
            continue
        rates = _normalize_rate_dict(val)
        if rates is not None:
            result[key.strip().lower()] = rates
    return result


def load_gemini_pricing(path: Optional[Path] = None) -> dict[str, dict[str, float]]:
    """Load synced Google Gemini API pricing from scripts/gemini_pricing.json."""
    target = Path(path) if path is not None else GEMINI_PRICING_PATH
    return _read_override_file(target)


def load_override_pricing(extra_paths: Optional[list[str]] = None) -> dict[str, dict[str, float]]:
    """Load pricing overrides from config, repo root, and optional extra paths.

    Precedence (lowest -> highest):
    1. ~/.config/elevator-bench-2/pricing.json
    2. <repo_root>/pricing.json
    3. extra_paths (in order; later overrides earlier)
    """
    candidates: list[Path] = [
        Path(os.path.expanduser("~/.config/elevator-bench-2/pricing.json")),
        _REPO_ROOT / "pricing.json",
    ]
    if extra_paths:
        for p in extra_paths:
            if p:
                candidates.append(Path(os.path.expanduser(p)))

    merged: dict[str, dict[str, float]] = {}
    for path in candidates:
        merged.update(_read_override_file(path))
    return merged


def _strip_variant_suffixes(name: str) -> str:
    cur = name
    while True:
        prev = cur
        cur = _COLON_SUFFIX_RE.sub("", cur)
        cur = _DATE_SUFFIX_RE.sub("", cur)
        cur = _DASH_SUFFIX_RE.sub("", cur)
        if cur == prev:
            break
    return cur


def _candidate_keys(model: str) -> list[str]:
    """Generate ordered normalized lookup keys for a model identifier."""
    seen: set[str] = set()
    candidates: list[str] = []

    def _add(k: str) -> None:
        k = k.strip().lower()
        if k and k not in seen:
            seen.add(k)
            candidates.append(k)

    raw = model.strip().lower()
    if not raw:
        return []

    _add(raw)

    base = raw.rsplit("/", 1)[-1] if "/" in raw else raw
    _add(base)

    stripped = _strip_variant_suffixes(base)
    _add(stripped)

    # Also try replacing dots between version digits with hyphens (e.g. claude-opus-4.6 -> claude-opus-4-6)
    for k in list(candidates):
        dotted = _DIGIT_DOT_DIGIT_RE.sub(r"\1-\2", k)
        if dotted != k:
            _add(dotted)
            # In case a version dot existed before suffix stripping
            _add(_strip_variant_suffixes(dotted.rsplit("/", 1)[-1]))

    return candidates


def _lookup_in_table(candidates: list[str], table: dict[str, dict[str, float]]) -> Optional[dict[str, float]]:
    if not table or not candidates:
        return None

    lower_table: dict[str, dict[str, float]] = {k.strip().lower(): v for k, v in table.items()}

    # 1. Exact matches in candidate order
    for cand in candidates:
        if cand in lower_table:
            return dict(lower_table[cand])

    # 2. Longest prefix match respecting token boundaries
    best_key: Optional[str] = None
    best_len = -1
    for cand in candidates:
        for key in lower_table:
            if not key or len(key) >= len(cand):
                continue
            if cand.startswith(key) and cand[len(key)] in _BOUNDARY_CHARS:
                if len(key) > best_len:
                    best_len = len(key)
                    best_key = key

    if best_key is not None:
        return dict(lower_table[best_key])
    return None


def _extract_pi_models(node: Any, out: dict[str, dict[str, float]]) -> None:
    """Defensively extract model cost entries from pi models JSON structures."""
    if isinstance(node, list):
        for item in node:
            _extract_pi_models(item, out)
        return
    if not isinstance(node, dict):
        return

    # Direct model record with id/name + cost dict
    model_id = node.get("id") or node.get("model") or node.get("name")
    cost = node.get("cost")
    if isinstance(model_id, str) and isinstance(cost, dict):
        rates = _normalize_rate_dict(cost)
        if rates is not None:
            out.setdefault(model_id.strip().lower(), rates)

    # Nested provider/models dictionaries
    for key, val in node.items():
        if key == "cost":
            continue
        if isinstance(val, dict):
            val_cost = val.get("cost")
            if isinstance(val_cost, dict) and isinstance(key, str) and key.strip():
                rates = _normalize_rate_dict(val_cost)
                if rates is not None:
                    out.setdefault(key.strip().lower(), rates)
            _extract_pi_models(val, out)
        elif isinstance(val, list):
            _extract_pi_models(val, out)


def _load_pi_fallback_pricing() -> dict[str, dict[str, float]]:
    pi_dir = Path(os.environ.get("PI_CODING_AGENT_DIR") or os.path.expanduser("~/.pi/agent"))
    result: dict[str, dict[str, float]] = {}
    for fname in ("models.json", "models-store.json"):
        path = pi_dir / fname
        if not path.is_file():
            continue
        try:
            with path.open("r", encoding="utf-8") as fh:
                data = json.load(fh)
        except (OSError, ValueError, TypeError):
            continue
        _extract_pi_models(data, result)
    return result


def lookup_rates(
    model: str,
    override_paths: Optional[list[str]] = None,
    gemini_pricing_path: Optional[Path] = None,
) -> Optional[dict[str, float]]:
    """Look up USD per 1M token rates for a model.

    Lookup order:
    1. User overrides (exact, normalized exact, longest prefix)
    2. Pulled Google Gemini API pricing table (scripts/gemini_pricing.json)
    3. Built-in MODEL_PRICING (exact, normalized exact, longest prefix)
    4. Opportunistic read-only fallback to ~/.pi/agent/models.json or models-store.json
    """
    if not isinstance(model, str) or not model.strip():
        return None

    candidates = _candidate_keys(model)
    if not candidates:
        return None

    overrides = load_override_pricing(override_paths)
    if overrides:
        found = _lookup_in_table(candidates, overrides)
        if found is not None:
            return found

    gemini_table = load_gemini_pricing(gemini_pricing_path)
    if gemini_table:
        found = _lookup_in_table(candidates, gemini_table)
        if found is not None:
            return found

    found = _lookup_in_table(candidates, MODEL_PRICING)
    if found is not None:
        return found

    pi_table = _load_pi_fallback_pricing()
    if pi_table:
        found = _lookup_in_table(candidates, pi_table)
        if found is not None:
            return found

    return None


def _get_token_count(tokens: Any, key: str) -> int:
    if isinstance(tokens, dict):
        val = tokens.get(key, 0)
    else:
        val = getattr(tokens, key, 0)
    if isinstance(val, bool) or val is None:
        return 0
    if isinstance(val, int):
        return max(0, val)
    if isinstance(val, float) and math.isfinite(val):
        return max(0, int(val))
    try:
        f = float(str(val).strip())
        return max(0, int(f)) if math.isfinite(f) else 0
    except ValueError:
        return 0


def estimate_cost(
    model: str,
    tokens: Any,
    override_paths: Optional[list[str]] = None,
    gemini_pricing_path: Optional[Path] = None,
) -> Optional[float]:
    """Estimate USD cost for a model and TokenUsage/dict.

    Returns None when model pricing is unknown (never returns 0.0 for unknown models).
    """
    rates = lookup_rates(
        model,
        override_paths=override_paths,
        gemini_pricing_path=gemini_pricing_path,
    )
    if rates is None:
        return None

    in_tok = _get_token_count(tokens, "input")
    out_tok = _get_token_count(tokens, "output")
    cr_tok = _get_token_count(tokens, "cache_read")
    cw_tok = _get_token_count(tokens, "cache_write")

    return (
        in_tok * rates.get("input", 0.0)
        + out_tok * rates.get("output", 0.0)
        + cr_tok * rates.get("cache_read", 0.0)
        + cw_tok * rates.get("cache_write", 0.0)
    ) / 1_000_000.0
