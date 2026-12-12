import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    "cli/index": "src/cli/index.ts",
    "core/snippets-hook": "src/core/snippets-hook.ts",
    "fixtures/index": "src/fixtures/index.ts",
    "web/workspace": "src/web/workspace.ts",
    "web/server": "src/web/server.ts",
    "plugins/dsh-ai-tester/index": "plugins/dsh-ai-tester/index.ts",
    "plugins/dsh-ai-tester/hive": "plugins/dsh-ai-tester/hive.ts",
    "plugins/dsh-ai-tester/playwright-cli": "plugins/dsh-ai-tester/playwright-cli.ts",
  },
  outDir: "dist",
  format: "esm",
  platform: "node",
  target: "node24",
  fixedExtension: false,
  clean: true,
  dts: false,
  shims: false,
  deps: {
    neverBundle: [
      "@deepseek-ai/dsh-llm",
      "@playwright/test",
      "playwright",
      "playwright-core",
      "onnxruntime-node",
      "exceljs",
      "yaml",
      "minisearch",
      "adm-zip",
      "ajv",
      "typescript",
    ],
  },
});
