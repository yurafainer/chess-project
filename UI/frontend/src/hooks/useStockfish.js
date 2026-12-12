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
    engine.readyPromise = new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => fail(new Error("Stockfish initialization timed out.")), 15_000);
      engine.readyResolve = () => { window.clearTimeout(timeout); resolve(); };
      engine.readyReject = (error) => { window.clearTimeout(timeout); reject(error); };
    });
    enginesRef.current.set(engineKey, engine);

    const fail = (error) => {
      if (enginesRef.current.get(engineKey) === engine) enginesRef.current.delete(engineKey);
      engine.readyReject?.(error);
      if (engine.pending) {
        window.clearTimeout(engine.pending.timeout);
        engine.pending.reject(error);
        engine.pending = null;
      }
      worker.terminate();
    };
    engine.dispose = fail;

    worker.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      const line = event.data.trim();

      if (line === "readyok") {
        engine.readyResolve?.();
        engine.readyResolve = null;
        engine.readyReject = null;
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

    worker.onerror = (error) => fail(new Error(error.message || "Stockfish failed to load."));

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
    if (!engine) throw new Error("Stockfish was stopped.");
    if (engine.pending) {
      throw new Error("Stockfish is already calculating a move.");
    }

    const level = LEVELS[difficulty] ?? LEVELS.medium;
    engine.worker.postMessage(`setoption name Skill Level value ${level.skill}`);
    engine.worker.postMessage("ucinewgame");
    engine.worker.postMessage(`position fen ${fen}`);

    return new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        engine.dispose(new Error("Stockfish calculation timed out."));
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
      engine.dispose(new Error("Stockfish was stopped."));
    }
    enginesRef.current.clear();
  }, []);

  const stopEngine = useCallback((key) => {
    enginesRef.current.get(key)?.dispose(new Error("Stockfish was stopped."));
  }, []);
  return { getBestMove, getBestMoveForGame, stopEngine };
}
