import crypto from "crypto";
import fs from "fs";
import path from "path";

/**
 * The secret that boards are derived from (lib/fieldGenerator.ts).
 *
 * The server makes it itself on first start and keeps it in a file next to the
 * database, readable by the app's user only. It has to survive restarts and
 * deploys, or a restart would change the board in the middle of a round, but
 * nobody ever needs to know or set it. If the file is lost, a new secret is
 * made and later rounds simply get other boards; stored results are unaffected.
 *
 * The fixed value is used only when NODE_ENV says development or test, never as
 * a fallback: a secret that cannot be read, written or trusted throws, and since
 * GameServer.init() needs a board, that stops the server from starting.
 */

const DEV_SECRET = "dev-only-insecure-secret-BOARD";

function secretPath(): string {
  const dbPath = process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "app.db");
  return path.join(path.dirname(dbPath), "board-secret");
}

function readSecret(file: string): string | null {
  let value: string;
  try {
    value = fs.readFileSync(file, "utf8").trim();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  if (!/^[0-9a-f]{64}$/.test(value)) {
    throw new Error(`${file} is not a valid board secret. Delete it to have a new one made.`);
  }
  return value;
}

function createSecret(file: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Written in full under another name first, so a crash cannot leave half a
  // secret behind. link() fails if the file exists, so it never replaces one.
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, crypto.randomBytes(32).toString("hex") + "\n", { mode: 0o600 });
  try {
    fs.linkSync(tmp, file);
    console.log(`[boardSecret] No board secret found, made a new one: ${file}`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  } finally {
    fs.unlinkSync(tmp);
  }
  return readSecret(file)!;
}

let cached: string | null = null;

export function boardSecret(): string {
  const env = process.env.NODE_ENV;
  if (env === "development" || env === "test") return DEV_SECRET;
  if (cached === null) {
    const file = secretPath();
    cached = readSecret(file) ?? createSecret(file);
  }
  return cached;
}
