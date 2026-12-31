import type Database from "better-sqlite3";
import { notify } from "./herald.js";

/**
 * How many login codes may be emailed, and to whom.
 *
 * api/auth/request will send a code to any address typed into it — signup and
 * login are the same form — so on its own it is a free way to make wortopia.de
 * email strangers. That is not hypothetical: bots did exactly this to
 * quizyourguests.com, typing real people's addresses into its login form from
 * rotating IPs. The recipients marked the codes as spam, and every one of those
 * reports counts against the sending domain, mail.wortopia.de, for the codes
 * real players are waiting for.
 *
 * Three limits, each for a different shape of abuse:
 *  - per IP, against one machine working through a list. Cheap to dodge by
 *    rotating addresses, which is why it is not the only one.
 *  - per address, so no single inbox can be flooded however many IPs ask.
 *  - a global daily cap on addresses with no account behind them, which is the
 *    one that holds against rotating IPs. Signing up is the only legitimate
 *    reason to ask for a code to a new address, and the site sees a handful of
 *    those a day. Addresses that already have an account are not counted, so an
 *    attack on the cap cannot lock existing players out.
 *
 * The first two are the same for every address, so the login page may say that
 * one was reached and when codes go out again. The cap is not: it only holds
 * back addresses without an account, so saying so would reveal which addresses
 * have one. A request it stops is answered exactly as if the code had gone out.
 *
 * For that to hold, a request stopped by the cap also has to count towards the
 * first two limits. Otherwise the sixth request would show the message for an
 * address with an account, and never for one without.
 */
export const PER_IP_SHORT = { max: 5, minutes: 15 };
export const PER_IP_DAY = { max: 20, minutes: 24 * 60 };
export const PER_ADDRESS_DAY = { max: 5, minutes: 24 * 60 };
/** Per UTC day, so it resets at a predictable moment rather than drip by drip. */
export const NEW_ADDRESSES_PER_DAY = 30;

export type CodeSend = {
  email: string;
  /** Already bucketed (lib/clientIp.ts), or null when the request had none. */
  ip: string | null;
  hasAccount: boolean;
};

const since = (minutes: number) => `-${minutes} minutes`;

export type SendBlock = {
  /** For the log only. */
  reason: string;
  /** When codes go out again, or null when the page must not say anything. */
  retryAt: Date | null;
};

/**
 * Which limit, if any, this send would break. Null means send it.
 *
 * A request turned away with a message does not use up anyone's allowance.
 */
export function codeSendBlocked(db: Database.Database, send: CodeSend): SendBlock | null {
  const count = (where: string, ...args: unknown[]) =>
    (db.prepare(`SELECT COUNT(*) AS c FROM code_sends WHERE ${where}`).get(...args) as { c: number }).c;

  // The limit is reached while its max-th newest send is still inside the
  // window, and lifts the moment that one drops out.
  const reached = (column: "ip" | "email", value: string, limit: { max: number; minutes: number }) => {
    const row = db
      .prepare(
        `SELECT sent_at FROM code_sends
         WHERE ${column} = ? AND sent_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)
         ORDER BY sent_at DESC LIMIT 1 OFFSET ?`,
      )
      .get(value, since(limit.minutes), limit.max - 1) as { sent_at: string } | undefined;
    if (!row) return [];
    const who = column === "ip" ? `IP ${value}` : "address";
    return [{
      reason: `${who} already had ${limit.max} code(s) in ${limit.minutes} minutes`,
      retryAt: new Date(new Date(row.sent_at).getTime() + limit.minutes * 60_000),
    }];
  };

  const blocks = [
    ...(send.ip ? [...reached("ip", send.ip, PER_IP_SHORT), ...reached("ip", send.ip, PER_IP_DAY)] : []),
    ...reached("email", send.email, PER_ADDRESS_DAY),
  ];
  if (blocks.length > 0) {
    // Several can hold at once; codes go out again when the last one lifts.
    return blocks.reduce((a, b) => (b.retryAt > a.retryAt ? b : a));
  }

  if (!send.hasAccount && count("new_address = 1 AND sent_at >= date('now')") >= NEW_ADDRESSES_PER_DAY) {
    alertNewAddressCapOncePerDay(db);
    return {
      reason: `daily cap of ${NEW_ADDRESSES_PER_DAY} codes to addresses without an account reached`,
      retryAt: null,
    };
  }

  return null;
}

