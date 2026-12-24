import os
import unittest
from unittest.mock import patch

import httpx

from ai_providers import (
    ANTHROPIC_DEFAULT_MODEL,
    OPENAI_DEFAULT_MODEL,
    ProviderError,
    _find_free_openrouter_model,
    provider_catalog,
    request_move,
)


def response(status=200, payload=None, headers=None):
    return httpx.Response(
        status,
        json=payload if payload is not None else {},
        headers=headers,
        request=httpx.Request("POST", "https://api.example.test"),
    )


class ProviderTests(unittest.TestCase):
    def setUp(self):
        self.env = patch.dict(os.environ, {
            "OPENAI_API_KEY": "test-openai",
            "ANTHROPIC_API_KEY": "test-claude",
            "OPENROUTER_API_KEY": "test-openrouter",
        }, clear=True)
        self.env.start()
        self.addCleanup(self.env.stop)

    def test_defaults_and_whitespace_key(self):
        os.environ["OPENAI_MODEL"] = " "
        os.environ["GEMINI_API_KEY"] = "  "
        catalog = {item.key: item for item in provider_catalog()}
        self.assertEqual(catalog["chatgpt"].model, OPENAI_DEFAULT_MODEL)
        self.assertEqual(catalog["claude"].model, ANTHROPIC_DEFAULT_MODEL)
        self.assertFalse(catalog["gemini"].configured)

    @patch("ai_providers.httpx.post")
    def test_openai_luna_request_and_nested_response(self, post):
        os.environ["OPENAI_MODEL"] = "gpt-6-luna"
        post.return_value = response(payload={
            "status": "completed",
            "output": [{"type": "reasoning"}, {
                "type": "message", "content": [{"type": "output_text", "text": "e2e4"}]
            }],
        })
        self.assertEqual(request_move("chatgpt", "position"), "e2e4")
        sent = post.call_args.kwargs["json"]
        self.assertEqual(sent["model"], "gpt-6-luna")
        self.assertEqual(sent["reasoning"], {"effort": "none"})
        self.assertEqual(sent["max_output_tokens"], 512)

    @patch("ai_providers.httpx.post")
    def test_sol_62_reasoning_is_low_and_bounded(self, post):
        os.environ["OPENAI_MODEL"] = "gpt-6.2-sol"
        post.return_value = response(payload={"output": [
            {"type": "reasoning"},
            {"type": "message", "content": [{"type": "output_text", "text": "e2e4"}]}
        ]})
        self.assertEqual(request_move("chatgpt", "position"), "e2e4")
        sent = post.call_args.kwargs["json"]
        self.assertEqual(sent["model"], "gpt-6.2-sol")
        self.assertEqual(sent["reasoning"], {"effort": "low"})
        self.assertEqual(sent["max_output_tokens"], 1536)
        self.assertEqual(post.call_args.kwargs["timeout"], 16)

    @patch("ai_providers.httpx.post")
    def test_explicit_legacy_openai_model_is_preserved(self, post):
        os.environ["OPENAI_MODEL"] = "gpt-5-mini"
        post.return_value = response(payload={"output_text": "e2e4"})
        self.assertEqual(request_move("chatgpt", "position"), "e2e4")
        self.assertEqual(post.call_args.kwargs["json"]["model"], "gpt-5-mini")
        self.assertNotIn("reasoning", post.call_args.kwargs["json"])

    @patch("ai_providers.httpx.post")
    def test_haiku_55_no_unsupported_sampling_or_thinking(self, post):
        os.environ["ANTHROPIC_MODEL"] = "claude-haiku-5-5"
        post.return_value = response(payload={
            "stop_reason": "end_turn",
            "content": [{"type": "text", "text": "e2e4"}]
        })
        self.assertEqual(request_move("claude", "position"), "e2e4")
        sent = post.call_args.kwargs["json"]
        self.assertEqual(sent["model"], "claude-haiku-5-5")
        self.assertEqual(sent["thinking"], {"type": "disabled"})
        self.assertNotIn("temperature", sent)
        self.assertNotIn("top_p", sent)
        self.assertNotIn("top_k", sent)
        self.assertGreaterEqual(sent["max_tokens"], 128)

    @patch("ai_providers.httpx.post")
    def test_sonnet_56_adaptive_thinking_and_bounded_budget(self, post):
        os.environ["ANTHROPIC_MODEL"] = "claude-sonnet-5-6"
        post.return_value = response(payload={"content": [
            {"type": "thinking", "thinking": "hidden"},
            {"type": "text", "text": "e2e4"}
        ]})
        self.assertEqual(request_move("claude", "position"), "e2e4")
        sent = post.call_args.kwargs["json"]
        self.assertEqual(sent["model"], "claude-sonnet-5-6")
        self.assertEqual(sent["thinking"], {"type": "adaptive"})
        self.assertEqual(sent["output_config"], {"effort": "low"})
        self.assertNotIn("temperature", sent)
        self.assertEqual(sent["max_tokens"], 1536)
        self.assertEqual(post.call_args.kwargs["headers"]["anthropic-version"], "2026-10-21")
        self.assertEqual(post.call_args.kwargs["timeout"], 16)

    @patch("ai_providers.httpx.post")
    def test_explicit_legacy_claude_model_is_preserved(self, post):
        os.environ["ANTHROPIC_MODEL"] = "claude-haiku-4-5-20251001"
        post.return_value = response(payload={"content": [{"type": "text", "text": "e2e4"}]})
        self.assertEqual(request_move("claude", "position"), "e2e4")
        sent = post.call_args.kwargs["json"]
        self.assertEqual(sent["model"], "claude-haiku-4-5-20251001")
        self.assertEqual(sent["temperature"], 0.1)
        self.assertNotIn("thinking", sent)

    @patch("ai_providers.httpx.post")
    def test_output_blocks_do_not_hide_ambiguity(self, post):
        post.return_value = response(payload={
            "output": [{"content": [{"type": "output_text", "text": "e2e4"},
                                    {"type": "output_text", "text": "d2d4"}]}],
        })
        self.assertEqual(request_move("chatgpt", "position"), "e2e4\nd2d4")
        post.return_value = response(payload={
            "content": [{"type": "text", "text": "e2e4"}, {"type": "text", "text": "d2d4"}],
        })
        self.assertEqual(request_move("claude", "position"), "e2e4\nd2d4")

    @patch("ai_providers.httpx.post")
    def test_incomplete_or_truncated_output_is_not_accepted(self, post):
        post.return_value = response(payload={"status": "incomplete", "output_text": "e2e4"})
        with self.assertRaisesRegex(ProviderError, "incomplete"):
            request_move("chatgpt", "position")
        post.return_value = response(payload={
            "stop_reason": "max_tokens", "content": [{"type": "text", "text": "e2e4"}],
        })
        with self.assertRaisesRegex(ProviderError, "truncated"):
            request_move("claude", "position")

    @patch("ai_providers.httpx.post")
    def test_realistic_error_classification_and_no_secret_leak(self, post):
        private = "sk-fake-super-secret-test"
        cases = [
            ("chatgpt", 404, {"code": "model_not_found", "message": private}, "model or resource not available"),
            ("claude", 400, {"type": "invalid_request_error", "message": "Your credit balance is too low. " + private}, "billing or credits"),
            ("chatgpt", 429, {"code": "insufficient_quota", "message": private}, "billing or credits"),
            ("claude", 400, {"type": "invalid_request_error", "message": private}, "model or request configuration rejected"),
            ("chatgpt", 401, {"message": private}, "API key rejected"),
            ("chatgpt", 403, {"message": private}, "access denied"),
            ("chatgpt", 429, {"message": private}, "rate limit or quota"),
        ]
        for provider, status, error, expected in cases:
            with self.subTest(provider=provider, status=status):
                post.return_value = response(status, {"error": error}, {"x-request-id": "req_test123"})
                with self.assertLogs("ai_providers", level="WARNING") as logs:
                    with self.assertRaises(ProviderError) as ctx:
                        request_move(provider, "position")
                self.assertIn(expected, str(ctx.exception))
                self.assertNotIn(private, str(ctx.exception))
                self.assertNotIn(private, "\n".join(logs.output))
                self.assertIn("req_test123", "\n".join(logs.output))

    @patch("ai_providers.httpx.get")
    def test_free_lookup_accepts_zero_variants_but_never_paid_or_unknown(self, get):
        get.return_value = response(payload={"data": [
            {"id": "qwen/a-paid", "pricing": {"prompt": "0", "completion": "0.1"}},
            {"id": "qwen/b-per-request", "pricing": {"prompt": 0, "completion": 0, "request": "0.001"}},
            {"id": "qwen/c-missing", "pricing": {"prompt": 0}},
            {"id": "other/free:free", "pricing": {"prompt": 0, "completion": 0}},
            {"id": "qwen/z-free:free", "pricing": {"prompt": "0.0000", "completion": 0.0, "request": 0}},
        ]})
        self.assertEqual(_find_free_openrouter_model("fake", "qwen"), "qwen/z-free:free")
        get.return_value = response(payload={"data": [
            {"id": "qwen/paid", "pricing": {"prompt": "0", "completion": "0.0001"}},
        ]})
        with self.assertRaisesRegex(ProviderError, "No free Qwen model"):
            _find_free_openrouter_model("fake", "qwen")

    @patch("ai_providers.httpx.post")
    def test_malformed_upstream_response_is_safe(self, post):
        post.return_value = response(payload=["bad"])
        with self.assertRaisesRegex(ProviderError, "unexpected response format"):
            request_move("chatgpt", "position")

if __name__ == "__main__":
    unittest.main()
