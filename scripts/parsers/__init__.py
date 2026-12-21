"""Shared data contract, helpers, and parser registry for agent session parsers."""

from __future__ import annotations

import math
import os
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable, Optional

_FRAC_RE = re.compile(r"\.(\d+)")


@dataclass
class TokenUsage:
    input: int = 0          # UNCACHED input tokens only
    output: int = 0         # output tokens
    cache_read: int = 0     # cache read tokens
    cache_write: int = 0    # cache creation / write tokens
    reasoning: int = 0      # reasoning/thinking tokens (informational; NOT added to total)

    @property
    def total(self) -> int:
        return self.input + self.output + self.cache_read + self.cache_write

    def add(self, other: "TokenUsage") -> None:
        self.input += other.input
        self.output += other.output
        self.cache_read += other.cache_read
        self.cache_write += other.cache_write
        self.reasoning += other.reasoning

    def to_dict(self) -> dict:
        return {
            "input": self.input,
            "output": self.output,
            "cache_read": self.cache_read,
            "cache_write": self.cache_write,
            "reasoning": self.reasoning,
            "total": self.total,
        }


@dataclass
class ModelUsage:
    model: str
    calls: int = 0
    tokens: TokenUsage = field(default_factory=TokenUsage)
    reported_cost_usd: float = 0.0
    has_reported_cost: bool = False
    cost_usd: Optional[float] = None
    cost_source: str = "unknown"  # "reported" | "estimated" | "mixed" | "unknown"
    provider: Optional[str] = None
    extra: dict = field(default_factory=dict)

    def to_dict(self) -> dict:
        return {
            "model": self.model,
            "provider": self.provider,
            "calls": self.calls,
            "tokens": self.tokens.to_dict(),
            "cost_usd": round(self.cost_usd, 6) if self.cost_usd is not None else None,
            "cost_source": self.cost_source,
            "reported_cost_usd": round(self.reported_cost_usd, 6) if self.has_reported_cost else None,
            "extra": self.extra,
        }


@dataclass
class SessionAnalysis:
    harness: str
    session_files: list[str]
    by_model: dict[str, ModelUsage]
    start_time: Optional[str]  # ISO-8601 UTC string (YYYY-MM-DDTHH:MM:SS.sssZ)
    end_time: Optional[str]    # ISO-8601 UTC string
    extra: dict = field(default_factory=dict)


def normalize_path(p: str) -> str:
    return os.path.realpath(os.path.expanduser(p)).rstrip("/") or "/"


def build_target_set(target_paths: list[str]) -> set[str]:
    targets: set[str] = set()
    for p in target_paths:
        if not p:
            continue
        expanded = os.path.expanduser(p)
        targets.add(os.path.realpath(expanded).rstrip("/") or "/")
        targets.add(os.path.abspath(expanded).rstrip("/") or "/")
    return targets


def paths_match(candidate: Optional[str], targets: set[str]) -> bool:
    if not candidate or not targets:
        return False
    expanded = os.path.expanduser(candidate)
    raw_norm = expanded.rstrip("/") or "/"
    abs_norm = os.path.abspath(expanded).rstrip("/") or "/"
    real_norm = os.path.realpath(expanded).rstrip("/") or "/"
    return raw_norm in targets or abs_norm in targets or real_norm in targets


def _normalize_frac_seconds(match: re.Match[str]) -> str:
    frac = match.group(1)
    if len(frac) > 6:
        frac = frac[:6]
    elif len(frac) < 6:
        frac = frac.ljust(6, "0")
    return f".{frac}"


def parse_timestamp(value: Any) -> Optional[datetime]:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        v = float(value)
        if not math.isfinite(v):
            return None
        if abs(v) > 1e11:
            v /= 1000.0
        try:
            return datetime.fromtimestamp(v, tz=timezone.utc)
        except (OverflowError, OSError, ValueError):
            return None
    if isinstance(value, str):
        s = value.strip()
        if not s:
            return None
        if s.endswith(("Z", "z")):
            s = s[:-1] + "+00:00"
        # Normalize fractional seconds to exactly 6 digits for Python 3.10 compatibility
        s = _FRAC_RE.sub(_normalize_frac_seconds, s, count=1)
        try:
            dt = datetime.fromisoformat(s)
        except ValueError:
            return None
        if dt.tzinfo is None:
            return dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    return None


def format_iso_utc(dt: Optional[datetime]) -> Optional[str]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    else:
        dt = dt.astimezone(timezone.utc)
    ms = dt.microsecond // 1000
    return f"{dt.strftime('%Y-%m-%dT%H:%M:%S')}.{ms:03d}Z"


def safe_int(val: Any) -> int:
    if val is None or isinstance(val, bool):
        return 0
    if isinstance(val, int):
        return max(0, val)
    if isinstance(val, float):
        if not math.isfinite(val):
            return 0
        return max(0, int(val))
    if isinstance(val, str):
        s = val.strip()
        if not s:
            return 0
        try:
            return max(0, int(s))
        except ValueError:
            try:
                f = float(s)
                return max(0, int(f)) if math.isfinite(f) else 0
            except ValueError:
                return 0
    return 0


def safe_float(val: Any) -> Optional[float]:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        f = float(val)
        return f if math.isfinite(f) else None
    if isinstance(val, str):
        s = val.strip()
        if not s:
            return None
        try:
            f = float(s)
            return f if math.isfinite(f) else None
        except ValueError:
            return None
    return None


def update_time_bounds(bounds: list[Optional[datetime]], dt: Optional[datetime]) -> None:
    if dt is None:
        return
    if bounds[0] is None or dt < bounds[0]:
        bounds[0] = dt
    if bounds[1] is None or dt > bounds[1]:
        bounds[1] = dt


def finalize_analysis(analysis: SessionAnalysis) -> SessionAnalysis:
    try:
        from ..pricing import estimate_cost
    except ImportError:
        from pricing import estimate_cost

    for mu in analysis.by_model.values():
        if mu.has_reported_cost and mu.reported_cost_usd > 0:
            if mu.extra.get("partial_reported_cost"):
                mu.cost_source = "mixed"
                est_unreported = safe_float(mu.extra.get("estimated_unreported_cost_usd"))
                if est_unreported is not None:
                    mu.cost_usd = mu.reported_cost_usd + est_unreported
                else:
                    mu.cost_usd = mu.reported_cost_usd
            else:
                mu.cost_usd = mu.reported_cost_usd
                mu.cost_source = "reported"
        else:
            est = estimate_cost(mu.model, mu.tokens)
            if est is not None:
                mu.cost_usd = est
                mu.cost_source = "estimated"
            elif mu.has_reported_cost and mu.tokens.total == 0:
                mu.cost_usd = 0.0
                mu.cost_source = "reported"
            else:
                mu.cost_usd = None
                mu.cost_source = "unknown"

    return analysis


ParserFunc = Callable[[list[str], Optional[str], Optional[str]], SessionAnalysis]


def get_parser(harness: str) -> ParserFunc:
    if harness == "claude-code":
        from .claude_code import parse as fn
        return fn
    if harness == "codex":
        from .codex import parse as fn
        return fn
    if harness == "pi-coding-agent":
        from .pi_agent import parse as fn
        return fn
    if harness == "copilot-cli":
        from .copilot_cli import parse as fn
        return fn
    if harness == "opencode":
        from .opencode import parse as fn
        return fn
    if harness == "antigravity-cli":
        from .antigravity_cli import parse as fn
        return fn
    from .generic import parse as fn
    return fn
