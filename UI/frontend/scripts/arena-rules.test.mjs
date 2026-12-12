import test from "node:test";
import assert from "node:assert/strict";
import { createSchedule, fillSlots, rankedStandings, canWinOnTime, tournamentMetrics } from "../src/arenaRules.js";
import { Chess } from "chess.js";

test("round robin has equal colors for each pairing", () => {
  const participants = ["a","b","c","d","e"];
  const matches = createSchedule(participants, 4);
  assert.equal(matches.length, 40);
  for (const white of participants) {
    for (const black of participants.filter(x => x !== white)) {
      assert.equal(matches.filter(x => x.white === white && x.black === black).length, 2);
    }
  }
});
test("blocked matches release capacity without being counted as results", () => {
  const games = [{status:"active"},{status:"blocked"},{status:"queued"},{status:"queued"}];
  assert.deepEqual(fillSlots(games,2).map(x=>x.status),["active","blocked","active","queued"]);
  assert.equal(games[2].status,"queued");
});
test("Sonneborn-Berger prioritizes wins against stronger opponents", () => {
  const tournament = {
    standings:{a:{player:"a",points:2},b:{player:"b",points:2},c:{player:"c",points:1},d:{player:"d",points:0}},
    results:[
      {white:"a",black:"b",result:"white"},
      {white:"a",black:"c",result:"white"},
      {white:"b",black:"c",result:"white"},
      {white:"b",black:"d",result:"white"},
      {white:"c",black:"d",result:"white"}
    ]
  };
  const ranks = rankedStandings(tournament);
  assert.deepEqual(ranks.map(x=>x.player),["a","b","c","d"]);
  assert.equal(ranks[0].tieBreak,3);
  assert.equal(ranks[1].tieBreak,1);
});
test("chess.js detects mate, repetition and all four promotion choices", () => {
  const board = new Chess();
  for (const san of ["f3","e5","g4","Qh4#"]) board.move(san);
  assert.equal(board.isCheckmate(),true);
  board.reset();
  for (let i=0;i<2;i++) for(const san of ["Nf3","Nf6","Ng1","Ng8"]) board.move(san);
  assert.equal(board.isThreefoldRepetition(),true);
  for(const promotion of ["q","r","b","n"]) {
    const position = new Chess("4k3/P7/8/8/8/8/8/4K3 w - - 0 1");
    assert.equal(position.move({from:"a7",to:"a8",promotion}).promotion,promotion);
  }
});

test("timeout material accounts for minor pieces and two knights", () => {
  assert.equal(canWinOnTime(new Chess("4k3/7p/8/8/8/8/8/4K2N w - - 0 1"), "w"),false);
  assert.equal(canWinOnTime(new Chess("4k3/8/8/8/8/8/8/3NK2N w - - 0 1"), "w"),false);
  assert.equal(canWinOnTime(new Chess("4k3/7p/8/8/8/8/8/3NK2N w - - 0 1"), "w"),true);
  assert.equal(canWinOnTime(new Chess("4k3/7p/8/8/8/8/8/4K2R w - - 0 1"), "w"),true);
});
test("tournament metrics distinguish retry attempts and blocked requests", () => {
  const metrics = tournamentMetrics({standings:{a:{},b:{}},games:[{telemetry:[
    {provider:"a",attempts:2,latencyMs:100,failed:false},
    {provider:"a",attempts:1,latencyMs:300,failed:false},
    {provider:"a",attempts:3,failed:true},
    {provider:"b",attempts:0,failed:true}
  ]}]});
  assert.deepEqual(metrics[0],{provider:"a",moves:2,totalMs:400,illegal:4,failures:1,averageMs:200});
  assert.equal(metrics[1].averageMs,null);
});
