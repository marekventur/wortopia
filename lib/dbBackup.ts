import fs from "fs";
import path from "path";
import { getDb } from "./db.js";
import { Storage } from "@google-cloud/storage";

const OBJECT = process.env.GCS_BACKUP_OBJECT ?? "wortopia.db";

// Only the production instance may write the backup. server.js schedules this on
// both the development and production paths, and the defaults above point at the
// live object (the bucket comes from the env file) — so any dev instance that happens to have GCS_BACKUP_CREDENTIALS
// in its .env would overwrite production's backup with its own database once a
// day. Guard on NODE_ENV rather than on the credential being absent, so the
// protection does not depend on how a particular machine's .env is arranged.
const IS_PRODUCTION = process.env.NODE_ENV === "production";

function msUntil3am(): number {
  const now = new Date();
  const next = new Date(now);
  next.setHours(3, 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}

export async function runBackup(): Promise<void> {
  if (!process.env.GCS_BACKUP_CREDENTIALS) {
    console.warn("[backup] GCS_BACKUP_CREDENTIALS not set — skipping");
    return;
  }
  const BUCKET = process.env.GCS_BACKUP_BUCKET;
  if (!BUCKET) {
    console.warn("[backup] GCS_BACKUP_BUCKET not set — skipping");
    return;
  }

  const credentials = JSON.parse(process.env.GCS_BACKUP_CREDENTIALS);
  const db = getDb();
  // Beside the database, not in /tmp: data/ is the one directory the app's
  // user owns (0700). /tmp is world-readable, and on the server it is RAM: a
  // copy of this database there costs as much memory as the file is large.
  const dir = path.dirname(db.name);
  const prefix = ".backup-wortopia-";
  const tmp = path.join(dir, `${prefix}${Date.now()}.db`);

  // The temporary file is a full copy of the data. One left behind by a run
  // that was killed half way would sit there for good, so anything older than
  // an hour is removed first.
  for (const name of fs.readdirSync(dir)) {
    if (!name.startsWith(prefix)) continue;
    const stale = path.join(dir, name);
    // throwIfNoEntry: another run may remove the file between the listing and here.
    const mtime = fs.statSync(stale, { throwIfNoEntry: false })?.mtimeMs;
    if (mtime !== undefined && Date.now() - mtime > 3_600_000) fs.rmSync(stale, { force: true });
  }

  console.log("[backup] Starting DB backup...");
  try {
    await db.backup(tmp);
    const storage = new Storage({ credentials });
    await storage.bucket(BUCKET).upload(tmp, { destination: OBJECT });
    console.log(`[backup] Uploaded to gs://${BUCKET}/${OBJECT}`);
  } finally {
    // force: a backup that failed before writing anything leaves no file.
    fs.rmSync(tmp, { force: true });
  }
}

export function scheduleDbBackup(): void {
  if (!IS_PRODUCTION) {
    console.log("[backup] Skipped (not production).");
    return;
  }

  function scheduleNext() {
    const delay = msUntil3am();
    console.log(`[backup] Next backup at 3am (in ${Math.round(delay / 60000)} min)`);
    setTimeout(async () => {
      try {
        await runBackup();
      } catch (err) {
        console.error("[backup] Backup failed:", err);
      }
      scheduleNext();
    }, delay);
  }

  scheduleNext();
}
