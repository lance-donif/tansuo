import { existsSync } from "node:fs";
import { createDefaultConfig, loadConfig } from "../core/config.ts";
import { startServeServer } from "./server.ts";

// Private entry point for the DSH command. The IPC channel owns this server's lifetime.
async function main() {
  const config = existsSync("aitest.config.yaml") ? loadConfig() : createDefaultConfig();
  const handle = await startServeServer({ ...config, serve: {host:"127.0.0.1", port:0} });
  if (!process.connected) return handle.close();
  process.once("disconnect", () => void handle.close());
  process.send!(handle.url);
}

void main().catch(() => {
  if (process.connected) process.disconnect();
  process.exitCode = 1;
});
