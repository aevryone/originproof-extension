// Pretest hook: sign the committed sample.txt fixture in-process using Node's
// built-in crypto. This makes the extension tests fully self-contained — no
// dependency on the ORIGINPROOF CLI being built or present.
//
// The signing logic here is intentionally minimal and mirrors the CLI's
// canonical JSON + Ed25519 flow (originproof/src/proof.ts + sign.ts). Keeping
// this in sync with verify.js is the whole point of the test: if canonical
// serialization diverges, the VERIFIED test fails.
//
// Caching: we embed the sample file's SHA-256 inside the generated .oproof
// (as file.hash) and compare against the current sample hash. If the sample
// hasn't changed AND a prior .oproof exists, we skip signing. Forcing a rerun
// only requires deleting the .oproof or changing sample.txt.

import { createHash, generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SAMPLE_PATH = resolve(__dirname, "fixtures/sample.txt");
const PROOF_PATH = SAMPLE_PATH + ".oproof";

function canonicalize(obj) {
  if (obj === null || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) return obj.map(canonicalize);
  const sorted = {};
  for (const key of Object.keys(obj).sort()) {
    sorted[key] = canonicalize(obj[key]);
  }
  return sorted;
}

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function isCachedProofValid(fileHash) {
  if (!existsSync(PROOF_PATH)) return false;
  try {
    const proof = JSON.parse(readFileSync(PROOF_PATH, "utf8"));
    return proof.file && proof.file.hash === fileHash && proof.version === "1.0.0";
  } catch {
    return false;
  }
}

try {
  const fileBytes = readFileSync(SAMPLE_PATH);
  const fileHash = sha256Hex(fileBytes);

  if (isCachedProofValid(fileHash)) {
    console.log(`Fixture up to date (${PROOF_PATH})`);
    process.exit(0);
  }

  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pemPublicKey = publicKey.export({ type: "spki", format: "pem" });
  const derPublicKey = publicKey.export({ type: "spki", format: "der" });
  const keyId = sha256Hex(derPublicKey);

  const unsigned = {
    version: "1.0.0",
    file: {
      name: basename(SAMPLE_PATH),
      size: fileBytes.length,
      algorithm: "sha256",
      hash: fileHash,
    },
    signer: {
      keyId,
      publicKey: pemPublicKey,
    },
    createdAt: new Date().toISOString(),
  };

  const payload = Buffer.from(JSON.stringify(canonicalize(unsigned)));
  const signature = cryptoSign(null, payload, privateKey).toString("base64");

  const proof = { ...unsigned, signature };
  writeFileSync(PROOF_PATH, JSON.stringify(proof, null, 2));
  console.log(`Generated ${PROOF_PATH}`);
} catch (err) {
  console.error("Failed to generate fixture:", err.message);
  process.exit(1);
}
