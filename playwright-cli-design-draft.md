# Playwright CLI for AI Tester

* **Author:** Lance
* **Status:** Draft
* **Date:** 2026-12-11

--------------------------------------------------------------------------------

## Overview

Installing the AI Tester plugin for DeepSeek Harness (DSH) should give the agent Microsoft's Playwright CLI and its matching official skill. The agent uses them to explore an authorized test site and turn observations into test cases. Once written, those cases still run through `aitest` and `@playwright/test`, without an agent or the exploration CLI.

## The Problem

The plugin currently starts a separate Playwright MCP server for browser exploration. Changing the commands in the instructions is not enough. An agent working in another project must be able to find and run the CLI and load the skill from the installed plugin. The CLI also needs a browser. Shipping the first two does not mean the plugin should install the third.

## Goals

- **One plugin installation.** From a separate project with no global Playwright CLI or separately installed skill, the agent can load the official skill and its references and run the version it describes.
- **Use the browser already available on the machine.** Start the configured Chromium or the Chromium already installed for the pinned Playwright version. If an explicit configured path is invalid, report that path. If the pinned executable is missing, report the prerequisite and do not download a browser from the plugin.
- **Keep the observations needed to write tests.** Use page snapshots to locate controls, inspect selected test requests and responses, and measure the time from submitting an action to its visible completion. When comparing two test roles, use separate temporary sessions and verify the signed-in identity in each. Keep only test evidence that does not expose credentials or session tokens.
- **Replace only browser exploration.** Remove the plugin's Playwright MCP registration and instructions. The `.auth/` pool still uses the Node Playwright API, and deterministic tests and offline `aitest doctor` do not need the exploration CLI or skill. The numbered rollout in [the auth-pool design](./docs/designs/auth-pool-and-setup-reuse.md) remains in place. The exploration replacement belongs in Phase 3.

## Non-Goals

- Do not bundle or install Chromium as part of the DSH plugin, or add a second browser automation dependency.
- Do not reuse a personal browser profile or the replay runner's `.auth/` snapshots for exploration. Do not include raw login captures or browser state in case packages, reports, or the shared knowledge base.
- Do not retain Playwright MCP as a fallback, change replay contracts, or publish the plugin as part of this design.

## Open Questions

Loading the interactive CLI and matching skill from a clean DSH profile and launching Chromium from a separate project still require verification.

## Critical User Journeys (CUJs)

### CUJ 1: Explore from a newly installed plugin

* **Given:** A tester has DSH, an available Chromium, and an authorized test project. They have not installed the CLI or skill separately.
* **When:** They install the AI Tester plugin and start exploring from the test project.
* **Then:** The agent loads the bundled skill, takes a page snapshot, and matches a selected synthetic request to its response. If Chromium is missing, the agent reports the prerequisite. It does not start a download.

### CUJ 2: Replay a case offline

* **Given:** The offline executor has its existing Playwright Test runtime and a written test case, but no DSH host or separately installed exploration tools.
* **When:** The executor runs the case or `aitest doctor`.
* **Then:** Login prewarming, replay, and the self-check follow the same paths as before. They never invoke the interactive CLI.

## Technical Plan (Architecture)

### Resolve the command and skill from the same installation

Reuse `@playwright/test@1.65.2`, which AI Tester already installs. Its `playwright` executable accepts the `cli` subcommand. The matching `playwright-core@1.65.2` contains the official `playwright-cli` skill and its reference files. There is no second Playwright dependency and no need to copy the upstream skill into this repository.

In `plugins/dsh-ai-tester/index.ts`, resolve the `playwright` executable declared by `@playwright/test/package.json` relative to the installed dependency. Follow the same dependency chain (`@playwright/test` → `playwright` → `playwright-core`) to locate `lib/tools/skills/playwright-cli/SKILL.md`. Resolve these paths from the plugin module, not the consumer project's working directory or `PATH`. The existing DSH skill provider lists `playwright-cli` and points its resource directory at the installed skill directory, so links to its reference files resolve without a separate installation.

