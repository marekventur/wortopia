/**
 * Which board a round gets, and that it keeps it (lib/boards.ts).
 *
 * The dictionary is empty to begin with. Each case plants words that lie on one
 * particular deal of its round, which decides how good that deal looks.
 *
 * Usage:
 *   node test/boards_test.mjs
 */
import { spawnSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wortopia-boards-"));
process.on("exit", () => fs.rmSync(tmpDir, { recursive: true, force: true }));
process.env.NODE_ENV = "test";
process.env.DATABASE_PATH = path.join(tmpDir, "test.db");

const { register } = await import("tsx/esm/api");
register();
const { getDb } = await import("../lib/db.ts");
const { generateField } = await import("../lib/fieldGenerator.ts");
const { computeValidWords } = await import("../lib/fieldWords.ts");
const { getBoard, prepareBoard } = await import("../lib/boards.ts");
const { GameServer } = await import("../lib/gameServer.ts");
const { MAX_DEALS, MIN_BOARD_WORDS } = await import("../lib/gameConfig.ts");

let passed = 0;
let failed = 0;
function assert(ok, message) {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "✓" : "✗"} ${message}`);
}

const db = getDb();
const stored = (round, size) =>
  db.prepare("SELECT field FROM boards WHERE round_id = ? AND size = ?").get(round, size)?.field;

/** Empties the dictionary, then adds words until `field` holds exactly `count`. */
function plant(plan, size) {
  db.prepare("DELETE FROM words").run();
  const insert = db.prepare("INSERT OR IGNORE INTO words (word, accepted) VALUES (?, 1)");
  for (const [field, count] of plan) {
    const length = 6; // long enough not to turn up on the other deals by chance
    const walk = (cells, visit) => {
      if (cells.length === length) return visit(cells.map((i) => field[i]).join("").toLowerCase());
      const last = cells[cells.length - 1];
      for (let i = 0; i < size * size; i++) {
        const near =
          Math.abs((i % size) - (last % size)) <= 1 &&
          Math.abs(Math.floor(i / size) - Math.floor(last / size)) <= 1;
        if (near && !cells.includes(i) && walk([...cells, i], visit)) return true;
      }
      return false;
    };
    const words = new Set();
    for (let start = 0; start < size * size && words.size < count; start++) {
      walk([start], (word) => words.add(word).size >= count);
    }
    for (const word of words) insert.run(word);
    if (computeValidWords(field, size).size !== count) throw new Error("test setup: wrong word count");
  }
}
const deals = (round, size) =>
  Array.from({ length: MAX_DEALS }, (_, attempt) => generateField(round, size, attempt));

for (const size of [4, 5]) {
  console.log(`\nDealing, ${size}×${size}`);
  let d = deals(100, size);
  assert(new Set(d).size === MAX_DEALS, "every deal of a round is another board");

  plant([[d[0], MIN_BOARD_WORDS]], size);
  assert(getBoard(100, size).field === d[0], `${MIN_BOARD_WORDS} words are enough: first deal kept`);

  d = deals(101, size);
  plant([[d[0], MIN_BOARD_WORDS - 1], [d[1], MIN_BOARD_WORDS + 5], [d[2], 60]], size);
  const redealt = getBoard(101, size);
  assert(redealt.field === d[1], `${MIN_BOARD_WORDS - 1} words are not: second deal taken, third never looked at`);
  assert(redealt.validWords.size === MIN_BOARD_WORDS + 5, "with the words of that deal");

  d = deals(102, size);
  plant([[d[0], 3], [d[3], 12], [d[4], 7]], size);
  assert(getBoard(102, size).field === d[3], "only duds: ends, with the best of them");

  db.prepare("DELETE FROM words").run();
  const empty = getBoard(103, size);
  assert(empty.field === deals(103, size)[0] && empty.validWords.size === 0, "no dictionary: ends, with the first deal");
}

console.log("\nA round keeps its board");
{
  const d = deals(200, 4);
  plant([[d[0], 5], [d[1], 40]], 4);
  const before = getBoard(200, 4).field;
  assert(before === d[1], "second deal taken");
  plant([[d[0], 80], [d[1], 2]], 4);
  const after = getBoard(200, 4);
  assert(after.field === before, "also when a word sync would now decide differently");
  assert(after.validWords.size === 2, "its words are the current ones");
  const child = spawnSync(
    process.execPath,
    ["--import", "tsx/esm", "--input-type=module", "-e",
      `const { getBoard } = await import("./lib/boards.ts"); console.log("FIELD " + getBoard(200, 4).field);`],
    { cwd: ROOT, env: process.env, encoding: "utf8" },
  );
  assert(child.stdout.includes(`FIELD ${before}\n`), "and after a restart");

  getBoard(211, 4);
  assert(stored(200, 4) === undefined && stored(211, 4), "boards from long ago are dropped");
}

console.log("\nIn the background");
{
  const d = deals(300, 4);
  db.prepare("DELETE FROM words").run();
  let others = 0;
  let running = true;
  const other = () => { if (running) { others++; setImmediate(other); } };
  setImmediate(other);
  const [a, b] = await Promise.all([prepareBoard(300, 4), prepareBoard(300, 4)]);
  running = false;
  assert(others >= MAX_DEALS - 1, `other work gets a turn between deals (${others})`);
  assert(a.field === d[0] && b.field === a.field && stored(300, 4) === a.field, "two at once agree");

  // Someone else settles the round while this one is still dealing.
  const slow = prepareBoard(301, 4);
  await new Promise((resolve) => setImmediate(resolve));
  const theirs = deals(301, 4)[4];
  db.prepare("INSERT INTO boards (round_id, size, field) VALUES (301, 4, ?)").run(theirs);
  assert((await slow).field === theirs, "a board stored meanwhile wins");
}

console.log("\nIn the game");
{
  const clock = { ms: 400 * 210_000 + 5_000 };
  const start = async () => {
    const server = new GameServer({ now: () => clock.ms, autoSchedule: false });
    await server.init();
    return server;
  };
  const d = deals(400, 4);
  plant([[d[0], 5], [d[1], 40]], 4);
  const server = await start();
  const field = server.getInitialPayload(4).current_round.field;
  assert(field === d[1], "the running round has the better deal");
  plant([[d[0], 80]], 4);
  const restarted = await start();
  assert(restarted.getInitialPayload(4).current_round.field === field, "a sync and a restart mid-round change nothing");

  let nextWhenSent = "not sent";
  server.on("update:4", (p) => {
    if (p.current_round.id === 401) nextWhenSent = stored(402, 4);
  });
  clock.ms = 401 * 210_000;
  server.forceTick(4);
  assert(nextWhenSent === undefined, "players get the new board before the next one is worked out");
  while (!stored(402, 4)) await new Promise((resolve) => setImmediate(resolve));
  clock.ms = 402 * 210_000;
  server.forceTick(4);
  assert(server.getInitialPayload(4).current_round.field === stored(402, 4), "and the next round then uses it");
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
