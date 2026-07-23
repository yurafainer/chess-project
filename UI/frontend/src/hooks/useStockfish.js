import { useCallback, useEffect, useRef } from "react";

const ENGINE_URL = "/stockfish/stockfish-18-lite-single.js";
const LEVELS = {
  easy: { skill: 2, depth: 6 },
  medium: { skill: 8, depth: 10 },
  hard: { skill: 14, depth: 14 },
  expert: { skill: 20, depth: 18 },
};

export function useStockfish() {
  const enginesRef = useRef(new Map());

  const ensureWorker = useCallback((engineKey = "main") => {
    const existing = enginesRef.current.get(engineKey);
    if (existing) {
      return existing.readyPromise;
    }

    const worker = new Worker(ENGINE_URL);
    const engine = {
      worker,
      pending: null,
      readyResolve: null,
      readyPromise: null,
    };
    engine.readyPromise = new Promise((resolve) => {
      engine.readyResolve = resolve;
    });
    enginesRef.current.set(engineKey, engine);

    worker.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      const line = event.data.trim();

      if (line === "readyok") {
        engine.readyResolve?.();
        engine.readyResolve = null;
      }

      if (line.startsWith("bestmove ")) {
        const move = line.split(/\s+/)[1];
        if (engine.pending) {
          window.clearTimeout(engine.pending.timeout);
          engine.pending.resolve(move);
          engine.pending = null;
        }
      }
    };

    worker.onerror = (error) => {
      if (engine.pending) {
        window.clearTimeout(engine.pending.timeout);
        engine.pending.reject(new Error(error.message || "Stockfish failed to load."));
        engine.pending = null;
      }
    };

    worker.postMessage("uci");
    worker.postMessage("isready");
    return engine.readyPromise;
  }, []);

  const getBestMoveForGame = useCallback(async (
    fen,
    difficulty = "medium",
    engineKey = "main",
  ) => {
    await ensureWorker(engineKey);
    const engine = enginesRef.current.get(engineKey);
    if (engine.pending) {
      throw new Error("Stockfish is already calculating a move.");
    }

    const level = LEVELS[difficulty] ?? LEVELS.medium;
    engine.worker.postMessage(`setoption name Skill Level value ${level.skill}`);
    engine.worker.postMessage("ucinewgame");
    engine.worker.postMessage(`position fen ${fen}`);

    return new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        engine.worker.postMessage("stop");
        engine.pending = null;
        reject(new Error("Stockfish calculation timed out."));
      }, 20_000);

      engine.pending = { resolve, reject, timeout };
      engine.worker.postMessage(`go depth ${level.depth}`);
    });
  }, [ensureWorker]);

  const getBestMove = useCallback(
    (fen, difficulty = "medium") =>
      getBestMoveForGame(fen, difficulty, "main"),
    [getBestMoveForGame],
  );

  useEffect(() => () => {
    for (const engine of enginesRef.current.values()) {
      if (engine.pending) {
        window.clearTimeout(engine.pending.timeout);
        engine.pending.reject(new Error("Stockfish was stopped."));
      }
      engine.worker.terminate();
    }
    enginesRef.current.clear();
  }, []);

  return { getBestMove, getBestMoveForGame };
}
