// DOM-layer tests for popup.js using jsdom. Covers what verify.test.mjs cannot:
// drag-drop handlers, button state, BOM stripping at the I/O boundary, and
// result rendering. The verification logic itself is tested in verify.test.mjs.
//
// IMPORTANT: jsdom's File constructor in this Node 22 + jsdom version does not
// reliably unwrap a raw Uint8Array/Buffer — it stringifies the typed array as
// "239,187,191,...". Wrapping bytes in `new window.Blob([bytes])` first forces
// the binary path. All file construction in this file goes through makeFile().

import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const __dirname = dirname(fileURLToPath(import.meta.url));
const POPUP_DIR = resolve(__dirname, "..", "popup");
const HTML_PATH = resolve(POPUP_DIR, "popup.html");
const VERIFY_JS_PATH = resolve(POPUP_DIR, "verify.js");
const POPUP_JS_PATH = resolve(POPUP_DIR, "popup.js");
const SAMPLE_PATH = resolve(__dirname, "fixtures", "sample.txt");
const PROOF_PATH = SAMPLE_PATH + ".oproof";

function loadPopup(options = {}) {
  const html = readFileSync(HTML_PATH, "utf8");
  const verifySource = readFileSync(VERIFY_JS_PATH, "utf8");
  const popupSource = readFileSync(POPUP_JS_PATH, "utf8");

  const dom = new JSDOM(html, { runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom;

  // Bridge Node's web APIs into the jsdom window so verify.js can use them.
  Object.defineProperty(window, "crypto", {
    value: globalThis.crypto,
    configurable: true,
    writable: true,
  });
  window.TextEncoder = globalThis.TextEncoder;
  window.TextDecoder = globalThis.TextDecoder;

  if (options.stubChromeRuntime) {
    window.chrome = {
      runtime: {
        getManifest: () => ({ version: options.chromeVersion || "9.9.9" }),
      },
    };
  } else {
    // Block popup.js's fetch fallback so the footer logic hits the catch path
    // cleanly. Tests that care about the footer use stubChromeRuntime.
    window.fetch = async () => ({ ok: false });
  }

  // Run scripts in the window context. We eval rather than <script src>
  // because jsdom's resource loading is async and we want synchronous setup.
  window.eval(verifySource);
  window.eval(popupSource);

  return window;
}

async function waitForVersionFooter(document) {
  const deadline = Date.now() + 1000;
  const el = document.getElementById("version");
  while (!el.classList.contains("visible") && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 5));
  }
  return el;
}

// Construct a jsdom File from raw bytes or a string. Always wraps in window.Blob
// first because jsdom's File constructor stringifies plain Uint8Arrays in the
// Node 22 test environment. A Blob is always unambiguous.
function makeFile(window, data, name) {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return new window.File([new window.Blob([bytes])], name);
}

function attachFile(window, inputEl, file) {
  Object.defineProperty(inputEl, "files", { value: [file], configurable: true });
  inputEl.dispatchEvent(new window.Event("change"));
}

