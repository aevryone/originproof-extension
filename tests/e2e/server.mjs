// Static file server for E2E tests and the screenshot script.
// Serves the extension root so popup.html at /popup/popup.html can resolve
// ../manifest.json via the popup.js fetch fallback.
//
// Exports start() which returns { url, stop } for programmatic use.
// Can also be run as a standalone CLI (PORT=0 picks a free port).

import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { resolve, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const EXTENSION_ROOT = resolve(fileURLToPath(import.meta.url), "..", "..", "..");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

async function handleRequest(req, res) {
  try {
    const urlPath = new URL(req.url, "http://localhost").pathname;
    const relPath = urlPath === "/" ? "/popup/popup.html" : urlPath;
    const filePath = join(EXTENSION_ROOT, relPath);

    // Prevent path traversal
    if (!filePath.startsWith(EXTENSION_ROOT)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }

    const st = await stat(filePath).catch(() => null);
    if (!st || !st.isFile()) {
      res.writeHead(404);
      res.end("Not found: " + relPath);
      return;
    }

    const body = await readFile(filePath);
    const ext = extname(filePath).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": "no-store",
    });
    res.end(body);
  } catch (err) {
    res.writeHead(500);
    res.end("Server error: " + err.message);
  }
}

export function start(port = 0) {
  return new Promise((resolvePromise, reject) => {
    const server = createServer(handleRequest);
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr !== "object") {
        reject(new Error("Server address unavailable"));
        return;
      }
      resolvePromise({
        url: `http://127.0.0.1:${addr.port}`,
        stop: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = parseInt(process.env.PORT || "0", 10);
  start(port).then(({ url }) => {
    console.log("Extension preview server at " + url);
  });
}
