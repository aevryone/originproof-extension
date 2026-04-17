// Chrome-native E2E tests via Playwright. The extension popup is served over
// HTTP (not loaded as a real Chrome extension) so it runs in Chromium with
// real Web Crypto Ed25519 — catching any Chrome-vs-Node behavioral drift that
// JSDOM cannot. The popup.js fetch fallback lets these tests populate the
// version footer without a chrome.runtime shim.
//
// Prerequisite: the fixture at tests/fixtures/sample.txt.oproof must exist
// (generate-fixture.mjs is wired as the pretest:e2e hook).
//
// Runs under node:test for consistency with the other test suites.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { start as startServer } from "./server.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SAMPLE_PATH = resolve(__dirname, "..", "fixtures", "sample.txt");
const PROOF_PATH = SAMPLE_PATH + ".oproof";

// Selectors — keep in sync with popup.html
const SEL = {
  fileInput: "#file-input",
  proofInput: "#proof-input",
  verifyBtn: "#verify-btn",
  result: "#result",
  version: "#version",
};

let server;
let browser;
let context;

describe("E2E: popup in real Chromium", () => {
  before(async () => {
    server = await startServer(0);
    browser = await chromium.launch({ headless: true });
    context = await browser.newContext();
  });

  after(async () => {
    if (context) await context.close();
    if (browser) await browser.close();
    if (server) await server.stop();
  });

  async function newPopup() {
    const page = await context.newPage();
    await page.goto(server.url + "/popup/popup.html");
    await page.waitForSelector(SEL.verifyBtn);
    return page;
  }

  it("loads popup and renders footer with extension version", async () => {
    const page = await newPopup();
    try {
      // Wait up to 2s for the version footer to populate via fetch fallback
      await page.waitForFunction(
        () => document.getElementById("version")?.classList.contains("visible"),
        { timeout: 2000 },
      );
      const versionText = await page.locator(SEL.version).textContent();
      assert.match(versionText || "", /^v\d+\.\d+\.\d+$/);
    } finally {
      await page.close();
    }
  });

  it("verifies a real CLI-signed file end-to-end", async () => {
    const page = await newPopup();
    try {
      await page.locator(SEL.fileInput).setInputFiles(SAMPLE_PATH);
      await page.locator(SEL.proofInput).setInputFiles(PROOF_PATH);
      await page.locator(SEL.verifyBtn).click();

      await page.waitForSelector(`${SEL.result}.verified`, { timeout: 5000 });
      const text = await page.locator(SEL.result).innerText();
      assert.match(text, /VERIFIED/);
      assert.match(text, /File is authentic/);
    } finally {
      await page.close();
    }
  });

  it("reports HASH_MISMATCH when the file is tampered", async () => {
    const page = await newPopup();
    try {
      // Create a tampered file in memory via the DataTransfer API
      const sampleBuffer = readFileSync(SAMPLE_PATH);
      await page.locator(SEL.fileInput).setInputFiles({
        name: "sample.txt",
        mimeType: "text/plain",
        buffer: Buffer.concat([sampleBuffer, Buffer.from("X")]),
      });
      await page.locator(SEL.proofInput).setInputFiles(PROOF_PATH);
      await page.locator(SEL.verifyBtn).click();

      await page.waitForSelector(`${SEL.result}.hash-mismatch`, { timeout: 5000 });
      const text = await page.locator(SEL.result).innerText();
      assert.match(text, /HASH MISMATCH/);
    } finally {
      await page.close();
    }
  });

  it("reports INVALID_SIGNATURE when the signature byte is flipped", async () => {
    const page = await newPopup();
    try {
      const proof = JSON.parse(readFileSync(PROOF_PATH, "utf8"));
      const sigBytes = Buffer.from(proof.signature, "base64");
      sigBytes[0] ^= 0xff;
      const corruptedProof = JSON.stringify({ ...proof, signature: sigBytes.toString("base64") });

      await page.locator(SEL.fileInput).setInputFiles(SAMPLE_PATH);
      await page.locator(SEL.proofInput).setInputFiles({
        name: "sample.txt.oproof",
        mimeType: "application/json",
        buffer: Buffer.from(corruptedProof, "utf8"),
      });
      await page.locator(SEL.verifyBtn).click();

      await page.waitForSelector(`${SEL.result}.invalid-signature`, { timeout: 5000 });
      const text = await page.locator(SEL.result).innerText();
      assert.match(text, /INVALID SIGNATURE/);
    } finally {
      await page.close();
    }
  });

  it("reports MALFORMED_PROOF when the proof file is garbage", async () => {
    const page = await newPopup();
    try {
      await page.locator(SEL.fileInput).setInputFiles(SAMPLE_PATH);
      await page.locator(SEL.proofInput).setInputFiles({
        name: "bad.oproof",
        mimeType: "application/json",
        buffer: Buffer.from("not valid json at all", "utf8"),
      });
      await page.locator(SEL.verifyBtn).click();

      await page.waitForSelector(`${SEL.result}.malformed-proof`, { timeout: 5000 });
      const text = await page.locator(SEL.result).innerText();
      assert.match(text, /MALFORMED PROOF/);
    } finally {
      await page.close();
    }
  });
});