async function waitForResult(resultDiv) {
  const deadline = Date.now() + 2000;
  while (!/verified|malformed|mismatch|invalid|empty|large/.test(resultDiv.className) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("popup.js", () => {
  let window, document;

  beforeEach(() => {
    window = loadPopup();
    document = window.document;
  });

  it("renders two upload zones and a disabled verify button on load", () => {
    const fileZone = document.getElementById("file-zone");
    const proofZone = document.getElementById("proof-zone");
    const verifyBtn = document.getElementById("verify-btn");

    assert.ok(fileZone);
    assert.ok(proofZone);
    assert.equal(verifyBtn.disabled, true);
  });

  it("enables the verify button only when both files are selected", () => {
    const fileInput = document.getElementById("file-input");
    const proofInput = document.getElementById("proof-input");
    const verifyBtn = document.getElementById("verify-btn");

    attachFile(window, fileInput, makeFile(window, readFileSync(SAMPLE_PATH), "sample.txt"));
    assert.equal(verifyBtn.disabled, true, "still disabled with only one file");

    attachFile(window, proofInput, makeFile(window, readFileSync(PROOF_PATH, "utf8"), "sample.txt.oproof"));
    assert.equal(verifyBtn.disabled, false, "enabled when both files set");
  });

  it("adds has-file class and shows filename when a file is dropped via input", () => {
    const fileInput = document.getElementById("file-input");
    const zone = document.getElementById("file-zone");
    const nameEl = zone.querySelector(".upload-filename");

    attachFile(window, fileInput, makeFile(window, "content", "photo.jpg"));

    assert.ok(zone.classList.contains("has-file"));
    assert.equal(nameEl.textContent, "photo.jpg");
    assert.equal(nameEl.hidden, false);
  });

  it("handles drop events via dataTransfer and enables button", () => {
    const fileZone = document.getElementById("file-zone");
    const proofZone = document.getElementById("proof-zone");
    const verifyBtn = document.getElementById("verify-btn");

    const sampleFile = makeFile(window, readFileSync(SAMPLE_PATH), "sample.txt");
    const proofFile = makeFile(window, readFileSync(PROOF_PATH, "utf8"), "sample.txt.oproof");

    function fireDrop(zone, file) {
      const e = new window.Event("drop", { bubbles: true });
      Object.defineProperty(e, "dataTransfer", { value: { files: [file] } });
      Object.defineProperty(e, "preventDefault", { value: () => {} });
      zone.dispatchEvent(e);
    }

    fireDrop(fileZone, sampleFile);
    fireDrop(proofZone, proofFile);

    assert.equal(verifyBtn.disabled, false);
    assert.ok(fileZone.classList.contains("has-file"));
    assert.ok(proofZone.classList.contains("has-file"));
  });

  it("adds drag-over class on dragover and removes on dragleave", () => {
    const zone = document.getElementById("file-zone");

    const dragOver = new window.Event("dragover", { bubbles: true });
    Object.defineProperty(dragOver, "preventDefault", { value: () => {} });
    zone.dispatchEvent(dragOver);
    assert.ok(zone.classList.contains("drag-over"));

    zone.dispatchEvent(new window.Event("dragleave", { bubbles: true }));
    assert.equal(zone.classList.contains("drag-over"), false);
  });

  it("verify click flow: reads files, calls verifyFile, renders VERIFIED", async () => {
    const fileInput = document.getElementById("file-input");
    const proofInput = document.getElementById("proof-input");
    const verifyBtn = document.getElementById("verify-btn");
    const resultDiv = document.getElementById("result");

    attachFile(window, fileInput, makeFile(window, readFileSync(SAMPLE_PATH), "sample.txt"));
    attachFile(window, proofInput, makeFile(window, readFileSync(PROOF_PATH, "utf8"), "sample.txt.oproof"));

    verifyBtn.click();
    await waitForResult(resultDiv);

    assert.equal(resultDiv.hidden, false);
    assert.ok(resultDiv.classList.contains("verified"),
      "expected verified class, got: " + resultDiv.className);
    assert.ok(resultDiv.innerHTML.includes("VERIFIED"));
  });

  it("escapes HTML in error messages to prevent XSS in the rendered result", async () => {
    const fileInput = document.getElementById("file-input");
    const proofInput = document.getElementById("proof-input");
    const verifyBtn = document.getElementById("verify-btn");
    const resultDiv = document.getElementById("result");

    // Craft a proof whose validation error message will contain the filename
    // we control. parseProof echoes the unsupported version string into its
    // error. We set version to a value containing HTML and confirm it is
    // escaped in the rendered result.
    const proof = JSON.parse(readFileSync(PROOF_PATH, "utf8"));
    proof.version = "<script>alert(1)</script>";
    const proofText = JSON.stringify(proof);

    attachFile(window, fileInput, makeFile(window, readFileSync(SAMPLE_PATH), "sample.txt"));
    attachFile(window, proofInput, makeFile(window, proofText, "sample.txt.oproof"));

    verifyBtn.click();
    await waitForResult(resultDiv);

    assert.ok(resultDiv.classList.contains("malformed-proof"));
    // The message text is present, but escaped — no real script element
    assert.ok(resultDiv.innerHTML.includes("&lt;script&gt;"));
    assert.equal(resultDiv.querySelector("script"), null);
  });

  it("strips UTF-8 BOM from proof file before parsing", async () => {
    const fileInput = document.getElementById("file-input");
    const proofInput = document.getElementById("proof-input");
    const verifyBtn = document.getElementById("verify-btn");
    const resultDiv = document.getElementById("result");

    const proofText = readFileSync(PROOF_PATH, "utf8");
    const proofTextBytes = new TextEncoder().encode(proofText);
    const bomBytes = new Uint8Array(3 + proofTextBytes.length);
    bomBytes[0] = 0xEF;
    bomBytes[1] = 0xBB;
    bomBytes[2] = 0xBF;
    bomBytes.set(proofTextBytes, 3);

    attachFile(window, fileInput, makeFile(window, readFileSync(SAMPLE_PATH), "sample.txt"));
    attachFile(window, proofInput, makeFile(window, bomBytes, "sample.txt.oproof"));

    verifyBtn.click();
    await waitForResult(resultDiv);

    assert.ok(resultDiv.classList.contains("verified"),
      "BOM-prefixed proof should verify — got: " + resultDiv.className);
  });

  it("renders extension version in the footer when chrome.runtime is available", async () => {
    const stubbedWindow = loadPopup({ stubChromeRuntime: true, chromeVersion: "1.2.3" });
    const versionEl = await waitForVersionFooter(stubbedWindow.document);
    assert.equal(versionEl.textContent, "v1.2.3");
    assert.ok(versionEl.classList.contains("visible"));
  });

  it("shows FILE_EMPTY when an empty file is submitted", async () => {
    const fileInput = document.getElementById("file-input");
    const proofInput = document.getElementById("proof-input");
    const verifyBtn = document.getElementById("verify-btn");
    const resultDiv = document.getElementById("result");

    attachFile(window, fileInput, makeFile(window, new Uint8Array(0), "empty.txt"));
    attachFile(window, proofInput, makeFile(window, readFileSync(PROOF_PATH, "utf8"), "sample.txt.oproof"));

    verifyBtn.click();
    await waitForResult(resultDiv);

    assert.ok(resultDiv.classList.contains("file-empty"),
      "expected file-empty, got: " + resultDiv.className);
  });
});
