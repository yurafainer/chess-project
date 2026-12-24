import io
import time
from pathlib import Path

import chess
import chess.pgn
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
            build_move_prompt(board, "", "medium"),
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
    cleaned = raw_response.strip().strip("`").strip().rstrip(".,;")
    # A response containing several candidate moves is ambiguous: retry rather
    # than silently choosing a move on behalf of the contestant.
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



def build_move_prompt(board: chess.Board, history: str, difficulty: str) -> str:
    return (
        f"Current position (FEN): {board.fen()}\n"
        f"Move history: {history or 'No moves yet.'}\n"
        f"Difficulty: {difficulty}\n"
        f"Legal UCI moves: {' '.join(move.uci() for move in board.legal_moves)}\n"
        "Return your legal move."
    )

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
    if request.pgn_history.strip():
        try:
            history = chess.pgn.read_game(io.StringIO(request.pgn_history))
            if history is None or history.errors or history.end().board().fen() != board.fen():
                raise ValueError("PGN and FEN do not match")
            board = history.end().board()
        except (ValueError, TypeError) as error:
            raise HTTPException(status_code=400, detail="Invalid or inconsistent move history.") from error
    if board.is_game_over() or board.is_repetition(3) or board.is_fifty_moves():
        outcome = board.outcome()
        return {"game_over": True, "result": outcome.result() if outcome else "1/2-1/2"}

    base_prompt = build_move_prompt(board, request.pgn_history, request.difficulty)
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
