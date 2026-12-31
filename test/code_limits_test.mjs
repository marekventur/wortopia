/**
 * Limits on emailing login codes: per IP, per address per day, and the daily
 * cap on addresses with no account.
 *
 * What matters beyond "the limit trips": the page says when codes go out again,
 * but never in a way that tells a bot which addresses have accounts. So a
 * request held back by the cap, which only affects addresses without one, must
 * be indistinguishable from one that went out. Runs standalone against a throwaway database, driving the route
 * action directly (same pattern as login_code_test.mjs). No mail is sent:
 * NODE_ENV=test makes sendOtpEmail a no-op, and fetch is stubbed so a Herald
 * call would be counted rather than made.
 *
 * Usage:
 *   node test/code_limits_test.mjs
 */

import { createServer } from "vite";
import path from "path";
import fs from "fs";
import os from "os";
import { fileURLToPath } from "url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const C = { reset: "\x1b[0m", green: "\x1b[32m", red: "\x1b[31m", bold: "\x1b[1m", dim: "\x1b[2m" };

let passed = 0;
let failed = 0;

function check(name, condition, detail = "") {
  if (condition) {
    passed++;
    console.log(`${C.green}  ok${C.reset} ${name}`);
  } else {
    failed++;
    console.log(`${C.red}  FAIL${C.reset} ${name}${detail ? ` ${C.dim}${detail}${C.reset}` : ""}`);
  }
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wortopia-limits-"));
process.env.DATABASE_PATH = path.join(tmpDir, "test.db");
process.env.NODE_ENV = "test";
for (const key of ["COOKIE_SECRET", "GUEST_TOKEN_SECRET", "VERIFY_TOKEN_SECRET"]) {
  process.env[key] ??= "test-secret-not-used-outside-tests";
}
// Belt and braces: no Mailgun credentials in this process, whatever the shell has.
delete process.env.MAILGUN_API_KEY;
delete process.env.MAILGUN_DOMAIN;
// Set, so the only thing keeping Herald quiet is the NODE_ENV guard. The key
// is a well-formed random one; requests go to the fetch stub below.
process.env.HERALD_URL = "https://herald.test";
process.env.HERALD_TOKEN = "test-token";
process.env.HERALD_KEY = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

const fetchCalls = [];
globalThis.fetch = async (url) => {
  fetchCalls.push(String(url));
  // Herald's client asks who its token belongs to before sealing an item.
  const body = String(url).endsWith("/v1/whoami") ? { agent: "wortopia", read_all: false } : {};
  return new Response(JSON.stringify(body), { status: 200 });
};

const warnings = [];
const realWarn = console.warn;
console.warn = (...args) => {
  warnings.push(args.join(" "));
};

const vite = await createServer({ root: ROOT, server: { middlewareMode: true }, appType: "custom" });

try {
  const dbModule = await vite.ssrLoadModule("./lib/db.ts");
  const { clientIp, ipBucket } = await vite.ssrLoadModule("./lib/clientIp.ts");
  const limits = await vite.ssrLoadModule("./lib/codeLimits.ts");
  const { runCleanup } = await vite.ssrLoadModule("./lib/cleanup.ts");
  const requestRoute = await vite.ssrLoadModule("./app/routes/api.auth.request.ts");

  let db = dbModule.getDb();

  const addAccount = (name, email) => {
    const id = Number(db.prepare("INSERT INTO users (name) VALUES (?)").run(name).lastInsertRowid);
    db.prepare("INSERT INTO user_emails (user_id, email) VALUES (?, ?)").run(id, email);
  };

  const requestCode = (email, ip) => {
    const body = new FormData();
    body.set("email", email);
    const headers = ip ? { "x-forwarded-for": ip } : {};
    return requestRoute.action({ request: new Request("http://test/", { method: "POST", body, headers }) });
  };
  const sends = (where = "1", ...args) =>
    db.prepare(`SELECT COUNT(*) AS c FROM code_sends WHERE ${where}`).get(...args).c;
  const codeRow = (email) => db.prepare("SELECT * FROM email_codes WHERE email = ?").get(email);
  /** Moves every send (and the minute limit) into the past, as if time had passed. */
  const rewind = (minutes) => {
    db.prepare("UPDATE code_sends SET sent_at = strftime('%Y-%m-%dT%H:%M:%fZ', sent_at, ?)").run(`-${minutes} minutes`);
    db.prepare("UPDATE email_codes SET sent_at = strftime('%Y-%m-%dT%H:%M:%fZ', sent_at, ?)").run(`-${minutes} minutes`);
  };
  const reset = () => {
    db.prepare("DELETE FROM code_sends").run();
    db.prepare("DELETE FROM email_codes").run();
    db.prepare("DELETE FROM code_cap_alerts").run();
    warnings.length = 0;
  };
  const rewindMinuteLimit = () => db.prepare("UPDATE email_codes SET sent_at = '2020-01-01T00:00:00.000Z'").run();
  /** Whether exactly this many requests were held back since the last reset. */
  const notEmailed = (count) => warnings.filter(w => w.includes("NOT emailed")).length === count;
  const shape = (res) => JSON.stringify({ status: res.init?.status ?? 200, data: res.data });

  // ---------------------------------------------------------------- client IP
  console.log(`${C.bold}reading the client address${C.reset}`);
  const req = (xff) => new Request("http://test/", xff ? { headers: { "x-forwarded-for": xff } } : {});
  check("from Caddy's header", clientIp(req("203.0.113.7")) === "203.0.113.7");
  check("rightmost entry wins over anything the client prepended", clientIp(req("6.6.6.6, 203.0.113.7")) === "203.0.113.7");
  check("null without the header", clientIp(req()) === null);
  check("IPv4 is its own bucket", ipBucket("203.0.113.7") === "203.0.113.7");
  check("IPv4-mapped IPv6 is the IPv4 address", ipBucket("::ffff:203.0.113.7") === "203.0.113.7");
  check(
    "IPv6 is limited per /64",
    ipBucket("2a01:4f8:1c1a:a523::1") === "2a01:4f8:1c1a:a523::/64" &&
      ipBucket("2a01:04f8:1c1a:a523:dead:beef:0:1") === "2a01:4f8:1c1a:a523::/64",
    `${ipBucket("2a01:4f8:1c1a:a523::1")} / ${ipBucket("2a01:04f8:1c1a:a523:dead:beef:0:1")}`,
  );
  check("compressed IPv6 expands before truncating", ipBucket("2a01:4f8::1") === "2a01:4f8:0:0::/64", ipBucket("2a01:4f8::1"));

  // Accounts, so the per-IP and per-address cases are not also counted
  // against the cap on new addresses.
  const players = Array.from({ length: 25 }, (_, i) => `spieler${i}@example.de`);
  players.forEach((email, i) => addAccount(`Spieler${i}`, email));

  // ---------------------------------------------------------------- per IP
  console.log(`${C.bold}per IP: ${limits.PER_IP_SHORT.max} in ${limits.PER_IP_SHORT.minutes} minutes${C.reset}`);
  reset();
  const IP = "198.51.100.1";
  for (let i = 0; i < limits.PER_IP_SHORT.max; i++) await requestCode(players[i], IP);
  check("the first five are emailed", sends("ip = ?", IP) === 5, String(sends("ip = ?", IP)));
  const held = await requestCode(players[5], IP);
  check("the sixth is told so", held.init?.status === 429 && /zu viele Codes/.test(held.data.error), shape(held));
  check("and is not emailed", sends("email = ?", players[5]) === 0);
  check("no code is made that nobody will receive", codeRow(players[5]) === undefined);
  const heldStranger = await requestCode("fremd@example.org", IP);
  check("an address without an account gets the same answer", shape(heldStranger) === shape(held), shape(heldStranger));
  check("and a warning is logged", warnings.some(w => w.includes("NOT emailed") && w.includes(IP)), warnings.join(" | "));
  await requestCode(players[6], "198.51.100.2");
  check("another IP is unaffected", sends("email = ?", players[6]) === 1);
  const sameV6 = ["2001:db8:1:2::1", "2001:db8:1:2::2", "2001:db8:1:2::3", "2001:db8:1:2::4", "2001:db8:1:2::5", "2001:db8:1:2:ffff::6"];
  for (let i = 0; i < sameV6.length; i++) await requestCode(players[10 + i], sameV6[i]);
  check("IPv6 addresses in one /64 share an allowance", sends("ip = ?", "2001:db8:1:2::/64") === 5);

  console.log(`${C.bold}per IP: ${limits.PER_IP_DAY.max} a day${C.reset}`);
  reset();
  let n = 0;
  for (let round = 0; round < 4; round++) {
    for (let i = 0; i < 5; i++) await requestCode(players[n++ % players.length], IP);
    rewind(limits.PER_IP_SHORT.minutes + 1);
  }
  check("20 over an afternoon are all emailed", sends("ip = ?", IP) === 20, String(sends("ip = ?", IP)));
  await requestCode(players[24], IP);
  check("the 21st is not", sends("ip = ?", IP) === 20);
  rewind(24 * 60);
  await requestCode(players[24], IP);
  check("a day later the IP may send again", sends("ip = ?", IP) === 21);

  // ---------------------------------------------------------------- per address
  console.log(`${C.bold}per address: ${limits.PER_ADDRESS_DAY.max} a day${C.reset}`);
  reset();
  const target = players[0];
  for (let i = 0; i < limits.PER_ADDRESS_DAY.max; i++) {
    await requestCode(target, `192.0.2.${i + 1}`);
    rewind(2);
  }
  check("five codes to one address are emailed", sends("email = ?", target) === 5);
  const code = codeRow(target).code;
  const sixth = await requestCode(target, "192.0.2.100");
  check("the sixth, from a fresh IP, is not", sends("email = ?", target) === 5);
  check("it is told so, and that the last code still works", sixth.init?.status === 429 && sixth.data.codeStillValid === true && /gilt noch/.test(sixth.data.error), shape(sixth));
  check("the code in their inbox stays the code", codeRow(target).code === code);
  db.prepare("UPDATE email_codes SET expires_at = '2020-01-01T00:00:00.000Z' WHERE email = ?").run(target);
  const expired = await requestCode(target, "192.0.2.100");
  check("once it has expired, the page no longer says it works", expired.data.codeStillValid === false && !/gilt noch/.test(expired.data.error), shape(expired));
  check("and it is not replaced by one that is never sent", codeRow(target).code === code);
  // The first of the five went out 10 minutes ago, so that is what has to age out.
  const { retryAt } = limits.codeSendBlocked(db, { email: target, ip: null, hasAccount: true });
  const minutesLeft = (retryAt.getTime() - Date.now()) / 60_000;
  check("the time given is when the first of the five is a day old", Math.abs(minutesLeft - (24 * 60 - 10)) < 0.5, String(minutesLeft));
  check("and is in the message", expired.data.error.includes(limits.formatRetryAt(retryAt)), expired.data.error);
  rewind(24 * 60 - 11);
  await requestCode(target, "192.0.2.101");
  check("a minute before that, still nothing", sends("email = ?", target) === 5);
  rewind(1);
  await requestCode(target, "192.0.2.101");
  check("from then on it is emailed again", sends("email = ?", target) === 6);

  console.log(`${C.bold}the time shown${C.reset}`);
  const shown = (retry, now) => limits.formatRetryAt(new Date(retry), new Date(now));
  check("later today, rounded up", shown("2026-12-31T13:04:01Z", "2026-12-31T12:50:00Z") === "heute ab 14:05 Uhr", shown("2026-12-31T13:04:01Z", "2026-12-31T12:50:00Z"));
  check("tomorrow", shown("2027-01-01T05:22:14Z", "2026-12-31T13:00:00Z") === "morgen ab 06:23 Uhr");
  check("German days, not UTC ones", shown("2026-07-01T22:30:00Z", "2026-07-01T21:00:00Z") === "morgen ab 00:30 Uhr");

  // ---------------------------------------------------------------- new addresses
  console.log(`${C.bold}global: ${limits.NEW_ADDRESSES_PER_DAY} new addresses a day${C.reset}`);
  reset();
  const stranger = (i) => `fremd${i}@example.org`;
  for (let i = 0; i < limits.NEW_ADDRESSES_PER_DAY; i++) await requestCode(stranger(i), `10.0.${i}.1`);
  check("the first 30 are emailed", sends("new_address = 1") === 30, String(sends("new_address = 1")));
  const realNew = await requestCode(stranger(100), "10.1.0.1");
  check("the 31st is not", notEmailed(1), warnings.join(" | "));
  check("answered like a first send", shape(realNew) === JSON.stringify({ status: 200, data: { ok: true, resent: false } }), shape(realNew));
  check("warning logged", warnings.some(w => w.includes("daily cap")), warnings.join(" | "));
  check("alert recorded for today", db.prepare("SELECT COUNT(*) c FROM code_cap_alerts WHERE day = date('now')").get().c === 1);
  await requestCode(stranger(101), "10.1.0.2");
  await requestCode(stranger(102), "10.1.0.3");
  check("only one alert however often it trips", db.prepare("SELECT COUNT(*) c FROM code_cap_alerts").get().c === 1);
  await requestCode(players[3], "10.1.0.4");
  check("existing players still get their codes", notEmailed(3));

  console.log(`${C.bold}the cap does not give away who has an account${C.reset}`);
  // The same presses for an address with an account and one without, while the
  // cap holds: up to and past the limit per address, then the one per IP.
  const answers = async (email, ip) => {
    const seen = [];
    for (let i = 0; i < limits.PER_ADDRESS_DAY.max + 1; i++) {
      seen.push(shape(await requestCode(email, `${ip}.${i}`)));
      seen.push(shape(await requestCode(email, `${ip}.${i}`)));
      db.prepare("UPDATE email_codes SET sent_at = strftime('%Y-%m-%dT%H:%M:%fZ', sent_at, '-2 minutes')").run();
    }
    return seen;
  };
  // Times differ by the moment the presses were made, so compare without them.
  const timeless = (seen) => seen.join("\n").replace(/(heute|morgen) ab \d\d:\d\d/g, "TIME");
  const withAccount = timeless(await answers(players[7], "10.3.0"));
  const without = timeless(await answers(stranger(300), "10.4.0"));
  check("per address: the same answers throughout", withAccount === without, `${withAccount}\n--\n${without}`);
  check("including the message at the end", without.includes("zu viele Codes"));
  const probe = async (email, ip) => {
    for (let i = 0; i < 4; i++) await requestCode(players[8 + i], ip);
    await requestCode(email, ip);
    return timeless([shape(await requestCode(players[20], ip))]);
  };
  const probeWith = await probe(players[14], "10.5.0.1");
  rewindMinuteLimit();
  const probeWithout = await probe(stranger(301), "10.5.0.2");
  check("per IP: a held-back code counts like a sent one", probeWith === probeWithout && probeWithout.includes("zu viele Codes"), `${probeWith} vs ${probeWithout}`);
  check("no Herald call outside production", fetchCalls.length === 0, fetchCalls.join(", "));

  console.log(`${C.bold}the alert in production${C.reset}`);
  // codeSendBlocked() directly, not the route, so production mode cannot reach
  // Mailgun; fetch is the stub above.
  db.prepare("DELETE FROM code_cap_alerts").run();
  process.env.NODE_ENV = "production";
  try {
    const trip = () => limits.codeSendBlocked(db, { email: stranger(200), ip: "10.2.0.1", hasAccount: false });
    trip();
    trip();
    await new Promise(r => setTimeout(r, 10));
  } finally {
    process.env.NODE_ENV = "test";
  }
  check(
    "one Herald item for two trips",
    fetchCalls.filter(u => u.startsWith("https://herald.test/v1/items/")).length === 1 &&
      fetchCalls.every(u => u.startsWith("https://herald.test/v1/")),
    fetchCalls.join(", "),
  );

  console.log(`${C.bold}the counters survive a restart${C.reset}`);
  dbModule.closeDb();
  db = dbModule.getDb();
  warnings.length = 0;
  await requestCode(stranger(103), "10.1.0.5");
  check("still capped after reopening the database", notEmailed(1));

  console.log(`${C.bold}the cap is per UTC day${C.reset}`);
  db.prepare("UPDATE code_sends SET sent_at = strftime('%Y-%m-%dT%H:%M:%fZ', sent_at, '-1 day')").run();
  warnings.length = 0;
  await requestCode(stranger(104), "10.1.0.6");
  check("yesterday's sends no longer count", notEmailed(0));

  // ---------------------------------------------------------------- cleanup
  console.log(`${C.bold}cleanup${C.reset}`);
  db.prepare("UPDATE code_sends SET sent_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-3 days') WHERE email = ?").run(stranger(0));
  const before = sends();
  runCleanup();
  check("records older than two days are dropped", sends() === before - 1 && sends("email = ?", stranger(0)) === 0);
  check("recent ones are kept", sends("email = ?", stranger(104)) === 1);
} finally {
  console.warn = realWarn;
  await vite.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(
  `\n${passed} passed, ${failed} failed` +
    (failed === 0 ? ` ${C.green}${C.bold}ALL OK${C.reset}` : ` ${C.red}${C.bold}FAILURES${C.reset}`),
);
process.exit(failed === 0 ? 0 : 1);