Both `ai-tester` and the loaded `playwright-cli` skill advertise the same shell-quoted prefix, `<absolute Node executable> <absolute installed launcher>`. Build the launcher from `plugins/dsh-ai-tester/playwright-cli.ts` into `dist/plugins/dsh-ai-tester/playwright-cli.js`. It performs the preflight below and invokes `node <absolute Playwright entry> cli` with an argument array and the consumer workspace as its working directory. The provider prepends these invocation rules to the official skill body and directs DSH to use the launcher wherever the examples use `playwright-cli`. Omit the upstream installation section from the skill body served to DSH. Keep the upstream dependency files and relative references intact, and record their source and license in the skill inventory. Remove the `@playwright/mcp` dependency, the plugin's server registration, and the superseded exploration instructions together.

### Launch a fresh browser session

The plugin owns one browser preflight invoked from the consumer shell. It reads `browser_executable_path` through the existing config loader with the consumer project as the working directory. A relative configured path is resolved against that workspace. If no path is configured, the preflight calls `chromium.executablePath()` from the installed pinned Playwright. It checks that the selected executable exists before opening the browser. An explicit invalid path is an error with that path in the diagnostic. A missing pinned executable is an exploration error with no download or silent fallback.

The preflight creates a private task directory and a JSON file with this shape, using absolute paths resolved from the consumer workspace and the task directory.

```json
{
  "browser": {
    "browserName": "chromium",
    "isolated": true,
    "launchOptions": {
      "headless": true,
      "executablePath": "<existing-absolute-chromium-path>"
    }
  },
  "outputDir": "<absolute-task-output-directory>"
}
```

For each CLI child, the launcher removes inherited `PLAYWRIGHT_MCP_*` settings and other Playwright automation overrides read by the pinned CLI. It sets `PWTEST_CLI_GLOBAL_CONFIG` to an empty directory inside the task directory and `PWTEST_DAEMON_SESSION_DIR` to a private daemon directory for that task. This preserves the same CLI session registry across commands and keeps the host's registry and settings intact. The launcher supplies the generated config on `open` and rejects caller-supplied launch flags that change the config, connect to a remote or existing browser, or load a profile or extension. The installed-path test injects synthetic loopback endpoints and profile values through global config and inherited settings. A valid launch uses the intended local Chromium. An invalid launch exits with a diagnostic. Neither makes a connection to an injected endpoint or reuses an injected profile.

The agent supplies a fresh run ID and role on each launcher call. The launcher derives a short session name from the canonical consumer workspace path, the run ID, and the role. It passes that name on every CLI call, including `close`. A shell invocation uses the advertised prefix with `--run <run-id> --role <role> open <url>`. The launcher generates the equivalent pinned CLI arguments below.

```text
-s=<session> open --config=<absolute-task-config.json> --idle-timeout=300000 <url>
```

Subsequent commands use the same workspace, run ID, and role, for example `<launcher-prefix> --run <run-id> --role <role> snapshot` and `<launcher-prefix> --run <run-id> --role <role> close`. A/B checks use separate nonpersistent sessions and verify the signed-in identity in each. The concurrent acceptance check starts the same run and role labels in two workspaces with no `.playwright` directories and verifies that closing either session leaves the other running.

Use the CLI's automatic outputs or absolute explicit filenames within the task output directory. The launcher rejects explicit filenames outside that directory and relative explicit filenames. Test both automatic and explicit output and verify that the consumer workspace stays free of exploration artifacts. Close each owned session at completion or on handled failure, then remove its temporary output. For an abandoned session, the finite idle timeout closes the browser. Replay `.auth/` snapshots are never loaded into exploration.

### Turn observations into cases, not replay state

After `aitest sync` and `aitest kb-search`, use `snapshot` and current element references to explore uncovered behavior. For explicitly synthetic fixture data, use `requests` to find the selected request ID and `request-body` and `response-body` to confirm the test payload and response. For a real authenticated flow, retain only the route, method, status, and non-sensitive test identifiers. Use the authorized API contract for field shapes. Stop the segment if the available login method would put real credentials in shell arguments or model-visible output. Raw login bodies and storage or session captures stay out of the workflow. The skill describes the supported operating procedure and relies on the agent to follow it.

