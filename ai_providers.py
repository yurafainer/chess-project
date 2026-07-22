import asyncio
import os
import re
from dataclasses import dataclass
from pathlib import Path

import chess
import httpx
from google import genai
from google.genai import errors as genai_errors
from google.genai import types


def load_local_env(path: Path | None = None) -> None:
    """Load ignored local secrets without overriding deployment variables."""
    env_path = path or Path(__file__).with_name(".env")
    if not env_path.is_file():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, value = line.split("=", 1)
        os.environ.setdefault(name.strip(), value.strip().strip("\"'"))


load_local_env()


SYSTEM_INSTRUCTION = (
    "You are playing a chess game. Select a legal move that matches the requested playing level. "
    "Reply with exactly one move in UCI notation (for example e2e4 or e7e8q), "
    "with no explanation, punctuation, or markdown."
)

DIFFICULTY_INSTRUCTIONS = {
    "easy": "Play like a beginner: prefer simple moves and allow occasional strategic inaccuracies.",
    "medium": "Play like a solid club player: use sound tactics and strategy without exhaustive analysis.",
    "hard": "Play as strongly as possible: calculate carefully and choose the best move you can find.",
}

PROVIDER_LABELS = {
    "local": "ChatGPT",
    "gemini": "Gemini",
    "grok": "Grok",
    "claude": "Claude",
}

PROVIDER_SETTINGS = {
    "gemini": ("GEMINI_API_KEY", "GEMINI_MODEL", "gemini-3.5-flash"),
    "grok": ("XAI_API_KEY", "XAI_MODEL", "grok-4.3"),
    "claude": ("ANTHROPIC_API_KEY", "ANTHROPIC_MODEL", "claude-haiku-4-5-20251001"),
}


class ProviderConfigurationError(Exception):
    pass


class ProviderResponseError(Exception):
    pass


@dataclass(frozen=True)
class ProviderResult:
    move: chess.Move
    model: str


def provider_statuses() -> list[dict]:
    statuses = [
        {
            "id": "local",
            "label": PROVIDER_LABELS["local"],
            "enabled": True,
            "model": "minimax",
        }
    ]

    for provider, (key_name, model_name, default_model) in PROVIDER_SETTINGS.items():
        statuses.append(
            {
                "id": provider,
                "label": PROVIDER_LABELS[provider],
                "enabled": bool(os.getenv(key_name)),
                "model": os.getenv(model_name, default_model),
            }
        )
    return statuses


def provider_model(provider: str) -> str:
    if provider == "local":
        return "minimax"
    _, model_name, default_model = PROVIDER_SETTINGS[provider]
    return os.getenv(model_name, default_model)


def require_api_key(provider: str) -> str:
    key_name, _, _ = PROVIDER_SETTINGS[provider]
    api_key = os.getenv(key_name)
    if not api_key:
        raise ProviderConfigurationError(
            f"{PROVIDER_LABELS[provider]} is not configured on the server ({key_name} is missing)."
        )
    return api_key


def build_prompt(
    board: chess.Board,
    pgn_history: str,
    difficulty: str = "medium",
    previous_error: str = "",
) -> str:
    side = "White" if board.turn == chess.WHITE else "Black"
    legal_moves = " ".join(move.uci() for move in board.legal_moves)
    history = pgn_history.strip() or "No moves recorded."
    level = difficulty if difficulty in DIFFICULTY_INSTRUCTIONS else "medium"
    prompt = (
        f"Side to move: {side}\n"
        f"Playing level: {level}. {DIFFICULTY_INSTRUCTIONS[level]}\n"
        f"FEN: {board.fen()}\n"
        f"Move history: {history}\n"
        f"Legal UCI moves: {legal_moves}\n"
        "Choose exactly one move from the legal move list."
    )
    if previous_error:
        prompt += f"\nYour previous response was invalid: {previous_error}"
    return prompt


def parse_legal_uci(raw_text: str, board: chess.Board) -> chess.Move:
    candidates = re.findall(
        r"(?<![a-z0-9])([a-h][1-8][a-h][1-8][qrbn]?)(?![a-z0-9])",
        raw_text.lower(),
    )
    for candidate in candidates:
        try:
            move = chess.Move.from_uci(candidate)
        except ValueError:
            continue
        if move in board.legal_moves:
            return move
    raise ProviderResponseError("The model did not return a legal UCI move.")


