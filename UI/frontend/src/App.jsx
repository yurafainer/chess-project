import { useCallback, useEffect, useRef, useState } from "react";
import { Chess } from "chess.js";
import { Chessboard } from "react-chessboard";
import axios from "axios";
import { useStockfish } from "./hooks/useStockfish";
import { createSchedule, fillSlots, rankedStandings, tournamentMetrics, canWinOnTime } from "./arenaRules";
import "./App.css";

const API_URL =
  import.meta.env.VITE_API_URL ??
  (import.meta.env.DEV ? "http://localhost:8000" : "");

const defaultSetup = {
  whitePlayer: "human",
  blackPlayer: "ai",
  whiteAiProvider: "stockfish",
  blackAiProvider: "stockfish",
  difficulty: "medium",
  moveDelay: 800,
  timeControl: "0+0",
};

const aiOptions = [
  { key: "stockfish", label: "Stockfish 18" },
  { key: "chatgpt", label: "ChatGPT" },
  { key: "gemini", label: "Gemini" },
  { key: "claude", label: "Claude" },
  { key: "grok", label: "Grok" },
  { key: "openrouter", label: "OpenRouter Free" },
  { key: "deepseek", label: "DeepSeek" },
  { key: "qwen", label: "Qwen" },
];

const defaultTournamentSetup = {
  participants: ["stockfish"],
  difficulty: "medium",
  gamesPerPairing: 2,
  concurrency: 2,
  moveDelay: 100,
};

