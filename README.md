# elevator-bench-2

Next-generation benchmark harness for evaluating AI coding agents on building an interactive, animated web-based **Elevator Simulator** — the successor to [`championswimmer/elevator-bench`](https://github.com/championswimmer/elevator-bench).

`elevator-bench-2` standardizes run isolation, prompt delivery, session log discovery across multiple coding harnesses, token/cost/duration analysis, and structured metadata capture in `data.json`.

## Folder Layout

```text
elevator-bench-2/
├── seed/
│   ├── PROMPT-abstract.md   # Open-ended benchmark prompt
│   └── PROMPT-specific.md   # Detailed SCAN/LOOK specification prompt
├── runs/                    # Isolated UUID run directories (each created by prepare.sh)
│   └── .gitkeep
├── scripts/                 # Session discovery, log parsing, pricing, and analysis helpers
├── tests/                   # Automated tests for parsers and scripts
├── prepare.sh               # Scaffolds a fresh isolated run directory in runs/<uuid>
├── analyse.sh               # Parses harness session logs and writes analysis into data.json
└── README.md
```

## Quickstart Workflow

```bash
# 1. Create a new isolated run directory
./prepare.sh --prompt specific --harness claude-code

# 2. Enter the created run directory
cd runs/<uuid>

# 3. Run your coding agent/harness using PROMPT.md
#    (builds with: mkdir -p ./dist && bun build ./index.html --outdir ./dist)
#    (serves with: bunx serve -p 8000)

# 4. Analyse the run and persist metrics to runs/<uuid>/data.json
cd ../..
./analyse.sh --latest
```

## GitHub Pages

Every push runs `.github/workflows/pages.yml` (except pushes to the generated
`gh-pages` branch). The workflow installs Bun, rebuilds each
`runs/<uuid>/dist` from that run's `index.html`, and publishes a clean generated
site to the `gh-pages` branch. Configure the repository's Pages source to
deploy from the `gh-pages` branch and its root.

The published branch contains only `dist` build output for each run plus a
top-level `index.html` linking the runs and their cost, token, duration, model,
prompt, and harness metadata. Run `python3 scripts/build_pages.py` locally to
recreate the `_site` staging directory; both `dist/` and `_site/` are ignored on
`main`.

## Prompt Types

Each run copies one of two seed prompts into `runs/<uuid>/PROMPT.md`:

- **`PROMPT-abstract.md`** (`--prompt abstract`): Open-ended prompt defining the core Elevator Simulator goal (default 10 floors `0`–`9`, 4 elevators `0`–`3`) and build constraints while leaving UI/UX, styling, animations, scheduling algorithm, telemetry, and architecture up to the agent.
- **`PROMPT-specific.md`** (`--prompt specific`): Unambiguous specification with exact timing constants, button/deduplication rules, SCAN/LOOK scheduling algorithm, door state machine, visual animations, simulation controls (`Pause`/`Resume`, `Reset`, `0.5x`/`1x`/`2x`/`4x`), live status panel, and aggregate metrics.

Both prompts enforce zero `package.json`/`node_modules` dependencies, plain CSS (`styles.css`), TypeScript bundled from `script.ts` via `bun build ./index.html --outdir ./dist`, and static serving via `bunx serve`.

## Supported Harnesses & Default Session Paths

`analyse.sh` automatically discovers session logs matching the run directory path for the configured harness:

| Harness | `--harness` value | Default Local Session Storage Path |
| --- | --- | --- |
| Claude Code | `claude-code` | `~/.claude/projects/<encoded-path>/*.jsonl` (plus `*/subagents/*.jsonl`) |
| OpenAI Codex | `codex` | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (and `archived_sessions/`) |
| Pi Coding Agent | `pi-coding-agent` | `~/.pi/agent/sessions/--<encoded-path>--/*.jsonl` |
| GitHub Copilot CLI | `copilot-cli` | `~/.copilot/session-state/<session-id>/events.jsonl` (legacy: `*.jsonl`) |
| OpenCode | `opencode` | `~/.local/share/opencode/opencode.db` (legacy: `~/.local/share/opencode/storage/`) |
| Kimi Code | `kimi-code` | `~/.kimi-code/sessions/<workspace>/session_<id>/agents/*/wire.jsonl` |
| Antigravity CLI | `antigravity-cli` | `~/.gemini/antigravity-cli/conversation_summaries.db` + `brain/<id>/.system_generated/logs/transcript.jsonl` |
| Custom / Other | `other` | Best-effort generic JSON/JSONL parser via `--session <path>` or interactive path prompt |

## `data.json` Schema

Each run directory stores its metadata and analysis output in `runs/<uuid>/data.json`:

```json
{
  "id": "<uuid>",
  "created_at": "2026-01-01T00:00:00.000Z",
  "folder": "/abs/path/to/runs/<uuid>",
  "prompt": {
    "type": "specific",
    "source": "seed/PROMPT-specific.md"
  },
  "harness": "claude-code",
  "notes": "",
  "analysis": {
    "analysed_at": "2026-01-01T00:10:00.000Z",
    "harness": "claude-code",
    "session_files": [],
    "models_used": [],
    "timing": {
      "start_time": "2026-01-01T00:00:00.000Z",
      "end_time": "2026-01-01T00:05:30.000Z",
      "duration_seconds": 330.0,
      "duration_hms": "00:05:30",
      "duration_human": "5m 30s"
    },
    "stats": {
      "turns": 3,
      "tool_calls": 42,
      "tool_calls_errored": 2,
      "tool_call_error_rate_pct": 4.76,
      "llm_calls": {
        "main": 19,
        "subagent": 37,
        "total": 56
      }
    },
    "tokens": {
      "input": 0,
      "output": 0,
      "cache_read": 0,
      "cache_write": 0,
      "reasoning": 0,
      "total": 0
    },
    "calls": 56,
    "source": {
      "js": { "files": 4, "lines": 900 },
      "css": { "files": 1, "lines": 350 },
      "html": { "files": 1, "lines": 40 },
      "total": { "files": 6, "lines": 1290 }
    },
    "cost": {
      "total_usd": 0.0,
      "complete": true,
      "sources": ["estimated"],
      "unknown_models": []
    },
    "by_model": {
      "claude-sonnet-4-5": {
        "model": "claude-sonnet-4-5",
        "provider": null,
        "calls": 56,
        "main_calls": 19,
        "subagent_calls": 37,
        "tokens": { "input": 0, "output": 0, "cache_read": 0, "cache_write": 0, "reasoning": 0, "total": 0 },
        "cost_usd": 0.0,
        "cost_source": "estimated",
        "reported_cost_usd": null,
        "extra": {}
      }
    },
    "extra": {}
  }
}
```

`prepare.sh` initializes the top-level fields; `analyse.sh` populates (and updates) the `analysis` object unless `--no-save` is passed. Source counts include all authored JavaScript/TypeScript, CSS, and HTML lines, while excluding generated `dist`, dependency, cache, and hidden directories. The `js` group covers `.js`, `.jsx`, `.mjs`, `.cjs`, `.ts`, and `.tsx` files.

## Pricing Table & Overrides (`gemini_pricing.json`, `pricing.json`)

Cost estimates look up USD per 1M token rates in the following order:

1. User override `<repo>/pricing.json` (highest precedence)
2. User override `~/.config/elevator-bench-2/pricing.json`
3. Synced Google Gemini API pricing table at `scripts/gemini_pricing.json` (pulled from Google's official [`pricing.md.txt`](https://ai.google.dev/gemini-api/docs/pricing.md.txt))
4. Built-in fallback `MODEL_PRICING` in `scripts/pricing.py`
5. Opportunistic read-only fallback to `~/.pi/agent/models.json` or `models-store.json`

To refresh the Google Gemini API pricing table:

```bash
python3 scripts/sync_gemini_pricing.py
# or refresh inline before analysing a run:
./analyse.sh --sync-pricing --latest
```

`sync_gemini_pricing.py` selects the active rate for today's date (or `--as-of YYYY-MM-DD`) for date-gated Gemini pricing, uses the base `<= 200k` prompt tier, and tracks Gemini 4 cache-write pricing starting January 12, 2027.

## CLI Flags

### `prepare.sh`

| Flag | Description |
| --- | --- |
| `--prompt <type>` | Prompt variant to copy (`abstract` or `specific`, or prompt filename). |
| `--harness <name>` | Target harness (`claude-code`, `codex`, `pi-coding-agent`, `copilot-cli`, `opencode`, `kimi-code`, `antigravity-cli`, `other`). |
| `--notes <text>` | Optional free-text notes recorded in `data.json`. |

### `analyse.sh`

| Flag | Description |
| --- | --- |
| `--dir <path>` | Path to a specific run directory (`runs/<uuid>`). |
| `--latest` | Analyse the most recently created run directory in `runs/`. |
| `--harness <name>` | Override the harness recorded in `data.json`. |
| `--session <path>` | Explicit path to a session log file or directory (useful for `other` or custom locations). |
| `--json` | Emit the analysis result as raw JSON to stdout. |
| `--no-save` | Print analysis without writing back to `data.json`. |
| `--sync-pricing` | Refresh `scripts/gemini_pricing.json` from Google's official API pricing docs before analysing. |
