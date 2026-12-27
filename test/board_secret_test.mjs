/**
 * Where the board secret comes from, and what boards do with it.
 *
 * Each case runs in its own process, because the secret is read once per
 * process: that is also what makes "survives a restart" a real test here.
 *
 * Usage:
 *   node test/board_secret_test.mjs
 */
import { spawnSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wortopia-board-secret-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

let passed = 0;
let failed = 0;
function assert(ok, message) {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "✓" : "✗"} ${message}`);
}

const CHILD = `
  const { generateField } = await import("./lib/fieldGenerator.ts");
  const boards = [];
  for (let r = 1000; r < 1020; r++) boards.push(generateField(r, 4), generateField(r, 5));
  console.log("BOARDS " + JSON.stringify(boards));
`;

function run(dir, nodeEnv) {
  const env = { ...process.env, DATABASE_PATH: path.join(dir, "app.db") };
  delete env.NODE_ENV;
  if (nodeEnv) env.NODE_ENV = nodeEnv;
  const r = spawnSync(
    process.execPath,
    ["--import", "tsx/esm", "--input-type=module", "-e", CHILD],
    { cwd: ROOT, env, encoding: "utf8" },
  );
  const line = r.stdout.split("\n").find((l) => l.startsWith("BOARDS "));
  return { status: r.status, out: r.stdout, err: r.stderr, boards: line?.slice(7) };
}
const dir = (name) => path.join(tmp, name);
const secretFile = (name) => path.join(dir(name), "board-secret");

console.log("\nProduction makes its own secret and keeps it");
const first = run(dir("a"), "production");
assert(first.status === 0 && !!first.boards, `first start works ${first.err}`);
assert(/^[0-9a-f]{64}\n$/.test(fs.readFileSync(secretFile("a"), "utf8")), "a 256-bit secret is on disk");
assert((fs.statSync(secretFile("a")).mode & 0o777) === 0o600, "readable by its owner only");
assert(first.out.includes("made a new one"), "making one is logged");
assert(!first.out.includes(fs.readFileSync(secretFile("a"), "utf8").trim()), "the log does not contain it");
assert(fs.readdirSync(dir("a")).length === 1, "no temporary file left behind");

const again = run(dir("a"), "production");
assert(again.boards === first.boards, "a restart gives the same boards");
assert(!again.out.includes("made a new one"), "a restart does not make another secret");

const other = run(dir("b"), "production");
assert(other.boards !== first.boards, "another server has other boards");

console.log("\nThe fixed secret is for development and tests only");
const dev = run(dir("dev"), "development");
assert(dev.boards && dev.boards === run(dir("dev"), "test").boards, "development and test share fixed boards");
assert(!fs.existsSync(secretFile("dev")), "and write no file");
assert(dev.boards !== first.boards, "production boards differ from them");
const unset = run(dir("a"), undefined);
assert(unset.boards === first.boards, "without NODE_ENV the real secret is used");

console.log("\nA secret that cannot be used stops the start");
for (const [name, content] of [["empty", ""], ["short", "abc123\n"]]) {
  fs.mkdirSync(dir(name));
  fs.writeFileSync(secretFile(name), content);
  const r = run(dir(name), "production");
  assert(r.status !== 0 && !r.boards, `${name} file: no board, non-zero exit`);
  assert(r.err.includes("not a valid board secret"), `${name} file: says why`);
  assert(fs.readFileSync(secretFile(name), "utf8") === content, `${name} file: left alone`);
}
fs.writeFileSync(path.join(tmp, "not-a-dir"), "");
const blocked = run(path.join(tmp, "not-a-dir"), "production");
assert(blocked.status !== 0 && !blocked.boards, "nowhere to keep it: no board, non-zero exit");

console.log("\nBoards");
const boards = JSON.parse(first.boards);
assert(new Set(boards).size === boards.length, "all different");
assert(boards.every((b, i) => b.length === (i % 2 ? 25 : 16) && /^[A-PR-Z]+$/.test(b)), "right size, letters only, no Q");

// Every position must draw from the pool in proportion to it. With 20000 fixed
// boards, the counts are the same on every run, so this cannot be flaky.
process.env.NODE_ENV = "test";
const { register } = await import("tsx/esm/api");
register();
const { generateField } = await import("../lib/fieldGenerator.ts");
const { DISTRIBUTION } = await import("../lib/gameConfig.ts");
const total = Object.values(DISTRIBUTION).reduce((a, b) => a + b, 0);
const N = 20000;
const counts = Array.from({ length: 16 }, () => ({}));
for (let r = 0; r < N; r++) {
  const b = generateField(r, 4);
  for (let i = 0; i < 16; i++) counts[i][b[i]] = (counts[i][b[i]] ?? 0) + 1;
}
let worst = 0;
for (const c of counts) {
  for (const [letter, n] of Object.entries(DISTRIBUTION)) {
    if (n === 0) continue;
    const p = n / total;
    worst = Math.max(worst, Math.abs((c[letter] ?? 0) - N * p) / Math.sqrt(N * p * (1 - p)));
  }
}
assert(worst < 5, `every letter at every position within 5σ of its share (worst ${worst.toFixed(1)}σ)`);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