For streaming UI, measure from submission to a named completion signal in one bounded `run-code` call. Exclude CLI startup and the time between agent commands. Let `observedMs` be the elapsed time from the submitted action to that completion signal, and set the generated `timeout_ms` assertion budget to `Math.min(120000, Math.max(15000, observedMs * 2))`. Keep the completion and content assertions separate. Write the resulting YAML, Playwright spec, and any `#snippets/` into the existing locations. The exploration session is never an input to replay.

```mermaid
flowchart LR
  Plugin[Installed DSH plugin] --> Skill[Official skill and references]
  Plugin --> CLI[Pinned Playwright CLI]
  Skill --> CLI
  CLI --> Sessions[Temporary Chromium sessions]
  Sessions --> Cases[Reviewed observations become cases and snippets]
  Cases --> Run[aitest run]
  Run --> Auth[Node Playwright auth prewarm]
  Auth --> Replay[Playwright Test replay]
```

### Verify the installed path

The installed-path acceptance recipe starts by creating a fresh package directory and running `pnpm pack --pack-destination <fresh-dir>`. Record the tarball name and SHA-256. In a clean DSH profile, record the exact tested DSH version, platform, shell, local-package install and activation commands supported by that version, and the resolved plugin entry. Do not invent an install command when the tested host does not provide one.

From a separate workspace whose path contains spaces, with no global CLI or separately installed skill, load the official skill and `references/session-management.md` from the installed dependency. Verify the exact pinned CLI version, the advertised absolute command prefix, a snapshot, a synthetic request and its paired response, separate A/B identities, a completion signal, and cleanup of the task sessions and outputs. Verify that the installed plugin has no Playwright server registration. Run the same browser preflight checks for a relative configured path, an invalid explicit path, the pinned default executable, injected sentinel configuration, and a missing default with no download.

Record the automated provider result separately from the real host result. A real host or installer that is unavailable produces `not run` for this gate and remains an unmet release check. The provider test cannot substitute for loading the packed artifact in a real DSH profile.

## Detailed Implementation Plan