/**
 * Counts a request towards the limits: every one that is answered as if a code
 * had gone out, whether it did or was stopped by the cap.
 *
 * Call in the same tick as codeSendBlocked(), so two requests cannot both
 * squeeze under a limit.
 */
export function recordCodeSend(db: Database.Database, send: CodeSend): void {
  db.prepare("INSERT INTO code_sends (email, ip, new_address) VALUES (?, ?, ?)").run(
    send.email,
    send.ip,
    send.hasAccount ? 0 : 1,
  );
}

/**
 * The global cap is the one limit that only trips under attack, and while it
 * holds new players cannot sign up, so the owner should hear about it the day
 * it happens rather than whenever the logs are next read. Once per UTC day: the
 * row in code_cap_alerts survives restarts, so a crash loop does not turn into a
 * notification storm.
 */
function alertNewAddressCapOncePerDay(db: Database.Database): void {
  const first = db
    .prepare("INSERT OR IGNORE INTO code_cap_alerts (day) VALUES (date('now'))")
    .run().changes === 1;
  if (!first) return;

  const ips = (db
    .prepare("SELECT COUNT(DISTINCT ip) AS c FROM code_sends WHERE new_address = 1 AND sent_at >= date('now')")
    .get() as { c: number }).c;

  void notify({
    key: `code-cap-${new Date().toISOString().slice(0, 10)}`,
    title: "wortopia.de: signup code cap reached",
    body:
      `${NEW_ADDRESSES_PER_DAY} login codes went to addresses without an account today ` +
      `(from ${ips} IP range(s)). Codes to new addresses are held back until 00:00 UTC, ` +
      "so new players cannot sign up until then. Look for `[auth]` warnings in the pm2 log.",
    priority: "high",
    group: "Alerts",
  });
}

/**
 * How many wrong codes an address, or an IP, may type.
 *
 * Each code allows five attempts (api/auth/verify), but asking again issues a
 * fresh code with a fresh allowance, so on their own those five do not limit
 * guessing at all: request, guess five times, repeat, and any account falls to
 * a script in about a million requests. These limits count failures across
 * codes. Past either one, verify turns away even the right code, or the script
 * would simply keep going until it hit it.
 *
 * The cost is that someone can lock an address out for a day by typing wrong
 * codes for it. That is the trade every lockout makes; the per-IP limit at
 * least makes it take more than one machine.
 */
export const FAILED_PER_ADDRESS_DAY = { max: 20, minutes: 24 * 60 };
export const FAILED_PER_IP_HOUR = { max: 30, minutes: 60 };

/** Which failure limit, if any, this address or IP has reached. Null means check the code. */
export function verifyBlocked(db: Database.Database, email: string, ip: string | null): string | null {
  const count = (where: string, ...args: unknown[]) =>
    (db.prepare(`SELECT COUNT(*) AS c FROM code_failures WHERE ${where}`).get(...args) as { c: number }).c;
  const within = "failed_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)";

  if (count(`email = ? AND ${within}`, email, since(FAILED_PER_ADDRESS_DAY.minutes)) >= FAILED_PER_ADDRESS_DAY.max) {
    return `address already had ${FAILED_PER_ADDRESS_DAY.max} wrong code(s) in 24 hours`;
  }
  if (ip && count(`ip = ? AND ${within}`, ip, since(FAILED_PER_IP_HOUR.minutes)) >= FAILED_PER_IP_HOUR.max) {
    return `IP ${ip} already had ${FAILED_PER_IP_HOUR.max} wrong code(s) in an hour`;
  }
  return null;
}

/** Records one wrong code, and drops failures too old to count for anything. */
export function recordVerifyFailure(db: Database.Database, email: string, ip: string | null): void {
  db.prepare("INSERT INTO code_failures (email, ip) VALUES (?, ?)").run(email, ip);
  db.prepare("DELETE FROM code_failures WHERE failed_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-2 days')").run();
}

/** "heute ab 14:05 Uhr" or "morgen ab 06:23 Uhr", in German time. No limit lasts longer than a day. */
export function formatRetryAt(retryAt: Date, now = new Date()): string {
  const timeZone = "Europe/Berlin";
  // Rounded up: at the minute shown, it has to work.
  const at = new Date(Math.ceil(retryAt.getTime() / 60_000) * 60_000);
  const day = (d: Date) => d.toLocaleDateString("de-DE", { timeZone });
  const time = at.toLocaleTimeString("de-DE", { timeZone, hour: "2-digit", minute: "2-digit" });
  return `${day(at) === day(now) ? "heute" : "morgen"} ab ${time} Uhr`;
}
