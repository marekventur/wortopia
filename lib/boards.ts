import { getDb } from "./db.js";
import { generateField } from "./fieldGenerator.js";
import { computeValidWords } from "./fieldWords.js";
import { MAX_DEALS, MIN_BOARD_WORDS, type GameSize } from "./gameConfig.js";

export type Board = { field: string; validWords: Set<string> };

/**
 * The board of a round: dealt once, then kept.
 *
 * A board with fewer than MIN_BOARD_WORDS words is dealt again. After MAX_DEALS
 * the best one so far is taken, so this always ends, also when the dictionary
 * is empty and every board looks like a dud.
 *
 * Which deal wins depends on the dictionary, and that changes with every word
 * sync. So the outcome is stored, and a stored board is never dealt again: a
 * round keeps its board through restarts and syncs. Its words are looked up
 * afresh each time.
 *
 * Yields between deals. Solving a board blocks everything else for up to about
 * a tenth of a second, so a caller with players waiting can let them in.
 */
function* deal(roundId: number, size: GameSize): Generator<void, Board> {
  const stored = storedField(roundId, size);
  if (stored) return { field: stored, validWords: computeValidWords(stored, size) };

  let best: Board | null = null;
  for (let attempt = 0; attempt < MAX_DEALS; attempt++) {
    if (attempt > 0) yield;
    const field = generateField(roundId, size, attempt);
    const validWords = computeValidWords(field, size);
    if (!best || validWords.size > best.validWords.size) best = { field, validWords };
    if (best.validWords.size >= MIN_BOARD_WORDS) break;
  }
  return keep(roundId, size, best!);
}

function storedField(roundId: number, size: GameSize): string | null {
  const row = getDb()
    .prepare("SELECT field FROM boards WHERE round_id = ? AND size = ?")
    .get(roundId, size) as { field: string } | undefined;
  return row?.field ?? null;
}

function keep(roundId: number, size: GameSize, board: Board): Board {
  const db = getDb();
  const { changes } = db
    .prepare("INSERT OR IGNORE INTO boards (round_id, size, field) VALUES (?, ?, ?)")
    .run(roundId, size, board.field);
  // Only the last few rounds are ever asked for again.
  db.prepare("DELETE FROM boards WHERE size = ? AND round_id < ?").run(size, roundId - 10);
  if (changes === 0) {
    // Someone else dealt this round between two of our deals. Theirs counts.
    const field = storedField(roundId, size)!;
    if (field !== board.field) return { field, validWords: computeValidWords(field, size) };
  }
  return board;
}

/** The board, right now. */
export function getBoard(roundId: number, size: GameSize): Board {
  const steps = deal(roundId, size);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/** The board, prepared in the background: other work goes first, before every deal. */
export async function prepareBoard(roundId: number, size: GameSize): Promise<Board> {
  const steps = deal(roundId, size);
  for (;;) {
    await new Promise((resolve) => setImmediate(resolve));
    const step = steps.next();
    if (step.done) return step.value;
  }
}
