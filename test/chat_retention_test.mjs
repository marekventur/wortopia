/**
 * Chat messages are deleted for good after 60 days (lib/cleanup.ts).
 *
 * Usage:
 *   node test/chat_retention_test.mjs
 */
import fs from "fs";
import os from "os";
import path from "path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wortopia-chat-retention-"));
process.on("exit", () => fs.rmSync(tmpDir, { recursive: true, force: true }));
process.env.NODE_ENV = "test";
process.env.DATABASE_PATH = path.join(tmpDir, "test.db");

const { register } = await import("tsx/esm/api");
register();
const { getDb } = await import("../lib/db.ts");
const { runCleanup } = await import("../lib/cleanup.ts");

let passed = 0;
let failed = 0;
function assert(ok, message) {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "✓" : "✗"} ${message}`);
}

const db = getDb();
const add = (message, ...age) =>
  db
    .prepare(
      `INSERT INTO chat_messages (user_id, username, message, size, created_at)
       VALUES (1, 'Testspielerin', ?, 4, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'${", ?".repeat(age.length)}))`,
    )
    .run(message, ...age);
const left = () => db.prepare("SELECT message FROM chat_messages ORDER BY id").pluck().all();

/** Runs the cleanup and returns what it logged. */
function cleanup() {
  const lines = [];
  const log = console.log;
  console.log = (line) => lines.push(String(line));
  try {
    runCleanup();
  } finally {
    console.log = log;
  }
  return lines.filter((line) => line.includes("chat message"));
}

console.log("the 60-day limit");
add("uralt", "-200 days");
add("gerade drüber", "-60 days", "-1 minute");
add("gerade drunter", "-60 days", "+1 minute");
add("eben");
const logged = cleanup();
assert(left().join() === "gerade drunter,eben", `only messages older than 60 days go (left: ${left()})`);
assert(logged.length === 1 && logged[0].includes("Removed 2 "), `logs how many (${logged})`);
assert(!/uralt|gerade|Testspielerin/.test(logged.join()), "and neither texts nor names");

console.log("a second run");
assert(cleanup().length === 0 && left().length === 2, "finds nothing more and logs nothing");

console.log("nothing is left in the file or in a backup");
// Enough to fill pages of their own, which is where SQLite would keep the text.
for (let i = 0; i < 500; i++) add(`GEHEIMNIS ${i} ${"x".repeat(100)}`, "-61 days");
db.pragma("wal_checkpoint(TRUNCATE)");
const holdsSecret = (file) => fs.readFileSync(file).includes("GEHEIMNIS");
assert(holdsSecret(db.name), "the text is in the file before");
cleanup();
db.pragma("wal_checkpoint(TRUNCATE)");
const backup = path.join(tmpDir, "backup.db");
await db.backup(backup);
assert(!holdsSecret(db.name), "and gone from it afterwards");
assert(!holdsSecret(backup), "and from a backup taken then");

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
