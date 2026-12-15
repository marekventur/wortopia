import type Database from "better-sqlite3";
import { pushover } from "./pushover.js";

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
 * A request that trips any of them is answered exactly as if the code had gone
 * out. Anything else would tell the person on the other end which addresses
 * have accounts — the same reason the form never says so in the first place.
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

/**
 * Which limit, if any, this send would break. Null means send it.
 *
 * Counts only codes that were actually emailed (code_sends), so a request that
 * was turned away does not use up anyone's allowance.
 */
export function codeSendBlocked(db: Database.Database, send: CodeSend): string | null {
  const count = (where: string, ...args: unknown[]) =>
    (db.prepare(`SELECT COUNT(*) AS c FROM code_sends WHERE ${where}`).get(...args) as { c: number }).c;
  const within = "sent_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)";

  if (send.ip) {
    for (const limit of [PER_IP_SHORT, PER_IP_DAY]) {
      if (count(`ip = ? AND ${within}`, send.ip, since(limit.minutes)) >= limit.max) {
        return `IP ${send.ip} already had ${limit.max} code(s) in ${limit.minutes} minutes`;
      }
    }
  }

  if (count(`email = ? AND ${within}`, send.email, since(PER_ADDRESS_DAY.minutes)) >= PER_ADDRESS_DAY.max) {
    return `address already had ${PER_ADDRESS_DAY.max} code(s) in 24 hours`;
  }

  if (!send.hasAccount && count("new_address = 1 AND sent_at >= date('now')") >= NEW_ADDRESSES_PER_DAY) {
    alertNewAddressCapOncePerDay(db);
    return `daily cap of ${NEW_ADDRESSES_PER_DAY} codes to addresses without an account reached`;
  }

  return null;
}

/** Call in the same tick as codeSendBlocked(), so two requests cannot both squeeze under a limit. */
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

  void pushover(
    `${NEW_ADDRESSES_PER_DAY} login codes went to addresses without an account today ` +
      `(from ${ips} IP range(s)). Codes to new addresses are held back until 00:00 UTC, ` +
      `so new players cannot sign up until then. Look for "[auth]" warnings in the pm2 log.`,
    "wortopia.de: signup code cap reached",
  );
}
