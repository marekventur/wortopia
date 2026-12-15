/**
 * The address a request came from, as Caddy saw it.
 *
 * The app only ever listens behind Caddy (the port is closed to the outside on
 * both boxes), so the TCP peer is always 127.0.0.1 and the real client is in
 * X-Forwarded-For. That header is safe to read here because Caddy does not pass
 * on what the client sent: with no trusted_proxies configured it replaces the
 * header with the address it accepted the connection from. Checked against
 * Caddy 2.11 rather than assumed — a request carrying
 * "X-Forwarded-For: 6.6.6.6" arrives upstream as just the real peer.
 *
 * The rightmost entry is taken, not the leftmost, so that this stays true if a
 * proxy that appends (a CDN, say) is ever put in front: the last entry is the
 * one the nearest proxy wrote, everything to its left is whatever the client
 * claimed.
 *
 * Null when there is no header, which only happens when something talks to the
 * app directly — the test suite, or curl on the box itself.
 */
export function clientIp(request: Request): string | null {
  const header = request.headers.get("x-forwarded-for");
  if (!header) return null;
  const last = header.split(",").pop()!.trim();
  return last || null;
}

/**
 * The unit an address is rate-limited as.
 *
 * IPv4 addresses stand for themselves. An IPv6 address does not: a single
 * customer is normally handed a whole /64, so limiting per address would let
 * anyone step around the limit by counting up the last 64 bits. The /64 is the
 * smallest block that reliably means "one connection".
 */
export function ipBucket(ip: string): string {
  let addr = ip.trim().replace(/^\[|\]$/g, "").replace(/%.*$/, "");

  // An IPv4 client reaching a dual-stack socket shows up as ::ffff:1.2.3.4.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(addr);
  if (mapped) return mapped[1];
  if (!addr.includes(":")) return addr;

  addr = addr.toLowerCase();
  const [head, tail] = addr.includes("::") ? addr.split("::") : [addr, ""];
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return groups
    .slice(0, 4)
    .map(g => g.replace(/^0+(?=.)/, ""))
    .join(":") + "::/64";
}
