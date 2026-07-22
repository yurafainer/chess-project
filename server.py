from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
import chess
import random
import os
from pathlib import Path

try:
    import truststore

    # Use the native Windows certificate store. This also lets Windows fetch
    # missing intermediate certificates on managed/corporate networks.
    truststore.inject_into_ssl()
except ImportError:
    # Standard OpenSSL/certifi verification remains active on deployments
    # where truststore is not installed.
    pass

from ai_providers import (
    PROVIDER_LABELS,
    ProviderConfigurationError,
    ProviderResponseError,
    provider_statuses,
    select_remote_move,
)

app = FastAPI(title="Chess AI Arena API")
STATIC_DIR = Path(__file__).with_name("static")

# רשימת הכתובות המורשות לגשת לשרת זה
origins = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "https://yurafainer.github.io",
]
origins.extend(
    origin.strip()
    for origin in os.getenv("ALLOWED_ORIGINS", "").split(",")
    if origin.strip()
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

PIECE_VALUES = {
    "p": 1,
    "n": 3,
    "b": 3,
    "r": 5,
    "q": 9,
    "k": 0,
}


def evaluate_board(board: chess.Board) -> float:
    score = 0.0
    for square in chess.SQUARES:
        piece = board.piece_at(square)
        if not piece:
            continue
        value = PIECE_VALUES[piece.symbol().lower()]
        score += value if piece.color == chess.WHITE else -value
    return score


def minimax(board: chess.Board, depth: int, alpha: float, beta: float, maximizing: bool):
    if depth == 0 or board.is_game_over():
        return evaluate_board(board), None

    best_move = None
    if maximizing:
        max_eval = -float('inf')
        for move in board.legal_moves:
            board.push(move)
            eval_score, _ = minimax(board, depth - 1, alpha, beta, False)
            board.pop()
            if eval_score > max_eval:
                max_eval = eval_score
                best_move = move
            alpha = max(alpha, eval_score)
            if beta <= alpha:
                break
        return max_eval, best_move
    else:
        min_eval = float('inf')
        for move in board.legal_moves:
            board.push(move)
            eval_score, _ = minimax(board, depth - 1, alpha, beta, True)
            board.pop()
            if eval_score < min_eval:
                min_eval = eval_score
                best_move = move
            beta = min(beta, eval_score)
            if beta <= alpha:
                break
        return min_eval, best_move


def select_local_ai_move(board: chess.Board, depth: int = 2, difficulty: str | None = None):
    """Select an AI move. Difficulty can influence search depth or randomness.

    difficulty: 'easy'|'medium'|'hard' or None
    """
    # map difficulty to depth if provided
    if isinstance(difficulty, str):
        d = difficulty.lower()
        if d == "easy":
            # easy: small depth and some randomness
            depth = 1
        elif d == "medium":
            depth = max(depth, 2)
        elif d == "hard":
            depth = max(depth, 3)

    # easy random move chance
    if isinstance(difficulty, str) and difficulty.lower() == "easy":
        # 35% of the time pick a random legal move to simulate weaker play
        if random.random() < 0.35:
            legal_moves = list(board.legal_moves)
            if not legal_moves:
                raise ValueError("No legal AI moves available.")
            return random.choice(legal_moves)

    _, move = minimax(board, depth, -float('inf'), float('inf'), board.turn == chess.WHITE)
    if move is None:
        raise ValueError("No legal AI moves available.")
    return move


@app.get('/')
def read_root():
    index_file = STATIC_DIR / "index.html"
    if index_file.is_file():
        return FileResponse(index_file)
    return {'message': 'Welcome to the Chess AI Arena Server!'}


@app.get('/api/providers')
def get_providers():
    return {'providers': provider_statuses()}


@app.post('/api/move')
async def make_ai_move(request: Request):
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail='Request body must be valid JSON.')

    fen = body.get('fen') or body.get('FEN')
    pgn_history = body.get('pgn_history') or body.get('pgnHistory') or body.get('history') or ''

    if not isinstance(fen, str) or not fen.strip():
        raise HTTPException(status_code=400, detail='Invalid or missing \'fen\' field in request body.')

    if isinstance(pgn_history, list):
        pgn_history = ' '.join(map(str, pgn_history))
    elif not isinstance(pgn_history, str):
        raise HTTPException(status_code=400, detail='\'pgn_history\' must be a string or array of moves.')

    try:
        board = chess.Board(fen)
    except ValueError:
        raise HTTPException(status_code=400, detail='Invalid FEN string provided.')

    if board.is_game_over():
        return {
            'game_over': True,
            'move': None,
            'move_uci': None,
            'move_san': None,
            'detail': 'Game is already over.'
        }

    provider = body.get("provider", "local")
    if not isinstance(provider, str):
        raise HTTPException(status_code=400, detail="'provider' must be a string.")
    provider = provider.strip().lower()
    if provider not in PROVIDER_LABELS:
        raise HTTPException(status_code=400, detail=f"Unknown AI provider: {provider}")

    difficulty = body.get("difficulty") or body.get("level")

    # map difficulty to a search depth default
    depth_map = {"easy": 1, "medium": 2, "hard": 3}
    depth = 2
    if isinstance(difficulty, str) and difficulty.lower() in depth_map:
        depth = depth_map[difficulty.lower()]

    model = 'minimax'
    try:
        if provider == 'local':
            ai_move = select_local_ai_move(board, depth=depth, difficulty=difficulty)
        else:
            provider_result = await select_remote_move(
                provider,
                board,
                pgn_history,
                difficulty if isinstance(difficulty, str) else 'medium',
            )
            ai_move = provider_result.move
            model = provider_result.model
    except ProviderConfigurationError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ProviderResponseError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail=f'{PROVIDER_LABELS[provider]} failed to choose a move.',
        ) from exc

    result_board = board.copy()
    result_board.push(ai_move)

    return {
        'game_over': result_board.is_game_over(),
        'move': ai_move.uci(),
        'move_uci': ai_move.uci(),
        'move_san': board.san(ai_move),
        'difficulty': difficulty or 'medium',
        'provider': provider,
        'model': model,
    }


if STATIC_DIR.is_dir():
    assets_dir = STATIC_DIR / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def serve_spa(path: str):
        requested_file = (STATIC_DIR / path).resolve()
        if STATIC_DIR.resolve() in requested_file.parents and requested_file.is_file():
            return FileResponse(requested_file)
        return FileResponse(STATIC_DIR / "index.html")
