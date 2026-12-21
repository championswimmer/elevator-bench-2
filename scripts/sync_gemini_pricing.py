#!/usr/bin/env python3
"""Fetch and parse official Google Gemini Developer API pricing into JSON."""

from __future__ import annotations

import argparse
import html
import json
import re
import sys
import urllib.request
from datetime import date, datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Optional

GEMINI_PRICING_URL = "https://ai.google.dev/gemini-api/docs/pricing.md.txt"
DEFAULT_OUTPUT_PATH = Path(__file__).resolve().parent / "gemini_pricing.json"

# Google's documented effective date when Gemini 4 cache writes start costing 1.25x input.
_GEMINI_4_CACHE_WRITE_DATE = date(2027, 1, 12)
_GEMINI_4_MODELS = {
    "gemini-4-carbon",
    "gemini-4-neon",
    "gemini-helium",
    "gemini-4-helium",
    "gemini-4-hydrogen",
}

_MODEL_ID_RE = re.compile(r"`(gemini-[a-z0-9._-]+)`")
_TABLE_RE = re.compile(r"<table\b[^>]*>.*?</table>", re.IGNORECASE | re.DOTALL)
_USD_RE = re.compile(r"\$\s*([0-9]+(?:\.[0-9]+)?)")
_THROUGH_DATE_RE = re.compile(
    r"through\s+([A-Za-z]+\s+\d{1,2},\s+\d{4})",
    re.IGNORECASE,
)
_STARTING_DATE_RE = re.compile(
    r"starting\s+([A-Za-z]+\s+\d{1,2},\s+\d{4})",
    re.IGNORECASE,
)
_EXCLUDED_CLAUSE_RE = re.compile(
    r"(?:storage\s+price|per\s+hour|/\s*hour|per\s+image|per\s+song|per\s+frame|"
    r"per\s+10s\s+audio|/\s*min\b|per\s+minute|\bper\s+\d*(?:\.\d+)?k\s+(?:resolution\s+)?image|"
    r"\(\s*images?\s*\)|\(\s*audio\s*\)|\(\s*video\s*\)|audio\s*/\s*video)",
    re.IGNORECASE,
)
_OVER_200K_RE = re.compile(r">\s*200k", re.IGNORECASE)
_UNDER_200K_RE = re.compile(r"(?:<=|≤)\s*200k", re.IGNORECASE)
_TEXT_HINT_RE = re.compile(r"\btext\b", re.IGNORECASE)


