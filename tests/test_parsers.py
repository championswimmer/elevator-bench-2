"""Comprehensive unit tests for elevator-bench-2 parsers, pricing, and CLIs."""

from __future__ import annotations

import json
import os
import sqlite3
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = REPO_ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import analyse  # noqa: E402
import prepare  # noqa: E402
import pricing  # noqa: E402
import sync_gemini_pricing  # noqa: E402
from parsers import (  # noqa: E402
    TokenUsage,
    finalize_analysis,
    get_parser,
    parse_timestamp,
)
from parsers import (  # noqa: E402
    antigravity_cli,
    claude_code,
    codex,
    copilot_cli,
    generic,
    kimi_code,
    opencode,
    pi_agent,
)


def _write_jsonl(path: Path, records: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        for rec in records:
            f.write(json.dumps(rec) + "\n")


class TestTimestampsAndPricing(unittest.TestCase):
    def test_parse_timestamp_variants(self) -> None:
        self.assertIsNotNone(parse_timestamp("2026-12-21T02:21:41.827Z"))
        self.assertIsNotNone(parse_timestamp("2026-12-21T02:21:41.123456789Z"))
        self.assertIsNotNone(parse_timestamp("2026-12-21T04:21:41+02:00"))
        dt_sec = parse_timestamp(1771376342)
        dt_ms = parse_timestamp(1771376342084)
        self.assertIsNotNone(dt_sec)
        self.assertIsNotNone(dt_ms)
        self.assertEqual(int(dt_sec.timestamp()), 1771376342)
        self.assertEqual(int(dt_ms.timestamp()), 1771376342)
        self.assertIsNone(parse_timestamp(None))
        self.assertIsNone(parse_timestamp("not-a-timestamp"))

    def test_pricing_normalization_and_unknown(self) -> None:
        t = TokenUsage(input=1_000_000, output=1_000_000, cache_read=1_000_000, cache_write=1_000_000)
        # claude-sonnet-4-5: 3 / 15 / 0.3 / 3.75
        self.assertAlmostEqual(pricing.estimate_cost("claude-sonnet-4-5", t), 22.05, places=6)
        self.assertAlmostEqual(
            pricing.estimate_cost("anthropic/claude-sonnet-4.5-20250929:high", t),
            22.05,
            places=6,
        )
        # Unknown model must return None (never silently 0.0)
        self.assertIsNone(pricing.estimate_cost("totally-unknown-model-9999", t))

    def test_pricing_override_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            override = Path(tmp) / "pricing.json"
            override.write_text(
                json.dumps(
                    {
                        "my-custom-model": {
                            "input": 2.0,
                            "output": 4.0,
                            "cache_read": 0.5,
                            "cache_write": 1.0,
                        }
                    }
                ),
                encoding="utf-8",
            )
            t = TokenUsage(input=500_000, output=250_000, cache_read=1_000_000, cache_write=0)
            cost = pricing.estimate_cost("my-custom-model", t, override_paths=[str(override)])
            self.assertAlmostEqual(cost, 2.5, places=6)


class TestClaudeCodeParser(unittest.TestCase):
    def test_dedup_synthetic_and_subagents(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target_dir = root / "runs" / "abc-123"
            target_dir.mkdir(parents=True)
            encoded = "-" + str(target_dir.resolve()).lstrip("/").replace("/", "-")
            proj_dir = root / ".claude" / "projects" / encoded

            main_log = proj_dir / "sess-1.jsonl"
            _write_jsonl(
                main_log,
                [
                    {
                        "type": "user",
                        "cwd": str(target_dir.resolve()),
                        "timestamp": "2026-12-21T01:00:00.000Z",
                        "message": {"content": "Build an elevator simulator"},
                    },
                    {
                        "type": "user",
                        "isMeta": True,
                        "cwd": str(target_dir.resolve()),
                        "timestamp": "2026-12-21T01:00:01.000Z",
                        "message": {"content": "<local-command-caveat>ignore</local-command-caveat>"},
                    },
                    {
                        "type": "user",
                        "cwd": str(target_dir.resolve()),
                        "timestamp": "2026-12-21T01:00:02.000Z",
                        "message": {"content": "<task-notification>sub done</task-notification>"},
                    },
                    # Streaming duplicate chunk 1 (lower output_tokens)
                    {
                        "type": "assistant",
                        "cwd": str(target_dir.resolve()),
                        "timestamp": "2026-12-21T01:00:05.000Z",
                        "message": {
                            "id": "msg_1",
                            "model": "claude-opus-4-6",
                            "content": [{"type": "tool_use", "id": "tu_1", "name": "Read"}],
                            "usage": {
                                "input_tokens": 100,
                                "output_tokens": 20,
                                "cache_read_input_tokens": 500,
                                "cache_creation_input_tokens": 200,
                            },
                        },
                    },
                    # Streaming duplicate chunk 2 (higher output_tokens — wins; duplicate tu_1 deduped)
                    {
                        "type": "assistant",
                        "cwd": str(target_dir.resolve()),
                        "timestamp": "2026-12-21T01:00:10.000Z",
                        "message": {
                            "id": "msg_1",
                            "model": "claude-opus-4-6",
                            "content": [{"type": "tool_use", "id": "tu_1", "name": "Read"}],
                            "usage": {
                                "input_tokens": 100,
                                "output_tokens": 80,
                                "cache_read_input_tokens": 500,
                                "cache_creation_input_tokens": 200,
                                "output_tokens_details": {"thinking_tokens": 30},
                            },
                        },
                    },
                    {
                        "type": "user",
                        "cwd": str(target_dir.resolve()),
                        "timestamp": "2026-12-21T01:00:12.000Z",
                        "message": {
                            "content": [
                                {"type": "tool_result", "tool_use_id": "tu_1", "is_error": True}
                            ]
                        },
                    },
                    # Synthetic record should be ignored
                    {
                        "type": "assistant",
                        "cwd": str(target_dir.resolve()),
                        "timestamp": "2026-12-21T01:00:15.000Z",
                        "message": {
                            "id": "msg_syn",
                            "model": "<synthetic>",
                            "usage": {"input_tokens": 999, "output_tokens": 999},
                        },
                    },
                ],
            )
            sub_log = proj_dir / "sess-1" / "subagents" / "agent-1.jsonl"
            _write_jsonl(
                sub_log,
                [
                    {
                        "type": "user",
                        "agentId": "agent-1",
                        "timestamp": "2026-12-21T01:00:55.000Z",
                        "message": {"content": "Subagent task prompt"},
                    },
                    {
                        "type": "assistant",
                        "agentId": "agent-1",
                        "timestamp": "2026-12-21T01:01:00.000Z",
                        "message": {
                            "id": "msg_sub_1",
                            "model": "claude-sonnet-4-5",
                            "content": [{"type": "tool_use", "id": "tu_2", "name": "Write"}],
                            "usage": {
                                "input_tokens": 50,
                                "output_tokens": 40,
                                "cache_read_input_tokens": 1000,
                                "cache_creation_input_tokens": 100,
                            },
                        },
                    },
                    {
                        "type": "user",
                        "agentId": "agent-1",
                        "timestamp": "2026-12-21T01:01:00.000Z",
                        "message": {
                            "content": [
                                {"type": "tool_result", "tool_use_id": "tu_2", "is_error": False}
                            ]
                        },
                    },
                ],
            )

            with mock.patch.dict(os.environ, {"CLAUDE_CONFIG_DIR": str(root / ".claude")}):
                res = claude_code.parse([str(target_dir)])

            self.assertEqual(set(res.by_model.keys()), {"claude-opus-4-6", "claude-sonnet-4-5"})
            opus = res.by_model["claude-opus-4-6"]
            self.assertEqual(opus.calls, 1)
            self.assertEqual(opus.main_calls, 1)
            self.assertEqual(opus.subagent_calls, 0)
            self.assertEqual(opus.tokens.input, 100)
            self.assertEqual(opus.tokens.output, 80)
            self.assertEqual(opus.tokens.cache_read, 500)
            self.assertEqual(opus.tokens.cache_write, 200)
            self.assertEqual(opus.tokens.reasoning, 30)
            sonnet = res.by_model["claude-sonnet-4-5"]
            self.assertEqual(sonnet.calls, 1)
            self.assertEqual(sonnet.main_calls, 0)
            self.assertEqual(sonnet.subagent_calls, 1)
            self.assertEqual(sonnet.tokens.input, 50)
            self.assertEqual(res.stats.turns, 1)
            self.assertEqual(res.stats.tool_calls, 2)
            self.assertEqual(res.stats.tool_calls_errored, 1)
            self.assertEqual(res.stats.tool_call_error_rate_pct, 50.0)
            self.assertEqual(res.stats.llm_calls_main, 1)
            self.assertEqual(res.stats.llm_calls_subagent, 1)
            self.assertEqual(res.stats.llm_calls_total, 2)
            self.assertEqual(res.start_time, "2026-12-21T01:00:00.000Z")
            self.assertEqual(res.end_time, "2026-12-21T01:01:00.000Z")


class TestCodexParser(unittest.TestCase):
    def test_token_usage_record_and_legacy_fallback(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target_dir = root / "runs" / "codex-1"
            target_dir.mkdir(parents=True)
            sess_dir = root / ".codex" / "sessions" / "2026" / "12" / "21"

            # Newer format with duplicate response_id and cached_input_tokens included in input_tokens
            _write_jsonl(
                sess_dir / "rollout-new.jsonl",
                [
                    {
                        "type": "session_meta",
                        "timestamp": "2026-12-21T02:00:00Z",
                        "payload": {"id": "s1", "cwd": str(target_dir.resolve())},
                    },
                    {
                        "type": "turn_context",
                        "timestamp": "2026-12-21T02:00:01Z",
                        "payload": {"cwd": str(target_dir.resolve()), "turn_id": "t1", "model": "gpt-5.3-codex"},
                    },
                    {
                        "type": "response_item",
                        "timestamp": "2026-12-21T02:00:02Z",
                        "payload": {"type": "function_call", "call_id": "c1", "name": "shell"},
                    },
                    {
                        "type": "response_item",
                        "timestamp": "2026-12-21T02:00:03Z",
                        "payload": {
                            "type": "function_call_output",
                            "call_id": "c1",
                            "output": '[{"type":"input_text","text":"{\\"exit_code\\":1,\\"output\\":\\"boom\\"}"}]',
                        },
                    },
                    {
                        "type": "response_item",
                        "timestamp": "2026-12-21T02:00:04Z",
                        "payload": {"type": "custom_tool_call", "call_id": "c2", "name": "shell"},
                    },
                    {
                        "type": "response_item",
                        "timestamp": "2026-12-21T02:00:05Z",
                        "payload": {
                            "type": "custom_tool_call_output",
                            "call_id": "c2",
                            "output": [{"type": "input_text", "text": '{"exit_code":0,"output":"ok"}'}],
                        },
                    },
                    {
                        "type": "token_usage_record",
                        "timestamp": "2026-12-21T02:00:10Z",
                        "payload": {
                            "response_id": "resp_1",
                            "model": "gpt-5.3-codex",
                            "usage": {
                                "input_tokens": 1000,
                                "cached_input_tokens": 600,
                                "cache_write_input_tokens": 50,
                                "output_tokens": 120,
                                "reasoning_output_tokens": 40,
                            },
                        },
                    },
                    # Duplicate response_id (should replace, not double count)
                    {
                        "type": "token_usage_record",
                        "timestamp": "2026-12-21T02:00:11Z",
                        "payload": {
                            "response_id": "resp_1",
                            "model": "gpt-5.3-codex",
                            "usage": {
                                "input_tokens": 1000,
                                "cached_input_tokens": 600,
                                "cache_write_input_tokens": 50,
                                "output_tokens": 120,
                                "reasoning_output_tokens": 40,
                            },
                        },
                    },
                ],
            )

            # Legacy format with cumulative total_token_usage snapshots
            _write_jsonl(
                sess_dir / "rollout-legacy.jsonl",
                [
                    {
                        "type": "session_meta",
                        "timestamp": "2026-12-21T02:01:00Z",
                        "payload": {
                            "id": "s2",
                            "cwd": str(target_dir.resolve()),
                            "parent_thread_id": "s1",
                            "source": {"subagent": {"thread_spawn": {"parent_thread_id": "s1"}}},
                        },
                    },
                    {
                        "type": "turn_context",
                        "timestamp": "2026-12-21T02:01:01Z",
                        "payload": {"cwd": str(target_dir.resolve()), "model": "gpt-5.2-codex"},
                    },
                    {
                        "type": "event_msg",
                        "timestamp": "2026-12-21T02:01:10Z",
                        "payload": {
                            "type": "token_count",
                            "info": {
                                "total_token_usage": {
                                    "input_tokens": 500,
                                    "cached_input_tokens": 200,
                                    "output_tokens": 50,
                                }
                            },
                        },
                    },
                    # Identical duplicate snapshot — must be ignored
                    {
                        "type": "event_msg",
                        "timestamp": "2026-12-21T02:01:11Z",
                        "payload": {
                            "type": "token_count",
                            "info": {
                                "total_token_usage": {
                                    "input_tokens": 500,
                                    "cached_input_tokens": 200,
                                    "output_tokens": 50,
                                }
                            },
                        },
                    },
                    {
                        "type": "event_msg",
                        "timestamp": "2026-12-21T02:01:20Z",
                        "payload": {
                            "type": "token_count",
                            "info": {
                                "total_token_usage": {
                                    "input_tokens": 1200,
                                    "cached_input_tokens": 700,
                                    "output_tokens": 150,
                                }
                            },
                        },
                    },
                ],
            )

            with mock.patch.dict(os.environ, {"CODEX_HOME": str(root / ".codex")}):
                res = codex.parse([str(target_dir)])

            m_new = res.by_model["gpt-5.3-codex"]
            self.assertEqual(m_new.calls, 1)
            self.assertEqual(m_new.main_calls, 1)
            self.assertEqual(m_new.subagent_calls, 0)
            self.assertEqual(m_new.tokens.input, 400)  # 1000 - 600
            self.assertEqual(m_new.tokens.cache_read, 600)
            self.assertEqual(m_new.tokens.cache_write, 50)
            self.assertEqual(m_new.tokens.output, 120)
            self.assertEqual(m_new.tokens.reasoning, 40)

            m_leg = res.by_model["gpt-5.2-codex"]
            self.assertEqual(m_leg.calls, 2)
            self.assertEqual(m_leg.main_calls, 0)
            self.assertEqual(m_leg.subagent_calls, 2)
            self.assertEqual(m_leg.tokens.input, 500)  # (1200 - 700)
            self.assertEqual(m_leg.tokens.cache_read, 700)
            self.assertEqual(m_leg.tokens.output, 150)

            self.assertEqual(res.stats.turns, 1)
            self.assertEqual(res.stats.tool_calls, 2)
            self.assertEqual(res.stats.tool_calls_errored, 1)
            self.assertEqual(res.stats.tool_call_error_rate_pct, 50.0)
            self.assertEqual(res.stats.llm_calls_main, 1)
            self.assertEqual(res.stats.llm_calls_subagent, 2)


class TestPiAgentParser(unittest.TestCase):
    def test_message_and_usage_entries(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target_dir = root / "runs" / "pi-run"
            target_dir.mkdir(parents=True)
            encoded = "--" + str(target_dir.resolve()).lstrip("/").replace("/", "-") + "--"
            sess_file = root / "sessions" / encoded / "2026-12-21_abc.jsonl"
            _write_jsonl(
                sess_file,
                [
                    {
                        "type": "session",
                        "version": 3,
                        "id": "p1",
                        "timestamp": "2026-12-21T03:00:00Z",
                        "cwd": str(target_dir.resolve()),
                    },
                    {
                        "type": "message",
                        "timestamp": "2026-12-21T03:00:05Z",
                        "message": {"role": "user", "content": "Go"},
                    },
                    {
                        "type": "message",
                        "timestamp": "2026-12-21T03:00:10Z",
                        "message": {
                            "role": "assistant",
                            "model": "gpt-5.4",
                            "provider": "openai-codex",
                            "content": [
                                {"type": "toolCall", "id": "tc1"},
                                {"type": "toolCall", "id": "tc2"},
                            ],
                            "usage": {
                                "input": 393,
                                "output": 56,
                                "cacheRead": 10115,
                                "cacheWrite": 0,
                                "reasoning": 10,
                                "cost": {"total": 0.0023575},
                            },
                        },
                    },
                    {
                        "type": "message",
                        "timestamp": "2026-12-21T03:00:12Z",
                        "message": {"role": "toolResult", "toolCallId": "tc1", "isError": False},
                    },
                    {
                        "type": "message",
                        "timestamp": "2026-12-21T03:00:13Z",
                        "message": {"role": "toolResult", "toolCallId": "tc2", "isError": True},
                    },
                    {
                        "type": "usage",
                        "timestamp": "2026-12-21T03:00:20Z",
                        "provider": "openrouter",
                        "model": "openai/gpt-oss-120b",
                        "usage": {
                            "input": 529,
                            "output": 96,
                            "cacheRead": 0,
                            "cacheWrite": 0,
                            "reasoning": 93,
                            "cost": {"total": 0.00025715},
                        },
                    },
                ],
            )
            with mock.patch.dict(os.environ, {"PI_CODING_AGENT_SESSION_DIR": str(root / "sessions")}):
                res = pi_agent.parse([str(target_dir)])
            res = finalize_analysis(res)

            self.assertEqual(set(res.by_model.keys()), {"gpt-5.4", "openai/gpt-oss-120b"})
            self.assertEqual(res.by_model["gpt-5.4"].tokens.input, 393)
            self.assertEqual(res.by_model["gpt-5.4"].tokens.cache_read, 10115)
            self.assertTrue(res.by_model["gpt-5.4"].has_reported_cost)
            self.assertAlmostEqual(res.by_model["gpt-5.4"].cost_usd, 0.0023575, places=7)
            self.assertEqual(res.by_model["gpt-5.4"].cost_source, "reported")
            self.assertAlmostEqual(res.by_model["openai/gpt-oss-120b"].cost_usd, 0.00025715, places=8)
            self.assertEqual(res.stats.turns, 1)
            self.assertEqual(res.stats.tool_calls, 2)
            self.assertEqual(res.stats.tool_calls_errored, 1)
            self.assertEqual(res.stats.tool_call_error_rate_pct, 50.0)
            self.assertEqual(res.stats.llm_calls_main, 1)
            self.assertEqual(res.stats.llm_calls_subagent, 1)


class TestCopilotCliParser(unittest.TestCase):
    def test_usage_record_and_shutdown_fallback(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target_dir = root / "runs" / "cp-1"
            target_dir.mkdir(parents=True)

            # Session 1 with usage_record (dedup + uncached input + premium_requests NOT USD)
            _write_jsonl(
                root / ".copilot" / "session-state" / "s1" / "events.jsonl",
                [
                    {
                        "type": "session.start",
                        "timestamp": "2026-12-21T04:00:00Z",
                        "data": {
                            "startTime": "2026-12-21T04:00:00Z",
                            "context": {"cwd": str(target_dir.resolve())},
                        },
                    },
                    {
                        "type": "user.message",
                        "timestamp": "2026-12-21T04:00:01Z",
                        "data": {"content": "Build it"},
                    },
                    {
                        "type": "tool.execution_start",
                        "timestamp": "2026-12-21T04:00:05Z",
                        "data": {"toolCallId": "cp_tc1"},
                    },
                    {
                        "type": "tool.execution_complete",
                        "timestamp": "2026-12-21T04:00:06Z",
                        "data": {"toolCallId": "cp_tc1", "success": False, "error": {"message": "nope"}},
                    },
                    {
                        "type": "tool.execution_start",
                        "timestamp": "2026-12-21T04:00:07Z",
                        "data": {"toolCallId": "cp_tc2"},
                    },
                    {
                        "type": "tool.execution_complete",
                        "timestamp": "2026-12-21T04:00:08Z",
                        "data": {"toolCallId": "cp_tc2", "success": True},
                    },
                    {
                        "type": "session.usage_record",
                        "timestamp": "2026-12-21T04:00:10Z",
                        "data": {
                            "usage": {
                                "accounting": {"usageId": "u1"},
                                "model": "claude-sonnet-4-5",
                                "provider": {"id": "copilot"},
                                "interactionType": "conversation-subagent",
                                "initiator": "sub-agent",
                                "cost": 1.0,
                                "inputTokens": 22828,
                                "outputTokens": 137,
                                "cacheReadTokens": 22016,
                                "cacheWriteTokens": 0,
                                "reasoningTokens": 79,
                            }
                        },
                    },
                    # Duplicate usageId
                    {
                        "type": "session.usage_record",
                        "timestamp": "2026-12-21T04:00:11Z",
                        "data": {
                            "usage": {
                                "accounting": {"usageId": "u1"},
                                "model": "claude-sonnet-4-5",
                                "cost": 1.0,
                                "inputTokens": 22828,
                                "outputTokens": 137,
                                "cacheReadTokens": 22016,
                                "cacheWriteTokens": 0,
                            }
                        },
                    },
                ],
            )
            # Session 2 with shutdown modelMetrics fallback only
            _write_jsonl(
                root / ".copilot" / "session-state" / "s2" / "events.jsonl",
                [
                    {
                        "type": "session.start",
                        "timestamp": "2026-12-21T04:05:00Z",
                        "data": {
                            "startTime": "2026-12-21T04:05:00Z",
                            "context": {"cwd": str(target_dir.resolve())},
                        },
                    },
                    {
                        "type": "session.shutdown",
                        "timestamp": "2026-12-21T04:06:00Z",
                        "data": {
                            "modelMetrics": {
                                "gpt-5.4": {
                                    "requests": {"count": 3, "cost": 2.0},
                                    "usage": {
                                        "inputTokens": 5000,
                                        "outputTokens": 200,
                                        "cacheReadTokens": 4000,
                                        "cacheWriteTokens": 0,
                                        "reasoningTokens": 50,
                                    },
                                }
                            }
                        },
                    },
                ],
            )

            with mock.patch.dict(os.environ, {"COPILOT_HOME": str(root / ".copilot")}):
                res = copilot_cli.parse([str(target_dir)])

            s1 = res.by_model["claude-sonnet-4-5"]
            self.assertEqual(s1.calls, 1)
            self.assertEqual(s1.tokens.input, 812)  # 22828 - 22016
            self.assertEqual(s1.tokens.cache_read, 22016)
            self.assertFalse(s1.has_reported_cost)
            self.assertEqual(s1.extra.get("premium_requests"), 1.0)
            self.assertEqual(s1.main_calls, 0)
            self.assertEqual(s1.subagent_calls, 1)

            s2 = res.by_model["gpt-5.4"]
            self.assertEqual(s2.calls, 3)
            self.assertEqual(s2.main_calls, 3)
            self.assertEqual(s2.subagent_calls, 0)
            self.assertEqual(s2.tokens.input, 1000)  # 5000 - 4000
            self.assertEqual(s2.extra.get("premium_requests"), 2.0)
            self.assertEqual(res.extra.get("premium_requests"), 3.0)
            self.assertEqual(res.stats.turns, 1)
            self.assertEqual(res.stats.tool_calls, 2)
            self.assertEqual(res.stats.tool_calls_errored, 1)
            self.assertEqual(res.stats.tool_call_error_rate_pct, 50.0)
            self.assertEqual(res.stats.llm_calls_main, 3)
            self.assertEqual(res.stats.llm_calls_subagent, 1)


class TestOpenCodeParser(unittest.TestCase):
    def test_sqlite_parent_child_sessions(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target_dir = root / "runs" / "oc-1"
            target_dir.mkdir(parents=True)
            db_path = root / "opencode.db"
            con = sqlite3.connect(str(db_path))
            con.execute(
                "CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, time_created INTEGER, time_updated INTEGER)"
            )
            con.execute(
                "CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT)"
            )
            con.execute(
                "CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, data TEXT)"
            )
            con.execute(
                "INSERT INTO session VALUES (?, ?, ?, ?, ?)",
                ("ses_root", None, str(target_dir.resolve()), 1771370000000, 1771370100000),
            )
            con.execute(
                "INSERT INTO session VALUES (?, ?, ?, ?, ?)",
                ("ses_child", "ses_root", "/other/dir", 1771370020000, 1771370080000),
            )
            con.execute(
                "INSERT INTO message VALUES (?, ?, ?, ?)",
                ("m_u1", "ses_root", 1771370005000, json.dumps({"role": "user"})),
            )
            con.execute(
                "INSERT INTO message VALUES (?, ?, ?, ?)",
                ("m_u_child", "ses_child", 1771370021000, json.dumps({"role": "user"})),
            )
            con.execute(
                "INSERT INTO part VALUES (?, ?, ?, ?)",
                ("p1", "m1", "ses_root", json.dumps({"type": "tool", "state": {"status": "completed"}})),
            )
            con.execute(
                "INSERT INTO part VALUES (?, ?, ?, ?)",
                ("p2", "m2", "ses_child", json.dumps({"type": "tool", "state": {"status": "error"}})),
            )
            con.execute(
                "INSERT INTO message VALUES (?, ?, ?, ?)",
                (
                    "m1",
                    "ses_root",
                    1771370010000,
                    json.dumps(
                        {
                            "role": "assistant",
                            "modelID": "gpt-5.2-codex",
                            "providerID": "openai",
                            "cost": 0,
                            "time": {"created": 1771370010000, "completed": 1771370015000},
                            "tokens": {
                                "input": 400,
                                "output": 100,
                                "reasoning": 25,
                                "cache": {"read": 1000, "write": 50},
                            },
                        }
                    ),
                ),
            )
            con.execute(
                "INSERT INTO message VALUES (?, ?, ?, ?)",
                (
                    "m2",
                    "ses_child",
                    1771370030000,
                    json.dumps(
                        {
                            "role": "assistant",
                            "modelID": "claude-haiku-4-5",
                            "providerID": "anthropic",
                            "cost": 0.012,
                            "time": {"created": 1771370030000, "completed": 1771370035000},
                            "tokens": {
                                "input": 200,
                                "output": 60,
                                "reasoning": 0,
                                "cache": {"read": 0, "write": 0},
                            },
                        }
                    ),
                ),
            )
            con.commit()
            con.close()

            with mock.patch.dict(os.environ, {"OPENCODE_DB": str(db_path)}):
                res = opencode.parse([str(target_dir)])

            self.assertEqual(set(res.by_model.keys()), {"gpt-5.2-codex", "claude-haiku-4-5"})
            self.assertEqual(res.by_model["gpt-5.2-codex"].tokens.input, 400)
            self.assertEqual(res.by_model["gpt-5.2-codex"].tokens.cache_read, 1000)
            self.assertEqual(res.by_model["gpt-5.2-codex"].tokens.cache_write, 50)
            self.assertTrue(res.by_model["claude-haiku-4-5"].has_reported_cost)
            self.assertAlmostEqual(res.by_model["claude-haiku-4-5"].reported_cost_usd, 0.012)
            self.assertEqual(res.stats.turns, 1)
            self.assertEqual(res.stats.tool_calls, 2)
            self.assertEqual(res.stats.tool_calls_errored, 1)
            self.assertEqual(res.stats.tool_call_error_rate_pct, 50.0)
            self.assertEqual(res.stats.llm_calls_main, 1)
            self.assertEqual(res.stats.llm_calls_subagent, 1)

    def test_legacy_json_fallback(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target_dir = root / "runs" / "oc-legacy"
            target_dir.mkdir(parents=True)
            data_root = root / "ocdata"
            ses_file = data_root / "storage" / "session" / "proj1" / "ses_1.json"
            ses_file.parent.mkdir(parents=True)
            ses_file.write_text(
                json.dumps(
                    {
                        "id": "ses_1",
                        "directory": str(target_dir.resolve()),
                        "time": {"created": 1771370000000, "updated": 1771370050000},
                    }
                ),
                encoding="utf-8",
            )
            msg_file = data_root / "storage" / "message" / "ses_1" / "msg_1.json"
            msg_file.parent.mkdir(parents=True)
            msg_file.write_text(
                json.dumps(
                    {
                        "role": "assistant",
                        "modelID": "claude-sonnet-4-5",
                        "tokens": {
                            "input": 150,
                            "output": 75,
                            "cache": {"read": 300, "write": 0},
                        },
                    }
                ),
                encoding="utf-8",
            )

            env = {"OPENCODE_DATA": str(data_root), "OPENCODE_DB": str(root / "missing.db")}
            with mock.patch.dict(os.environ, env):
                res = opencode.parse([str(target_dir)])

            self.assertIn("claude-sonnet-4-5", res.by_model)
            self.assertEqual(res.by_model["claude-sonnet-4-5"].tokens.input, 150)


class TestAntigravityCliParser(unittest.TestCase):
    def test_summaries_db_and_subagents(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target_dir = root / "runs" / "ag-1"
            target_dir.mkdir(parents=True)
            ag_root = root / ".gemini" / "antigravity-cli"
            ag_root.mkdir(parents=True)

            db_path = ag_root / "conversation_summaries.db"
            con = sqlite3.connect(str(db_path))
            con.execute(
                "CREATE TABLE conversation_summaries (conversation_id TEXT, workspace_uris TEXT, parent_conversation_id TEXT)"
            )
            con.execute("CREATE TABLE conversation_parents (conversation_id TEXT, parent_id TEXT)")
            uri = target_dir.resolve().as_uri()
            con.execute(
                "INSERT INTO conversation_summaries VALUES (?, ?, ?)",
                ("root-conv", json.dumps([uri]), ""),
            )
            con.execute(
                "INSERT INTO conversation_summaries VALUES (?, ?, ?)",
                ("child-conv", "[]", "root-conv"),
            )
            con.commit()
            con.close()

            _write_jsonl(
                ag_root / "brain" / "root-conv" / ".system_generated" / "logs" / "transcript.jsonl",
                [
                    {
                        "step_index": 0,
                        "type": "USER_INPUT",
                        "status": "DONE",
                        "created_at": "2026-12-21T00:45:40Z",
                    },
                    {
                        "step_index": 1,
                        "type": "PLANNER_RESPONSE",
                        "model": "gemini-3.1-pro",
                        "input_tokens": 3980,
                        "cache_read_tokens": 15001,
                        "output_tokens": 703,
                        "created_at": "2026-12-21T00:45:44Z",
                    },
                    {
                        "step_index": 2,
                        "type": "GENERIC",
                        "status": "DONE",
                        "exit_code": 0,
                        "created_at": "2026-12-21T00:45:46Z",
                    },
                    {
                        "step_index": 3,
                        "type": "GENERIC",
                        "status": "DONE",
                        "exit_code": 2,
                        "created_at": "2026-12-21T00:45:48Z",
                    },
                ],
            )
            _write_jsonl(
                ag_root / "brain" / "child-conv" / ".system_generated" / "logs" / "transcript.jsonl",
                [
                    {
                        "step_index": 0,
                        "type": "USER_INPUT",
                        "status": "DONE",
                        "created_at": "2026-12-21T00:46:00Z",
                    },
                    {
                        "step_index": 2,
                        "type": "PLANNER_RESPONSE",
                        "model": "gemini-3-flash",
                        "input_tokens": 1200,
                        "cache_read_tokens": 0,
                        "output_tokens": 300,
                        "created_at": "2026-12-21T00:46:10Z",
                    },
                    {
                        "step_index": 3,
                        "type": "GENERIC",
                        "status": "ERROR",
                        "created_at": "2026-12-21T00:46:12Z",
                    },
                ],
            )

            with mock.patch.dict(os.environ, {"ANTIGRAVITY_CLI_DIR": str(ag_root)}):
                res = antigravity_cli.parse([str(target_dir)])

            self.assertEqual(set(res.by_model.keys()), {"gemini-3.1-pro", "gemini-3-flash"})
            self.assertEqual(res.by_model["gemini-3.1-pro"].tokens.input, 3980)
            self.assertEqual(res.by_model["gemini-3.1-pro"].tokens.cache_read, 15001)
            self.assertEqual(res.by_model["gemini-3-flash"].tokens.output, 300)
            self.assertEqual(res.stats.turns, 1)
            self.assertEqual(res.stats.tool_calls, 3)
            self.assertEqual(res.stats.tool_calls_errored, 2)
            self.assertEqual(res.stats.tool_call_error_rate_pct, 66.67)
            self.assertEqual(res.stats.llm_calls_main, 1)
            self.assertEqual(res.stats.llm_calls_subagent, 1)
            self.assertEqual(res.start_time, "2026-12-21T00:45:40.000Z")
            self.assertEqual(res.end_time, "2026-12-21T00:46:12.000Z")


class TestGenericParser(unittest.TestCase):
    def test_requires_override_and_parses_usage(self) -> None:
        with self.assertRaises(FileNotFoundError):
            generic.parse(["/tmp/nonexistent"])

        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "custom.jsonl"
            _write_jsonl(
                log,
                [
                    {
                        "timestamp": "2026-12-21T05:00:00Z",
                        "message": {
                            "model": "gpt-4o",
                            "usage": {
                                "prompt_tokens": 1000,
                                "completion_tokens": 250,
                            },
                        },
                        "costUSD": 0.005,
                    }
                ],
            )
            res = generic.parse([], session_override=str(log))
            self.assertIn("gpt-4o", res.by_model)
            self.assertEqual(res.by_model["gpt-4o"].tokens.input, 1000)
            self.assertEqual(res.by_model["gpt-4o"].tokens.output, 250)
            self.assertAlmostEqual(res.by_model["gpt-4o"].reported_cost_usd, 0.005)


class TestPrepareAndAnalyseFlow(unittest.TestCase):
    def test_prepare_and_analyse_end_to_end(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            runs_dir = root / "runs"

            rc1 = prepare.main(
                [
                    "--prompt",
                    "abstract",
                    "--harness",
                    "claude-code",
                    "--notes",
                    "older run",
                    "--uuid",
                    "11111111-1111-1111-1111-111111111111",
                    "--runs-dir",
                    str(runs_dir),
                ]
            )
            self.assertEqual(rc1, 0)
            run1_data_path = runs_dir / "11111111-1111-1111-1111-111111111111" / "data.json"
            run1_data = json.loads(run1_data_path.read_text(encoding="utf-8"))
            run1_data["created_at"] = "2026-12-20T10:00:00.000Z"
            run1_data_path.write_text(json.dumps(run1_data, indent=2), encoding="utf-8")

            rc2 = prepare.main(
                [
                    "--prompt",
                    "specific",
                    "--harness",
                    "claude-code",
                    "--notes",
                    "newer run",
                    "--uuid",
                    "22222222-2222-2222-2222-222222222222",
                    "--runs-dir",
                    str(runs_dir),
                ]
            )
            self.assertEqual(rc2, 0)
            run2_dir = runs_dir / "22222222-2222-2222-2222-222222222222"
            self.assertTrue((run2_dir / "PROMPT.md").is_file())
            self.assertEqual(
                (run2_dir / "PROMPT.md").read_text(encoding="utf-8"),
                (REPO_ROOT / "seed" / "PROMPT-specific.md").read_text(encoding="utf-8"),
            )

            discovered = analyse.discover_runs(runs_dir, include_root=False)
            self.assertEqual(discovered[0]["data"]["id"], "22222222-2222-2222-2222-222222222222")
            self.assertEqual(discovered[1]["data"]["id"], "11111111-1111-1111-1111-111111111111")

            (run2_dir / "script.ts").write_text(
                "const answer = 42;\nconsole.log(answer);\n",
                encoding="utf-8",
            )
            (run2_dir / "styles.css").write_text("body {\n  margin: 0;\n}\n", encoding="utf-8")
            (run2_dir / "index.html").write_text("<main>\n</main>\n", encoding="utf-8")
            dist_dir = run2_dir / "dist"
            dist_dir.mkdir()
            (dist_dir / "bundle.js").write_text("ignored();\n", encoding="utf-8")

            # Fake claude session matching run2
            fake_session = root / "fake.jsonl"
            _write_jsonl(
                fake_session,
                [
                    {
                        "type": "assistant",
                        "timestamp": "2026-12-21T03:00:00Z",
                        "message": {
                            "id": "m_e2e",
                            "model": "claude-sonnet-4-5",
                            "usage": {
                                "input_tokens": 10000,
                                "output_tokens": 2000,
                                "cache_read_input_tokens": 50000,
                                "cache_creation_input_tokens": 5000,
                            },
                        },
                    },
                    {
                        "type": "assistant",
                        "timestamp": "2026-12-21T03:05:30Z",
                        "message": {
                            "id": "m_e2e_2",
                            "model": "claude-haiku-4-5",
                            "usage": {
                                "input_tokens": 2000,
                                "output_tokens": 500,
                                "cache_read_input_tokens": 0,
                                "cache_creation_input_tokens": 0,
                            },
                        },
                    },
                ],
            )

            rc_a = analyse.main(
                [
                    "--latest",
                    "--runs-dir",
                    str(runs_dir),
                    "--session",
                    str(fake_session),
                ]
            )
            self.assertEqual(rc_a, 0)
            saved = json.loads((run2_dir / "data.json").read_text(encoding="utf-8"))
            self.assertIsNotNone(saved["analysis"])
            self.assertEqual(
                saved["analysis"]["models_used"],
                ["claude-haiku-4-5", "claude-sonnet-4-5"],
            )
            self.assertEqual(saved["analysis"]["timing"]["duration_hms"], "00:05:30")
            self.assertGreater(saved["analysis"]["cost"]["total_usd"], 0)
            stats = saved["analysis"]["stats"]
            self.assertIn("turns", stats)
            self.assertIn("tool_calls", stats)
            self.assertIn("tool_calls_errored", stats)
            self.assertIn("tool_call_error_rate_pct", stats)
            self.assertEqual(stats["llm_calls"]["total"], 2)
            self.assertEqual(stats["llm_calls"]["main"], 2)
            self.assertEqual(stats["llm_calls"]["subagent"], 0)
            self.assertEqual(
                saved["analysis"]["source"],
                {
                    "js": {"files": 1, "lines": 2},
                    "css": {"files": 1, "lines": 3},
                    "html": {"files": 1, "lines": 2},
                    "total": {"files": 3, "lines": 7},
                },
            )


class TestKimiCodeParser(unittest.TestCase):
    def test_parse_workspace_sessions_and_subagents(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target = root / "runs" / "kimi-run"
            target.mkdir(parents=True)
            kimi_home = root / ".kimi-code"
            sessions = kimi_home / "sessions" / "wd_kimi_test"

            matched = sessions / "session_match"
            for path, data in (
                (
                    matched / "state.json",
                    {"id": "session_match", "cwd": str(target.resolve())},
                ),
                (
                    sessions / "session_other" / "state.json",
                    {"id": "session_other", "cwd": str((root / "other").resolve())},
                ),
            ):
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(json.dumps(data), encoding="utf-8")

            main_wire = matched / "agents" / "main" / "wire.jsonl"
            _write_jsonl(
                main_wire,
                [
                    {"type": "metadata", "created_at": 1771376340000},
                    {"type": "turn.prompt", "turnId": 0, "time": 1771376341000},
                    {
                        "type": "usage.record",
                        "agentId": "main",
                        "model": "kimi-code/k3.1-pro",
                        "usage": {
                            "inputOther": 100,
                            "output": 10,
                            "inputCacheRead": 20,
                            "inputCacheCreation": 5,
                        },
                        "time": 1771376342000,
                    },
                    {
                        "type": "context.append_loop_event",
                        "agentId": "main",
                        "event": {
                            "type": "tool.call",
                            "toolCallId": "tool-1",
                        },
                        "time": 1771376342100,
                    },
                    {
                        "type": "context.append_loop_event",
                        "agentId": "main",
                        "event": {
                            "type": "tool.result",
                            "toolCallId": "tool-1",
                            "result": {"isError": True},
                        },
                        "time": 1771376342200,
                    },
                    {
                        "type": "context.append_loop_event",
                        "agentId": "main",
                        "event": {
                            "type": "step.end",
                            "model": "k3.1-pro",
                            "usage": {
                                "inputOther": 100,
                                "output": 10,
                                "inputCacheRead": 20,
                                "inputCacheCreation": 5,
                            },
                        },
                        "time": 1771376342300,
                    },
                ],
            )
            subagent_wire = matched / "agents" / "researcher" / "wire.jsonl"
            _write_jsonl(
                subagent_wire,
                [
                    {
                        "type": "context.append_loop_event",
                        "agentId": "researcher",
                        "event": {
                            "type": "step.end",
                            "model": "kimi-k2",
                            "provider": "moonshot",
                            "usage": {
                                "inputOther": 20,
                                "output": 4,
                                "inputCacheRead": 3,
                                "inputCacheCreation": 1,
                            },
                        },
                        "time": 1771376343000,
                    }
                ],
            )
            _write_jsonl(
                sessions / "session_other" / "agents" / "main" / "wire.jsonl",
                [
                    {
                        "type": "usage.record",
                        "model": "ignored",
                        "usage": {"inputOther": 999, "output": 999},
                        "time": 1771376340000,
                    }
                ],
            )

            with mock.patch.dict(os.environ, {"KIMI_HOME": str(kimi_home)}):
                result = kimi_code.parse([str(target)])

            self.assertEqual(result.harness, "kimi-code")
            self.assertEqual(set(result.by_model), {"k3.1-pro", "kimi-k2"})
            self.assertEqual(result.by_model["k3.1-pro"].calls, 1)
            self.assertEqual(result.by_model["k3.1-pro"].main_calls, 1)
            self.assertEqual(result.by_model["k3.1-pro"].tokens.input, 100)
            self.assertEqual(result.by_model["kimi-k2"].subagent_calls, 1)
            self.assertEqual(result.stats.turns, 1)
            self.assertEqual(result.stats.llm_calls_total, 2)
            self.assertEqual(result.stats.tool_calls, 1)
            self.assertEqual(result.stats.tool_calls_errored, 1)
            self.assertEqual(result.extra["session_ids"], ["session_match"])
            self.assertEqual(
                set(result.session_files),
                {str(main_wire.resolve()), str(subagent_wire.resolve())},
            )
            self.assertTrue("2026-02-18" in (result.start_time or ""))

    def test_prepare_lists_kimi_code_harness(self) -> None:
        self.assertIn(("kimi-code", "kimi-code"), prepare.HARNESS_OPTIONS)
        self.assertIs(get_parser("kimi-code"), kimi_code.parse)


class TestGeminiPricingSync(unittest.TestCase):
    SAMPLE_MD = """# Gemini Developer API pricing

## Gemini Carbon {#gemini-4-carbon}

*[`gemini-4-carbon`](/docs/models/gemini-4-carbon)*

Standard

<table>
<thead><tr><th>Feature</th><th>Free Tier</th><th>Paid Tier, per 1M tokens in USD</th></tr></thead>
<tbody>
<tr><th>Input price</th><th>Not available</th><th>$4.00</th></tr>
<tr><td>Output price (including thinking tokens)</td><td>Not available</td><td>$20.00</td></tr>
<tr><td>Context caching price</td><td>Not available</td><td>$0.20 Implicit caching only.</td></tr>
</tbody>
</table>

## Gemini Helium {#gemini-helium}

*[`gemini-helium`](/docs/models/gemini-helium)*

Standard

<table>
<thead><tr><th>Feature</th><th>Free Tier</th><th>Paid Tier, per 1M tokens in USD</th></tr></thead>
<tbody>
<tr><th>Input price</th><th>Free of charge</th><th>$1.50</th></tr>
<tr><td>Output price (including thinking tokens)</td><td>Free of charge</td><td>$7.50</td></tr>
<tr><td>Context caching price</td><td>Free of charge</td><td>$0.075 Implicit caching only.</td></tr>
</tbody>
</table>

## Gemini 3.8 Flash {#gemini-3.8-flash}

*[`gemini-3.8-flash`](/docs/models/gemini-3.8-flash)*

Standard

<table>
<thead><tr><th>Feature</th><th>Free Tier</th><th>Paid Tier, per 1M tokens in USD</th></tr></thead>
<tbody>
<tr><th>Input price</th><th>Free of charge</th><th>$0.75 through December 31, 2026.<br>$1.50 starting January 1, 2027.</th></tr>
<tr><td>Output price (including thinking tokens)</td><td>Free of charge</td><td>$3.75 through December 31, 2026.<br>$7.50 starting January 1, 2027.</td></tr>
<tr><td>Context caching price</td><td>Free of charge</td><td>$0.075 through December 31, 2026.<br>$0.15 starting January 1, 2027.<br>$0.50 / 1,000,000 tokens per hour (storage price) through December 31, 2026.</td></tr>
</tbody>
</table>

## Gemini 3.1 Pro Preview {#gemini-3.1-pro-preview}

*[`gemini-3.1-pro-preview`](/docs/models/gemini-3.1-pro-preview) and [`gemini-3.1-pro-preview-customtools`](/docs/models/gemini-3.1-pro-preview#custom)*

Standard

<table>
<thead><tr><th>Feature</th><th>Free Tier</th><th>Paid Tier, per 1M tokens in USD</th></tr></thead>
<tbody>
<tr><th>Input price</th><th>Not available</th><th>$2.00, prompts <= 200k tokens<br>$4.00, prompts > 200k tokens</th></tr>
<tr><td>Output price (including thinking tokens)</td><td>Not available</td><td>$12.00, prompts <= 200k tokens<br>$18.00, prompts > 200k</td></tr>
<tr><td>Context caching price</td><td>Not available</td><td>$0.20, prompts <= 200k tokens<br>$0.40, prompts > 200k<br>$4.50 / 1,000,000 tokens per hour (storage price)</td></tr>
</tbody>
</table>

## Gemini 3 Flash Preview {#gemini-3-flash-preview}

*[`gemini-3-flash-preview`](/docs/models/gemini-3-flash-preview)*

Standard

<table>
<thead><tr><th>Feature</th><th>Free Tier</th><th>Paid Tier, per 1M tokens in USD</th></tr></thead>
<tbody>
<tr><th>Input price</th><th>Free</th><th>$0.50 (text / image / video) $1.00 (audio)</th></tr>
<tr><td>Output price (including thinking tokens)</td><td>Free</td><td>$3.00</td></tr>
<tr><td>Context caching price</td><td>Free</td><td>$0.05 (text / image / video) $0.10 (audio) $1.00 / 1,000,000 tokens per hour (storage price)</td></tr>
</tbody>
</table>

## Gemini Decision 2 {#gemini-decision-2}

*[`gemini-decision-2`](/docs/models/gemini-decision-2)*

Standard

<table>
<thead><tr><th>Feature</th><th>Free Tier</th><th>Paid Tier, per 1M tokens in USD</th></tr></thead>
<tbody>
<tr><th>Input price (text, image, video, audio, PDF)</th><th>Free</th><th>$0.10</th></tr>
<tr><td>Output price</td><td>Not applicable (0 output tokens)</td><td>Not applicable (0 output tokens)</td></tr>
</tbody>
</table>

## Gemini 2.5 Flash Image {#gemini-2.5-flash-image}

*[`gemini-2.5-flash-image`](/docs/models/gemini-2.5-flash-image)*

Standard

<table>
<thead><tr><th>Feature</th><th>Free Tier</th><th>Paid Tier, per 1M tokens in USD</th></tr></thead>
<tbody>
<tr><th>Input price</th><th>Not available</th><th>$0.30 (text / image)</th></tr>
<tr><td>Output price</td><td>Not available</td><td>$0.039 per image*</td></tr>
</tbody>
</table>

## Gemini 2.5 Pro Preview TTS {#gemini-2.5-pro-preview-tts}

*[`gemini-2.5-pro-preview-tts`](/docs/models/gemini-2.5-pro-preview-tts)*

Standard

<table>
<thead><tr><th>Feature</th><th>Free Tier</th><th>Paid Tier, per 1M tokens in USD</th></tr></thead>
<tbody>
<tr><th>Input price</th><th>Not available</th><th>$1.00 (text)</th></tr>
<tr><td>Output price</td><td>Not available</td><td>$20.00 (audio)</td></tr>
</tbody>
</table>
"""

    def test_parse_gemini_pricing_markdown_dates_tiers_and_filters(self) -> None:
        models_2026 = sync_gemini_pricing.parse_gemini_pricing_markdown(
            self.SAMPLE_MD, as_of=date(2026, 12, 21)
        )
        # Gemini 4 rates before 2027-01-12 cache-write change
        self.assertEqual(
            models_2026["gemini-4-carbon"],
            {"input": 4.0, "output": 20.0, "cache_read": 0.2, "cache_write": 0.0},
        )
        self.assertEqual(models_2026["gemini-helium"], models_2026["gemini-4-helium"])
        self.assertEqual(
            models_2026["gemini-helium"],
            {"input": 1.5, "output": 7.5, "cache_read": 0.075, "cache_write": 0.0},
        )
        # Date-gated intro pricing active on 2026-12-21
        self.assertEqual(
            models_2026["gemini-3.8-flash"],
            {"input": 0.75, "output": 3.75, "cache_read": 0.075, "cache_write": 0.0},
        )
        # Tiered <= 200k and -preview alias
        self.assertEqual(
            models_2026["gemini-3.1-pro-preview"],
            {"input": 2.0, "output": 12.0, "cache_read": 0.2, "cache_write": 0.0},
        )
        self.assertEqual(models_2026["gemini-3.1-pro"], models_2026["gemini-3.1-pro-preview"])
        # Modality-split ignores audio and storage price
        self.assertEqual(
            models_2026["gemini-3-flash-preview"],
            {"input": 0.5, "output": 3.0, "cache_read": 0.05, "cache_write": 0.0},
        )
        self.assertEqual(models_2026["gemini-3-flash"], models_2026["gemini-3-flash-preview"])
        # Non-text / zero-output models skipped
        self.assertNotIn("gemini-decision-2", models_2026)
        self.assertNotIn("gemini-2.5-flash-image", models_2026)
        self.assertNotIn("gemini-2.5-pro-preview-tts", models_2026)

        # Future dates: 2027-01-01 flips Gemini 3.8 Flash; 2027-01-12 enables Gemini 4 cache_write
        models_2027_jan1 = sync_gemini_pricing.parse_gemini_pricing_markdown(
            self.SAMPLE_MD, as_of=date(2027, 1, 1)
        )
        self.assertEqual(
            models_2027_jan1["gemini-3.8-flash"],
            {"input": 1.5, "output": 7.5, "cache_read": 0.15, "cache_write": 0.0},
        )
        self.assertEqual(models_2027_jan1["gemini-4-carbon"]["cache_write"], 0.0)

        models_2027_jan12 = sync_gemini_pricing.parse_gemini_pricing_markdown(
            self.SAMPLE_MD, as_of=date(2027, 1, 12)
        )
        self.assertEqual(models_2027_jan12["gemini-4-carbon"]["cache_write"], 5.0)
        self.assertEqual(models_2027_jan12["gemini-helium"]["cache_write"], 1.875)
        self.assertEqual(models_2027_jan12["gemini-4-helium"]["cache_write"], 1.875)

    def test_lookup_from_synced_gemini_table_and_override_precedence(self) -> None:
        t = TokenUsage(input=1_000_000, output=1_000_000, cache_read=1_000_000, cache_write=0)
        # Resolved directly from scripts/gemini_pricing.json (with -high suffix stripping)
        self.assertAlmostEqual(pricing.estimate_cost("gemini-helium-high", t), 9.075, places=6)
        self.assertAlmostEqual(pricing.estimate_cost("gemini-4-neon-high", t), 18.15, places=6)
        self.assertAlmostEqual(pricing.estimate_cost("gemini-4-carbon", t), 24.2, places=6)
        self.assertAlmostEqual(pricing.estimate_cost("gemini-3.8-flash", t), 4.575, places=6)

        # User override must still take precedence over scripts/gemini_pricing.json
        with tempfile.TemporaryDirectory() as tmp:
            override = Path(tmp) / "pricing.json"
            override.write_text(
                json.dumps(
                    {
                        "gemini-4-carbon": {
                            "input": 10.0,
                            "output": 50.0,
                            "cache_read": 1.0,
                            "cache_write": 0.0,
                        }
                    }
                ),
                encoding="utf-8",
            )
            self.assertAlmostEqual(
                pricing.estimate_cost("gemini-4-carbon", t, override_paths=[str(override)]),
                61.0,
                places=6,
            )


if __name__ == "__main__":
    unittest.main()
