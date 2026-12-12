export const createSchedule = (participants, gamesPerPairing) => {
  const matches = [];
  for (let first = 0; first < participants.length; first += 1) {
    for (let second = first + 1; second < participants.length; second += 1) {
      for (let gameNumber = 0; gameNumber < gamesPerPairing; gameNumber += 1) {
        const reverseColors = (gameNumber + first + second) % 2 === 1;
        matches.push({
          white: reverseColors ? participants[second] : participants[first],
          black: reverseColors ? participants[first] : participants[second],
          pairingGame: gameNumber + 1,
        });
      }
    }
  }
  return matches;
};

export const fillSlots = (games, concurrency) => {
  let slots = concurrency - games.filter(game => game.status === "active").length;
  return games.map(game => {
    if (slots > 0 && game.status === "queued") {
      slots -= 1;
      return { ...game, status: "active" };
    }
    return game;
  });
};
export const rankedStandings = (tournament) => Object.values(tournament.standings).map(row => {
  let tieBreak = 0;
  for (const game of tournament.results) {
    if (game.white !== row.player && game.black !== row.player) continue;
    const white = game.white === row.player;
    const opponent = white ? game.black : game.white;
    const score = game.result === "draw" ? 0.5 : game.result === (white ? "white" : "black") ? 1 : 0;
    tieBreak += score * tournament.standings[opponent].points;
  }
  return { ...row, tieBreak };
}).sort((a,b) => b.points - a.points || b.tieBreak - a.tieBreak || a.player.localeCompare(b.player));

export const canWinOnTime = (board, winner) => {
  const pieces = board.board().flat().filter(piece => piece && piece.type !== "k");
  const own = pieces.filter(piece => piece.color === winner);
  const other = pieces.filter(piece => piece.color !== winner);
  if (own.length === 0) return false;
  if (own.some(piece => ["p","q","r"].includes(piece.type))) return true;
  // Chess.com-like practical timeout rules. A lone minor cannot win on time;
  // two knights cannot win on time against a bare king.
  if (own.length === 1) return false;
  if (own.length === 2 && own.every(piece => piece.type === "n") && other.length === 0) return false;
  if (own.every(piece => piece.type === "b")) {
    const squares = board.board().flatMap((rank, i) => rank.map((piece, j) => ({piece, color: (i+j)%2})));
    if (new Set(squares.filter(x => x.piece?.color === winner && x.piece.type === "b").map(x => x.color)).size === 1 && other.length === 0) return false;
  }
  return true;
};

export const tournamentMetrics = tournament => {
  const rows = Object.fromEntries(Object.keys(tournament.standings).map(provider => [provider, {provider, moves:0, totalMs:0, illegal:0, failures:0}]));
  for (const game of tournament.games) {
    for (const event of game.telemetry ?? []) {
      const row = rows[event.provider];
      if (!row) continue;
      if (event.failed) {
        row.failures += 1;
        row.illegal += event.attempts || 0;
      } else {
        row.moves += 1;
        row.totalMs += event.latencyMs;
        row.illegal += Math.max(0, event.attempts-1);
      }
    }
  }
  return Object.values(rows).map(row => ({...row, averageMs: row.moves ? Math.round(row.totalMs/row.moves) : null}));
};
