// Release Sentinel — zero-dependency Node server.
// Serves the dashboard and two API routes:
//   GET  /api/releases          — list available release candidates
//   GET  /api/signals/:id       — aggregated signals for one release
//   POST /api/assess/:id        — run the reasoning engine, return the verdict brief
import { createServer } from "node:http";
import { readFile, readdir } from "node:fs/promises";
import { join, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { assess } from "./lib/reasoner.js";

const ROOT = dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

async function loadRelease(id) {
  // ids are validated against the mock directory listing — no path traversal
  const files = await readdir(join(ROOT, "mock"));
  const file = files.find((f) => f === `${id}.json`);
  if (!file) return null;
  return JSON.parse(await readFile(join(ROOT, "mock", file), "utf-8"));
}

function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    const path = url.pathname;

    if (path === "/api/releases" && req.method === "GET") {
      const files = await readdir(join(ROOT, "mock"));
      const releases = [];
      for (const f of files.filter((f) => f.endsWith(".json"))) {
        const data = JSON.parse(await readFile(join(ROOT, "mock", f), "utf-8"));
        releases.push({ id: f.replace(/\.json$/, ""), name: data.release.name, build: data.release.candidateBuild });
      }
      return json(res, 200, releases.sort((a, b) => b.id.localeCompare(a.id)));
    }

    const signalsMatch = path.match(/^\/api\/signals\/([\w.-]+)$/);
    if (signalsMatch && req.method === "GET") {
      const data = await loadRelease(signalsMatch[1]);
      return data ? json(res, 200, data) : json(res, 404, { error: "unknown release" });
    }

    const assessMatch = path.match(/^\/api\/assess\/([\w.-]+)$/);
    if (assessMatch && req.method === "POST") {
      const data = await loadRelease(assessMatch[1]);
      if (!data) return json(res, 404, { error: "unknown release" });
      const brief = await assess(data);
      return json(res, 200, brief);
    }

    // static files
    const filePath = join(ROOT, "public", path === "/" ? "index.html" : path.replace(/^\/+/, ""));
    if (!filePath.startsWith(join(ROOT, "public"))) return json(res, 403, { error: "forbidden" });
    try {
      const body = await readFile(filePath);
      res.writeHead(200, { "Content-Type": MIME[extname(filePath)] || "application/octet-stream" });
      return res.end(body);
    } catch {
      return json(res, 404, { error: "not found" });
    }
  } catch (err) {
    console.error(err);
    return json(res, 500, { error: err.message });
  }
});

server.listen(PORT, () => {
  console.log(`Release Sentinel running at http://localhost:${PORT}`);
  console.log(
    process.env.OPENAI_API_KEY
      ? `Reasoning engine: OpenAI ${process.env.OPENAI_MODEL || "gpt-5.6"}`
      : "Reasoning engine: rules fallback (set OPENAI_API_KEY to enable GPT-5.6)"
  );
});