class _HTMLTableParser(HTMLParser):
    """Minimal stdlib HTML table parser that preserves '<=' text."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.rows: list[list[str]] = []
        self._in_row = False
        self._in_cell = False
        self._current_row: list[str] = []
        self._current_cell: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, Optional[str]]]) -> None:
        t = tag.lower()
        if t == "tr":
            self._in_row = True
            self._current_row = []
        elif t in ("th", "td") and self._in_row:
            self._in_cell = True
            self._current_cell = []
        elif t == "br" and self._in_cell:
            self._current_cell.append("\n")

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in ("th", "td") and self._in_cell:
            self._in_cell = False
            raw = "".join(self._current_cell)
            lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in raw.splitlines()]
            text = "\n".join(ln for ln in lines if ln)
            self._current_row.append(html.unescape(text))
        elif t == "tr" and self._in_row:
            self._in_row = False
            if self._current_row:
                self.rows.append(self._current_row)

    def handle_data(self, data: str) -> None:
        if self._in_cell:
            self._current_cell.append(data)


def _parse_html_table(table_html: str) -> list[list[str]]:
    parser = _HTMLTableParser()
    parser.feed(table_html)
    parser.close()
    return parser.rows


def _parse_english_date(value: str) -> Optional[date]:
    cleaned = re.sub(r"\s+", " ", value.strip())
    for fmt in ("%B %d, %Y", "%b %d, %Y"):
        try:
            return datetime.strptime(cleaned, fmt).date()
        except ValueError:
            continue
    return None


def _split_clauses(cell_text: str) -> list[str]:
    """Split a table cell into individual pricing clauses."""
    normalized = cell_text.replace("\\\\", "\n")
    # Also break before another "$<amount>" that follows a period/space or modality tag.
    normalized = re.sub(r"(?<=\.)\s+(?=\$)", "\n", normalized)
    normalized = re.sub(r"(?<=\))\s+(?=\$)", "\n", normalized)
    raw_parts = [p.strip() for p in normalized.splitlines() if p.strip()]
    clauses: list[str] = []
    for part in raw_parts:
        # Handle inline modality entries like "$0.50 (text) $3.00 (audio / video)".
        subparts = re.split(r"(?<=\S)\s+(?=\$[0-9])", part)
        for sp in subparts:
            sp = sp.strip()
            if sp:
                clauses.append(sp)
    return clauses


def _extract_usd_per_1m(
    cell_text: str,
    as_of: date,
    is_cache: bool = False,
) -> Optional[float]:
    """Extract a single USD-per-1M text token rate from a table cell."""
    if not cell_text or not cell_text.strip():
        return None
    low = cell_text.strip().lower()
    if "not available" in low or "not applicable" in low or "0 output tokens" in low:
        return None

    clauses = _split_clauses(cell_text)
    if not clauses:
        return None

    # Keep only clauses that contain a USD price and don't describe excluded modalities/storage.
    priced_clauses: list[tuple[str, float]] = []
    for clause in clauses:
        if _EXCLUDED_CLAUSE_RE.search(clause):
            continue
        m = _USD_RE.search(clause)
        if not m:
            continue
        # Ignore non-token unit clauses when they don't carry a token rate.
        if re.search(r"per\s+song|per\s+request|per\s+query", clause, re.IGNORECASE):
            continue
        priced_clauses.append((clause, float(m.group(1))))

    if not priced_clauses:
        return None

    # Filter by date windows ("through <date>" / "starting <date>") when present.
    has_date_gates = any(
        _THROUGH_DATE_RE.search(c) or _STARTING_DATE_RE.search(c)
        for c, _ in priced_clauses
    )
    if has_date_gates:
        date_matched: list[tuple[str, float]] = []
        for clause, rate in priced_clauses:
            through_m = _THROUGH_DATE_RE.search(clause)
            starting_m = _STARTING_DATE_RE.search(clause)
            ok = True
            if through_m:
                d_end = _parse_english_date(through_m.group(1))
                if d_end is not None and as_of > d_end:
                    ok = False
            if starting_m:
                d_start = _parse_english_date(starting_m.group(1))
                if d_start is not None and as_of < d_start:
                    ok = False
            if ok:
                date_matched.append((clause, rate))
        if date_matched:
            priced_clauses = date_matched

    # Prefer explicit text-labeled clauses when multiple modalities appear (though audio/video/image were filtered).
    text_clauses = [(c, r) for c, r in priced_clauses if _TEXT_HINT_RE.search(c)]
    if text_clauses:
        priced_clauses = text_clauses

    # Prefer base prompt-size tier (<= 200k) over > 200k.
    under_200k = [(c, r) for c, r in priced_clauses if _UNDER_200K_RE.search(c)]
    if under_200k:
        return under_200k[0][1]

    non_over_200k = [(c, r) for c, r in priced_clauses if not _OVER_200K_RE.search(c)]
    if non_over_200k:
        return non_over_200k[0][1]

    # Cache reads must not accidentally fall back to a >200k-only rate when missing.
    if is_cache:
        return None
    return priced_clauses[0][1]


def _find_standard_table(section: str) -> Optional[str]:
    """Return the Standard pricing HTML table for a markdown section."""
    std_match = re.search(r"(?m)^\s*Standard\s*$", section)
    search_text = section[std_match.end():] if std_match else section
    table_match = _TABLE_RE.search(search_text)
    if table_match:
        return table_match.group(0)
    if std_match:
        fallback_match = _TABLE_RE.search(section)
        return fallback_match.group(0) if fallback_match else None
    return None


def _is_non_text_model_id(model_id: str) -> bool:
    """Skip specialized non-text/embedding/decision/TTS/image/transcribe model IDs."""
    return bool(
        re.search(
            r"(?:-tts\b|-image\b|-embedding\b|^gemini-embedding|^gemini-decision|"
            r"-transcribe\b|-live-translate\b|nano-banana)",
            model_id,
            re.IGNORECASE,
        )
    )


def fetch_gemini_pricing_markdown(
    url: str = GEMINI_PRICING_URL,
    timeout: int = 20,
) -> str:
    """Download the official Gemini Developer API pricing markdown document."""
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "elevator-bench-2-pricing-sync/1.0"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8")


def parse_gemini_pricing_markdown(
    markdown: str,
    as_of: Optional[date] = None,
) -> dict[str, dict[str, float]]:
    """Parse Gemini API text token rates (USD per 1M tokens) from pricing markdown."""
    effective_date = as_of or date.today()
    models: dict[str, dict[str, float]] = {}

    sections = re.split(r"(?m)^## ", markdown)
    for sec in sections[1:]:
        lines = sec.splitlines()
        if not lines:
            continue

        header_chunk = "\n".join(lines[:15])
        model_ids = list(dict.fromkeys(_MODEL_ID_RE.findall(header_chunk)))
        model_ids = [mid.lower() for mid in model_ids if not _is_non_text_model_id(mid)]
        if not model_ids:
            continue

        table_html = _find_standard_table(sec)
        if not table_html:
            continue

        rows = _parse_html_table(table_html)
        if len(rows) < 2:
            continue

        header_row = rows[0]
        paid_col_idx: Optional[int] = None
        for idx, col in enumerate(header_row):
            if "paid" in col.lower() and "per 1m tokens" in col.lower():
                paid_col_idx = idx
                break
        if paid_col_idx is None:
            continue

        input_cell: Optional[str] = None
        output_cell: Optional[str] = None
        cache_cell: Optional[str] = None

        for row in rows[1:]:
            if len(row) <= paid_col_idx:
                continue
            feature = re.sub(r"\s+", " ", row[0]).strip().lower()
            value = row[paid_col_idx]
            if feature.startswith("input price") or feature.startswith("text input price"):
                if input_cell is None:
                    input_cell = value
            elif feature.startswith("output price"):
                if output_cell is None:
                    output_cell = value
            elif feature.startswith("context caching price"):
                if cache_cell is None:
                    cache_cell = value

        if input_cell is None or output_cell is None:
            continue

        input_rate = _extract_usd_per_1m(input_cell, effective_date, is_cache=False)
        output_rate = _extract_usd_per_1m(output_cell, effective_date, is_cache=False)
        if input_rate is None or output_rate is None:
            continue

        cache_read_rate = (
            _extract_usd_per_1m(cache_cell, effective_date, is_cache=True)
            if cache_cell is not None
            else None
        )
        if cache_read_rate is None:
            cache_read_rate = 0.0

        for mid in model_ids:
            cache_write_rate = 0.0
            if mid in _GEMINI_4_MODELS and effective_date >= _GEMINI_4_CACHE_WRITE_DATE:
                cache_write_rate = round(input_rate * 1.25, 6)

            rates = {
                "input": round(input_rate, 6),
                "output": round(output_rate, 6),
                "cache_read": round(cache_read_rate, 6),
                "cache_write": cache_write_rate,
            }
            models[mid] = rates

    # Emit convenient aliases without overwriting official entries.
    aliases: dict[str, dict[str, float]] = {}
    for mid, rates in models.items():
        if mid.endswith("-preview"):
            base_alias = mid[: -len("-preview")]
            if base_alias and base_alias not in models and base_alias not in aliases:
                aliases[base_alias] = dict(rates)
    if "gemini-helium" in models and "gemini-4-helium" not in models:
        aliases["gemini-4-helium"] = dict(models["gemini-helium"])
    models.update(aliases)

    return dict(sorted(models.items()))


def sync_gemini_pricing(
    url: str = GEMINI_PRICING_URL,
    output_path: Path = DEFAULT_OUTPUT_PATH,
    as_of: Optional[date] = None,
    input_file: Optional[Path] = None,
) -> dict[str, Any]:
    """Fetch/read Google Gemini pricing docs, parse rates, and write JSON table."""
    effective_date = as_of or date.today()
    if input_file is not None:
        markdown = input_file.read_text(encoding="utf-8")
        source = str(input_file)
    else:
        markdown = fetch_gemini_pricing_markdown(url=url)
        source = url

    models = parse_gemini_pricing_markdown(markdown, as_of=effective_date)
    if not models:
        raise ValueError(f"No Gemini model pricing entries parsed from {source}.")

    payload: dict[str, Any] = {
        "source": source,
        "fetched_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z",
        "as_of": effective_date.isoformat(),
        "models": models,
    }

    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=2, sort_keys=True)
        fh.write("\n")

    return payload


def _build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Sync official Google Gemini API pricing into scripts/gemini_pricing.json."
    )
    parser.add_argument(
        "--url",
        default=GEMINI_PRICING_URL,
        help=f"Source pricing markdown URL (default: {GEMINI_PRICING_URL}).",
    )
    parser.add_argument(
        "--input-file",
        default=None,
        help="Read pricing markdown from a local file instead of downloading.",
    )
    parser.add_argument(
        "--output",
        default=str(DEFAULT_OUTPUT_PATH),
        help=f"Destination JSON file (default: {DEFAULT_OUTPUT_PATH}).",
    )
    parser.add_argument(
        "--as-of",
        default=None,
        help="Effective date YYYY-MM-DD for date-gated pricing (default: today).",
    )
    parser.add_argument(
        "--quiet",
        action="store_true",
        help="Suppress summary output.",
    )
    return parser


def main(argv: Optional[list[str]] = None) -> int:
    args = _build_arg_parser().parse_args(argv)
    effective_date: Optional[date] = None
    if args.as_of:
        try:
            effective_date = date.fromisoformat(args.as_of)
        except ValueError:
            print(f"Error: invalid --as-of date '{args.as_of}', expected YYYY-MM-DD.", file=sys.stderr)
            return 2

    input_path = Path(args.input_file).expanduser() if args.input_file else None
    output_path = Path(args.output).expanduser()

    try:
        payload = sync_gemini_pricing(
            url=args.url,
            output_path=output_path,
            as_of=effective_date,
            input_file=input_path,
        )
    except Exception as exc:
        print(f"Error syncing Gemini pricing: {exc}", file=sys.stderr)
        return 1

    if not args.quiet:
        print(
            f"Synced {len(payload['models'])} Gemini models (as_of={payload['as_of']}) "
            f"to {output_path}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
