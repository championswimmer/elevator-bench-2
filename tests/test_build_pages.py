"""Tests for GitHub Pages site generation."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = REPO_ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import build_pages  # noqa: E402


class TestBuildPages(unittest.TestCase):
    def test_build_site_publishes_only_dist_and_clickable_summary(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            runs_dir = root / "runs"
            run_dir = runs_dir / "run-1"
            run_dir.mkdir(parents=True)
            (run_dir / "index.html").write_text("<p>source</p>", encoding="utf-8")
            (run_dir / "secret.ts").write_text("export const secret = 1;", encoding="utf-8")
            (run_dir / "data.json").write_text(
                json.dumps(
                    {
                        "id": "run-1",
                        "created_at": "2026-12-21T03:30:45.581Z",
                        "prompt": {"type": "abstract"},
                        "harness": "copilot-cli",
                        "analysis": {
                            "models_used": ["mai-code-2"],
                            "timing": {
                                "duration_human": "6m 40s",
                                "duration_seconds": 400.0,
                            },
                            "tokens": {"total": 1_300_206},
                            "cost": {"total_usd": 0.142459},
                            "source": {
                                "total": {
                                    "files": 7,
                                    "lines": 1739,
                                }
                            },
                            "by_model": {
                                "mai-code-2": {
                                    "model": "mai-code-2",
                                    "calls": 28,
                                    "tokens": {"total": 1_300_206},
                                    "cost_usd": 0.142459,
                                },
                                "mai-review": {
                                    "model": "mai-review",
                                    "calls": 4,
                                    "tokens": {"total": 52_000},
                                    "cost_usd": 0.01,
                                },
                            },
                        },
                    }
                ),
                encoding="utf-8",
            )
            output_dir = root / "_site"

            def fake_bun(command: list[str], cwd: Path, check: bool) -> None:
                self.assertEqual(command[:2], ["bun", "build"])
                self.assertEqual(cwd, run_dir)
                self.assertTrue(check)
                (cwd / "dist").mkdir()
                (cwd / "dist" / "index.html").write_text("<p>built</p>", encoding="utf-8")
                (cwd / "dist" / "app.js").write_text("console.log('built');", encoding="utf-8")

            with mock.patch.object(build_pages.subprocess, "run", side_effect=fake_bun):
                build_pages.build_site(runs_dir, output_dir)

            index = (output_dir / "index.html").read_text(encoding="utf-8")
            self.assertIn('data-run-row data-run-id="run-1"', index)
            self.assertIn('href="./runs/run-1/dist/"', index)
            self.assertIn('bi bi-box-arrow-up-right', index)
            self.assertIn('bi bi-chevron-right expand-chevron', index)
            self.assertIn('bootstrap-icons@1.11.3', index)
            self.assertIn('.run-row[aria-expanded="true"] .expand-chevron', index)
            self.assertIn("copilot-cli", index)
            self.assertIn("mai-code-2", index)
            self.assertIn("$0.1425", index)
            self.assertIn("1.30M", index)
            self.assertIn("1,739", index)
            self.assertIn("6m 40s", index)
            self.assertEqual(index.count('class="sort-button"'), 9)
            self.assertIn('data-sort-value="0.142459"', index)
            self.assertIn('data-sort-value="1300206"', index)
            self.assertIn('data-sort-value="1739"', index)
            self.assertIn('data-sort-value="400.0"', index)
            self.assertIn('header.setAttribute("aria-sort", direction)', index)
            self.assertEqual(index.count('class="model-detail-row"'), 2)
            self.assertIn('data-parent-id="run-1"', index)
            self.assertIn("28</span> calls", index)
            self.assertIn("4</span> calls", index)
            self.assertIn("mai-review", index)
            self.assertNotIn("window.location.assign", index)
            self.assertTrue((output_dir / "runs" / "run-1" / "dist" / "app.js").is_file())
            self.assertFalse((output_dir / "runs" / "run-1" / "secret.ts").exists())
            self.assertFalse((output_dir / "runs" / "run-1" / "data.json").exists())
            self.assertTrue((output_dir / ".nojekyll").is_file())


if __name__ == "__main__":
    raise SystemExit(unittest.main())
