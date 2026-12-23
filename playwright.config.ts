import { defineConfig, devices } from "@playwright/test";

/**
 * Browser tests of the dashboard on phone and desktop sizes. Each run starts the built app against a fresh local
 * test database with local sign-in (test environment only); see tests/browser/support.ts.
 */
export default defineConfig({
  testDir: "tests/browser",
  workers: 1,
  fullyParallel: false,
  timeout: 60_000,
  reporter: [["list"]],
  // OV_CHROMIUM_PATH points at an installed Chromium when the bundled browser for this Playwright version is absent.
  use: { trace: "off", actionTimeout: 15_000, launchOptions: process.env.OV_CHROMIUM_PATH ? { executablePath: process.env.OV_CHROMIUM_PATH } : {} },
  projects: [
    { name: "phone", use: { ...devices["Pixel 7"] } },
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } } },
  ],
});
