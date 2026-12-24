import os
import unittest

import httpx
from unittest.mock import patch

import chess
from fastapi.testclient import TestClient

from server import app, parse_legal_move
from ai_providers import ProviderError


class ArenaTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.board = chess.Board()

    def post(self, **overrides):
        payload = {"fen": self.board.fen(), "provider": "gemini"}
        payload.update(overrides)
        return self.client.post("/api/move", json=payload)

    def test_legal_moves_and_ambiguous_output(self):
        self.assertEqual(parse_legal_move(self.board, "e2e4").uci(), "e2e4")
        self.assertEqual(parse_legal_move(self.board, "Nf3").uci(), "g1f3")
        for text in ("--", "0000", "e2e5", "e4 or d4", "My move is e4"):
            self.assertIsNone(parse_legal_move(self.board, text))

    def test_invalid_board_and_parameters(self):
        for payload in ({"fen": "invalid"}, {"fen": "8/8/8/8/8/8/8/8 w - - 0 1"},
                        {"difficulty": "invalid"}, {"provider": "invalid"}):
            self.assertEqual(self.post(**payload).status_code, 400)

    @patch("server.request_move", side_effect=["e2e5", "e2e4"])
    def test_retry_and_legal_move(self, mocked):
        response = self.post()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["move_uci"], "e2e4")
        self.assertEqual(response.json()["attempts_used"], 2)
        self.assertEqual(mocked.call_count, 2)

    @patch("server.request_move", return_value="e2e5")
    def test_repeated_illegal_move(self, mocked):
        self.assertEqual(self.post().status_code, 422)
        self.assertEqual(mocked.call_count, 3)

    @patch("server.request_move", side_effect=ProviderError("offline"))
    def test_provider_failure(self, mocked):
        self.assertEqual(self.post().status_code, 503)

    @patch("server.request_move")
    def test_checkmate_no_ai_call(self, mocked):
        for san in ("f3", "e5", "g4", "Qh4#"):
            self.board.push_san(san)
        self.assertEqual(self.post().json(), {"game_over": True, "result": "0-1"})
        mocked.assert_not_called()

    @patch("server.request_move")
    def test_repetition_from_pgn(self, mocked):
        sequence = "1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8 *"
        for san in ("Nf3", "Nf6", "Ng1", "Ng8") * 2:
            self.board.push_san(san)
        self.assertEqual(self.post(pgn_history=sequence).json(),
                         {"game_over": True, "result": "1/2-1/2"})
        mocked.assert_not_called()

    def test_history_mismatch(self):
        self.assertEqual(self.post(pgn_history="1. e4 *").status_code, 400)

    @patch.dict(os.environ, {"OPENAI_API_KEY": "test-placeholder"}, clear=True)
    @patch("ai_providers.httpx.post")
    def test_openai_check_and_move_use_same_payload(self, upstream):
        upstream.return_value = httpx.Response(
            200, json={"status": "completed", "output": [
                {"content": [{"type": "output_text", "text": "e2e4"}]}
            ]}, request=httpx.Request("POST", "https://api.openai.test"),
        )
        check = self.client.post("/api/providers/check", json={"provider": "chatgpt"})
        self.assertEqual(check.status_code, 200)
        self.assertTrue(check.json()["available"])
        self.assertEqual(check.json()["model"], "gpt-6.2-sol")
        self.assertEqual(self.post(provider="chatgpt").json()["move_uci"], "e2e4")
        first, second = [call.kwargs["json"] for call in upstream.call_args_list]
        self.assertEqual(first, second)
        self.assertIn("Legal UCI moves:", first["input"])

    @patch.dict(os.environ, {"ANTHROPIC_API_KEY": "test-placeholder"}, clear=True)
    @patch("ai_providers.httpx.post")
    def test_claude_check_and_move_classify_billing_error(self, upstream):
        upstream.return_value = httpx.Response(
            400, json={"error": {"type": "invalid_request_error",
                                "message": "Your credit balance is too low. SECRET_SENTINEL"}},
            request=httpx.Request("POST", "https://api.anthropic.test"),
        )
        check = self.client.post("/api/providers/check", json={"provider": "claude"})
        self.assertEqual(check.status_code, 200)
        self.assertFalse(check.json()["available"])
        self.assertIn("billing or credits", check.json()["detail"])
        self.assertNotIn("SECRET_SENTINEL", check.text)
        move = self.post(provider="claude")
        self.assertEqual(move.status_code, 503)
        self.assertIn("billing or credits", move.json()["detail"])
        self.assertNotIn("SECRET_SENTINEL", move.text)
        self.assertEqual(upstream.call_count, 2)  # no retries for a billing failure

if __name__ == "__main__":
    unittest.main()
