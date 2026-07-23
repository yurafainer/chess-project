import { Chess } from "chess.js";

const GAME_COUNT = 10;
const MAX_PLIES = 1200;

let seed = 20260723;
const random = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

const results = [];

for (let gameNumber = 1; gameNumber <= GAME_COUNT; gameNumber += 1) {
  const game = new Chess();
  let plies = 0;

  while (!game.isGameOver() && plies < MAX_PLIES) {
    const legalMoves = game.moves();
    if (legalMoves.length === 0) {
      throw new Error(`Game ${gameNumber}: no legal moves but game is not over`);
    }

    const selectedMove = legalMoves[Math.floor(random() * legalMoves.length)];
    const move = game.move(selectedMove);
    if (!move) throw new Error(`Game ${gameNumber}: rejected legal move ${selectedMove}`);

    const clone = new Chess();
    clone.loadPgn(game.pgn());
    if (clone.fen() !== game.fen()) {
      throw new Error(`Game ${gameNumber}: PGN clone does not match the original position`);
    }

    plies += 1;
  }

  if (!game.isGameOver()) {
    throw new Error(`Game ${gameNumber}: exceeded ${MAX_PLIES} half-moves`);
  }

  results.push({
    game: gameNumber,
    plies,
    result: game.isCheckmate()
      ? `checkmate (${game.turn() === "w" ? "black" : "white"} wins)`
      : game.isStalemate()
        ? "stalemate"
        : "draw",
  });
}

console.table(results);
console.log(`PASS: ${results.length}/${GAME_COUNT} games completed without engine errors.`);
