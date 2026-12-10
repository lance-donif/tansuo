import { existsSync } from "node:fs";
import { createDefaultConfig, loadConfig } from "../../core/config.ts";
import { startServeServer } from "../../web/server.ts";
import { runRunCommand } from "./run.ts";

/**
 * Executes `aitest serve`: starts the built-in HTTP server for the quality dashboard
 * and rerun dispatch (`queue/` on server, local `aitest run` in local mode).
 */
export async function runServeCommand(args: string[], configPath: string): Promise<number> {
  let hostOverride = "";
  let portOverride: number | undefined;
  let modeOverride: "local" | "server" | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--host") {
      hostOverride = args[++i] ?? "";
    } else if (arg.startsWith("--host=")) {
      hostOverride = arg.slice("--host=".length);
    } else if (arg === "--port") {
      const parsed = Number.parseInt(args[++i] ?? "", 10);
      if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
        console.error("[aitest serve] --port must be between 1 and 65535.");
        return 1;
      }
      portOverride = parsed;
    } else if (arg.startsWith("--port=")) {
      const parsed = Number.parseInt(arg.slice("--port=".length), 10);
      if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
        console.error("[aitest serve] --port must be between 1 and 65535.");
        return 1;
      }
      portOverride = parsed;
    } else if (arg === "--mode") {
      const val = args[++i];
      if (val !== "local" && val !== "server") {
        console.error('[aitest serve] --mode must be "local" or "server".');
        return 1;
      }
      modeOverride = val;
    } else if (arg.startsWith("--mode=")) {
      const val = arg.slice("--mode=".length);
      if (val !== "local" && val !== "server") {
        console.error('[aitest serve] --mode must be "local" or "server".');
        return 1;
      }
      modeOverride = val;
    } else if (arg === "--help" || arg === "-h") {
      console.log("Usage: aitest serve [--host <addr>] [--port <port>] [--mode local|server]");
      return 0;
    } else {
      console.error(`[aitest serve] Unknown option: ${arg}`);
      return 1;
    }
  }

  const config = existsSync(configPath) ? loadConfig(configPath) : createDefaultConfig();
  if (hostOverride) {
    config.serve.host = hostOverride;
  }
  if (portOverride !== undefined) {
    config.serve.port = portOverride;
  }

  const handle = await startServeServer(config, {
    mode: modeOverride,
    onLocalRerun: async (input) => {
      const runArgs: string[] = [];
      if (input.project && input.project !== "all") {
        runArgs.push("--project", input.project);
      }
      if (Array.isArray(input.case_ids) && input.case_ids.length > 0) {
        runArgs.push("--cases", input.case_ids.join(","));
      }
      runArgs.push("--run-type", "rerun", "--trigger", "manual");
      const exitCode = await runRunCommand(runArgs, configPath);
      return {
        accepted: true,
        mode: "local_callback",
        message: `Local rerun finished with exit code ${exitCode}`,
      };
    },
  });

  console.log(`[aitest serve] Listening on ${handle.url} (host=${handle.host}, port=${handle.port})`);

  await new Promise<void>((resolveStop) => {
    const shutdown = () => {
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
      void handle.close().finally(() => resolveStop());
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });

  return 0;
}
