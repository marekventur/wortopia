import { test as base, expect } from "@playwright/test";
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { FIRST_ROUND } from "./boards.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");

async function startServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wortopia-browser-"));
  const child = spawn(process.execPath, ["--import", "./test/browser/preload.mjs", "server.js"], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: "test",
      PORT: "0", // any free one; preload.mjs reports which
      DATABASE_PATH: path.join(dir, "test.db"),
      COOKIE_SECRET: "test",
      GUEST_TOKEN_SECRET: "test",
      VERIFY_TOKEN_SECRET: "test",
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  const exited = new Promise((resolve) => child.once("exit", resolve));

  const stop = async () => {
    child.kill("SIGKILL");
    await exited;
    fs.rmSync(dir, { recursive: true, force: true });
  };

  const port = await Promise.race([
    new Promise((resolve) => child.on("message", (m) => m.port && resolve(m.port))),
    exited.then(() => null),
  ]);
  if (!port) {
    await stop();
    throw new Error(`The server did not start (has \`npm run build\` run?)\n${log}`);
  }

  let lastId = 0;
  const send = (msg) =>
    new Promise((resolve, reject) => {
      const id = ++lastId;
      const onMessage = (m) => {
        if (m.done !== id) return;
        child.off("message", onMessage);
        resolve();
      };
      child.on("message", onMessage);
      exited.then(() => reject(new Error(`The server stopped\n${log}`)));
      child.send({ ...msg, id });
    });

  return {
    url: `http://127.0.0.1:${port}`,
    /** Move the game to a second (0 to 209) of the first or a later round. */
    clock: (second, round = 0) => send({ clock: [FIRST_ROUND + round, second] }),
    dropConnections: () => send({ dropConnections: true }),
    stop,
  };
}

export const test = base.extend({
  /** A server of its own for every test: nothing carries over, any order works. */
  server: async ({}, use) => {
    const server = await startServer();
    await use(server);
    await server.stop();
  },

  /**
   * The page gets Bootstrap from a CDN, so it is served from a copy here (same
   * file). Everything else outside the test server is blocked, above all the
   * analytics scripts: they are part of the production build being tested.
   */
  page: async ({ page, server }, use) => {
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route((url) => url.origin !== server.url, (route) =>
      route.request().url().endsWith("/bootstrap/3.3.7/css/bootstrap.min.css")
        ? route.fulfill({ path: path.join(HERE, "bootstrap-3.3.7.min.css"), contentType: "text/css" })
        : route.abort(),
    );
    await use(page);
    expect(errors, "errors thrown in the page").toEqual([]);
  },
});

export { expect };
