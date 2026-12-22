#!/usr/bin/env python3
"""Build every benchmark run and assemble the GitHub Pages site."""

from __future__ import annotations

import argparse
import html
import json
import shutil
import subprocess
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent


def _text(value: Any, fallback: str = "—") -> str:
    if value is None or value == "":
        return fallback
    return str(value)


def _format_number(value: Any) -> str:
    if not isinstance(value, (int, float)):
        return "—"
    if value >= 1_000_000_000:
        return f"{value / 1_000_000_000:.2f}B"
    if value >= 1_000_000:
        return f"{value / 1_000_000:.2f}M"
    if value >= 1_000:
        return f"{value / 1_000:.1f}K"
    return f"{value:,}"


def _format_cost(value: Any) -> str:
    return f"${value:.4f}" if isinstance(value, (int, float)) else "—"


def _sort_number(value: Any) -> str:
    return str(value) if isinstance(value, (int, float)) else ""


def _format_loc(value: Any) -> str:
    return f"{value:,}" if isinstance(value, (int, float)) else "—"


def _run_details(run_dir: Path) -> dict[str, Any]:
    data_path = run_dir / "data.json"
    if not data_path.is_file():
        raise FileNotFoundError(f"Missing metadata: {data_path}")

    try:
        data = json.loads(data_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise ValueError(f"Invalid JSON in {data_path}: {exc}") from exc

    analysis = data.get("analysis") or {}
    timing = analysis.get("timing") or {}
    tokens = analysis.get("tokens") or {}
    cost = analysis.get("cost") or {}
    models = analysis.get("models_used") or []
    by_model = analysis.get("by_model") or {}
    source = analysis.get("source") or {}
    source_total = source.get("total") or {}

    model_details = []
    if isinstance(by_model, dict):
        for model_name, values in sorted(by_model.items()):
            if not isinstance(values, dict):
                continue
            model_tokens = (values.get("tokens") or {}).get("total")
            model_cost = values.get("cost_usd")
            model_details.append(
                {
                    "name": _text(values.get("model"), model_name),
                    "calls": _format_number(values.get("calls")),
                    "cost": _format_cost(model_cost),
                    "tokens": _format_number(model_tokens),
                }
            )

    return {
        "id": run_dir.name,
        "created_at": _text(data.get("created_at")),
        "prompt": _text((data.get("prompt") or {}).get("type")),
        "harness": _text(data.get("harness", analysis.get("harness"))),
        "models": ", ".join(models) if isinstance(models, list) and models else "—",
        "cost": _format_cost(cost.get("total_usd")),
        "cost_sort": _sort_number(cost.get("total_usd")),
        "tokens": _format_number(tokens.get("total")),
        "tokens_sort": _sort_number(tokens.get("total")),
        "loc": _format_loc(source_total.get("lines")),
        "loc_sort": _sort_number(source_total.get("lines")),
        "duration": _text(timing.get("duration_human")),
        "duration_sort": _sort_number(timing.get("duration_seconds")),
        "model_details": model_details,
    }


def _build_run(run_dir: Path) -> Path:
    entrypoint = run_dir / "index.html"
    if not entrypoint.is_file():
        raise FileNotFoundError(f"Missing Bun entrypoint: {entrypoint}")

    dist_dir = run_dir / "dist"
    if dist_dir.exists():
        shutil.rmtree(dist_dir)

    subprocess.run(
        ["bun", "build", "./index.html", "--outdir", "./dist"],
        cwd=run_dir,
        check=True,
    )
    if not (dist_dir / "index.html").is_file():
        raise RuntimeError(f"Bun did not produce {dist_dir / 'index.html'}")
    return dist_dir


def _render_rows(run: dict[str, Any]) -> str:
    run_id = html.escape(run["id"], quote=True)
    model_rows = "\n".join(
        f"""        <tr class="model-detail-row" data-parent-id="{run_id}" hidden>
          <td><span class="detail-prefix">↳ Model</span></td>
          <td><span class="detail-stat">{html.escape(model["calls"])}</span> calls</td>
          <td></td>
          <td></td>
          <td class="model-name">{html.escape(model["name"])}</td>
          <td class="number">{html.escape(model["cost"])}</td>
          <td class="number">{html.escape(model["tokens"])}</td>
          <td></td>
          <td></td>
        </tr>"""
        for model in run["model_details"]
    )
    if not model_rows:
        model_rows = f"""        <tr class="model-detail-row" data-parent-id="{run_id}" hidden>
          <td class="detail-empty" colspan="9">No per-model analysis is available for this run.</td>
        </tr>"""

    return f"""        <tr class="run-row" tabindex="0" data-run-row data-run-id="{run_id}" aria-expanded="false">
          <td data-sort-value="{html.escape(run["id"], quote=True)}"><a class="run-link" href="./runs/{html.escape(run["id"], quote=True)}/dist/"><i class="bi bi-box-arrow-up-right" aria-hidden="true"></i><span>{html.escape(run["id"])}</span></a></td>
          <td data-sort-value="{html.escape(run["created_at"], quote=True)}">{html.escape(run["created_at"])}</td>
          <td data-sort-value="{html.escape(run["prompt"], quote=True)}">{html.escape(run["prompt"])}</td>
          <td data-sort-value="{html.escape(run["harness"], quote=True)}">{html.escape(run["harness"])}</td>
          <td data-sort-value="{html.escape(run["models"], quote=True)}">{html.escape(run["models"])}</td>
          <td class="number" data-sort-value="{html.escape(run["cost_sort"], quote=True)}">{html.escape(run["cost"])}</td>
          <td class="number" data-sort-value="{html.escape(run["tokens_sort"], quote=True)}">{html.escape(run["tokens"])}</td>
          <td class="number" data-sort-value="{html.escape(run["loc_sort"], quote=True)}">{html.escape(run["loc"])}</td>
          <td class="number" data-sort-value="{html.escape(run["duration_sort"], quote=True)}"><span class="duration-content"><span>{html.escape(run["duration"])}</span><i class="bi bi-chevron-right expand-chevron" aria-hidden="true"></i></span></td>
        </tr>
{model_rows}"""


def _render_index(runs: list[dict[str, Any]]) -> str:
    rows = "\n".join(_render_rows(run) for run in runs)

    return f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Elevator Bench Runs</title>
  <style>
    @import url("https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.3/font/bootstrap-icons.min.css");
    :root {{ color-scheme: dark; font-family: Inter, ui-sans-serif, system-ui, sans-serif; }}
    * {{ box-sizing: border-box; }}
    body {{ margin: 0; min-height: 100vh; background: #0b1018; color: #e8edf5; }}
    main {{ width: min(1400px, 100%); margin: 0 auto; padding: 48px 24px; }}
    h1 {{ margin: 0; font-size: clamp(2rem, 5vw, 4rem); letter-spacing: -.05em; }}
    .lede {{ color: #97a3b6; margin: 10px 0 32px; }}
    .table-wrap {{ overflow-x: auto; border: 1px solid #283244; border-radius: 14px; background: #111824; }}
    table {{ width: 100%; border-collapse: collapse; min-width: 1150px; }}
    th, td {{ padding: 14px 16px; border-bottom: 1px solid #283244; text-align: left; }}
    th {{ color: #9aa7ba; font-size: .75rem; letter-spacing: .08em; text-transform: uppercase; background: #0e1520; }}
    .sort-button {{ display: flex; align-items: center; gap: 8px; width: 100%; margin: 0; padding: 0; border: 0; color: inherit; font: inherit; letter-spacing: inherit; text-transform: inherit; background: transparent; cursor: pointer; }}
    .number .sort-button {{ justify-content: flex-end; }}
    .sort-button:hover, .sort-button:focus-visible {{ color: #f6c85f; outline: none; }}
    .sort-indicator {{ width: 1em; color: #526077; text-align: center; }}
    th[aria-sort]:not([aria-sort="none"]) .sort-indicator {{ color: #f6c85f; }}
    .run-row {{ cursor: pointer; transition: background .15s ease; }}
    .run-row:hover, .run-row:focus {{ outline: none; background: #1a2434; }}
    .run-row[aria-expanded="true"] {{ background: #192334; }}
    tbody tr:last-child td {{ border-bottom: 0; }}
    .model-detail-row {{ background: #0e1520; color: #aeb8c8; }}
    .model-detail-row td {{ padding-top: 10px; padding-bottom: 10px; font-size: .86rem; }}
    .detail-prefix {{ color: #708096; }}
    .detail-stat {{ color: #e8edf5; font-variant-numeric: tabular-nums; }}
    .model-name {{ color: #dce5f2; font-family: ui-monospace, SFMono-Regular, monospace; }}
    .detail-empty {{ padding-left: 32px; color: #7f8da2; }}
    a {{ color: #f6c85f; text-decoration: none; font-family: ui-monospace, SFMono-Regular, monospace; }}
    .run-link {{ display: inline-flex; align-items: center; gap: 8px; }}
    .run-link .bi {{ font-size: .9em; }}
    .number {{ text-align: right; font-variant-numeric: tabular-nums; }}
    .duration-content {{ display: inline-flex; align-items: center; justify-content: flex-end; gap: 12px; width: 100%; }}
    .expand-chevron {{ color: #708096; font-size: .8rem; transition: transform .15s ease, color .15s ease; }}
    .run-row:hover .expand-chevron, .run-row:focus .expand-chevron {{ color: #f6c85f; }}
    .run-row[aria-expanded="true"] .expand-chevron {{ color: #f6c85f; transform: rotate(90deg); }}
    .empty {{ padding: 24px; color: #97a3b6; }}
  </style>
</head>
<body>
  <main>
    <p class="lede">ELEVATOR-BENCH-2 / BENCHMARK RESULTS</p>
    <h1>Run gallery</h1>
    <p class="lede">{len(runs)} benchmark run{"s" if len(runs) != 1 else ""}. Click a UUID to open the simulator, or click its row for the per-model breakdown.</p>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th scope="col" aria-sort="none"><button class="sort-button" type="button">Run <span class="sort-indicator" aria-hidden="true">↕</span></button></th>
            <th scope="col" aria-sort="descending"><button class="sort-button" type="button">Created <span class="sort-indicator" aria-hidden="true">↓</span></button></th>
            <th scope="col" aria-sort="none"><button class="sort-button" type="button">Prompt <span class="sort-indicator" aria-hidden="true">↕</span></button></th>
            <th scope="col" aria-sort="none"><button class="sort-button" type="button">Tool <span class="sort-indicator" aria-hidden="true">↕</span></button></th>
            <th scope="col" aria-sort="none"><button class="sort-button" type="button">Model(s) <span class="sort-indicator" aria-hidden="true">↕</span></button></th>
            <th scope="col" class="number" data-sort-type="number" aria-sort="none"><button class="sort-button" type="button">Total cost <span class="sort-indicator" aria-hidden="true">↕</span></button></th>
            <th scope="col" class="number" data-sort-type="number" aria-sort="none"><button class="sort-button" type="button">Total tokens <span class="sort-indicator" aria-hidden="true">↕</span></button></th>
            <th scope="col" class="number" data-sort-type="number" aria-sort="none"><button class="sort-button" type="button">LOC <span class="sort-indicator" aria-hidden="true">↕</span></button></th>
            <th scope="col" class="number" data-sort-type="number" aria-sort="none"><button class="sort-button" type="button">Time taken <span class="sort-indicator" aria-hidden="true">↕</span></button></th>
          </tr>
        </thead>
        <tbody>
{rows or '          <tr><td class="empty" colspan="9">No runs available.</td></tr>'}
        </tbody>
      </table>
    </div>
  </main>
  <script>
    const table = document.querySelector("table");
    const tbody = table.tBodies[0];
    for (const button of table.querySelectorAll(".sort-button")) {{
      button.addEventListener("click", () => {{
        const header = button.closest("th");
        const column = Array.from(header.parentElement.children).indexOf(header);
        const direction = header.getAttribute("aria-sort") === "ascending" ? "descending" : "ascending";
        const numeric = header.dataset.sortType === "number";

        const rows = Array.from(tbody.querySelectorAll("[data-run-row]"));
        const detailRows = Array.from(tbody.querySelectorAll(".model-detail-row"));
        rows.sort((left, right) => {{
          const leftValue = left.cells[column].dataset.sortValue;
          const rightValue = right.cells[column].dataset.sortValue;
          if (!leftValue) return rightValue ? 1 : 0;
          if (!rightValue) return -1;
          const comparison = numeric
            ? Number(leftValue) - Number(rightValue)
            : leftValue.localeCompare(rightValue, undefined, {{ numeric: true, sensitivity: "base" }});
          return direction === "ascending" ? comparison : -comparison;
        }});
        for (const row of rows) {{
          tbody.append(row);
          tbody.append(...detailRows.filter(detail => detail.dataset.parentId === row.dataset.runId));
        }}

        for (const otherHeader of table.tHead.rows[0].cells) {{
          otherHeader.setAttribute("aria-sort", "none");
          otherHeader.querySelector(".sort-indicator").textContent = "↕";
        }}
        header.setAttribute("aria-sort", direction);
        button.querySelector(".sort-indicator").textContent = direction === "ascending" ? "↑" : "↓";
      }});
    }}

    for (const row of document.querySelectorAll("[data-run-row]")) {{
      const toggle = () => {{
        const expanded = row.getAttribute("aria-expanded") === "true";
        row.setAttribute("aria-expanded", String(!expanded));
        for (const detail of tbody.querySelectorAll(`.model-detail-row[data-parent-id="${{row.dataset.runId}}"]`)) {{
          detail.hidden = expanded;
        }}
      }};
      row.addEventListener("click", (event) => {{
        if (!event.target.closest("a")) toggle();
      }});
      row.addEventListener("keydown", (event) => {{
        if (event.target.closest("a")) return;
        if (event.key === "Enter" || event.key === " ") {{
          event.preventDefault();
          toggle();
        }}
      }});
    }}
  </script>
</body>
</html>
"""


def build_site(runs_dir: Path, output_dir: Path) -> None:
    if not runs_dir.is_dir():
        raise FileNotFoundError(f"Runs directory not found: {runs_dir}")

    if output_dir.exists():
        shutil.rmtree(output_dir)
    output_dir.mkdir(parents=True)
    (output_dir / ".nojekyll").touch()

    run_details: list[dict[str, Any]] = []
    run_dirs = sorted(path for path in runs_dir.iterdir() if path.is_dir() and not path.name.startswith("."))
    for run_dir in run_dirs:
        details = _run_details(run_dir)
        dist_dir = _build_run(run_dir)
        published_dist = output_dir / "runs" / details["id"] / "dist"
        published_dist.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(dist_dir, published_dist)
        run_details.append(details)

    run_details.sort(key=lambda run: run["created_at"], reverse=True)
    (output_dir / "index.html").write_text(_render_index(run_details), encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runs-dir", type=Path, default=REPO_ROOT / "runs")
    parser.add_argument("--output-dir", type=Path, default=REPO_ROOT / "_site")
    args = parser.parse_args()

    build_site(args.runs_dir.resolve(), args.output_dir.resolve())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
