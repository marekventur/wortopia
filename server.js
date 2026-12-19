import { config as loadEnv } from "dotenv";

// Everything this process creates (the database, its WAL, backup copies) is
// readable by its own user only.
process.umask(0o077);

// Load .env, then .env.local, then .env.<NODE_ENV>.local (later files win)
loadEnv();
loadEnv({ path: ".env.local", override: true });
loadEnv({ path: `.env.${process.env.NODE_ENV ?? "development"}.local`, override: true });

import http from "http";
import compression from "compression";
import express from "express";
import morgan from "morgan";

const BUILD_PATH = "./build/server/index.js";
const DEVELOPMENT = process.env.NODE_ENV === "development";
const PORT = Number.parseInt(process.env.PORT || "3000", 10);
// Loopback only: Caddy proxies to 127.0.0.1, so a wider bind only puts the app
// on the public interface with the firewall as the sole thing in front of it.
const HOST = process.env.HOST || "127.0.0.1";

const app = express();
const httpServer = http.createServer(app);

app.use(compression());
app.disable("x-powered-by");

if (DEVELOPMENT) {
  console.log("Starting development server");
  const vite = await import("vite");
  const viteDevServer = await vite.createServer({
    server: {
      middlewareMode: true,
      hmr: { server: httpServer },
    },
  });
  // Vite serves anything under the project root: data/app.db, server.js,
  // .env via `?raw`, to anyone who can reach the dev server. Hand Vite only
  // the paths a browser needs; everything else falls through to the app and
  // 404s.
  const VITE_PATH = /^\/(@vite\/|@id\/|@fs\/|@react-refresh|node_modules\/|app\/|lib\/)/;
  app.use(express.static("public"));
  app.use((req, res, next) =>
    VITE_PATH.test(req.path) ? viteDevServer.middlewares(req, res, next) : next()
  );
  app.use(async (req, res, next) => {
    try {
      const source = await viteDevServer.ssrLoadModule("./server/app.ts");
      await source.app(req, res, next);
    } catch (error) {
      if (typeof error === "object" && error instanceof Error) {
        viteDevServer.ssrFixStacktrace(error);
      }
      next(error);
    }
  });

  // Mount WebSocket servers in dev (load via vite to get TS support)
  const gameSource = await viteDevServer.ssrLoadModule("./lib/gameWsServer.ts");
  const { getGameServer } = await viteDevServer.ssrLoadModule("./lib/gameServer.ts");
  const { scheduleLeaderboardRefresh } = await viteDevServer.ssrLoadModule("./lib/leaderboardCache.ts");
  const { scheduleDbBackup } = await viteDevServer.ssrLoadModule("./lib/dbBackup.ts");
  const { scheduleCleanup } = await viteDevServer.ssrLoadModule("./lib/cleanup.ts");
  const gameServer = getGameServer();
  await gameServer.init();
  scheduleLeaderboardRefresh();
  scheduleDbBackup();
  scheduleCleanup();
  const gameWssMap = gameSource.createGameWsServer();

  mountWsRouter(httpServer, gameWssMap);
} else {
  console.log("Starting production server");

  // lib/ is TypeScript and is imported below at runtime, outside the Vite build.
  // Registered here because the server starts plain `node server.js`, without a
  // `--import tsx/esm` flag.
  const { register } = await import("tsx/esm/api");
  register();

  // Abort before serving anything if a secret would fall back to its public
  // development default.
  const { assertSecretsConfigured } = await import("./lib/secrets.js");
  assertSecretsConfigured();

  app.use(
    "/assets",
    express.static("build/client/assets", { immutable: true, maxAge: "1y" })
  );
  // Every open tab polls /api/player-counts once a minute, which drowns the log
  // and grows it by megabytes a day at real traffic. Nothing is learned from a
  // successful poll, so only log the ones that fail.
  app.use(
    morgan("tiny", {
      skip: (req, res) =>
        req.url.startsWith("/api/player-counts") && res.statusCode < 400,
    })
  );
  app.use(express.static("build/client", { maxAge: "1h" }));
  const mod = await import(BUILD_PATH);
  app.use(mod.app);

  const { getGameServer } = await import("./lib/gameServer.js");
  const { createGameWsServer } = await import("./lib/gameWsServer.js");
  const { scheduleLeaderboardRefresh } = await import("./lib/leaderboardCache.js");
  const { scheduleDbBackup } = await import("./lib/dbBackup.js");
  const { scheduleCleanup } = await import("./lib/cleanup.js");
  const gameServer = getGameServer();
  await gameServer.init();
  scheduleLeaderboardRefresh();
  scheduleDbBackup();
  scheduleCleanup();
  const gameWssMap = createGameWsServer();

  mountWsRouter(httpServer, gameWssMap);
}

/**
 * Central WebSocket upgrade router.
 *
 * Multiple WebSocketServer instances with path-matching all register upgrade
 * listeners and send 400 for non-matching paths, clobbering each other.
 * The fix: use noServer:true everywhere and route manually here.
 */
/**
 * @param {import("http").Server} server
 * @param {Map<string, import("ws").WebSocketServer>} gameWssMap
 */
function mountWsRouter(server, gameWssMap) {
  server.on("upgrade", (/** @type {import("http").IncomingMessage} */ req, /** @type {import("stream").Duplex} */ socket, /** @type {Buffer} */ head) => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;

    const gameWss = gameWssMap.get(pathname);
    if (gameWss) {
      gameWss.handleUpgrade(req, socket, head, (/** @type {import("ws").WebSocket} */ ws) => {
        gameWss.emit("connection", ws, req);
      });
      return;
    }

    // Unknown path — let Vite's HMR handler claim it (it registered first)
    // Do not destroy — Vite's own upgrade listener handles /@vite/hmr etc.
  });
}

httpServer.listen(PORT, HOST, () => {
  console.log(`Server is running on http://${HOST}:${PORT}`);
});
