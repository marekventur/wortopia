/**
 * Loaded into the real server.js (`node --import ./test/browser/preload.mjs`)
 * by the browser tests. It changes three things and nothing else:
 *
 *   1. The game clock stands still until a test moves it, so no test ever waits
 *      for a round or is overtaken by one.
 *   2. The dictionary holds a few words that lie on the boards the tests play.
 *   3. The server cannot reach the network.
 *
 * Talks to the test over the IPC channel; see fixtures.mjs.
 */
import http from "http";
import net from "net";
import { register } from "tsx/esm/api";
import { FIRST_ROUND, PATHS, SIZES, UNLISTED_PATH, wordOn } from "./boards.mjs";

const { DATABASE_PATH } = process.env;
if (!DATABASE_PATH || process.env.NODE_ENV !== "test" || !process.send) {
  throw new Error("preload.mjs is only for the browser tests");
}

globalThis.fetch = async () => {
  throw new Error("no network in browser tests");
};

register();
const { getDb } = await import("../../lib/db.ts");
const { generateField } = await import("../../lib/fieldGenerator.ts");
const { GameServer } = await import("../../lib/gameServer.ts");

const listed = new Set();
const unlisted = new Set();
for (const size of SIZES) {
  for (const round of [FIRST_ROUND, FIRST_ROUND + 1]) {
    const field = generateField(round, size);
    for (const path of Object.values(PATHS)) listed.add(wordOn(field, size, path));
    unlisted.add(wordOn(field, size, UNLISTED_PATH));
  }
}
// NODE_ENV=test means fixed boards, so this can only fail after a change to the
// board generator. The fix is then another FIRST_ROUND.
const expected = SIZES.length * 2 * Object.keys(PATHS).length;
if (listed.size !== expected || [...unlisted].some((w) => listed.has(w))) {
  throw new Error("The test boards contain a word twice: pick another FIRST_ROUND in boards.mjs");
}
const insert = getDb().prepare("INSERT INTO words (word, accepted) VALUES (?, 1)");
for (const word of listed) insert.run(word);

// server.js and the routes both ask for the game server under this key
// (getGameServer in lib/gameServer.ts), so they get this one.
let now = 0;
const setClock = (round, second) => {
  now = (round * 210 + second) * 1000;
};
setClock(FIRST_ROUND, 60);
const game = new GameServer({ now: () => now, autoSchedule: false });
globalThis[Symbol.for("wortopia.gameServer")] = game;

const sockets = new Set();
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (...args) {
  if (this instanceof http.Server) {
    this.on("upgrade", (_req, socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    this.once("listening", () => {
      // server.js reads .env files. One of those must not move the database.
      if (process.env.DATABASE_PATH !== DATABASE_PATH) {
        throw new Error("An .env file sets DATABASE_PATH; the browser tests need their own");
      }
      process.send({ port: this.address().port });
    });
  }
  return listen.apply(this, args);
};

process.on("message", (msg) => {
  if (msg.clock) {
    setClock(...msg.clock);
    for (const size of SIZES) game.forceTick(size);
  }
  if (msg.dropConnections) for (const socket of sockets) socket.destroy();
  process.send({ done: msg.id });
});
process.on("disconnect", () => process.exit());
