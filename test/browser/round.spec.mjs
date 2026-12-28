import { test, expect } from "./fixtures.mjs";
import { PATHS, UNLISTED_PATH, wordOn } from "./boards.mjs";

/**
 * Real rounds on the page people play on, once at desktop and once at phone
 * size. The game clock only moves when a test moves it (server.clock), so
 * nothing in here waits for time to pass, and nothing should: use expect(),
 * which retries, never a sleep.
 */

// The page holds the board twice, one for each layout. Only one is visible.
const board = (page) => page.locator(".current-field:visible");
const timer = (page) => page.locator(".current-field:visible label:visible, .pause-timer:visible");
const guesses = (page) => page.locator(".guesses:visible");
const solution = (page) => page.locator(".last-round:visible");

/** The letters on screen, row by row. */
const readBoard = async (page) =>
  (await board(page).locator("td").allTextContents()).join("").toLowerCase();

const word = async (page, path, size = 4) => wordOn(await readBoard(page), size, path).toUpperCase();

/** Draw over cells of the board as they are on screen: finger or mouse. */
async function swipe(page, isMobile, path, size = 4) {
  const canvas = board(page).locator("canvas");
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  const points = path.map(([x, y]) => ({
    x: box.x + ((x + 0.5) * box.width) / size,
    y: box.y + ((y + 0.5) * box.height) / size,
  }));
  if (isMobile) {
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
    await touch("touchStart", [points[0]]);
    for (const p of points.slice(1)) await touch("touchMove", [p]);
    await touch("touchEnd", []);
    await cdp.detach();
  } else {
    await page.mouse.move(points[0].x, points[0].y);
    await page.mouse.down();
    for (const p of points.slice(1)) await page.mouse.move(p.x, p.y);
    await page.mouse.up();
  }
}

test("a round from the first word to the next board", async ({ page, server, isMobile }) => {
  await page.goto(`${server.url}/4`);
  await expect(timer(page)).toHaveText("2:00");
  const firstBoard = await readBoard(page);
  expect(firstBoard).toHaveLength(16);
  const across = await word(page, PATHS.across);
  const down = await word(page, PATHS.down);
  const bent = await word(page, PATHS.bent);
  const unlisted = await word(page, UNLISTED_PATH);
  const newest = guesses(page).locator("tr").first();

  await swipe(page, isMobile, PATHS.across);
  await expect(newest).toContainText(across);
  await expect(newest).toHaveClass("success");

  // The word box only exists on wide screens.
  if (isMobile) {
    await swipe(page, isMobile, PATHS.down);
  } else {
    await page.locator("#word-input:visible").fill(down.toLowerCase());
    await expect(board(page).locator(".cell--selected")).toHaveCount(4);
    await page.locator("#word-input:visible").press("Enter");
  }
  await expect(newest).toContainText(down);
  await expect(newest).toHaveClass("success");

  await swipe(page, isMobile, PATHS.across);
  await expect(newest).toContainText("Bereits geraten");
  await swipe(page, isMobile, UNLISTED_PATH);
  await expect(newest).toContainText(unlisted);
  await expect(newest).toContainText("Nicht im Wörterbuch");
  await expect(guesses(page).locator("tr")).toHaveCount(4);
  await expect(guesses(page)).toContainText("2 Punkte");

  // Time is up: the board goes, the countdown and the solution come.
  await server.clock(180);
  await expect(solution(page)).toContainText("Letzte Runde");
  if (isMobile) {
    await expect(timer(page)).toHaveText("Bitte warten – 0:30");
  } else {
    await expect(page.locator(".chat-footer:visible")).toContainText("0:30");
  }
  await expect(board(page)).toHaveCount(0);
  await expect(solution(page).locator("table.field td")).toHaveText([...firstBoard.toUpperCase()]);
  await expect(solution(page).locator(".word--guessed")).toHaveText([across, down].sort());
  await expect(solution(page).locator(".word--not-guessed", { hasText: bent })).toHaveCount(1);
  await expect(page.locator(".list-group-item", { hasText: "Gast" }).locator(".badge")).toContainText("2");

  // The next round has a new board and an empty list, and can be played.
  await server.clock(0, 1);
  await expect(timer(page)).toHaveText("3:00");
  expect(await readBoard(page)).not.toBe(firstBoard);
  await expect(guesses(page)).toHaveCount(0);
  await expect(solution(page).locator(".word--guessed")).toHaveCount(2);
  const nextWord = await word(page, PATHS.bent);
  await swipe(page, isMobile, PATHS.bent);
  await expect(newest).toContainText(nextWord);
  await expect(newest).toHaveClass("success");
});

test("a turned 5×5 board takes the word that was drawn", async ({ page, server, isMobile }) => {
  await page.goto(`${server.url}/5`);
  await expect(timer(page)).toHaveText("2:00");
  const before = await readBoard(page);
  const across = await word(page, PATHS.across, 5);

  await page.getByTitle("Feld drehen").filter({ visible: true }).click();
  // A quarter turn to the left: the top row now runs up the left edge.
  const turned = PATHS.across.map(([x]) => [0, 4 - x]);
  await expect.poll(() => readBoard(page)).not.toBe(before);
  expect(await word(page, turned, 5)).toBe(across);

  await swipe(page, isMobile, turned, 5);
  await expect(guesses(page).locator("tr").first()).toContainText(across);
  await expect(guesses(page).locator("tr").first()).toHaveClass("success");
});

test("a lost connection comes back with the words already found", async ({ page, server, isMobile }) => {
  await page.goto(`${server.url}/4`);
  await expect(timer(page)).toHaveText("2:00");
  const across = await word(page, PATHS.across);
  const down = await word(page, PATHS.down);
  await swipe(page, isMobile, PATHS.across);
  await expect(guesses(page)).toContainText(across);

  await server.dropConnections();
  await expect(page.getByText("Keine Verbindung zum Spielserver")).toBeVisible();
  await expect(board(page)).toContainText("Verbinde…");

  // Reconnects by itself, 3 seconds later, and catches up with the clock.
  await server.clock(100);
  await expect(timer(page)).toHaveText("1:20");
  await expect(page.getByText("Keine Verbindung zum Spielserver")).toHaveCount(0);
  await expect(guesses(page)).toContainText(across);
  await swipe(page, isMobile, PATHS.down);
  await expect(guesses(page).locator("tr").first()).toContainText(down);
  await expect(guesses(page)).toContainText("2 Punkte");
});
