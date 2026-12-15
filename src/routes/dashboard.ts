import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance, FastifyReply } from "fastify";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

const MISSING_BUILD_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>MCP-Gatekeeper Dashboard</title></head>
<body style="font-family:system-ui,sans-serif;background:#0b1120;color:#e2e8f0;padding:40px;line-height:1.6">
  <h2>MCP-Gatekeeper Dashboard not built yet</h2>
  <p>Run <code>pnpm --dir web install &amp;&amp; pnpm web:build</code> to generate the static Next.js console bundle, then reload this page.</p>
</body>
</html>`;

export interface DashboardRouteOptions {
  /** Override directory containing the static Next.js export (`index.html` + `_next/`). */
  staticDir?: string;
}

/**
 * Resolve the static Next.js console export directory.
 * Checks explicit override -> `dist/public` (packaged/Docker) -> `web/out` (local repo).
 */
export function resolveDashboardStaticDir(overrideDir?: string): string | null {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const projectRoot = path.resolve(currentDir, "../..");
  const candidates = [
    overrideDir,
    process.env.DASHBOARD_STATIC_DIR,
    path.join(projectRoot, "dist/public"),
    path.join(projectRoot, "web/out"),
  ].filter((dir): dir is string => Boolean(dir && dir.trim().length > 0));

  for (const dir of candidates) {
    const resolved = path.resolve(dir);
    if (existsSync(path.join(resolved, "index.html"))) {
      return resolved;
    }
  }
  return null;
}

function sendSafeStaticFile(
  reply: FastifyReply,
  baseDir: string,
  relativePath: string,
  cacheControl: string,
) {
  let decoded: string;
  try {
    decoded = decodeURIComponent(relativePath);
  } catch {
    return reply.code(400).send({ error: "BAD_REQUEST", message: "Malformed asset path" });
  }

  const normalized = path.resolve(baseDir, decoded.replace(/^\/+/, ""));
  const safePrefix = baseDir.endsWith(path.sep) ? baseDir : `${baseDir}${path.sep}`;
  if (normalized !== baseDir && !normalized.startsWith(safePrefix)) {
    return reply.code(403).send({ error: "FORBIDDEN", message: "Invalid asset path" });
  }

  if (!existsSync(normalized)) {
    return reply.code(404).send({ error: "NOT_FOUND", message: "Asset not found" });
  }

  const stat = statSync(normalized);
  if (!stat.isFile()) {
    return reply.code(404).send({ error: "NOT_FOUND", message: "Asset not found" });
  }

  const ext = path.extname(normalized).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
  const body = readFileSync(normalized);
  return reply
    .code(200)
    .header("content-type", contentType)
    .header("cache-control", cacheControl)
    .send(body);
}

/**
 * Serves the unified static-exported Next.js Dashboard directly from Fastify (single process, zero BFF).
 */
export function registerDashboardRoute(
  app: FastifyInstance,
  options: DashboardRouteOptions = {},
): void {
  const serveIndex = async (_request: unknown, reply: FastifyReply) => {
    const staticDir = resolveDashboardStaticDir(options.staticDir);
    if (!staticDir) {
      return reply
        .code(503)
        .header("content-type", "text/html; charset=utf-8")
        .send(MISSING_BUILD_HTML);
    }
    return sendSafeStaticFile(reply, staticDir, "index.html", "no-cache");
  };

  app.get("/", async (_request, reply) => {
    return reply.redirect("/dashboard");
  });

  app.get("/dashboard", serveIndex);
  app.get("/dashboard/", serveIndex);

  app.get<{ Params: { "*": string } }>("/_next/*", async (request, reply) => {
    const staticDir = resolveDashboardStaticDir(options.staticDir);
    if (!staticDir) {
      return reply.code(404).send({ error: "NOT_FOUND", message: "Dashboard assets not built" });
    }
    const assetSubPath = `_next/${request.params["*"] ?? ""}`;
    const isImmutable = assetSubPath.startsWith("_next/static/");
    const cacheControl = isImmutable ? "public, max-age=31536000, immutable" : "no-cache";
    return sendSafeStaticFile(reply, staticDir, assetSubPath, cacheControl);
  });

  for (const rootAsset of ["/favicon.ico", "/robots.txt"]) {
    app.get(rootAsset, async (_request, reply) => {
      const staticDir = resolveDashboardStaticDir(options.staticDir);
      if (!staticDir) {
        return reply.code(404).send({ error: "NOT_FOUND", message: "Asset not found" });
      }
      return sendSafeStaticFile(reply, staticDir, rootAsset.slice(1), "public, max-age=86400");
    });
  }
}
