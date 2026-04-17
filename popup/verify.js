// ORIGINPROOF verify-only logic — Web Crypto API port of originproof/src/verify.ts + proof.ts
// Zero DOM references. All functions are pure or async-pure.

const VerifyStatus = Object.freeze({
  VERIFIED: "VERIFIED",
  HASH_MISMATCH: "HASH_MISMATCH",
  INVALID_SIGNATURE: "INVALID_SIGNATURE",
  MALFORMED_PROOF: "MALFORMED_PROOF",
  UNSUPPORTED_BROWSER: "UNSUPPORTED_BROWSER",
  FILE_TOO_LARGE: "FILE_TOO_LARGE",
  FILE_EMPTY: "FILE_EMPTY",
});

const MAX_FILE_SIZE = 250 * 1024 * 1024;
const HEX_64 = /^[0-9a-fA-F]{64}$/;

// ─── Helpers ───

function base64ToUint8Array(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function arrayBufferToHex(buffer) {
  const bytes = new Uint8Array(buffer);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function pemToDer(pem) {
  const base64 = pem
    .split("\n")
    .filter((line) => !line.startsWith("-----"))
    .join("");
  return base64ToUint8Array(base64).buffer;
}

// ─── Canonical JSON (transliterated from proof.ts:5-13) ───

function canonicalize(obj) {
  if (obj === null || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) return obj.map(canonicalize);
  const sorted = {};
  for (const key of Object.keys(obj).sort()) {
    sorted[key] = canonicalize(obj[key]);
  }
  return sorted;
}

function getSigningPayload(unsigned) {
  const json = JSON.stringify(canonicalize(unsigned));
  return new TextEncoder().encode(json);
}

// ─── Proof parsing (port of proof.ts:44-137) ───

function parseProof(json) {
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error("Invalid JSON in proof file");
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Proof must be a JSON object");
  }

  const p = parsed;

  // Version
  if (typeof p.version !== "string") {
    throw new Error("Missing or invalid field: version");
  }
  if (p.version !== "1.0.0") {
    throw new Error("Unsupported proof version: " + p.version);
  }

  // File
  if (p.file === null || typeof p.file !== "object" || Array.isArray(p.file)) {
    throw new Error("Missing or invalid field: file");
  }
  const file = p.file;

  if (typeof file.name !== "string" || file.name.length === 0) {
    throw new Error("Missing or invalid field: file.name");
  }
  if (typeof file.size !== "number" || !Number.isInteger(file.size) || file.size < 0) {
    throw new Error("Missing or invalid field: file.size (must be non-negative integer)");
  }
  if (file.algorithm !== "sha256") {
    throw new Error('Missing or invalid field: file.algorithm (must be "sha256")');
  }
  if (typeof file.hash !== "string" || !HEX_64.test(file.hash)) {
    throw new Error("Missing or invalid field: file.hash (must be 64 hex characters)");
  }

  // Signer
  if (p.signer === null || typeof p.signer !== "object" || Array.isArray(p.signer)) {
    throw new Error("Missing or invalid field: signer");
  }
  const signer = p.signer;

  if (typeof signer.keyId !== "string" || signer.keyId.length === 0) {
    throw new Error("Missing or invalid field: signer.keyId");
  }
  if (typeof signer.publicKey !== "string" || !signer.publicKey.startsWith("-----BEGIN PUBLIC KEY-----")) {
    throw new Error("Missing or invalid field: signer.publicKey (must be PEM format)");
  }
  // PEM loadability checked during actual verification (importKey is async)

  // Timestamp
  if (typeof p.createdAt !== "string" || p.createdAt.length === 0) {
    throw new Error("Missing or invalid field: createdAt");
  }

  // Signature
  if (typeof p.signature !== "string" || p.signature.length === 0) {
    throw new Error("Missing or invalid field: signature");
  }
  // Base64 round-trip validation
  try {
    if (btoa(atob(p.signature)) !== p.signature) {
      throw new Error("Invalid Base64 in field: signature");
    }
  } catch {
    throw new Error("Invalid Base64 in field: signature");
  }

  // Reconstruct from validated fields only — extra JSON fields must not
  // leak into the object, or they'll pollute the canonical signing payload
  // during verification and cause false INVALID_SIGNATURE.
  return {
    version: p.version,
    file: {
      name: file.name,
      size: file.size,
      algorithm: file.algorithm,
      hash: file.hash,
    },
    signer: {
      keyId: signer.keyId,
      publicKey: signer.publicKey,
    },
    createdAt: p.createdAt,
    signature: p.signature,
  };
}

// ─── Main verification (port of verify.ts:64-121) ───

async function verifyFile(fileArrayBuffer, proofText) {
  // Empty file guard — otherwise user sees a confusing HASH_MISMATCH
  // against the SHA-256 of the empty string (e3b0c442...)
  if (fileArrayBuffer.byteLength === 0) {
    return {
      status: VerifyStatus.FILE_EMPTY,
      message: "File is empty. Drop the original file, not a placeholder.",
    };
  }

  // Size guard
  if (fileArrayBuffer.byteLength > MAX_FILE_SIZE) {
    const sizeMB = (fileArrayBuffer.byteLength / (1024 * 1024)).toFixed(0);
    return {
      status: VerifyStatus.FILE_TOO_LARGE,
      message: "File is " + sizeMB + " MB. Maximum supported size is 250 MB.",
    };
  }

  // Step 1: Parse proof
  let proof;
  try {
    proof = parseProof(proofText);
  } catch (err) {
    return { status: VerifyStatus.MALFORMED_PROOF, message: err.message };
  }

  const metadata = {
    fileName: proof.file.name,
    fileHash: proof.file.hash,
    signerKeyId: proof.signer.keyId,
    createdAt: proof.createdAt,
    version: proof.version,
  };

  // Step 2: Compute SHA-256 hash
  const hashBuffer = await crypto.subtle.digest("SHA-256", fileArrayBuffer);
  const computedHash = arrayBufferToHex(hashBuffer);

  // Step 3: Compare hashes (case-insensitive)
  if (computedHash.toLowerCase() !== proof.file.hash.toLowerCase()) {
    return {
      status: VerifyStatus.HASH_MISMATCH,
      message: "File has been modified. Expected " + proof.file.hash + ", got " + computedHash,
      metadata,
    };
  }

  // Step 4: Verify signature
  const unsigned = {
    version: proof.version,
    file: proof.file,
    signer: proof.signer,
    createdAt: proof.createdAt,
  };
  const payload = getSigningPayload(unsigned);

  let publicKey;
  try {
    const der = pemToDer(proof.signer.publicKey);
    publicKey = await crypto.subtle.importKey(
      "spki",
      der,
      { name: "Ed25519" },
      false,
      ["verify"],
    );
  } catch (err) {
    if (err.name === "NotSupportedError") {
      return {
        status: VerifyStatus.UNSUPPORTED_BROWSER,
        message: "Your browser doesn't support Ed25519 verification. Update Chrome to version 120 or later.",
      };
    }
    return {
      status: VerifyStatus.MALFORMED_PROOF,
      message: "Malformed public key PEM in signer.publicKey",
      metadata,
    };
  }

  const signatureBytes = base64ToUint8Array(proof.signature);

  let valid;
  try {
    valid = await crypto.subtle.verify("Ed25519", publicKey, signatureBytes, payload);
  } catch {
    return {
      status: VerifyStatus.INVALID_SIGNATURE,
      message: "Signature verification failed",
      metadata,
    };
  }

  if (!valid) {
    return {
      status: VerifyStatus.INVALID_SIGNATURE,
      message: "Signature verification failed",
      metadata,
    };
  }

  return {
    status: VerifyStatus.VERIFIED,
    message: "File is authentic and unmodified",
    metadata,
  };
}