def describe_api_error(provider: str, exc: Exception) -> str:
    label = PROVIDER_LABELS[provider]
    if isinstance(exc, genai_errors.APIError):
        code = getattr(exc, "code", "unknown")
        status = getattr(exc, "status", None)
        detail = str(getattr(exc, "message", "") or "")
        detail = detail.strip().replace("\n", " ")
        detail = re.sub(r"https?://\S+", "the provider documentation", detail)[:300]
        status_text = f" {status}" if status else ""
        suffix = f": {detail}" if detail else ""
        return f"{label} API returned HTTP {code}{status_text}{suffix}"

    if isinstance(exc, httpx.HTTPStatusError):
        status = exc.response.status_code
        detail = ""
        try:
            payload = exc.response.json()
            error = payload.get("error", payload) if isinstance(payload, dict) else {}
            if isinstance(error, dict):
                detail = str(error.get("message") or error.get("detail") or "")
            elif isinstance(error, str):
                detail = error
        except (ValueError, TypeError):
            detail = ""
        if not detail:
            detail = exc.response.text
        detail = detail.strip().replace("\n", " ")
        detail = re.sub(r"https?://\S+", "the provider billing page", detail)[:300]
        suffix = f": {detail}" if detail else ""
        return f"{label} API returned HTTP {status}{suffix}"

    if isinstance(exc, httpx.ConnectError):
        cause = str(exc.__cause__ or exc)
        if "CERTIFICATE_VERIFY_FAILED" in cause:
            return f"{label} SSL certificate verification failed. Install truststore and restart the backend."
        return f"{label} API connection failed."

    return f"{label} API request failed ({type(exc).__name__})."


async def request_gemini(prompt: str) -> str:
    api_key = require_api_key("gemini")
    model = provider_model("gemini")

    def generate() -> str:
        client = genai.Client(api_key=api_key)
        response = client.models.generate_content(
            model=model,
            contents=prompt,
            config=types.GenerateContentConfig(
                system_instruction=SYSTEM_INSTRUCTION,
                max_output_tokens=256,
                temperature=0.2,
            ),
        )
        return response.text or ""

    return await asyncio.to_thread(generate)


async def request_grok(prompt: str) -> str:
    api_key = require_api_key("grok")
    payload = {
        "model": provider_model("grok"),
        "messages": [
            {"role": "system", "content": SYSTEM_INSTRUCTION},
            {"role": "user", "content": prompt},
        ],
        "max_tokens": 32,
    }
    headers = {"Authorization": f"Bearer {api_key}"}
    async with httpx.AsyncClient(timeout=45) as client:
        response = await client.post(
            "https://api.x.ai/v1/chat/completions",
            headers=headers,
            json=payload,
        )
        response.raise_for_status()
        data = response.json()
    return data["choices"][0]["message"]["content"] or ""


async def request_claude(prompt: str) -> str:
    api_key = require_api_key("claude")
    payload = {
        "model": provider_model("claude"),
        "system": SYSTEM_INSTRUCTION,
        "max_tokens": 32,
        "messages": [{"role": "user", "content": prompt}],
    }
    headers = {
        "x-api-key": api_key,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
    }
    async with httpx.AsyncClient(timeout=45) as client:
        response = await client.post(
            "https://api.anthropic.com/v1/messages",
            headers=headers,
            json=payload,
        )
        response.raise_for_status()
        data = response.json()
    return " ".join(
        block.get("text", "")
        for block in data.get("content", [])
        if block.get("type") == "text"
    )


REMOTE_REQUESTS = {
    "gemini": request_gemini,
    "grok": request_grok,
    "claude": request_claude,
}


async def select_remote_move(
    provider: str,
    board: chess.Board,
    pgn_history: str,
    difficulty: str = "medium",
) -> ProviderResult:
    if provider not in REMOTE_REQUESTS:
        raise ProviderConfigurationError(f"Unknown AI provider: {provider}")

    previous_error = ""
    last_response = ""
    for _ in range(2):
        prompt = build_prompt(board, pgn_history, difficulty, previous_error)
        try:
            raw_text = await REMOTE_REQUESTS[provider](prompt)
            last_response = raw_text
            move = parse_legal_uci(raw_text, board)
            return ProviderResult(move=move, model=provider_model(provider))
        except ProviderConfigurationError:
            raise
        except ProviderResponseError:
            previous_error = "response was not one of the supplied legal UCI moves"
        except Exception as exc:
            raise ProviderResponseError(describe_api_error(provider, exc)) from exc

    preview = last_response.strip().replace("\n", " ")[:120]
    suffix = f" Response: {preview}" if preview else " The model returned an empty response."
    raise ProviderResponseError(
        f"{PROVIDER_LABELS[provider]} failed to return a legal move after two attempts.{suffix}"
    )
