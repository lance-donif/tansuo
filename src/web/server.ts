import { ReplayQueue } from "./replay.ts";
import { createReadStream, existsSync, realpathSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AitestConfig } from "../core/config.ts";
import { handleApiRequest, resolveWebPaths, type WebApiDeps } from "./api.ts";

export interface ServeHandle {
  server: Server;
  url: string;
  host: string;
  port: number;
  close(): Promise<void>;
}

export interface ServeServerOptions extends Partial<Omit<WebApiDeps, "config">> {
  staticDir?: string;
}

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".zip": "application/zip",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

const ALLOWED_ARTIFACT_EXTENSIONS = new Set([
  ".zip",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".svg",
  ".json",
  ".md",
  ".txt",
  ".log",
  ".html",
  ".xlsx",
]);

function resolveStaticDir(explicitDir?: string): string {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    ...(explicitDir ? [resolve(explicitDir)] : []),
    resolve(currentDir, "static"),
    resolve(currentDir, "../web/static"),
    resolve(currentDir, "../../src/web/static"),
    resolve(currentDir, "../src/web/static"),
    resolve(currentDir, "../../../src/web/static"),
    resolve(process.cwd(), "src/web/static"),
  ];

  for (const candidate of candidates) {
    if (existsSync(join(candidate, "index.html"))) {
      return candidate;
    }
  }
  return candidates[0] ?? resolve(currentDir, "static");
}

function sendTextError(res: ServerResponse, statusCode: number, message: string): void {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(`${JSON.stringify({ error: message })}\n`);
}

function serveSafeFile(
  req: IncomingMessage,
  res: ServerResponse,
  rootDir: string,
  relPath: string,
  allowedExtensions?: ReadonlySet<string>,
): void {
  const method = (req.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    sendTextError(res, 405, "Method not allowed");
    return;
  }

  if (relPath.includes("\0")) {
    sendTextError(res, 400, "Invalid path");
    return;
  }
  if (relPath.split(/[\\/]/).some(seg => seg.toLowerCase() === ".auth")) {
    sendTextError(res, 403, "Forbidden path");
    return;
  }

  const resolvedRoot = resolve(rootDir);
  if (!existsSync(resolvedRoot)) {
    sendTextError(res, 404, "Not found");
    return;
  }

  const targetPath = resolve(resolvedRoot, relPath);
  const relCheck = relative(resolvedRoot, targetPath);
  if (relCheck.startsWith("..") || isAbsolute(relCheck)) {
    sendTextError(res, 403, "Forbidden path");
    return;
  }

  if (!existsSync(targetPath)) {
    sendTextError(res, 404, "File not found");
    return;
  }

  let realRoot: string;
  let realTarget: string;
  try {
    realRoot = realpathSync(resolvedRoot);
    realTarget = realpathSync(targetPath);
  } catch {
    sendTextError(res, 404, "File not found");
    return;
  }

  const realRel = relative(realRoot, realTarget);
  if (realRel.startsWith("..") || isAbsolute(realRel) || realTarget.split(/[\\/]/).some(seg => seg.toLowerCase() === ".auth")) {
    sendTextError(res, 403, "Forbidden symlink path");
    return;
  }

  const stat = statSync(realTarget);
  if (!stat.isFile()) {
    sendTextError(res, 404, "Not a file");
    return;
  }

  const ext = extname(realTarget).toLowerCase();
  if (allowedExtensions && !allowedExtensions.has(ext)) {
    sendTextError(res, 403, "File type is not exposed");
    return;
  }

  res.statusCode = 200;
  res.setHeader("Content-Type", MIME_TYPES[ext] ?? "application/octet-stream");
  res.setHeader("Content-Length", String(stat.size));
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (method === "HEAD") {
    res.end();
    return;
  }

  const stream = createReadStream(realTarget);
  stream.on("error", () => {
    if (!res.headersSent) {
      sendTextError(res, 500, "Failed to read file");
    } else {
      res.destroy();
    }
  });
  stream.pipe(res);
}

/**
 * Starts the built-in `node:http` server serving `src/web/static/`, `/api/*`,
 * and path-restricted read-only trace/screenshot artifacts under `resultsDir`.
 */
export async function startServeServer(
  config: AitestConfig,
  deps?: ServeServerOptions,
): Promise<ServeHandle> {
  const apiDeps: WebApiDeps = {
    config,
    ...deps,
  };
  const paths = resolveWebPaths(apiDeps);
  if (paths.mode === "local") apiDeps.replay ??= new ReplayQueue();
  const staticDir = resolveStaticDir(deps?.staticDir);

  const server = createServer((req, res) => {
    void (async () => {
      try {
        const rawReqUrl = req.url ?? "/";
        if (rawReqUrl.startsWith("/artifacts/")) {
          const rawWithoutQuery = rawReqUrl.split("?")[0] ?? rawReqUrl;
          let decodedRaw: string;
          try {
            decodedRaw = decodeURIComponent(rawWithoutQuery);
          } catch {
            sendTextError(res, 400, "Malformed artifact URL");
            return;
          }
          if (decodedRaw.includes("\0")) {
            sendTextError(res, 400, "Invalid path");
            return;
          }
          const segments = decodedRaw.slice("/artifacts/".length).split(/[\\/]/);
          if (segments.some((seg) => seg === ".." || seg.toLowerCase() === ".auth")) {
            sendTextError(res, 403, "Forbidden path");
            return;
          }
        }

        const urlObj = new URL(rawReqUrl, "http://127.0.0.1");
        const pathname = urlObj.pathname;

        if (pathname.startsWith("/api/")) {
          await handleApiRequest(req, res, apiDeps);
          return;
        }

        if (pathname.startsWith("/artifacts/")) {
          let decodedRel: string;
          try {
            decodedRel = decodeURIComponent(pathname.slice("/artifacts/".length));
          } catch {
            sendTextError(res, 400, "Malformed artifact URL");
            return;
          }
          serveSafeFile(req, res, paths.resultsDir, decodedRel, ALLOWED_ARTIFACT_EXTENSIONS);
          return;
        }

        let staticRel = pathname === "/" ? "index.html" : pathname.slice(1);
        try {
          staticRel = decodeURIComponent(staticRel);
        } catch {
          sendTextError(res, 400, "Malformed URL");
          return;
        }

        if (!existsSync(join(staticDir, staticRel)) && !staticRel.includes(".")) {
          staticRel = "index.html";
        }
        serveSafeFile(req, res, staticDir, staticRel);
      } catch (err) {
        if (!res.headersSent) {
          const msg = err instanceof Error ? err.message : String(err);
          sendTextError(res, 500, msg);
        }
      }
    })();
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (err: Error) => {
      server.off("listening", onListening);
      rejectListen(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolveListen();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(config.serve.port, config.serve.host);
  });

  const addr = server.address() as AddressInfo | null;
  const boundPort = addr?.port ?? config.serve.port;
  const hostForUrl = config.serve.host === "0.0.0.0" ? "127.0.0.1" : config.serve.host;

  return {
    server,
    host: config.serve.host,
    port: boundPort,
    url: `http://${hostForUrl}:${boundPort}`,
    close: async () => {
      const idle = apiDeps.replay?.close();
      await new Promise<void>((resolveClose, rejectClose) => {
        server.close((err) => {
          if (err) {
            rejectClose(err);
            return;
          }
          resolveClose();
        });
      });
      await idle;
    },
  };
}
