import re
import time
from pathlib import Path

import chess
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from ai_providers import ProviderError, provider_catalog, request_move

load_dotenv()

app = FastAPI(title="AI Chess Arena API")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class MoveRequest(BaseModel):
    fen: str = Field(min_length=1, max_length=128)
    pgn_history: str = Field(default="", max_length=30000)
    provider: str = "gemini"
    difficulty: str = "medium"


class ProviderCheckRequest(BaseModel):
    provider: str


@app.get("/api/health")
def read_root():
    return {"message": "AI Chess Arena Server is running."}


@app.get("/api/providers")
def get_providers():
    return {"providers": [provider.__dict__ for provider in provider_catalog()]}


@app.post("/api/providers/check")
def check_provider(request: ProviderCheckRequest):
    provider = request.provider.lower()
    provider_info = next(
        (item for item in provider_catalog() if item.key == provider),
        None,
    )
    if not provider_info:
        raise HTTPException(status_code=404, detail="Unknown AI provider.")
    if not provider_info.configured:
        return {
            "provider": provider,
            "available": False,
            "detail": "API key is not configured.",
        }

    board = chess.Board()
    started_at = time.perf_counter()
    try:
        raw_move = request_move(
            provider,
            "Starting chess position. You are playing White. Return one legal move.",
        )
        move = parse_legal_move(board, raw_move)
        if not move:
            return {
                "provider": provider,
                "available": False,
                "detail": "The provider responded, but did not return a legal move.",
            }
        return {
            "provider": provider,
            "available": True,
            "model": provider_info.model,
            "latency_ms": round((time.perf_counter() - started_at) * 1000),
        }
    except ProviderError as error:
        return {
            "provider": provider,
            "available": False,
            "detail": str(error),
        }


def parse_legal_move(board: chess.Board, raw_response: str) -> chess.Move | None:
    candidates = re.findall(
        r"\b(?:[a-h][1-8][a-h][1-8][qrbn]?|O-O-O|O-O|0-0-0|0-0|"
        r"[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?)\b",
        raw_response,
        flags=re.IGNORECASE,
    )
    if raw_response.strip():
        candidates.insert(0, raw_response.strip())

    for candidate in dict.fromkeys(candidates):
        cleaned = candidate.strip().rstrip(".,;")
        try:
            move = chess.Move.from_uci(cleaned.lower())
            if move in board.legal_moves:
                return move
        except ValueError:
            pass
        try:
            move = board.parse_san(cleaned.replace("0", "O"))
            if move in board.legal_moves:
                return move
        except ValueError:
            pass
    return None


@app.post("/api/move")
def make_ai_move(request: MoveRequest):
    try:
        board = chess.Board(request.fen)
    except ValueError as error:
        raise HTTPException(status_code=400, detail="Invalid FEN position.") from error

    if not board.is_valid():
        raise HTTPException(status_code=400, detail="Illegal chess position.")
    if request.difficulty not in {"easy", "medium", "hard", "expert"}:
        raise HTTPException(status_code=400, detail="Unknown difficulty.")
    if request.provider.lower() not in {item.key for item in provider_catalog()}:
        raise HTTPException(status_code=400, detail="Unknown AI provider.")
    if board.is_game_over():
        return {"game_over": True, "result": board.result()}

    base_prompt = (
        f"Current position (FEN): {request.fen}\n"
        f"Move history: {request.pgn_history or 'No moves yet.'}\n"
        f"Difficulty: {request.difficulty}\n"
        f"Legal UCI moves: {' '.join(move.uci() for move in board.legal_moves)}\n"
        "Return your legal move."
    )
    last_response = ""

    for attempt in range(1, 4):
        prompt = base_prompt
        if last_response:
            prompt += (
                "\nYour previous response was not legal in this position. "
                "Return a different legal move."
            )
        try:
            raw_move = request_move(request.provider, prompt)
        except ProviderError as error:
            raise HTTPException(status_code=503, detail=str(error)) from error

        move = parse_legal_move(board, raw_move)
        if move:
            return {
                "game_over": False,
                "provider": request.provider,
                "move_uci": move.uci(),
                "move_san": board.san(move),
                "attempts_used": attempt,
            }
        last_response = raw_move

    raise HTTPException(
        status_code=422,
        detail=(
            f"{request.provider} did not return a legal move after 3 attempts. "
            "No valid move was returned."
        ),
    )


frontend_dist = Path(__file__).parent / "UI" / "frontend" / "dist"
if frontend_dist.is_dir():
    app.mount(
        "/",
        StaticFiles(directory=frontend_dist, html=True),
        name="frontend",
    )