const clockLabel = milliseconds => {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};
const STORAGE_KEY = "ai-chess-tournament-v2";
const readTournament = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (!saved?.tournament?.games?.length || !saved.tournament.runId || !saved.setup) return null;
    return { setup: saved.setup, tournament: {
      ...saved.tournament, paused: true,
      games: saved.tournament.games.map(game => ({ ...game, thinking: false })),
    }};
  } catch { return null; }
};
const downloadText = (filename, content, type = "text/plain") => {
  const url = URL.createObjectURL(new Blob([content], {type}));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
const exportTournament = tournament => downloadText("ai-chess-tournament.json", JSON.stringify(tournament, null, 2), "application/json");
const exportMatch = match => {
  const board = new Chess();
  if (match.pgn) board.loadPgn(match.pgn);
  board.setHeader("White", match.white);
  board.setHeader("Black", match.black);
  board.setHeader("Result", match.result === "white" ? "1-0" : match.result === "black" ? "0-1" : match.result === "draw" ? "1/2-1/2" : "*");
  return board.pgn();
};

function App() {
  const [screen, setScreenState] = useState("home");
  const [savedTournament] = useState(readTournament);
  const mainEpoch = useRef(0);
  const mainBusy = useRef(false);
  const [setup, setSetup] = useState(defaultSetup);
  const [game, setGame] = useState(() => new Chess());
  const [gameHistory, setGameHistory] = useState([]);
  const [status, setStatus] = useState("המשחק מוכן. תור הלבן.");
  const [isLoading, setIsLoading] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [panel, setPanel] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [providers, setProviders] = useState([]);
  const [providersError, setProvidersError] = useState("");
  const [providerAvailability, setProviderAvailability] = useState({
    stockfish: { status: "available", detail: "פועל מקומית בדפדפן" },
  });
  const [isCheckingProviders, setIsCheckingProviders] = useState(false);
  const [tournamentSetup, setTournamentSetup] = useState(() => savedTournament?.setup ?? defaultTournamentSetup);
  const [tournament, setTournament] = useState(() => savedTournament?.tournament ?? null);
  const [storageError, setStorageError] = useState(false);
  const [promotion, setPromotion] = useState("q");
  const [flipped, setFlipped] = useState(false);
  const [reviewPly, setReviewPly] = useState(null);
  const [manualResult, setManualResult] = useState(null);
  const clockRef = useRef(null);
  const [clockDisplay, setClockDisplay] = useState(null);
  const [hint, setHint] = useState("");
  const [hintBusy, setHintBusy] = useState(false);
  const hintEpoch = useRef(0);
  const [selectedTournamentGame, setSelectedTournamentGame] = useState(null);
  const [tournamentReviewPly, setTournamentReviewPly] = useState(null);
  const tournamentMovesInFlight = useRef(new Set());
  const { getBestMoveForGame, stopEngine } = useStockfish();
  const invalidateMain = useCallback(() => {
    mainEpoch.current += 1;
    mainBusy.current = false;
    stopEngine("main");
    hintEpoch.current += 1;
    stopEngine("hint");
    setHintBusy(false);
    setHint("");
    setIsLoading(false);
  }, [stopEngine]);
  const freezeClock = useCallback(() => {
    const clock = clockRef.current;
    if (!clock || clock.startedAt === null) return;
    clock[clock.turn] = Math.max(0, clock[clock.turn] - (performance.now() - clock.startedAt));
    clock.startedAt = null;
    setClockDisplay({w: clock.w, b: clock.b});
  }, []);
  const setScreen = useCallback(next => {
    freezeClock();
    invalidateMain();
    setMenuOpen(false);
    setPanel(null);
    setScreenState(next);
  }, [invalidateMain, freezeClock]);
  useEffect(() => {
    if (!tournament) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({setup: tournament.setup ?? tournamentSetup, tournament}));
      setStorageError(false);
    } catch { setStorageError(true); }
  }, [tournament, tournamentSetup]);
  useEffect(() => {
    if (screen === "tournament" && tournament && !tournament.running) setScreen("tournament-results");
  }, [screen, tournament, setScreen]);

  useEffect(() => {
    const dismiss = (event) => {
      if (event.key === "Escape") { setMenuOpen(false); setPanel(null); }
    };
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, []);

  useEffect(() => {
    axios
      .get(`${API_URL}/api/providers`, { timeout: 10_000 })
      .then((response) => {
        setProviders(response.data.providers ?? []);
        setProvidersError("");
      })
      .catch(() => {
        setProviders([]);
        setProvidersError("שרת ה-AI אינו זמין כרגע.");
      });
  }, []);

  const providerConfigured = (provider) =>
    provider === "stockfish" ||
    providers.some((item) => item.key === provider && item.configured);

  const providerLabel = (key, label) => {
    if (providers.some((item) => item.key === key && !item.configured)) {
      return `${label} — לא מוגדר`;
    }
    const status = providerAvailability[key]?.status;
    if (status === "checking") return `${label} — בודק...`;
    if (status === "available") return `${label} ✓`;
    if (status === "unavailable") return `${label} — לא זמין`;
    return `${label} — טרם נבדק`;
  };

  const providerAvailable = (provider) =>
    provider === "stockfish" ||
    (
      providerConfigured(provider) &&
      providerAvailability[provider]?.status === "available"
    );

  const checkProviders = async () => {
    setIsCheckingProviders(true);
    let providerList = providers;
    if (providerList.length === 0) {
      try {
        const response = await axios.get(`${API_URL}/api/providers`, {
          timeout: 10_000,
        });
        providerList = response.data.providers ?? [];
        setProviders(providerList);
        setProvidersError("");
      } catch {
        setProvidersError("שרת ה-AI אינו זמין. לא ניתן לבצע בדיקה.");
        setIsCheckingProviders(false);
        return;
      }
    }
    const configuredProviders = providerList.filter((item) => item.configured);
    setProviderAvailability((current) => ({
      ...current,
      ...Object.fromEntries(
        configuredProviders.map((item) => [
          item.key,
          { status: "checking", detail: "בודק חיבור..." },
        ]),
      ),
    }));

    await Promise.all(
      configuredProviders.map(async (item) => {
        try {
          const response = await axios.post(
            `${API_URL}/api/providers/check`,
            { provider: item.key },
            { timeout: 22_000 },
          );
          setProviderAvailability((current) => ({
            ...current,
            [item.key]: {
              status: response.data.available ? "available" : "unavailable",
              detail: response.data.available
                ? `זמין · ${response.data.model ?? item.model} · ${response.data.latency_ms}ms`
                : response.data.detail,
            },
          }));
        } catch (error) {
          setProviderAvailability((current) => ({
            ...current,
            [item.key]: {
              status: "unavailable",
              detail:
                error.response?.data?.detail ??
                "לא ניתן להתחבר לשרת הבדיקה.",
            },
          }));
        }
      }),
    );
    setIsCheckingProviders(false);
  };

  const updateSetup = (field, value) => {
    setSetup((current) => ({ ...current, [field]: value }));
  };

  const updateGameStatus = useCallback((currentGame) => {
    setGameHistory(currentGame.history());

    if (currentGame.isCheckmate()) {
      setStatus(currentGame.turn() === "w" ? "מט! שחור ניצח." : "מט! לבן ניצח.");
    } else if (currentGame.isStalemate()) {
      setStatus("תיקו — פט.");
    } else if (currentGame.isThreefoldRepetition()) {
      setStatus("תיקו — חזרה משולשת.");
    } else if (currentGame.isInsufficientMaterial()) {
      setStatus("תיקו — חוסר כלים.");
    } else if (currentGame.isDraw()) {
      setStatus("תיקו — כלל 50 המסעים.");
    } else if (currentGame.inCheck()) {
      setStatus("שח!");
    } else {
      setStatus(currentGame.turn() === "w" ? "תור הלבן" : "תור השחור");
    }
  }, []);

  const requestAIMove = useCallback(async (
    currentGame,
    provider,
    difficulty,
    engineKey = "main",
  ) => {
    const started = performance.now();
    const moveObject = (uci, attempts) => ({move: { from: uci.slice(0,2), to: uci.slice(2,4), ...(uci.length === 5 ? {promotion: uci[4]} : {}) }, attempts, latencyMs: Math.round(performance.now() - started)});
    if (provider === "stockfish") {
      const uci = await getBestMoveForGame(currentGame.fen(), difficulty, engineKey);
      if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) throw new Error("Stockfish returned no legal move.");
      return moveObject(uci, 1);
    }

    const response = await axios.post(`${API_URL}/api/move`, {
      fen: currentGame.fen(),
      pgn_history: currentGame.pgn(),
      provider,
      difficulty,
    }, {
      timeout: 55_000,
    });
    if (response.data.game_over || !response.data.move_uci) throw new Error("AI did not return a move.");
    const uci = response.data.move_uci;
    if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) throw new Error("Invalid AI move format.");
    return moveObject(uci, response.data.attempts_used ?? 1);
  }, [getBestMoveForGame]);

  const flagFall = useCallback((board, color) => {
    freezeClock();
    invalidateMain();
    const winner = color === "w" ? "b" : "w";
    const result = canWinOnTime(board, winner) ? (winner === "w" ? "1-0" : "0-1") : "1/2-1/2";
    setManualResult(result);
    setStatus(result === "1/2-1/2" ? "תיקו — הזמן אזל" : "הזמן אזל");
    setIsPaused(false);
  }, [freezeClock, invalidateMain]);

  const settleClock = useCallback((board) => {
    const clock = clockRef.current;
    if (!clock) return true;
    freezeClock();
    if (clock[board.turn()] <= 0) {
      flagFall(board, board.turn());
      return false;
    }
    clock[board.turn()] += clock.increment;
    clock.turn = board.turn() === "w" ? "b" : "w";
    setClockDisplay({w: clock.w, b: clock.b});
    return true;
  }, [freezeClock, flagFall]);

  useEffect(() => {
    const clock = clockRef.current;
    if (!clock || screen !== "game" || isPaused || manualResult || game.isGameOver()) return;
    clock.turn = game.turn();
    clock.startedAt = performance.now();
    const tick = () => {
      if (clockRef.current !== clock || clock.startedAt === null) return;
      const remaining = Math.max(0, clock[clock.turn] - (performance.now() - clock.startedAt));
      setClockDisplay({w: clock.turn === "w" ? remaining : clock.w, b: clock.turn === "b" ? remaining : clock.b});
      if (remaining <= 0) flagFall(game, clock.turn);
    };
    const timer = setInterval(tick, 100);
    return () => { clearInterval(timer); if (clockRef.current === clock) freezeClock(); };
  }, [game, screen, isPaused, manualResult, freezeClock, flagFall]);

  const triggerAIMove = useCallback(async (currentGame) => {
    if (mainBusy.current) return;
    mainBusy.current = true;
    const epoch = mainEpoch.current;
    const activeProvider =
      currentGame.turn() === "w" ? setup.whiteAiProvider : setup.blackAiProvider;

    setIsLoading(true);
    setStatus(`${activeProvider.toUpperCase()} חושב על המהלך הבא...`);

    try {
      if (setup.moveDelay > 0) {
        await new Promise((resolve) => setTimeout(resolve, setup.moveDelay));
      }

      if (epoch !== mainEpoch.current) return;
      const gameCopy = new Chess();
      gameCopy.loadPgn(currentGame.pgn());
      const aiMove = await requestAIMove(
        currentGame,
        activeProvider,
        setup.difficulty,
      );

      if (epoch !== mainEpoch.current) return;
      const moveResult = gameCopy.move(aiMove.move);

      if (!moveResult) {
        setStatus("ה-AI החזיר מהלך לא חוקי.");
        setIsPaused(true);
        return;
      }

      if (!settleClock(currentGame)) return;
      setGame(gameCopy);
      updateGameStatus(gameCopy);
    } catch (error) {
      if (epoch !== mainEpoch.current) return;
      console.error("Error fetching AI move:", error);
      const detail = error.response?.data?.detail;
      setStatus(
        detail
          ? `${activeProvider.toUpperCase()} אינו זמין: ${detail}`
          : `${activeProvider.toUpperCase()} לא הצליח לחשב מהלך. לא בוצע מעבר ל-Stockfish.`,
      );
      setIsPaused(true);
    } finally {
      if (epoch === mainEpoch.current) {
        mainBusy.current = false;
        setIsLoading(false);
      }
    }
  }, [requestAIMove, setup.blackAiProvider, setup.difficulty, setup.moveDelay, setup.whiteAiProvider, updateGameStatus, settleClock]);

  useEffect(() => {
    if (screen !== "game" || isPaused || isLoading || manualResult || reviewPly !== null || game.isGameOver()) return;

    const activePlayer = game.turn() === "w" ? setup.whitePlayer : setup.blackPlayer;
    if (activePlayer !== "ai") return;

    const timer = window.setTimeout(() => triggerAIMove(game), 0);
    return () => window.clearTimeout(timer);
  }, [game, isLoading, isPaused, manualResult, reviewPly, screen, setup.blackPlayer, setup.whitePlayer, triggerAIMove]);

  const onDrop = (sourceSquare, targetSquare) => {
    const activePlayer = game.turn() === "w" ? setup.whitePlayer : setup.blackPlayer;
    if (activePlayer !== "human" || mainBusy.current || isLoading || isPaused || manualResult || reviewPly !== null || game.isGameOver() || !targetSquare) return false;

    const gameCopy = new Chess();
    gameCopy.loadPgn(game.pgn());

    try {
      const move = gameCopy.move({
        from: sourceSquare,
        to: targetSquare,
        promotion,
      });

      if (!move) return false;

      if (!settleClock(game)) return false;
      setHint("");
      setGame(gameCopy);
      updateGameStatus(gameCopy);

      return true;
    } catch {
      return false;
    }
  };

  const resetGame = () => {
    invalidateMain();
    setManualResult(null);
    setReviewPly(null);
    freezeClock();
    const [minutes, increment] = setup.timeControl.split("+").map(Number);
    clockRef.current = minutes > 0 ? {w: minutes*60000, b: minutes*60000, increment: increment*1000, turn: "w", startedAt: null} : null;
    setClockDisplay(clockRef.current ? {w: clockRef.current.w, b: clockRef.current.b} : null);
    const newGame = new Chess();
    setGame(newGame);
    setGameHistory([]);
    setStatus("משחק חדש התחיל. תור הלבן.");
    setIsLoading(false);
    setIsPaused(false);
  };

  const pauseMain = () => {
    if (!isPaused) { freezeClock(); invalidateMain(); }
    setIsPaused(!isPaused);
    if (isPaused) setReviewPly(null);
  };
  const undoMove = () => {
    if (clockRef.current) return;
    invalidateMain();
    const copy = new Chess();
    copy.loadPgn(game.pgn());
    if (!copy.undo()) return;
    if (setup.whitePlayer !== setup.blackPlayer && (copy.turn() === "w" ? setup.whitePlayer : setup.blackPlayer) === "ai") copy.undo();
    setManualResult(null);
    setReviewPly(null);
    setIsPaused(true);
    setGame(copy);
    updateGameStatus(copy);
  };
  const reviewAt = ply => {
    if (clockRef.current && !manualResult && !game.isGameOver()) return;
    freezeClock();
    invalidateMain();
    setIsPaused(true);
    setReviewPly(ply === gameHistory.length ? null : ply);
  };
  const visibleGame = new Chess();
  if (reviewPly !== null) gameHistory.slice(0, reviewPly).forEach(move => visibleGame.move(move));
  const shownFen = reviewPly === null ? game.fen() : visibleGame.fen();
  const resign = () => {
    const color = setup.whitePlayer === "human" && setup.blackPlayer === "ai" ? "w" :
      setup.blackPlayer === "human" && setup.whitePlayer === "ai" ? "b" : game.turn();
    if (!window.confirm("לוותר על המשחק?")) return;
    freezeClock();
    invalidateMain();
    setManualResult(color === "w" ? "0-1" : "1-0");
    setStatus(color === "w" ? "ניצחון לשחור — כניעה" : "ניצחון ללבן — כניעה");
    setIsPaused(false);
    setReviewPly(null);
  };
  const agreeDraw = () => {
    if (setup.whitePlayer !== "human" || setup.blackPlayer !== "human" || !window.confirm("שני השחקנים מסכימים לתיקו?")) return;
    freezeClock(); invalidateMain(); setManualResult("1/2-1/2"); setStatus("תיקו בהסכמה"); setIsPaused(false); setReviewPly(null);
  };
  const analyzePosition = async () => {
    if (clockRef.current && !manualResult && !game.isGameOver()) return;
    if (!isPaused && !manualResult && !game.isGameOver()) reviewAt(gameHistory.length);
    const epoch = ++hintEpoch.current;
    setHintBusy(true);
    try {
      const board = new Chess(shownFen);
      if (board.isGameOver()) {setHint("המשחק הסתיים"); return;}
      const move = await getBestMoveForGame(shownFen, "hard", "hint");
      if (epoch !== hintEpoch.current) return;
      const played = board.move({from: move.slice(0,2), to: move.slice(2,4), ...(move.length === 5 ? {promotion: move[4]} : {})});
      setHint(`Stockfish: ${played.san}`);
    } catch { if (epoch === hintEpoch.current) setHint("לא ניתן לנתח את העמדה"); }
    finally { if (epoch === hintEpoch.current) setHintBusy(false); }
  };
  const exportCurrent = () => {
    const copy = new Chess();
    copy.loadPgn(game.pgn());
    copy.setHeader("White", setup.whitePlayer === "human" ? "Human" : setup.whiteAiProvider);
    copy.setHeader("Black", setup.blackPlayer === "human" ? "Human" : setup.blackAiProvider);
    copy.setHeader("Result", manualResult ?? (game.isCheckmate() ? (game.turn() === "w" ? "0-1" : "1-0") : game.isDraw() ? "1/2-1/2" : "*"));
    downloadText("ai-chess-game.pgn", copy.pgn());
  };
  const startGame = () => {
    resetGame();
    setScreen("game");
  };

  const toggleTournamentParticipant = (provider) => {
    setTournamentSetup((current) => {
      const selected = current.participants.includes(provider);
      return {
        ...current,
        participants: selected
          ? current.participants.filter((item) => item !== provider)
          : [...current.participants, provider],
      };
    });
  };

  const startTournament = () => {
    const schedule = createSchedule(
      tournamentSetup.participants,
      tournamentSetup.gamesPerPairing,
    );
    if (!schedule.length) return;
    if (tournament?.running && !window.confirm("להחליף טורניר קיים?")) return;
    const runId = globalThis.crypto?.randomUUID?.() ?? String(Date.now());
    const games = schedule.map((match, index) => ({
      ...match,
      id: `${runId}-game-${index + 1}`,
      number: index + 1,
      status: index < tournamentSetup.concurrency ? "active" : "queued",
      fen: new Chess().fen(),
      pgn: "",
      history: [],
      result: null,
      thinking: false,
    }));
    const standings = Object.fromEntries(
      tournamentSetup.participants.map((participant) => [
        participant,
        { player: participant, played: 0, wins: 0, draws: 0, losses: 0, points: 0 },
      ]),
    );

    tournamentMovesInFlight.current.clear();
    setTournament({
      runId,
      setup: {...tournamentSetup},
      schedule,
      games,
      standings,
      results: [],
      running: true,
      paused: false,
    });
    setTournamentReviewPly(null);
    setSelectedTournamentGame(games[0]?.id ?? null);
    setScreen("tournament");
  };

  useEffect(() => {
    if (screen !== "tournament" || !tournament?.running || tournament.paused) return;

    tournament.games
      .filter((item) => item.status === "active")
      .forEach((tournamentGame) => {
        if (tournamentMovesInFlight.current.has(tournamentGame.id)) return;
        tournamentMovesInFlight.current.add(tournamentGame.id);

        const playMove = async () => {
          const currentGame = new Chess();
          if (tournamentGame.pgn) currentGame.loadPgn(tournamentGame.pgn);
          const provider =
            currentGame.turn() === "w" ? tournamentGame.white : tournamentGame.black;

          setTournament((current) => current?.runId !== tournament.runId ? current : ({
            ...current,
            games: current.games.map((item) =>
              item.id === tournamentGame.id ? { ...item, thinking: true } : item
            ),
          }));

          try {
            if (tournamentSetup.moveDelay > 0) {
              await new Promise((resolve) =>
                setTimeout(resolve, tournamentSetup.moveDelay),
              );
            }
            const aiMove = await requestAIMove(
              currentGame,
              provider,
              tournamentSetup.difficulty,
              tournamentGame.id,
            );
            currentGame.move(aiMove.move);
            const gameFinished = currentGame.isGameOver();
            let result = null;
            if (gameFinished) {
              result = currentGame.isCheckmate()
                ? (currentGame.turn() === "w" ? "black" : "white")
                : "draw";
            }

            if (gameFinished) stopEngine(tournamentGame.id);
            setTournament((current) => {
              if (current?.runId !== tournament.runId) return current;
              const latestGame = current.games.find(
                (item) => item.id === tournamentGame.id,
              );
              if (!latestGame || latestGame.status !== "active") return current;

              let standings = current.standings;
              let results = current.results;
              let games = current.games.map((item) =>
                item.id === tournamentGame.id
                  ? {
                      ...item,
                      fen: currentGame.fen(),
                      pgn: currentGame.pgn(),
                      history: currentGame.history(),
                      thinking: false,
                      error: null,
                      telemetry: [...(item.telemetry ?? []), {provider, attempts: aiMove.attempts, latencyMs: aiMove.latencyMs, failed: false}],
                      status: gameFinished ? "completed" : "active",
                      result,
                    }
                  : item,
              );

              if (gameFinished) {
                standings = Object.fromEntries(
                  Object.entries(current.standings).map(([key, value]) => [
                    key,
                    { ...value },
                  ]),
                );
                const whiteStanding = standings[tournamentGame.white];
                const blackStanding = standings[tournamentGame.black];
                whiteStanding.played += 1;
                blackStanding.played += 1;
                if (result === "draw") {
                  whiteStanding.draws += 1;
                  blackStanding.draws += 1;
                  whiteStanding.points += 0.5;
                  blackStanding.points += 0.5;
                } else {
                  const winner = result === "white" ? whiteStanding : blackStanding;
                  const loser = result === "white" ? blackStanding : whiteStanding;
                  winner.wins += 1;
                  winner.points += 1;
                  loser.losses += 1;
                }
                results = [
                  ...current.results,
                  {
                    ...games.find(item => item.id === tournamentGame.id),
                    result,
                    moves: currentGame.history().length,
                    pgn: currentGame.pgn(),
                  },
                ];

                games = fillSlots(games, tournamentSetup.concurrency);
              }

              const finished = games.every((item) => item.status === "completed");
              return {
                ...current,
                games,
                standings,
                results,
                running: !finished,
              };
            });
          } catch (error) {
            console.error("Tournament move failed:", error);
            const detail = error.response?.data?.detail;
            stopEngine(tournamentGame.id);
            setTournament((current) => current?.runId !== tournament.runId ? current : ({
              ...current,
              games: fillSlots(current.games.map((item) =>
                item.id === tournamentGame.id
                  ? { ...item, status: "blocked", thinking: false, telemetry: [...(item.telemetry ?? []), {provider, failed: true, attempts: error.response?.status === 422 ? 3 : 0}], error: typeof detail === "string" ? detail : `${provider} לא הצליח לחשב מהלך` }
                  : item
              ), tournamentSetup.concurrency),
            }));
          } finally {
            tournamentMovesInFlight.current.delete(tournamentGame.id);
          }
        };

        playMove();
      });
  }, [
    requestAIMove,
    screen,
    tournament,
    tournamentSetup.concurrency,
    tournamentSetup.difficulty,
    tournamentSetup.moveDelay,
    stopEngine,
  ]);

  const setupReady =
    (setup.whitePlayer !== "ai" || providerAvailable(setup.whiteAiProvider)) &&
    (setup.blackPlayer !== "ai" || providerAvailable(setup.blackAiProvider));
  const tournamentReady =
    tournamentSetup.participants.length >= 2 &&
    tournamentSetup.participants.every(providerAvailable);
  const testableProviders = aiOptions.filter(
    ({ key }) => key === "stockfish" || providerConfigured(key),
  );
  const openPanel = name => { setMenuOpen(false); setPanel(current => current === name ? null : name); };
  const baseOrientation = setup.blackPlayer === "human" && setup.whitePlayer === "ai" ? "black" : "white";
  const boardOrientation = flipped ? (baseOrientation === "white" ? "black" : "white") : baseOrientation;
  const displayedRanks =
    boardOrientation === "black" ? [1, 2, 3, 4, 5, 6, 7, 8] : [8, 7, 6, 5, 4, 3, 2, 1];
  const displayedFiles =
    boardOrientation === "black" ? "hgfedcba".split("") : "abcdefgh".split("");
  const whitePlayerDisplay = {
    color: "white",
    name: setup.whitePlayer === "human" ? "אתם" : setup.whiteAiProvider.toUpperCase(),
    subtitle: "לבן",
    piece: "♔",
  };
  const blackPlayerDisplay = {
    color: "black",
    name: setup.blackPlayer === "human" ? "אתם" : setup.blackAiProvider.toUpperCase(),
    subtitle: "שחור",
    piece: "♚",
  };
  const topPlayer =
    boardOrientation === "black" ? whitePlayerDisplay : blackPlayerDisplay;
  const bottomPlayer =
    boardOrientation === "black" ? blackPlayerDisplay : whitePlayerDisplay;

  const menuButton = (label, action, disabled = false) => <button type="button" disabled={disabled} onClick={() => {setMenuOpen(false); action();}}>{label}</button>;
  const dismissMenu = () => setMenuOpen(false);
  const menuToggle = <button type="button" className="menu-toggle" aria-expanded={menuOpen} aria-label="תפריט" onClick={() => setMenuOpen(value => !value)}>☰ <span>תפריט</span></button>;
  const closePanel = <button type="button" className="panel-close" aria-label="סגור" onClick={() => setPanel(null)}>×</button>;
  if (screen === "home") {
    return (
      <main className="app-shell home-screen">
        <div className="ambient ambient-one" />
        <div className="ambient ambient-two" />
        <section className="hero-card">
          <div className="brand-mark" aria-hidden="true">♞</div>
          <p className="eyebrow">AI CHESS ARENA</p>
          <h1>שחמט חכם.<br />משחק ברמה אחרת.</h1>
          <p className="hero-copy">
            בחרו את היריב, התאימו את רמת האתגר והתחילו משחק מול מנוע AI.
          </p>
          <div className="hero-actions">
            <button className="primary-button" onClick={() => setScreen("setup")}>
              התחלת משחק
              <span aria-hidden="true">←</span>
            </button>
            {tournament && <button className="ghost-button" onClick={() => {
              setTournamentSetup(tournament.setup ?? tournamentSetup);
              setTournamentReviewPly(null);
              setSelectedTournamentGame(tournament.games[0]?.id);
              setTournament(current => ({...current, paused: true}));
              setScreen(tournament.running ? "tournament" : "tournament-results");
            }}>פתיחת טורניר שמור</button>}
            <button className="ghost-button" onClick={() => setScreen("tournament-setup")}>
              יצירת טורניר
            </button>
          </div>
          <div className="feature-row" aria-label="יתרונות">
            <span>♟ יריבי AI מתקדמים</span>
            <span>◈ רמות קושי משתנות</span>
            <span>↻ משחקים ללא הגבלה</span>
          </div>
        </section>
      </main>
    );
  }

  if (screen === "tournament-setup") {
    const matchCount =
      (tournamentSetup.participants.length *
        (tournamentSetup.participants.length - 1) /
        2) *
      tournamentSetup.gamesPerPairing;

    return (
      <main className="app-shell setup-screen">
        <header className="topbar">
          <button className="brand-button" onClick={() => setScreen("home")}>
            <span>♞</span> AI Chess
          </button>
          <button className="text-button" onClick={() => setScreen("home")}>חזרה לבית</button>
        </header>

        <section className="setup-card tournament-setup-card">
          <div className="section-heading">
            <p className="eyebrow">AI TOURNAMENT</p>
            <h1>יצירת טורניר</h1>
            <p>בחרו לפחות שני מנועי AI. כל משתתף ישחק נגד כל יתר המשתתפים.</p>
          </div>

          <div className="availability-check availability-gate">
            <div>
              <strong>שלב 1 — בדיקת מנועי AI</strong>
              <span>רק מנועים שעברו את הבדיקה יהיו זמינים לבחירה.</span>
            </div>
            <button
              type="button"
              className="secondary-button"
              onClick={checkProviders}
              disabled={isCheckingProviders}
            >
              {isCheckingProviders ? "בודק ספקי AI..." : "בדיקת זמינות AI"}
            </button>
            <div className="availability-results">
              {providersError && <small className="availability-error">{providersError}</small>}
              {testableProviders.map(({ key, label }) => (
                <small
                  className={`availability-pill ${providerAvailability[key]?.status ?? "unknown"}`}
                  key={key}
                  title={providerAvailability[key]?.detail}
                >
                  {providerLabel(key, label)}
                </small>
              ))}
            </div>
          </div>

          <div className="participant-grid">
            {aiOptions.map(({ key, label }) => {
              const configured = providerConfigured(key);
              const selected = tournamentSetup.participants.includes(key);
              return (
                <button
                  type="button"
                  key={key}
                  className={`participant-card ${selected ? "selected" : ""}`}
                  disabled={
                    (!providerAvailable(key) && !selected)
                  }
                  onClick={() => toggleTournamentParticipant(key)}
                >
                  <span className="participant-check">{selected ? "✓" : "+"}</span>
                  <strong>{label}</strong>
                  <small>
                    {!configured
                      ? "לא מוגדר"
                      : providerAvailability[key]?.detail ?? "טרם נבדק"}
                  </small>
                </button>
              );
            })}
          </div>

          <div className="setup-grid tournament-options">
            <label className="field-card">
              <span className="field-label">רמת קושי</span>
              <select
                value={tournamentSetup.difficulty}
                onChange={(event) =>
                  setTournamentSetup((current) => ({
                    ...current,
                    difficulty: event.target.value,
                  }))
                }
              >
                <option value="easy">קלילה</option>
                <option value="medium">מאוזנת</option>
                <option value="hard">מאתגרת</option>
                <option value="expert">מומחה</option>
              </select>
            </label>

            <label className="field-card">
              <span className="field-label">משחקים בכל מפגש</span>
              <select
                value={tournamentSetup.gamesPerPairing}
                onChange={(event) =>
                  setTournamentSetup((current) => ({
                    ...current,
                    gamesPerPairing: Number(event.target.value),
                  }))
                }
              >
                {[2, 4, 6, 8, 10].map((amount) => (
                  <option key={amount} value={amount}>{amount}</option>
                ))}
              </select>
            </label>

            <label className="field-card full-field">
              <span className="field-label">משחקים במקביל</span>
              <select
                value={tournamentSetup.concurrency}
                onChange={(event) =>
                  setTournamentSetup((current) => ({
                    ...current,
                    concurrency: Number(event.target.value),
                  }))
                }
              >
                {[1, 2, 3, 4].map((amount) => (
                  <option key={amount} value={amount}>{amount}</option>
                ))}
              </select>
            </label>
          </div>

          <label className="delay-control">
            <span>
              <strong>השהיה בין מהלכים</strong>
              <small>{tournamentSetup.moveDelay / 1000} שניות</small>
            </span>
            <input
              type="range"
              min="0"
              max="2000"
              step="100"
              value={tournamentSetup.moveDelay}
              onChange={(event) =>
                setTournamentSetup((current) => ({
                  ...current,
                  moveDelay: Number(event.target.value),
                }))
              }
            />
          </label>

          <div className="tournament-summary">
            <div><strong>{tournamentSetup.participants.length}</strong><span>משתתפים</span></div>
            <div><strong>{matchCount}</strong><span>משחקים בסך הכול</span></div>
            <div><strong>{tournamentSetup.concurrency}</strong><span>משחקים במקביל</span></div>
          </div>

          <button
            className="primary-button wide-button"
            onClick={startTournament}
            disabled={!tournamentReady}
          >
            התחלת הטורניר <span aria-hidden="true">←</span>
          </button>
          {!tournamentReady && <p className="form-note">יש לבחור לפחות שני משתתפים.</p>}
        </section>
      </main>
    );
  }

  if (screen === "setup") {
    return (
      <main className="app-shell setup-screen">
        <header className="topbar">
          <button className="brand-button" onClick={() => setScreen("home")}>
            <span>♞</span> AI Chess
          </button>
          <button className="text-button" onClick={() => setScreen("home")}>חזרה לבית</button>
        </header>

        <section className="setup-card">
          <div className="section-heading">
            <p className="eyebrow">GAME SETUP</p>
            <h1>הגדרת משחק חדש</h1>
            <p>בחרו את השחקנים ואת אופי המשחק לפני שמתחילים.</p>
          </div>

          {(setup.whitePlayer === "ai" || setup.blackPlayer === "ai") && (
            <div className="availability-check availability-gate">
              <div>
                <strong>שלב 1 — בדיקת מנועי AI</strong>
                <span>הספקים החיצוניים ייפתחו לבחירה רק לאחר בדיקה מוצלחת.</span>
              </div>
              <button
                type="button"
                className="secondary-button"
                onClick={checkProviders}
                disabled={isCheckingProviders}
              >
                {isCheckingProviders ? "בודק ספקי AI..." : "בדיקת זמינות AI"}
              </button>
              <div className="availability-results">
                {providersError && <small className="availability-error">{providersError}</small>}
                {testableProviders.map(({ key, label }) => (
                  <small
                    className={`availability-pill ${providerAvailability[key]?.status ?? "unknown"}`}
                    key={key}
                    title={providerAvailability[key]?.detail}
                  >
                    {providerLabel(key, label)}
                  </small>
                ))}
              </div>
            </div>
          )}

          <div className="setup-grid">
            <label className="field-card">
              <span className="field-label">שחקן לבן</span>
              <select value={setup.whitePlayer} onChange={(event) => updateSetup("whitePlayer", event.target.value)}>
                <option value="human">שחקן אנושי</option>
                <option value="ai">שחקן AI</option>
              </select>
            </label>

            <label className="field-card">
              <span className="field-label">שחקן שחור</span>
              <select value={setup.blackPlayer} onChange={(event) => updateSetup("blackPlayer", event.target.value)}>
                <option value="ai">שחקן AI</option>
                <option value="human">שחקן אנושי</option>
              </select>
            </label>

            {setup.whitePlayer === "ai" && (
              <label className="field-card">
                <span className="field-label">ספק AI</span>
                <span className="field-hint">עבור השחקן הלבן</span>
                <select
                  value={setup.whiteAiProvider}
                  onChange={(event) => updateSetup("whiteAiProvider", event.target.value)}
                >
                  <option value="stockfish">Stockfish 18 — חינם</option>
                  <option value="chatgpt" disabled={!providerAvailable("chatgpt")}>{providerLabel("chatgpt", "ChatGPT")}</option>
                  <option value="gemini" disabled={!providerAvailable("gemini")}>{providerLabel("gemini", "Gemini")}</option>
                  <option value="claude" disabled={!providerAvailable("claude")}>{providerLabel("claude", "Claude")}</option>
                  <option value="grok" disabled={!providerAvailable("grok")}>{providerLabel("grok", "Grok")}</option>
                  <option value="openrouter" disabled={!providerAvailable("openrouter")}>{providerLabel("openrouter", "OpenRouter — חינם")}</option>
                  <option value="deepseek" disabled={!providerAvailable("deepseek")}>{providerLabel("deepseek", "DeepSeek — חינם דרך OpenRouter")}</option>
                  <option value="qwen" disabled={!providerAvailable("qwen")}>{providerLabel("qwen", "Qwen — חינם דרך OpenRouter")}</option>
                </select>
              </label>
            )}

            {setup.blackPlayer === "ai" && (
              <label className="field-card">
                <span className="field-label">ספק AI</span>
                <span className="field-hint">עבור השחקן השחור</span>
                <select
                  value={setup.blackAiProvider}
                  onChange={(event) => updateSetup("blackAiProvider", event.target.value)}
                >
                  <option value="stockfish">Stockfish 18 — חינם</option>
                  <option value="chatgpt" disabled={!providerAvailable("chatgpt")}>{providerLabel("chatgpt", "ChatGPT")}</option>
                  <option value="gemini" disabled={!providerAvailable("gemini")}>{providerLabel("gemini", "Gemini")}</option>
                  <option value="claude" disabled={!providerAvailable("claude")}>{providerLabel("claude", "Claude")}</option>
                  <option value="grok" disabled={!providerAvailable("grok")}>{providerLabel("grok", "Grok")}</option>
                  <option value="openrouter" disabled={!providerAvailable("openrouter")}>{providerLabel("openrouter", "OpenRouter — חינם")}</option>
                  <option value="deepseek" disabled={!providerAvailable("deepseek")}>{providerLabel("deepseek", "DeepSeek — חינם דרך OpenRouter")}</option>
                  <option value="qwen" disabled={!providerAvailable("qwen")}>{providerLabel("qwen", "Qwen — חינם דרך OpenRouter")}</option>
                </select>
              </label>
            )}

            <label className="field-card full-field">
              <span className="field-label">רמת קושי</span>
              <select value={setup.difficulty} onChange={(event) => updateSetup("difficulty", event.target.value)}>
                <option value="easy">קלילה</option>
                <option value="medium">מאוזנת</option>
                <option value="hard">מאתגרת</option>
                <option value="expert">מומחה</option>
              </select>
            </label>
          </div>

          <label className="delay-control">
            <span>
              <strong>זמן המתנה בין מהלכים</strong>
              <small>{setup.moveDelay / 1000} שניות</small>
            </span>
            <input
              type="range"
              min="0"
              max="3000"
              step="250"
              value={setup.moveDelay}
              onChange={(event) => updateSetup("moveDelay", Number(event.target.value))}
            />
          </label>

          <label className="field-card"><span className="field-label">בקרת זמן</span><select value={setup.timeControl} onChange={e => updateSetup("timeControl", e.target.value)}>
            <option value="0+0">ללא שעון</option><option value="1+0">Bullet 1+0</option><option value="3+2">Blitz 3+2</option><option value="5+0">Blitz 5+0</option><option value="10+0">Rapid 10+0</option><option value="15+10">Rapid 15+10</option><option value="30+0">Classical 30+0</option>
          </select></label>
          <div className="setup-summary">
            <span>לבן: {setup.whitePlayer === "human" ? "אדם" : setup.whiteAiProvider}</span>
            <span>שחור: {setup.blackPlayer === "human" ? "אדם" : setup.blackAiProvider}</span>
            <span>רמה: {setup.difficulty}</span>
          </div>

          <button className="primary-button wide-button" onClick={startGame} disabled={!setupReady}>
            התחלת המשחק <span aria-hidden="true">←</span>
          </button>
        </section>
      </main>
    );
  }

  if (screen === "tournament-results" && tournament) {
    const sortedStandings = rankedStandings(tournament);
    const metrics = tournamentMetrics(tournament);
    const leaders = sortedStandings.filter(row => row.points === sortedStandings[0].points && row.tieBreak === sortedStandings[0].tieBreak);

    return (
      <main className="app-shell results-screen">
        <header className="topbar">
          <button className="brand-button" onClick={() => setScreen("home")}>
            <span>♞</span> AI Chess
          </button>
          <button className="text-button" onClick={() => setScreen("home")}>חזרה לבית</button>
        </header>

        <section className="results-card">
          <div className="trophy">♛</div>
          <div className="section-heading">
            <p className="eyebrow">TOURNAMENT COMPLETE</p>
            <h1>הטורניר הסתיים</h1>
            <p>
              המנצח: <strong>{leaders.map(row => row.player.toUpperCase()).join(" / ")}</strong>
              {" "}עם {sortedStandings[0]?.points} נקודות
            </p>
          </div>

          <div className="standings-table">
            <div className="standings-row standings-header">
              <span>מקום</span><span>משתתף</span><span>מש׳</span>
              <span>ניצ׳</span><span>תיקו</span><span>הפס׳</span><span>נק׳ (SB)</span>
            </div>
            {sortedStandings.map((row) => (
              <div className={`standings-row ${leaders.includes(row) ? "winner-row" : ""}`} key={row.player}>
                <span>{leaders.includes(row) ? "🏆" : sortedStandings.findIndex(item => item.points === row.points && item.tieBreak === row.tieBreak) + 1}</span>
                <strong>{row.player.toUpperCase()}</strong>
                <span>{row.played}</span>
                <span>{row.wins}</span>
                <span>{row.draws}</span>
                <span>{row.losses}</span>
                <strong title={`Sonneborn–Berger: ${row.tieBreak}`}>{row.points} ({row.tieBreak})</strong>
              </div>
            ))}
          </div>

          <div className="match-results">
            <h2>ביצועי המנועים</h2>
            {metrics.map(row => <div className="match-result" key={row.provider}>
              <strong>{row.provider.toUpperCase()}</strong><span>{row.moves} מהלכים</span><span>{row.averageMs === null ? "—" : `${row.averageMs}ms`}</span><span>{row.illegal} תשובות לא חוקיות</span><span>{row.failures} תקלות</span>
            </div>)}
            <h2>תוצאות המשחקים</h2>
            {tournament.results.map((result, index) => (
              <div className="match-result" key={`${result.white}-${result.black}-${index}`}>
                <span>{index + 1}</span>
                <strong>{result.white.toUpperCase()}</strong>
                <b>
                  {result.result === "draw"
                    ? "½–½"
                    : result.result === "white" ? "1–0" : "0–1"}
                </b>
                <strong>{result.black.toUpperCase()}</strong>
                <small>{result.moves} חצאי מהלכים <button type="button" className="text-button" onClick={() => downloadText(`match-${result.number}.pgn`, exportMatch(result))}>PGN</button></small>
              </div>
            ))}
          </div>

          <div className="results-actions">
            <button className="secondary-button" onClick={() => exportTournament(tournament)}>JSON</button>
            <button className="secondary-button" onClick={() => downloadText("tournament.pgn", tournament.results.map(exportMatch).join("\n\n"))}>PGN</button>
            <button className="primary-button" onClick={() => setScreen("tournament-setup")}>
              טורניר חדש
            </button>
            <button className="ghost-button" onClick={() => setScreen("home")}>חזרה לבית</button>
          </div>
        </section>
      </main>
    );
  }

  if (screen === "tournament" && tournament) {
    const selectedGame =
      tournament.games.find((item) => item.id === selectedTournamentGame) ??
      tournament.games[0];
    const selectedChess = new Chess(selectedGame.fen);
    const replayBoard = new Chess();
    if (tournamentReviewPly !== null) selectedGame.history.slice(0, tournamentReviewPly).forEach(move => replayBoard.move(move));
    const tournamentFen = tournamentReviewPly === null ? selectedGame.fen : replayBoard.fen();
    const sortedStandings = rankedStandings(tournament);
    const completedGames = tournament.games.filter(
      (item) => item.status === "completed",
    ).length;
    const progress = (completedGames / tournament.games.length) * 100;

    return (
      <main className="app-shell game-screen">
        <header className="topbar game-topbar">
          <button className="brand-button" onClick={() => setScreen("home")}>
            <span>♞</span> AI Tournament
          </button>
          <div className="game-meta">
            <span className="live-dot" />
            {completedGames} מתוך {tournament.games.length} משחקים הושלמו
          </div>
          <div className="menu-anchor">{menuToggle}
            {menuOpen && <><button className="menu-backdrop" aria-label="סגור תפריט" onClick={dismissMenu}/><nav className="arena-menu" aria-label="תפריט טורניר">
              {menuButton("⌂ בית", () => {setTournament(current => ({...current, paused:true})); setScreen("home");})}
              {menuButton("♟ טורניר חדש", () => {setTournament(current => ({...current, paused:true})); setScreen("tournament-setup");})}
              {menuButton("▤ משחקים", () => openPanel("matches"))}
              {menuButton("🏆 טבלה", () => openPanel("standings"))}
              {menuButton("↶ היסטוריית משחק", () => openPanel("replay"))}
              {menuButton("↓ יצוא JSON", () => exportTournament(tournament))}
              {menuButton("↓ יצוא PGN", () => downloadText("match.pgn", exportMatch(selectedGame)))}
            </nav></>}
          </div>
        </header>
        <div className="tournament-progress"><span style={{ width: `${progress}%` }} /></div>
        {storageError && <p role="alert">לא ניתן לשמור בדפדפן. מומלץ לייצא את התוצאות.</p>}

        <section className="game-layout tournament-layout">
          <div className="board-column">
            <div className="player-strip">
              <span className="player-avatar dark-piece">♚</span>
              <div><strong>{selectedGame.black.toUpperCase()}</strong><small>שחור</small></div>
              {selectedGame.thinking && selectedChess.turn() === "b" && <span className="thinking-badge">חושב...</span>}
            </div>

            <div className="board-frame">
              <div className="coordinate-board">
                <div className="rank-labels" aria-hidden="true">
                  {[8, 7, 6, 5, 4, 3, 2, 1].map((rank) => <span key={rank}>{rank}</span>)}
                </div>
                <div className="board-canvas">
                  <Chessboard
                    options={{
                      position: tournamentFen,
                      boardOrientation: "white",
                      showNotation: false,
                      allowDragging: false,
                      boardStyle: { borderRadius: "8px" },
                      darkSquareStyle: { backgroundColor: "#3f6654" },
                      lightSquareStyle: { backgroundColor: "#e9dfc7" },
                    }}
                  />
                </div>
                <div className="coordinate-corner" aria-hidden="true" />
                <div className="file-labels" aria-hidden="true">
                  {"abcdefgh".split("").map((file) => <span key={file}>{file}</span>)}
                </div>
              </div>

            </div>

            <div className="player-strip">
              <span className="player-avatar light-piece">♔</span>
              <div><strong>{selectedGame.white.toUpperCase()}</strong><small>לבן</small></div>
              {selectedGame.thinking && selectedChess.turn() === "w" && <span className="thinking-badge">חושב...</span>}
            </div>
          </div>

          <aside className={`game-panel ${panel ? `panel-${panel}` : ""}`}>
            <div className="status-card">
              <p className="panel-label">משחק נבחר · #{selectedGame.number}</p>
              <h2>{selectedGame.white.toUpperCase()} נגד {selectedGame.black.toUpperCase()}</h2>
              <p className={selectedGame.thinking ? "loading-text" : ""}>
                {selectedGame.error && `שגיאה: ${selectedGame.error}`}
                {!selectedGame.error && (
                  <>
                {selectedGame.status === "queued" && "ממתין להתחלה"}
                {selectedGame.status === "active" && (
                  selectedGame.thinking
                    ? `${selectedChess.turn() === "w" ? selectedGame.white : selectedGame.black} חושב...`
                    : "המשחק פעיל"
                )}
                {selectedGame.status === "completed" && (
                  selectedGame.result === "draw"
                    ? "המשחק הסתיים בתיקו"
                    : `ניצחון ל${selectedGame.result === "white" ? "לבן" : "שחור"}`
                )}
                  </>
                )}
              </p>
              {selectedGame.status === "blocked" && <button className="secondary-button" onClick={() => setTournament(current => ({
                ...current,
                games: fillSlots(current.games.map(item => item.id === selectedGame.id ? {...item, status: "queued", error: null} : item), tournamentSetup.concurrency)
              }))}>נסה שוב</button>}
              {selectedGame.pgn && <button className="text-button" onClick={() => downloadText("match.pgn", exportMatch(selectedGame))}>PGN</button>}
              <div className="tournament-replay arena-drawer">{closePanel}<p dir="ltr" className="replay-history">{selectedGame.history?.join(" ")}</p>
              <div className="game-controls replay-controls">
                <button className="text-button" disabled={(tournamentReviewPly ?? selectedGame.history.length) === 0} onClick={() => setTournamentReviewPly(Math.max(0,(tournamentReviewPly ?? selectedGame.history.length)-1))}>◀</button>
                <span dir="ltr">{tournamentReviewPly ?? selectedGame.history.length} / {selectedGame.history.length}</span>
                <button className="text-button" disabled={tournamentReviewPly === null} onClick={() => setTournamentReviewPly(tournamentReviewPly+1 >= selectedGame.history.length ? null : tournamentReviewPly+1)}>▶</button>
                <button className="text-button" onClick={() => setTournamentReviewPly(null)}>LIVE</button>
              </div></div>
            </div>

            <div className="history-card tournament-games-card arena-drawer">{closePanel}
              <div className="panel-heading">
                <p className="panel-label">בחירת משחק לצפייה</p>
                <span>{tournament.games.filter((item) => item.status === "active").length} פעילים</span>
              </div>
              <div className="tournament-game-list">
                {tournament.games.map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    className={item.id === selectedGame.id ? "selected" : ""}
                    onClick={() => {setTournamentReviewPly(null); setSelectedTournamentGame(item.id); setPanel(null);}}
                  >
                    <span className={`game-state-dot ${item.status}`} />
                    <strong>#{item.number}</strong>
                    <span>{item.white.toUpperCase()} – {item.black.toUpperCase()}</span>
                    <small>
                      {item.status === "queued" && "ממתין"}
                      {item.status === "blocked" && "שגיאה — נסה שוב"}
                      {item.status === "active" && (item.thinking ? "חושב" : "פעיל")}
                      {item.status === "completed" && (
                        item.result === "draw" ? "½–½" : item.result === "white" ? "1–0" : "0–1"
                      )}
                    </small>
                  </button>
                ))}
              </div>
            </div>

            <div className="history-card tournament-standing-card arena-drawer">{closePanel}
              <div className="panel-heading">
                <p className="panel-label">טבלת ביניים</p>
                <span>{tournament.results.length} הושלמו</span>
              </div>
              <div className="mini-standings">
                {sortedStandings.map((row, index) => (
                  <div key={row.player}>
                    <span>{index + 1}</span>
                    <strong>{row.player.toUpperCase()}</strong>
                    <span>{row.points} נק׳ · SB {row.tieBreak}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="game-controls">
              <button
                className="secondary-button"
                onClick={() =>
                  setTournament((current) => ({ ...current, paused: !current.paused }))
                }
              >
                {tournament.paused ? "▶ המשך" : "Ⅱ השהיה"}
              </button>
              <button className="secondary-button" onClick={() => openPanel("matches")}>♟ משחקים</button>
              <button className="secondary-button" onClick={() => openPanel("standings")}>🏆 טבלה</button>
              <button className="secondary-button" onClick={() => openPanel("replay")}>↶ מהלכים</button>
            </div>
          </aside>
        </section>
      </main>
    );
  }

  return (
    <main className="app-shell game-screen">
      <header className="topbar game-topbar">
        <button className="brand-button" onClick={() => setScreen("home")}>
          <span>♞</span> AI Chess
        </button>
        <div className="game-meta">
          <span className="live-dot" />
          {setup.whitePlayer === "human" ? "אתם" : setup.whiteAiProvider} נגד {setup.blackPlayer === "ai" ? setup.blackAiProvider : "שחקן"}
        </div>
        <div className="menu-anchor">{menuToggle}
          {menuOpen && <><button className="menu-backdrop" aria-label="סגור תפריט" onClick={dismissMenu}/><nav className="arena-menu" aria-label="תפריט משחק">
            {menuButton("⌂ בית", () => setScreen("home"))}
            {menuButton("♟ משחק חדש / הגדרות", () => setScreen("setup"))}
            {menuButton("↕ הפוך לוח", () => setFlipped(value => !value))}
            {menuButton("↶ ביטול מהלך", undoMove, !gameHistory.length || !!clockDisplay || (setup.whitePlayer === "ai" && setup.blackPlayer === "ai"))}
            {menuButton("⚑ כניעה", resign, !!manualResult || game.isGameOver() || (setup.whitePlayer === "ai" && setup.blackPlayer === "ai"))}
            {menuButton("½ תיקו", agreeDraw, !!manualResult || game.isGameOver() || setup.whitePlayer !== "human" || setup.blackPlayer !== "human")}
            {menuButton("↓ PGN", exportCurrent)}
            {menuButton("↓ FEN", () => downloadText("position.fen", shownFen))}
            <label className="promotion-menu"><span>הכתרת חייל</span><select value={promotion} onChange={e => setPromotion(e.target.value)}>
              <option value="q">♕ מלכה</option><option value="r">♖ צריח</option><option value="b">♗ רץ</option><option value="n">♘ פרש</option>
            </select></label>
          </nav></>}
        </div>
      </header>

      <section className="game-layout">
        <div className="board-column">
          <div className="player-strip">
            <span className={`player-avatar ${topPlayer.color === "black" ? "dark-piece" : "light-piece"}`}>
              {topPlayer.piece}
            </span>
            <div><strong>{topPlayer.name}</strong><small>{topPlayer.subtitle}</small></div>
            {clockDisplay && <strong dir="ltr">{clockLabel(clockDisplay[topPlayer.color === "white" ? "w" : "b"])}</strong>}
            {isLoading && game.turn() === (topPlayer.color === "white" ? "w" : "b") && (
              <span className="thinking-badge">חושב...</span>
            )}
          </div>

          <div className="board-frame">
            <div className="coordinate-board">
              <div className="rank-labels" aria-hidden="true">
                {displayedRanks.map((rank) => <span key={rank}>{rank}</span>)}
              </div>
              <div className="board-canvas">
                <Chessboard
                  options={{
                    position: shownFen,
                    boardOrientation,
                    showNotation: false,
                    allowDragging: !manualResult && reviewPly === null && !game.isGameOver() && !isPaused && !isLoading && (game.turn() === "w" ? setup.whitePlayer : setup.blackPlayer) === "human",
                    onPieceDrop: ({ sourceSquare, targetSquare }) =>
                      onDrop(sourceSquare, targetSquare),
                    boardStyle: { borderRadius: "8px" },
                    darkSquareStyle: { backgroundColor: "#3f6654" },
                    lightSquareStyle: { backgroundColor: "#e9dfc7" },
                  }}
                />
              </div>
              <div className="coordinate-corner" aria-hidden="true" />
              <div className="file-labels" aria-hidden="true">
                {displayedFiles.map((file) => <span key={file}>{file}</span>)}
              </div>
            </div>

          </div>

          <div className="player-strip">
            <span className={`player-avatar ${bottomPlayer.color === "black" ? "dark-piece" : "light-piece"}`}>
              {bottomPlayer.piece}
            </span>
            <div><strong>{bottomPlayer.name}</strong><small>{bottomPlayer.subtitle}</small></div>
            {clockDisplay && <strong dir="ltr">{clockLabel(clockDisplay[bottomPlayer.color === "white" ? "w" : "b"])}</strong>}
            {isLoading && game.turn() === (bottomPlayer.color === "white" ? "w" : "b") && (
              <span className="thinking-badge">חושב...</span>
            )}
          </div>
        </div>

        <aside className={`game-panel ${panel ? `panel-${panel}` : ""}`}>
          <div className="status-card">
            <p className="panel-label">מצב המשחק</p>
            <h2 className={isLoading ? "loading-text" : ""}>{manualResult ? `${status} (${manualResult})` : isPaused ? `Ⅱ ${status}` : status}</h2>
            {hint && <small className="hint-result" dir="ltr">{hint}</small>}
          </div>

          <div className="history-card main-history arena-drawer">{closePanel}
            <div className="panel-heading">
              <p className="panel-label">היסטוריית מהלכים</p>
              <span>{Math.ceil(gameHistory.length / 2)} מהלכים</span>
            </div>
            <div className="moves-list">
              {gameHistory.length === 0 ? (
                <p className="empty-state">המהלכים יופיעו כאן עם תחילת המשחק.</p>
              ) : (
                <>
                  <div className="move-row move-header" aria-hidden="true">
                    <b>#</b><span>לבן</span><span>שחור</span>
                  </div>
                  {Array.from(
                    { length: Math.ceil(gameHistory.length / 2) },
                    (_, index) => (
                      <div className="move-row" key={index}>
                        <b>{index + 1}.</b>
                        <button className="text-button" onClick={() => reviewAt(index * 2 + 1)}>{gameHistory[index * 2]}</button>
                        <button className="text-button" disabled={!gameHistory[index * 2 + 1]} onClick={() => reviewAt(index * 2 + 2)}>{gameHistory[index * 2 + 1] ?? "…"}</button>
                      </div>
                    ),
                  )}
                </>
              )}
            </div>
          </div>

          <div className="game-controls">
            <button className="secondary-button" disabled={!!manualResult || game.isGameOver() || (!!clockDisplay && !isPaused)} onClick={pauseMain}>
              {isPaused ? "▶ המשך" : "Ⅱ השהיה"}
            </button>
            <button className="danger-button" onClick={resetGame}>↻ התחלה מחדש</button>
          </div>
          <div className="game-controls">
            <button className="secondary-button" onClick={() => openPanel("history")}>▤ מהלכים</button>
            <button className="secondary-button" disabled={hintBusy || (!!clockDisplay && !manualResult && !game.isGameOver())} onClick={analyzePosition}>{hintBusy ? "מנתח..." : "ניתוח עמדה"}</button>
          </div>
          <div className="game-controls replay-controls">
            <button className="text-button" disabled={(reviewPly ?? gameHistory.length) === 0} onClick={() => reviewAt(Math.max(0,(reviewPly ?? gameHistory.length)-1))}>◀</button>
            <span dir="ltr">{reviewPly ?? gameHistory.length} / {gameHistory.length}</span>
            <button className="text-button" disabled={reviewPly === null} onClick={() => reviewAt(Math.min(gameHistory.length,reviewPly+1))}>▶</button>
            <button className="text-button" onClick={() => reviewAt(gameHistory.length)}>סוף</button>
          </div>
        </aside>
      </section>
    </main>
  );
}

export default App;
