"""Run a resumable local-ChatGPT (minimax) versus Gemini tournament."""

import argparse
import asyncio
import json
import os
import time
from pathlib import Path

import chess

from ai_providers import ProviderResponseError, load_local_env, select_remote_move
from server import select_local_ai_move


def empty_report(target_games: int, difficulty: str, max_plies: int) -> dict:
    return {
        "configuration": {
            "target_games": target_games,
            "difficulty": difficulty,
            "max_plies": max_plies,
            "white_colors_alternate": True,
        },
        "games": [],
    }


def save_report(path: Path, report: dict) -> None:
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(path)


async def gemini_move(board: chess.Board, history: str, difficulty: str) -> chess.Move:
    delay = 5
    for attempt in range(6):
        try:
            result = await select_remote_move("gemini", board, history, difficulty)
            return result.move
        except ProviderResponseError:
            if attempt == 5:
                raise
            await asyncio.sleep(delay)
            delay = min(delay * 2, 60)
    raise RuntimeError("Gemini retry loop ended unexpectedly")


async def play_game(number: int, difficulty: str, max_plies: int) -> dict:
    board = chess.Board()
    chatgpt_color = chess.WHITE if number % 2 == 1 else chess.BLACK
    started = time.monotonic()
    gemini_seconds = 0.0
    gemini_calls = 0

    try:
        while not board.is_game_over(claim_draw=True) and board.ply() < max_plies:
            if board.turn == chatgpt_color:
                move = select_local_ai_move(board, difficulty=difficulty)
            else:
                call_started = time.monotonic()
                move = await gemini_move(board, " ".join(board.move_stack[i].uci() for i in range(len(board.move_stack))), difficulty)
                gemini_seconds += time.monotonic() - call_started
                gemini_calls += 1
            board.push(move)

        capped = not board.is_game_over(claim_draw=True)
        outcome = board.outcome(claim_draw=True)
        result = outcome.result() if outcome else "1/2-1/2"
        winner = "draw"
        if result != "1/2-1/2":
            winner_color = chess.WHITE if result == "1-0" else chess.BLACK
            winner = "chatgpt" if winner_color == chatgpt_color else "gemini"
        return {
            "game": number,
            "chatgpt_color": "white" if chatgpt_color else "black",
            "result": result,
            "winner": winner,
            "termination": "max_plies" if capped else outcome.termination.name.lower(),
            "plies": board.ply(),
            "seconds": round(time.monotonic() - started, 3),
            "gemini_calls": gemini_calls,
            "gemini_average_seconds": round(gemini_seconds / gemini_calls, 3) if gemini_calls else 0,
            "final_fen": board.fen(),
            "error": None,
        }
    except Exception as exc:
        return {
            "game": number,
            "chatgpt_color": "white" if chatgpt_color else "black",
            "result": None,
            "winner": None,
            "termination": "error",
            "plies": board.ply(),
            "seconds": round(time.monotonic() - started, 3),
            "gemini_calls": gemini_calls,
            "gemini_average_seconds": round(gemini_seconds / gemini_calls, 3) if gemini_calls else 0,
            "final_fen": board.fen(),
            "error": f"{type(exc).__name__}: {exc}",
        }


async def run(args: argparse.Namespace) -> None:
    load_local_env(Path(args.env_file))
    if not os.getenv("GEMINI_API_KEY"):
        raise SystemExit("GEMINI_API_KEY is missing")

    output = Path(args.output)
    if output.exists() and args.resume:
        report = json.loads(output.read_text(encoding="utf-8"))
    else:
        report = empty_report(args.games, args.difficulty, args.max_plies)

    completed = {game["game"] for game in report["games"]}
    pending = [number for number in range(1, args.games + 1) if number not in completed]
    semaphore = asyncio.Semaphore(args.concurrency)

    async def limited_game(number: int) -> dict:
        async with semaphore:
            return await play_game(number, args.difficulty, args.max_plies)

    tasks = [asyncio.create_task(limited_game(number)) for number in pending]
    for task in asyncio.as_completed(tasks):
        game = await task
        report["games"].append(game)
        report["games"].sort(key=lambda item: item["game"])
        save_report(output, report)
        print(
            f"game={game['game']}/{args.games} winner={game['winner']} "
            f"plies={game['plies']} seconds={game['seconds']} error={game['error']}",
            flush=True,
        )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--games", type=int, default=50)
    parser.add_argument("--difficulty", choices=("easy", "medium", "hard"), default="medium")
    parser.add_argument("--max-plies", type=int, default=160)
    parser.add_argument("--env-file", default=".env")
    parser.add_argument("--output", default="tournament_results.json")
    parser.add_argument("--concurrency", type=int, choices=range(1, 6), default=1)
    parser.add_argument("--resume", action=argparse.BooleanOptionalAction, default=True)
    args = parser.parse_args()
    asyncio.run(run(args))


if __name__ == "__main__":
    main()
