// Display extension version in the footer and log it for devtools.
// Two sources: chrome.runtime.getManifest() in the real extension, and
// a fetch fallback when the popup is served over HTTP (tests, screenshots).
(async function populateVersion() {
  let version = null;
  try {
    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.getManifest) {
      version = chrome.runtime.getManifest().version;
    } else {
      const res = await fetch("../manifest.json");
      if (res.ok) {
        const manifest = await res.json();
        version = manifest.version;
      }
    }
  } catch {
    // Manifest unreadable — footer stays hidden
  }

  if (version) {
    console.log("ORIGINPROOF Verifier v" + version);
    const el = document.getElementById("version");
    if (el) {
      el.textContent = "v" + version;
      el.classList.add("visible");
    }
  }
})();

const fileInput = document.getElementById("file-input");
const proofInput = document.getElementById("proof-input");
const verifyBtn = document.getElementById("verify-btn");
const resultDiv = document.getElementById("result");

let selectedFile = null;
let selectedProof = null;

const STATUS_CSS = {
  VERIFIED: "verified",
  HASH_MISMATCH: "hash-mismatch",
  INVALID_SIGNATURE: "invalid-signature",
  MALFORMED_PROOF: "malformed-proof",
  UNSUPPORTED_BROWSER: "unsupported",
  FILE_TOO_LARGE: "file-too-large",
  FILE_EMPTY: "file-empty",
};

const ICONS = {
  success: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M9 12l2 2 4-4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="2"/></svg>',
  danger: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="2"/><path d="M15 9l-6 6M9 9l6 6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  warning: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

const STATUS_ICON = {
  VERIFIED: ICONS.success,
  HASH_MISMATCH: ICONS.danger,
  INVALID_SIGNATURE: ICONS.danger,
  MALFORMED_PROOF: ICONS.warning,
  UNSUPPORTED_BROWSER: ICONS.warning,
  FILE_TOO_LARGE: ICONS.warning,
  FILE_EMPTY: ICONS.warning,
};

// ─── Upload zone setup ───

function setupZone(inputEl, zoneId, onFile) {
  const zone = document.getElementById(zoneId);
  const textEl = zone.querySelector(".upload-text");
  const nameEl = zone.querySelector(".upload-filename");

  function setFile(file) {
    onFile(file);
    if (file) {
      textEl.hidden = true;
      nameEl.textContent = file.name;
      nameEl.hidden = false;
      zone.classList.add("has-file");
    } else {
      textEl.hidden = false;
      nameEl.hidden = true;
      zone.classList.remove("has-file");
    }
    updateButton();
  }

  inputEl.addEventListener("change", () => {
    setFile(inputEl.files.length ? inputEl.files[0] : null);
  });

  zone.addEventListener("dragover", (e) => {
    e.preventDefault();
    zone.classList.add("drag-over");
  });
  zone.addEventListener("dragleave", () => {
    zone.classList.remove("drag-over");
  });
  zone.addEventListener("drop", (e) => {
    e.preventDefault();
    zone.classList.remove("drag-over");
    if (e.dataTransfer.files.length > 0) {
      setFile(e.dataTransfer.files[0]);
    }
  });
}

setupZone(fileInput, "file-zone", (f) => { selectedFile = f; });
setupZone(proofInput, "proof-zone", (f) => { selectedProof = f; });

// ─── Button state ───

function updateButton() {
  verifyBtn.disabled = !selectedFile || !selectedProof;
}

function setLoading(loading) {
  const label = verifyBtn.querySelector(".btn-label");
  const spinner = verifyBtn.querySelector(".btn-loading");
  label.hidden = loading;
  spinner.hidden = !loading;
  verifyBtn.disabled = loading;
}

// ─── Verify ───

verifyBtn.addEventListener("click", async () => {
  setLoading(true);
  resultDiv.hidden = true;
  resultDiv.className = "result";

  try {
    const fileBuffer = await selectedFile.arrayBuffer();
    const proofBytes = new Uint8Array(await selectedProof.arrayBuffer());
    // Strip UTF-8 BOM if present
    const start = (proofBytes[0] === 0xEF && proofBytes[1] === 0xBB && proofBytes[2] === 0xBF) ? 3 : 0;
    const proofText = new TextDecoder("utf-8").decode(proofBytes.subarray(start));

    const result = await verifyFile(fileBuffer, proofText);
    renderResult(result);
  } catch (err) {
    renderResult({
      status: "MALFORMED_PROOF",
      message: "Unexpected error: " + err.message,
    });
  } finally {
    setLoading(false);
    updateButton();
  }
});

// ─── Render result ───

function renderResult(result) {
  const cssClass = STATUS_CSS[result.status] || "malformed-proof";
  const icon = STATUS_ICON[result.status] || ICONS.warning;

  resultDiv.classList.add(cssClass);

  let html =
    '<div class="result-header">' + icon + " " + escapeHtml(result.status.replace(/_/g, " ")) + "</div>" +
    '<div class="result-message">' + escapeHtml(result.message) + "</div>";

  if (result.metadata) {
    html += '<div class="metadata">';
    html += metadataRow("File", result.metadata.fileName);
    html += metadataRow("Signer", truncate(result.metadata.signerKeyId, 16));
    html += metadataRow("Signed", formatDate(result.metadata.createdAt));
    html += "</div>";
  }

  resultDiv.innerHTML = html;
  resultDiv.hidden = false;
}

function metadataRow(label, value) {
  return '<div class="metadata-row"><span class="metadata-label">' +
    escapeHtml(label) + '</span><span class="metadata-value">' +
    escapeHtml(value) + "</span></div>";
}

function truncate(str, len) {
  return str.length > len ? str.slice(0, len) + "..." : str;
}

function formatDate(iso) {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}
