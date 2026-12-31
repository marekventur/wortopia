import { getDb } from "./db.js";

const CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000; // every 6 hours

/** How long chat messages are kept. Players only ever see the last hour. */
const CHAT_RETENTION_DAYS = 60;

/** Deletes chat messages past their retention. */
function deleteOldChat(): void {
  const deleted = getDb()
    .prepare("DELETE FROM chat_messages WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)")
    .run(`-${CHAT_RETENTION_DAYS} days`).changes;

  if (deleted > 0) {
    console.log(`[cleanup] Removed ${deleted} chat message(s) older than ${CHAT_RETENTION_DAYS} days`);
  }
}

/**
 * Removes rows that are no longer needed:
 *  - OTP codes past their 10-minute expiry (they are single-use and deleted on
 *    success, so anything left over is an abandoned or failed login attempt)
 *  - session rows past valid_until (sessions are rolling, so an expired row
 *    means genuinely inactive for SESSION_TTL_DAYS)
 *  - code send records older than the send limits look back
 *  - chat messages older than CHAT_RETENTION_DAYS
 */
export function runCleanup(): void {
  const db = getDb();

  const codes = db
    .prepare("DELETE FROM email_codes WHERE expires_at < datetime('now')")
    .run().changes;

  const sessions = db
    .prepare("DELETE FROM user_sessions WHERE valid_until < datetime('now')")
    .run().changes;

  // The longest send limit looks back 24 hours (lib/codeLimits.ts); a second
  // day is slack, not need.
  const sends = db
    .prepare("DELETE FROM code_sends WHERE sent_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-2 days')")
    .run().changes;

  if (codes > 0 || sessions > 0 || sends > 0) {
    console.log(
      `[cleanup] Removed ${codes} expired email code(s), ${sessions} expired session(s), ` +
        `${sends} old code send record(s)`,
    );
  }

  deleteOldChat();
}

export function scheduleCleanup(): void {
  runCleanup();
  const timer = setInterval(() => {
    try {
      runCleanup();
    } catch (err) {
      console.error("[cleanup] Failed:", err);
    }
  }, CLEANUP_INTERVAL_MS);
  timer.unref?.();
}
