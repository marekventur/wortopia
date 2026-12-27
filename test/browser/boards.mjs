/** What the test server and the tests both need to know about the boards. */

export const SIZES = [4, 5];

/** Any round will do; boards are fixed when NODE_ENV=test. */
export const FIRST_ROUND = 1000;

/** Words in the dictionary, as the cells [x, y] that spell them. */
export const PATHS = {
  across: [[0, 0], [1, 0], [2, 0], [3, 0]],
  down: [[3, 0], [3, 1], [3, 2], [3, 3]],
  bent: [[0, 1], [1, 2], [2, 2], [1, 3]],
};

/** On the board, but not in the dictionary. */
export const UNLISTED_PATH = [[0, 3], [0, 2], [1, 1], [2, 1]];

export function wordOn(field, size, path) {
  return path.map(([x, y]) => field[y * size + x]).join("").toLowerCase();
}
