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