The numbered items in [the auth-pool design](./docs/designs/auth-pool-and-setup-reuse.md#detailed-implementation-plan) retain their numbering and deliverables. Phase 3 replaces only the exploration mechanism in item 25 and the architecture and skill references that describe it. The auth, packaging, knowledge-base, and replay contracts remain governed by the numbered design.

The current worktree already contains changes from all three phases. Preserve them and assemble the first two checkpoints in fresh directories from `HEAD`, applying only the files and hunks needed for that phase and the phases before it. Do not reset, stash, or overwrite the working tree to recreate a checkpoint. Before each checkpoint, record `git rev-parse HEAD`, the dependency and lockfile versions, the actual Chromium prerequisite, and a cumulative inventory of tracked hunks plus explicitly added files. Keep that inventory beside the phase command output. A whole-file copy of a later-phase file is not a valid earlier checkpoint. Run `pnpm run lint && pnpm run build && pnpm test` in each phase's tree and resolve failures before advancing. Record the command exit codes, lint result, build result, and named test outcomes separately for each phase.

### Phase 1: Auth cache and configuration (items 1–6)

| Files | Work and reason |
| --- | --- |
| `.gitignore`, `aitest.config.example.yaml`, `src/core/config.ts` | Keep `.auth/` out of Git and add the TTL, role-to-snippet mapping, and login URL pattern with the design's defaults and validation. |
| `src/core/auth-pool.ts` | Implement the fixed snapshot path, UTC timestamp and TTL validation, atomic capture, and separate local/session storage markers. Register the snippet hook against the resolved parent directory, bypass the entry module cache using the timestamp query, and deregister the hook in `finally`. Keep this on the Node Playwright API. |
| `tests/integration/local-run.test.ts`, `tests/unit/auth-pool.test.ts` | Apply only the `auth_ttl_ms` config-parity hunk to the former in this phase. Cover cache hits and regeneration, origin and timestamp validation, marker handling across reloads and tabs, and real snapshot writes in the latter. |

**Checkpoint:** Verify the cache and its tests in isolation. This phase does not yet claim that `aitest run` skips login. The recorded inventory must show the explicitly added auth-pool files and the exact config-parity hunk.

### Phase 2: Assign accounts, inject state, and retry (items 7–13)

| Files | Work and reason |
| --- | --- |
| `src/core/schemas.ts`, `src/core/hash.ts`, `src/core/accounts.ts` | Validate `extra_roles` and `timeout_ms`, include them in the required hashes, and map roles to distinct accounts. Keep ordinary batches parallel. Only multi-role batches use one worker. |
| `src/fixtures/assert-step.ts`, `src/fixtures/index.ts` | Apply `timeout_ms` only to asynchronous UI assertions. Hydrate the managed browser context without replacing it, keep API-only requests independent of the browser, and let `authEnv` own the trace, screenshot, and cleanup of auxiliary contexts. Merge navigation and request failures through the existing tracker methods, including when the test has no primary page. |
| `src/cli/commands/run.ts`, `src/core/packager.ts` | Prewarm per account, filter out unavailable accounts, and set `batchStartedAt` after warming. Under the `auth_snippets` gate, prioritize the login redirect over a timeout retry, keep the original account assignment on either retry, and invalidate only snapshots no newer than the batch. Classify a second login redirect as `env_error` and honor the case's calculated timeout budget. The export call passes login snippet options in this phase. Declare those optional fields on `ExportBrokenCaseOptions` here so the checkpoint compiles. Actual ZIP inclusion belongs to item 16 in Phase 3. |
| `tests/integration/local-run.test.ts`, runtime-only hunks of `tests/integration/auth-and-reuse.test.ts` | Keep the grouping, hash, and delayed UI assertion tests. Include the runtime-only scenarios below in the Phase 2 checkpoint. |

Use the shared loopback fixture and the first, third, and fourth top-level tests in `auth-and-reuse.test.ts` as the basis for the following Phase 2 cases. Omit the broken ZIP assertion and disable broken exports in that checkpoint. Record the actual test name and result for each scenario.

- **Prewarmed primary and auditor isolation with cached API-only replay.** Check separate signed-in identities, storage across reload, and API-only replay using the cached state when the configured Chromium executable is missing.
- **Auxiliary-only failure evidence.** Check that a case using `authEnv` without requesting a primary page retains its navigation, failed request, trace, and screenshot.
- **Expired sessions refresh once on their original accounts.** Produce a login redirect followed by an assertion timeout. Check that the login refresh takes precedence and the retry keeps each original account. On a second redirect, check `env_error` and confirm that no further retry runs.
- **Newer snapshot survives recovery.** Write a snapshot after the batch begins and before it requests invalidation. Check that the retry uses that snapshot and records no extra login capture.

**Checkpoint:** Verify the runtime, fixtures, and timeout behavior before adding packaging or exploration changes. Do not count a call with the new export options as proof that the ZIP contains snippets. The recorded inventory must show only the `authSnippets` and `authSnippetsDir` field declarations taken from the later packaging change.

### Phase 3: Package, find, and author cases (items 14–36 plus exploration)

| Files | Work and reason |
| --- | --- |
| `src/core/checker.ts`, `src/cli/commands/check.ts`, `src/core/snippet-dependencies.ts`, `src/core/snippets-hook.ts` | Share snippet resolution and dependency collection without importing the library. Keep `checkCase` single-file and static, lint referenced snippets separately, and preserve the clean `check --json` structure. |
| `src/core/packager.ts`, `src/cli/commands/pack.ts`, `src/core/library.ts`, `src/cli/commands/poll.ts` | Keep dependency collectors free of lint policy. Include login snippets in regular and broken packages, and also in `kb_delta/snippets/` for regular packages. Honor explicit delta precedence. Pass the login snippet map through ingestion and shared-library replay. Reject `.auth` as a complete path segment, including case variants, without blocking `.auth-form`. |
| `src/web/server.ts` | Reject `.auth` segments case-insensitively on the artifact and static-file routes. |
| `src/core/kb-sync.ts`, `src/core/kb-search.ts`, `src/cli/commands/sync.ts`, `src/cli/commands/kb-search.ts` | Build the non-archived shared case index without importing `library.ts`, merge with local cases by ID, and apply `--node` only to case hits before the result limit. |
| `tests/unit/checker.test.ts`, `tests/unit/hash.test.ts`, `tests/unit/kb-search.test.ts`, `tests/integration/pack-and-poll.test.ts`, `tests/integration/auth-and-reuse.test.ts`, `tests/integration/serve-api.test.ts` | Verify lint and hashes, local/shared case retrieval, login snippet propagation, ZIP and HTTP guards, and the five runtime journeys in item 32. Add targeted tests for the session-name collision, task-output containment, synthetic request and response correlation, missing-browser behavior, and any uncovered core branch required by the verification plan. |
| `package.json`, `pnpm-lock.yaml` | Remove the direct `@playwright/mcp` dependency and its lockfile entries. Keep `@playwright/test@1.65.2`. Set the root package's `files` allowlist to include `dist/`, `skills/`, `cordis.patch.yml`, `src/web/static/`, and `scripts/doctor-fixture/` so `pnpm pack` includes the compiled entry and runtime assets even though `dist/` is Git-ignored. The DSH install artifact is the root package, not the offline replay archive. |
| `plugins/dsh-ai-tester/index.ts` | Remove the Playwright server registration, its host types, and the Node exploration hints. Resolve the installed launcher and official skill and expose the skill through the existing Cordis provider with its resource directory. Give `ai-tester` and `playwright-cli` the same shell-quoted launcher prefix. |
| `plugins/dsh-ai-tester/playwright-cli.ts`, `tsdown.config.ts` | Build the launcher as a plugin-local entry. It resolves the pinned CLI from the installing package, performs browser preflight in the consumer workspace, and runs the CLI with the task's config, environment, session name, and output directory. It owns the session and output cleanup. |
| `skills/ai-tester/SKILL.md`, `skills/case-design/SKILL.md`, `skills/knowledge/SKILL.md` | Keep the sync/search and same-page update rules from items 25–27. Authoring uses the bundled skill for snapshots, request evidence, A/B sessions, and timing. Document the plugin invocation block before upstream examples, the exact task-local config, the finite idle timeout, and the requirement to pass the owned session on every command. Read the browser setting in the consumer workspace, distinguish a missing binary from a bad configured path, and keep temporary artifacts outside the project. Use body inspection only for synthetic data. A failure to start the CLI or browser stops exploration. There is no other exploration path. |
| `skills/agentic-browser-testing/SKILL.md`, `skills/agentic-browser-testing/references/setup.md`, `skills/agentic-browser-testing/references/graduation-and-ci.md`, `skills/playwright-automation/SKILL.md` | Remove the superseded browser commands and server setup examples. Point exploration to the bundled skill and preserve deterministic case-writing guidance. Do not enable Playwright planners or healers in the AI Tester flow. |
| `tests/unit/dsh-bundle.test.ts`, `tests/integration/dsh-playwright-cli.test.ts` | Replace the positive MCP test with discovery and installed-path checks. Resolve the exact CLI and official skill resources from the provider, and exercise the advertised command against a synthetic loopback fixture from a separate workspace with spaces in its path. Use no global CLI. Check snapshot refs, paired synthetic request and response bodies, two isolated identities, a completion signal, session cleanup, output containment, sentinel rejection, and the missing-browser case. Add the real packed-artifact acceptance recipe separately. |
| `README.md`, `plugins/README.md`, `plugins/dsh-ai-tester/README.md`, `skills/README.md`, `skills/THIRD_PARTY_LICENSES.md` | Explain the local package installation, the existing-browser prerequisite, the task-private launch configuration, and the separation from offline replay. Record the official skill's exact dependency version, source, and Apache-2.0 license. It is loaded from the dependency, not maintained as a copied skill. |
| `docs/designs/ai-tester.md`, `docs/designs/auth-pool-and-setup-reuse.md`, `docs/designs/SITEMAP.md`, `src/core/README.md`, `src/fixtures/README.md`, `src/cli/commands/README.md` | Replace the exploration mechanism in the active design text without changing the auth/replay contracts or the numbered plan. Update the index and the three engineering READMEs to match the final implementation. |

**Checkpoint:** Run the same three commands on the integrated result, including the new CLI tests, before running the release checks below. No old exploration hook or dependency is shipped alongside the CLI. The upstream Playwright distribution remains unchanged.

### Verification Plan

1. **Stage gates.** Record the actual output of `pnpm run lint && pnpm run build && pnpm test` after each phase. A build or test from a tree that already includes later phases does not count for an earlier checkpoint. Include the phase inventory, `git rev-parse HEAD`, dependency and browser prerequisites, exit codes, and named runtime-case outcomes with each record.
2. **Core branch coverage.** Use Node v24.15.0 after Phase 3 with a fresh absolute report path outside the source tree.

   ```text
   node --test --experimental-test-coverage --test-reporter=spec --test-reporter-destination=stdout --test-reporter=lcov --test-reporter-destination="$REPORT"
   ```

   Preserve the Node coverage environment in spawned Playwright Test workers. Read the merged TypeScript `SF` and `BRDA` records from that report. Do not add a second sum of child output and do not count duplicate `dist` records. Resolve inclusive line ranges against the tested revision for all of `auth-pool.ts`, `groupCasesByAccountBatch`, `checkDeterministicNode`, `lintSnippetFile`, `checkReferencedSnippets`, the `authEnv` and automatic `navTracker` fixture definitions, `attachmentEntries`, `matchesLogin`, the batch prewarm, retry, and redirect-classification blocks in `executeCasesPipeline`, and `loadCases`, `loadKbEntries`, and `searchKb`. For every source scope, count `BRDA` records in its range and the records with `taken > 0`, then report `covered / total`. Fail when a source record or expected worker execution is missing, a denominator is zero, or any scope is below 85 percent before rounding. Keep the runtime behavior assertions as separate gates from the coverage calculation.
3. **Local DSH installation.** Build the root installation artifact with `pnpm pack --pack-destination <fresh-dir>` and record its SHA-256. Install that local artifact into a clean, supported DSH profile with no global `playwright-cli`, separate official skill installation, or registered Playwright server. Record the DSH version, platform, shell, exact install and activation commands, and resolved plugin entry. Open a separate test workspace whose path contains spaces. Load the official skill and `references/session-management.md`, check the installed CLI version and absolute command prefix, and run the fixture flow against loopback. Check the snapshot, paired synthetic request and response, A/B identities, completion timing, output containment, session cleanup, sentinel rejection, and missing-browser diagnostic. Verify that the browser comes from the configured path or installed Playwright Chromium and that a missing browser produces no download. Record the automated provider result separately. If the host is unavailable, report the real-host check as `not run` and leave the release gate unmet. Do not substitute the provider unit test.
4. **Offline runtime.** After the green Phase 3 build, create the replay bundle in a fresh directory with `node scripts/build-bundle.mjs --platform win32-x64 --out <fresh-bundle-dir> --node-dir <pinned-node-dir> --browsers-dir <pinned-browser-cache> --skip-build`. Record the bundle manifest and the resolved portable Node, Chromium, and `doctor-fixture` paths. From an empty workspace, clear browser-cache and Playwright configuration overrides, deny outbound traffic while permitting loopback, and run `<bundle>/aitest.cmd doctor`. Require exit 0, the bundled Chromium check, and both `doctor-fixture` cases to pass. The expected subprocess is Playwright Test `test`, not the interactive `cli` subcommand. Optional model absence may produce a warning. If an isolated offline environment is unavailable, distinguish the local doctor result from the unmet offline gate.
5. **Delivery record.** Report the verified phase outputs, scoped branch coverage, DSH and offline results, and the files changed. Keep authentication values and raw browser artifacts out of these records.

--------------------------------------------------------------------------------

*Drafted with EGM*
