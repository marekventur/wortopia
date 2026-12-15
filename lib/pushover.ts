/**
 * A push notification to the owner's phone, for the few things that should not
 * wait until someone next reads the logs.
 *
 * Production only, and silent when the credentials are not set: the dev box
 * runs this code too, and a phone that buzzes for things happening on a test
 * copy is a phone that gets muted. Never throws — nothing a request is doing
 * should fail because Pushover is down.
 */
export async function pushover(message: string, title = "wortopia.de"): Promise<void> {
  const token = process.env.PUSHOVER_TOKEN;
  const user = process.env.PUSHOVER_USER;
  if (process.env.NODE_ENV !== "production" || !token || !user) return;

  try {
    const response = await fetch("https://api.pushover.net/1/messages.json", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, user, title, message }),
    });
    if (!response.ok) {
      console.error(`[pushover] ${response.status}: ${await response.text()}`);
    }
  } catch (err) {
    console.error("[pushover] Failed:", err);
  }
}
