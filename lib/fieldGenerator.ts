import crypto from "crypto";
import { boardSecret } from "./boardSecret.js";
import { DISTRIBUTION } from "./gameConfig.js";

/**
 * A stream of random integers that is fixed by the server's secret, the round
 * and the size: HMAC-SHA256 over a counter, read 32 bits at a time.
 */
function boardRandom(roundId: number, size: number) {
  const key = boardSecret();
  let block = Buffer.alloc(0);
  let offset = 0;
  let counter = 0;

  function nextUint32(): number {
    if (offset >= block.length) {
      block = crypto
        .createHmac("sha256", key)
        .update(`board:${roundId}:${size}:${counter++}`)
        .digest();
      offset = 0;
    }
    const value = block.readUInt32BE(offset);
    offset += 4;
    return value;
  }

  /** Uniform in [0, n). Values past the last full multiple of n are redrawn. */
  return function below(n: number): number {
    const limit = 2 ** 32 - (2 ** 32 % n);
    let value = nextUint32();
    while (value >= limit) value = nextUint32();
    return value % n;
  };
}

function buildLetterPool(): string[] {
  const pool: string[] = [];
  for (const [letter, count] of Object.entries(DISTRIBUTION)) {
    for (let i = 0; i < count; i++) pool.push(letter);
  }
  return pool;
}

/**
 * Generates a field of `size²` uppercase letters for the given round.
 * Deterministic for one server: same round and size → same field, even after a
 * restart. Different sizes and different secrets give unrelated fields.
 */
export function generateField(roundId: number, size: number): string {
  const below = boardRandom(roundId, size);
  const pool = buildLetterPool();

  // Fisher-Yates shuffle, seeded
  for (let i = pool.length - 1; i > 0; i--) {
    const j = below(i + 1);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  return pool.slice(0, size * size).join("");
}
