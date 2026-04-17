// Capture docs/popup-verified.png by loading the real popup in headless
// Chromium, dropping the fixture + proof, clicking verify, waiting for the
// VERIFIED state, and screenshotting just the popup body. Every pixel in the
// committed PNG is produced by real verification code — no DOM injection.
//
// Prerequisite: tests/fixtures/sample.txt.oproof (via pretest).
// Output: docs/popup-verified.png (committed to the repo for the README).

import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { start as startServer } from "./server.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SAMPLE_PATH = resolve(__dirname, "..", "fixtures", "sample.txt");
const PROOF_PATH = SAMPLE_PATH + ".oproof";
const OUTPUT_DIR = resolve(__dirname, "..", "..", "docs");
const OUTPUT_PATH = resolve(OUTPUT_DIR, "popup-verified.png");

const POPUP_WIDTH = 380;
// Height is conservative — the actual body grows with the result card; we
// crop to the body bounding box after render so there's no wasted padding.

async function main() {
  mkdirSync(OUTPUT_DIR, { recursive: true });

  const server = await startServer(0);
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: POPUP_WIDTH, height: 800 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();

  try {
    await page.goto(server.url + "/popup/popup.html");
    await page.waitForSelector("#verify-btn");

    await page.locator("#file-input").setInputFiles(SAMPLE_PATH);
    await page.locator("#proof-input").setInputFiles(PROOF_PATH);
    await page.locator("#verify-btn").click();

    await page.waitForSelector("#result.verified", { timeout: 10000 });
    // Wait for the version footer to settle so the screenshot always includes it
    await page.waitForFunction(
      () => document.getElementById("version")?.classList.contains("visible"),
      { timeout: 2000 },
    );

    // Crop to the popup body: 0,0 at top-left, body's actual bottom
    const bodyBox = await page.evaluate(() => {
      const body = document.body;
      const rect = body.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    });

    await page.screenshot({
      path: OUTPUT_PATH,
      clip: { x: 0, y: 0, width: bodyBox.width, height: bodyBox.height },
      omitBackground: false,
    });

    console.log("Screenshot saved: " + OUTPUT_PATH);
  } finally {
    await context.close();
    await browser.close();
    await server.stop();
  }
}

main().catch((err) => {
  console.error("Screenshot capture failed:", err);
  process.exit(1);
});
