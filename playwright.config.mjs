import { defineConfig } from "@playwright/test";

// `npm run test:browser`, after `npm run build`. See test/browser/.
export default defineConfig({
  testDir: "test/browser",
  outputDir: "test-results",
  fullyParallel: true,
  // No retries: a test that only passes sometimes should be seen, and fixed.
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: "list",
  timeout: 45_000,
  // Generous, because a busy CI machine is slow. Passing checks don't wait.
  expect: { timeout: 15_000 },
  use: { browserName: "chromium", screenshot: "only-on-failure" },
  projects: [
    { name: "desktop", use: { viewport: { width: 1280, height: 800 } } },
    {
      name: "phone",
      use: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
    },
  ],
});
