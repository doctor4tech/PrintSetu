import { readFileSync, existsSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { AppError } from "@printsetu/shared-types";

const STATIC_MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
};

const ALLOWED_APP_ORIGINS = new Set([
  "https://localhost",
  "http://localhost",
  "capacitor://localhost",
  "ionic://localhost",
]);

export function applyCorsHeaders(req, res) {
  const origin = req?.headers?.origin;
  if (origin && ALLOWED_APP_ORIGINS.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "content-type, authorization, x-device-token, x-printsetu-signature, x-idempotency-key");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    return true;
  }
  return false;
}

export function setSecurityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "geolocation=(), microphone=()");
}

export function sendJson(res, status, data) {
  setSecurityHeaders(res);
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
}

export function sendError(res, err) {
  if (err instanceof AppError) {
    return sendJson(res, err.status, { error: err.message, code: err.code, details: err.details });
  }
  return sendJson(res, 500, { error: "Internal server error.", code: "INTERNAL_ERROR" });
}

export async function readRawBody(req, maxBytes = 60 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new AppError("PAYLOAD_TOO_LARGE", "Request body exceeds size limit.", 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readJsonBody(req, maxBytes = 10 * 1024 * 1024) {
  const raw = await readRawBody(req, maxBytes);
  if (!raw.length) return {};
  try {
    return JSON.parse(raw.toString("utf8"));
  } catch {
    throw new AppError("INVALID_JSON", "Request body must be valid JSON.", 400);
  }
}

export function createRateLimiter({ maxRequests = 120, windowMs = 60000 } = {}) {
  const buckets = new Map();
  return function check(key) {
    const now = Date.now();
    let entry = buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
    }
    entry.count++;
    if (buckets.size > 5000) {
      for (const [k, v] of buckets) {
        if (v.resetAt <= now) buckets.delete(k);
      }
    }
    return entry.count <= maxRequests;
  };
}

export function serveStaticFile(res, rootDir, relPath) {
  const safeRoot = resolve(rootDir);
  const candidate = resolve(join(safeRoot, relPath));
  if (candidate !== safeRoot && !candidate.startsWith(safeRoot + sep)) {
    return sendJson(res, 403, { error: "Forbidden path.", code: "FORBIDDEN" });
  }
  let target = candidate;
  if (!existsSync(target) || statSync(target).isDirectory()) {
    const indexCandidate = join(target, "index.html");
    if (existsSync(indexCandidate)) target = indexCandidate;
    else return false;
  }
  const ext = extname(target).toLowerCase();
  const data = readFileSync(target);
  setSecurityHeaders(res);
  res.writeHead(200, {
    "content-type": STATIC_MIME[ext] || "application/octet-stream",
    "content-length": data.length,
    "cache-control": ext === ".html" ? "no-cache" : "public, max-age=3600",
  });
  res.end(data);
  return true;
}

export function csvEscape(value) {
  const s = String(value ?? "");
  // Prevent CSV formula injection
  const guarded = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  if (/[",\r\n]/.test(guarded)) return `"${guarded.replace(/"/g, '""')}"`;
  return guarded;
}
