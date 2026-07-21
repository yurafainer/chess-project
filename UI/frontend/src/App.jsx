import React, { useState, useRef, useEffect } from "react";
import { Chess } from "chess.js";
import "./App.css";

const API_URL = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");

const PLAYER_OPTIONS = [
  { id: "human", label: "אדם" },
  { id: "local", label: "ChatGPT" },
  { id: "gemini", label: "Gemini" },
  { id: "grok", label: "Grok" },
  { id: "claude", label: "Claude" },
];

const PLAYER_NAMES = Object.fromEntries(PLAYER_OPTIONS.map((option) => [option.id, option.label]));

function cloneGame(board) {
  const clone = new Chess();
  const pgn = board.pgn();

  if (pgn) {
    clone.loadPgn(pgn);
  }

  return clone;
}

function moveFromUci(game, uci) {
  if (typeof uci !== "string" || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) {
    return null;
  }
  try {
    return game.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.slice(4, 5) || "q",
    });
  } catch {
    return null;
  }
}

function App() {
  const [game, setGame] = React.useState(new Chess());
  const [history, setHistory] = useState([]);
  const [status, setStatus] = useState("תורך! (לבן)");
  const [loading, setLoading] = useState(false);
  const [gameOver, setGameOver] = useState(false);
  const [selectedSquare, setSelectedSquare] = useState(null);
  const [difficulties, setDifficulties] = useState({ w: "medium", b: "medium" });
  const [participants, setParticipants] = useState({ w: "human", b: "local" });
  const [providers, setProviders] = useState([
    { id: "local", label: "ChatGPT", enabled: true, model: "minimax" },
  ]);
  const [providerError, setProviderError] = useState("");
  const [isRunning, setIsRunning] = useState(true);
  const [moveDelay, setMoveDelay] = useState(900);
  const [draggingPiece, setDraggingPiece] = useState(null);
  const [dragFrom, setDragFrom] = useState(null);
  const [dragPos, setDragPos] = useState({ x: 0, y: 0 });
  const dragContainerRef = useRef(null);

  const humanColor = participants.w === "human" ? "w" : participants.b === "human" ? "b" : "w";

  useEffect(() => {
    let active = true;

    fetch(`${API_URL}/api/providers`)
      .then(async (response) => {
        if (!response.ok) throw new Error("לא ניתן לקרוא את מצב ספקי ה-AI");
        return response.json();
      })
      .then((data) => {
        if (!active) return;
        setProviders(Array.isArray(data.providers) ? data.providers : []);
        setProviderError("");
      })
      .catch((error) => {
        if (!active) return;
        setProviderError(error.message);
      });

    return () => {
      active = false;
    };
  }, []);

  const updateStatus = (board, roster = participants, running = isRunning) => {
    setHistory(board.history());

    if (board.isCheckmate()) {
      const winner = board.turn() === "w" ? "שחור" : "לבן";
      setStatus(`מט! ${winner} ניצח!`);
      setGameOver(true);
      setIsRunning(false);
      return;
    }
    if (board.isDraw()) {
      setStatus("תיקו!");
      setGameOver(true);
      setIsRunning(false);
      return;
    }

    const colorLabel = board.turn() === "w" ? "לבן" : "שחור";
    const player = roster[board.turn()];
    const checkPrefix = board.inCheck() ? "⚠️ שח! " : "";
    if (!running) {
      setStatus(`${checkPrefix}המשחק מושהה`);
    } else if (player === "human") {
      setStatus(`${checkPrefix}תור ${colorLabel} — אדם`);
    } else {
      setStatus(`${checkPrefix}${PLAYER_NAMES[player]} חושב...`);
    }
  };

  const startNewGame = (roster = participants, runImmediately = false) => {
    const newGame = new Chess();
    setGame(newGame);
    setHistory([]);
    setLoading(false);
    setGameOver(false);
    setSelectedSquare(null);
    setIsRunning(runImmediately);
    updateStatus(newGame, roster, runImmediately);
  };

  const resetGame = () => startNewGame(participants, false);

  const handleParticipantChange = (color, player) => {
    const nextParticipants = { ...participants, [color]: player };
    setParticipants(nextParticipants);
    startNewGame(nextParticipants, false);
  };

  const handleDifficultyChange = (color, level) => {
    setDifficulties((current) => ({ ...current, [color]: level }));
  };

  const beginGame = () => {
    setIsRunning(true);
    updateStatus(game, participants, true);
  };

  const pauseGame = () => {
    setIsRunning(false);
    updateStatus(game, participants, false);
  };

  const requestAIMove = async (currentGame, provider) => {
    setLoading(true);
    setStatus(`🤖 ${PLAYER_NAMES[provider]} חושב על מהלך...`);

    try {
      const response = await fetch(`${API_URL}/api/move`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fen: currentGame.fen(),
          pgn_history: currentGame.history().join(" "),
          difficulty: difficulties[currentGame.turn()],
          provider,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.detail || `שגיאת שרת (${response.status})`);
      }

      const nextGame = cloneGame(currentGame);
      const move = moveFromUci(nextGame, data.move_uci || data.move);
      if (!move) throw new Error("השרת החזיר מהלך לא חוקי");

      setGame(nextGame);
      updateStatus(nextGame, participants, true);
    } catch (error) {
      console.error("AI move failed:", error);
      setStatus(`❌ AI שגיאה: ${error.message}`);
      setIsRunning(false);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const player = participants[game.turn()];
    if (!isRunning || loading || gameOver || player === "human" || game.isGameOver()) return;

    const timer = window.setTimeout(() => {
      requestAIMove(game, player);
    }, moveDelay);

    return () => window.clearTimeout(timer);
    // The explicit dependencies cover the state read by requestAIMove.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game, participants, isRunning, loading, gameOver, moveDelay, difficulties]);

  const handleSquareClick = (square) => {
    const currentColor = game.turn();
    if (loading || gameOver || !isRunning || participants[currentColor] !== "human") return;

    const piece = game.get(square);
    const isPlayerPiece = piece && piece.color === currentColor;

    if (!selectedSquare) {
      if (isPlayerPiece) {
        setSelectedSquare(square);
      }
      return;
    }

    if (selectedSquare === square) {
      setSelectedSquare(null);
      return;
    }

    makeMove(selectedSquare, square);
    setSelectedSquare(null);
  };

  const makeMove = (from, to) => {
    const gameCopy = cloneGame(game);
    let move;
    try {
      move = gameCopy.move({
        from,
        to,
        promotion: "q"
      });
    } catch {
      setStatus("מהלך לא חוקי. בחר מהלך אחר.");
      return;
    }

    if (!move) {
      setStatus("מהלך לא חוקי. בחר מהלך אחר.");
      return;
    }

    setGame(gameCopy);
    updateStatus(gameCopy, participants, true);
  };

  const startDrag = (e, fromSquare, pieceChar) => {
    e.stopPropagation();
    const piece = game.get(fromSquare);
    const currentColor = game.turn();
    if (loading || gameOver || !isRunning || participants[currentColor] !== "human" || !piece || piece.color !== currentColor) return;
    setDragFrom(fromSquare);
    setDraggingPiece(pieceChar);
    setDragPos({ x: e.clientX, y: e.clientY });
    try {
      e.target.setPointerCapture && e.target.setPointerCapture(e.pointerId);
    } catch {
      // Pointer capture is optional on older browsers.
    }
  };

  const onPointerMove = (e) => {
    if (!draggingPiece) return;
    setDragPos({ x: e.clientX, y: e.clientY });
  };

  const endDrag = (e) => {
    if (!draggingPiece) return;
    // find the square under pointer
    const el = document.elementFromPoint(e.clientX, e.clientY);
    let sq = null;
    if (el) {
      const squareEl = el.closest && el.closest('[data-square]');
      if (squareEl) sq = squareEl.getAttribute('data-square');
    }

    if (sq && dragFrom) {
      makeMove(dragFrom, sq);
    }

    setDraggingPiece(null);
    setDragFrom(null);
    setDragPos({ x: 0, y: 0 });
  };

  useEffect(() => {
    if (draggingPiece) {
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', endDrag);
      window.addEventListener('pointercancel', endDrag);
    } else {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', endDrag);
      window.removeEventListener('pointercancel', endDrag);
    }

    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', endDrag);
      window.removeEventListener('pointercancel', endDrag);
    };
    // Pointer handlers are intentionally rebound only when dragging starts or ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draggingPiece]);

  const renderBoard = () => {
    const board = [];
    const files = humanColor === "w" ? ["a", "b", "c", "d", "e", "f", "g", "h"] : ["h", "g", "f", "e", "d", "c", "b", "a"];
    const ranks = humanColor === "w" ? ["8", "7", "6", "5", "4", "3", "2", "1"] : ["1", "2", "3", "4", "5", "6", "7", "8"];

    const pieces = {
      K: "♔",
      Q: "♕",
      R: "♖",
      B: "♗",
      N: "♘",
      P: "♙",
      k: "♚",
      q: "♛",
      r: "♜",
      b: "♝",
      n: "♞",
      p: "♟"
    };

        for (let rankIdx = 0; rankIdx < 8; rankIdx++) {
      for (let fileIdx = 0; fileIdx < 8; fileIdx++) {
        const square = files[fileIdx] + ranks[rankIdx];
        const piece = game.get(square);
        const isLight = (rankIdx + fileIdx) % 2 === 0;
        const isSelected = selectedSquare === square;

        board.push(
          <div
            key={square}
            data-square={square}
            className={`board-square ${isLight ? "light" : "dark"} ${isSelected ? "selected" : ""}`}
            onClick={() => handleSquareClick(square)}
          >
            {piece && (
              <span
                className={`piece ${piece.color === "w" ? "white" : "black"}`}
                onPointerDown={(e) => startDrag(e, square, piece.color === "w" ? pieces[piece.type.toUpperCase()] : pieces[piece.type])}
              >
                {piece.color === "w" ? pieces[piece.type.toUpperCase()] : pieces[piece.type]}
              </span>
            )}
          </div>
        );
      }
    }

    return board;
  };

  const boardBottomColor = humanColor;
  const boardTopColor = humanColor === "w" ? "b" : "w";
  const renderPlayerBanner = (color) => {
    const colorLabel = color === "w" ? "לבן" : "שחור";
    const isCurrentTurn = !gameOver && game.turn() === color;
    return (
      <div className={`board-player ${isCurrentTurn ? "current-turn" : ""}`}>
        <span className={`color-dot ${color === "w" ? "white-dot" : "black-dot"}`} />
        <span className="board-player-name">{PLAYER_NAMES[participants[color]]}</span>
        <span className="board-player-color">{colorLabel}</span>
        {isCurrentTurn && (
          <span className="turn-badge">{isRunning ? "משחק עכשיו" : "התור שלו — מושהה"}</span>
        )}
      </div>
    );
  };

  return (
    <div className="app-container">
      <header className="app-header">
        <h1>♟️ זירת השחמט של ה-AI</h1>
        <p className="subtitle">אדם מול AI או קרב בין Gemini, Grok, Claude ו-ChatGPT</p>
      </header>

      <main className="app-main">
        <section className="game-section">
          <div className="board-stage">
            {renderPlayerBanner(boardTopColor)}
            <div className="board-wrapper" ref={dragContainerRef}>
              <div className="board-container">{renderBoard()}</div>
            </div>
            {renderPlayerBanner(boardBottomColor)}
          </div>

          <section className="controls-section">
            <div className="status-box">
              <h2>סטטוס:</h2>
              <p className="status-text">{status}</p>
            </div>

            <div className="provider-statuses" aria-label="מצב ספקי AI">
              {providers.map((provider) => (
                <span className={`provider-pill ${provider.enabled ? "ready" : "missing"}`} key={provider.id}>
                  {provider.label}: {provider.enabled ? "מוכן" : "חסר מפתח"}
                </span>
              ))}
            </div>

            {providerError && (
              <p className="connection-error">⚠️ {providerError}. ודא ששרת ה-backend פועל.</p>
            )}

            {loading && (
              <div className="loading-indicator compact">
                <div className="spinner" />
                <p>ממתינים למהלך...</p>
              </div>
            )}

            <div className="game-actions">
              {!isRunning ? (
                <button className="new-game-btn" onClick={beginGame} disabled={loading || gameOver}>
                  ▶️ התחל / המשך
                </button>
              ) : (
                <button className="new-game-btn secondary" onClick={pauseGame}>
                  ⏸️ השהה
                </button>
              )}

              <button className="new-game-btn secondary" onClick={resetGame} disabled={loading}>
                🔄 משחק חדש
              </button>
            </div>

            {gameOver && (
              <div className="game-over-box">
                <p>המשחק הסתיים!</p>
              </div>
            )}

            <div className="match-summary">
              <span>לבן: {PLAYER_NAMES[participants.w]}</span>
              <span>נגד</span>
              <span>שחור: {PLAYER_NAMES[participants.b]}</span>
            </div>

          </section>
        </section>

        <section className="history-player-setup">
          <h3>בחירת שחקנים</h3>
          <div className="participant-grid">
            {[["w", "לבן"], ["b", "שחור"]].map(([color, label]) => (
              <div className="participant-card" key={color}>
                <span className={`color-dot ${color === "w" ? "white-dot" : "black-dot"}`} />
                <span className="participant-label">מי משחק ב{label}?</span>
                <select
                  className="difficulty-select"
                  aria-label={`בחירת שחקן ${label}`}
                  value={participants[color]}
                  onChange={(event) => handleParticipantChange(color, event.target.value)}
                  disabled={loading}
                >
                  {PLAYER_OPTIONS.map((option) => {
                    const provider = providers.find((item) => item.id === option.id);
                    const enabled = option.id === "human" || Boolean(provider?.enabled);
                    return (
                      <option key={option.id} value={option.id} disabled={!enabled}>
                        {option.label}{enabled ? "" : " — חסר מפתח"}
                      </option>
                    );
                  })}
                </select>
                {participants[color] !== "human" && (
                  <span className="player-level-control">
                    <span className="difficulty-label">רמת {PLAYER_NAMES[participants[color]]}</span>
                    <select
                      className="difficulty-select"
                      aria-label={`רמת ${PLAYER_NAMES[participants[color]]} בצבע ${label}`}
                      value={difficulties[color]}
                      onChange={(event) => handleDifficultyChange(color, event.target.value)}
                      disabled={loading}
                    >
                      <option value="easy">קל</option>
                      <option value="medium">בינוני</option>
                      <option value="hard">קשה</option>
                    </select>
                  </span>
                )}
              </div>
            ))}
          </div>

          <div className="settings-row">
            <label className="difficulty-control">
              <span className="difficulty-label">זמן בין מהלכים</span>
              <select
                className="difficulty-select"
                value={moveDelay}
                onChange={(event) => setMoveDelay(Number(event.target.value))}
                disabled={loading}
              >
                <option value={350}>מהיר</option>
                <option value={900}>רגיל</option>
                <option value={1800}>איטי</option>
              </select>
            </label>
          </div>
        </section>

        <section className="history-section">
          <div className="history-box">
            <h3>היסטוריית המהלכים</h3>
            <div className="history-content">
              {history.length === 0 ? (
                <p className="empty-history">אין מהלכים עדיין</p>
              ) : (
                <table className="moves-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>לבן</th>
                      <th>שחור</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Array.from({ length: Math.ceil(history.length / 2) }, (_, rowIdx) => (
                      <tr key={rowIdx}>
                        <td>{rowIdx + 1}</td>
                        <td>{history[rowIdx * 2]}</td>
                        <td>{history[rowIdx * 2 + 1] || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </section>
      </main>

      {draggingPiece && (
        <div
          className="dragging-piece"
          style={{ left: `${dragPos.x}px`, top: `${dragPos.y}px` }}
        >
          {draggingPiece}
        </div>
      )}

      <footer className="app-footer">
        <p>Powered by Gemini • Grok • Claude • ChatGPT</p>
      </footer>
    </div>
  );
}

export default App;
