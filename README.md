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
| Antigravity CLI | `antigravity-cli` | `~/.gemini/antigravity-cli/conversation_summaries.db` + `brain/<id>/.system_generated/logs/transcript.jsonl` |
| Custom / Other | `other` | Best-effort generic JSON/JSONL parser via `--session <path>` or interactive path prompt |

## `data.json` Schema

Each run directory stores its metadata and analysis output in `runs/<uuid>/data.json`:

```json
{
  "id": "<uuid>",
  "created_at": "2026-01-01T00:00:00Z",
  "prompt_type": "specific",
  "prompt_file": "PROMPT-specific.md",
  "harness": "claude-code",
  "notes": "",
  "workdir": "/abs/path/to/runs/<uuid>",
  "analysis": {
    "analysed_at": "2026-01-01T00:10:00Z",
    "harness": "claude-code",
    "session_files": [],
    "models": [],
    "duration_seconds": 0,
    "turns": 0,
    "tool_calls": 0,
    "tokens": {
      "input": 0,
      "output": 0,
      "cache_read": 0,
      "cache_write": 0,
      "reasoning": 0,
      "total": 0
    },
    "cost_usd": 0.0
  }
}
```

`prepare.sh` initializes the top-level fields; `analyse.sh` populates (and updates) the `analysis` object unless `--no-save` is passed.

## Pricing Overrides (`pricing.json`)

Cost estimates use built-in per-model token rates by default. You can override or add model pricing (USD per 1M tokens) by placing a `pricing.json` file at either:

1. `<repo>/pricing.json` (checked first), or
2. `~/.config/elevator-bench-2/pricing.json`

## CLI Flags

### `prepare.sh`

| Flag | Description |
| --- | --- |
| `--prompt <type>` | Prompt variant to copy (`abstract` or `specific`, or prompt filename). |
| `--harness <name>` | Target harness (`claude-code`, `codex`, `pi-coding-agent`, `copilot-cli`, `opencode`, `antigravity-cli`, `other`). |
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
