#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runApproveCommand } from "./commands/approve.ts";
import { runCheckCommand } from "./commands/check.ts";
import { runDoctorCommand } from "./commands/doctor.ts";
import { runGraphCommand } from "./commands/graph.ts";
import { runKbSearchCommand } from "./commands/kb-search.ts";
import { runPackCommand } from "./commands/pack.ts";
import { runPollCommand } from "./commands/poll.ts";
import { runRunCommand } from "./commands/run.ts";
import { runServeCommand } from "./commands/serve.ts";
import { runContextCommand } from "./commands/context.ts";
import { runPlanCommand } from "./commands/plan.ts";
import { runSaveCommand } from "./commands/save.ts";
import { runSyncCommand } from "./commands/sync.ts";

export type CliCommandHandler = (args: string[], configPath: string) => Promise<number>;

const COMMANDS: Readonly<Record<string, CliCommandHandler>> = {
  context: runContextCommand,
  plan: runPlanCommand,
  save: runSaveCommand,
  sync: runSyncCommand,
  "kb-search": runKbSearchCommand,
  check: runCheckCommand,
  approve: runApproveCommand,
  run: runRunCommand,
  pack: runPackCommand,
  poll: runPollCommand,
  graph: runGraphCommand,
  serve: runServeCommand,
  doctor: runDoctorCommand,
};

function printHelp(): void {
  console.log(`aitest - AI Tester CLI

Usage:
  aitest [--config <path>] <command> [options]

Global Options:
  --config <path>   Path to aitest.config.yaml (default: ./aitest.config.yaml)
  -h, --help        Show help
  -v, --version     Show version

Commands:
  context           Read one bounded requirements page (project [bytes] [cursor])
  plan              Ask the configured model for a scenario draft (project [requirement-id ...])
  save              Save a new draft and its adjacent spec under the business node
  sync              Pull shared meta/kb/ and meta/nodes.yaml read-only to local cache
  kb-search         Search local knowledge base (outputs JSON)
  check             Validate case YAML, .spec.ts AST rules, and approval hashes
  approve           Interactively review and approve case assertions (TTY required)
  run               Execute local cases or a .zip package via Playwright Test
  pack              Check, approve-verify, and pack cases into <submitter>_<ts>.zip
  poll              Process incoming packages / queue (or --full scheduled replay)
  graph             Rebuild graph.json from library/ and full run summaries
  serve             Start the quality dashboard & rerun HTTP server
  doctor            Offline environment & #snippets/ isolation self-check

Exit Codes:
  0  Success
  1  Error / validation or non-bug failure
  2  Run completed with suspected_bug failure(s)`);
}

function parseGlobalArgs(argv: string[]): {
  configPath: string;
  command: string;
  commandArgs: string[];
  showHelp: boolean;
  showVersion: boolean;
} {
  let configPath = "./aitest.config.yaml";
  let command = "";
  const commandArgs: string[] = [];
  let showHelp = false;
  let showVersion = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!command) {
      if (token === "--config") {
        const val = argv[++i];
        if (!val) {
          throw new Error("--config requires a file path.");
        }
        configPath = val;
        continue;
      }
      if (token.startsWith("--config=")) {
        const val = token.slice("--config=".length);
        if (!val) {
          throw new Error("--config requires a file path.");
        }
        configPath = val;
        continue;
      }
      if (token === "--help" || token === "-h") {
        showHelp = true;
        continue;
      }
      if (token === "--version" || token === "-v") {
        showVersion = true;
        continue;
      }
      command = token;
    } else {
      commandArgs.push(token);
    }
  }

  return {
    configPath: resolve(configPath),
    command,
    commandArgs,
    showHelp,
    showVersion,
  };
}

/**
 * Main CLI entrypoint returning a normalized process exit code (`0`, `1`, or `2`).
 */
export async function runCli(argv: string[] = process.argv.slice(2)): Promise<number> {
  try {
    const parsed = parseGlobalArgs(argv);

    if (parsed.showVersion) {
      console.log("0.1.0");
      return 0;
    }

    if (!parsed.command) {
      printHelp();
      return parsed.showHelp ? 0 : 1;
    }

    const handler = COMMANDS[parsed.command];
    if (!handler) {
      console.error(`[aitest] Unknown command "${parsed.command}". Run "aitest --help" for usage.`);
      return 1;
    }

    return await handler(parsed.commandArgs, parsed.configPath);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[aitest] Error: ${message}`);
    return 1;
  }
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const code = await runCli(process.argv.slice(2));
  process.exitCode = code;
}
