# Bundle Playwright CLI and its skill with AI Tester

* **Author:** Lance
* **Date:** 2026-12-11

## Overview

Installing the AI Tester plugin for DeepSeek Harness (DSH) should give the agent both Microsoft's Playwright CLI and its official `playwright-cli` skill. The agent uses them to explore authorized test pages, take snapshots, and inspect specific test requests. No global CLI, separate skill installation, or Playwright MCP registration is needed. The `.auth/` pool still prewarms sessions through the Node Playwright API, and `aitest` still replays cases with `@playwright/test` without AI or the exploration skill.

## Analysis

Seven independent reviews identified three release risks: a dependency in the checkout does not prove it is usable from an installed DSH profile; a bundled CLI does not install a browser; and snapshots and request bodies can contain secrets. Several reviewers evaluated the standalone `@playwright/cli` package. A local check found a simpler option: the existing `@playwright/test@1.65.2` distribution already provides `playwright cli` with `snapshot`, `requests`, `request-body`, and `response-body`. Its matching `playwright-core@1.65.2` package contains the official `playwright-cli/SKILL.md` and its references. This confirms command and asset availability in the checkout, not DSH installation or browser launch.

Resolve the Node executable, Playwright CLI entry, and official skill from the installed plugin and its pinned dependencies. Expose the skill and its references through the existing DSH skill provider. Give the agent the installed command prefix, `node <absolute Playwright entry> cli`, with quoting for the host shell. Keep the consumer project as the command's working directory, not as the dependency lookup location. Use the skill content from that dependency instead of copying it into the repository. Record its upstream license and provenance in the skill inventory. Keep package discovery failures distinct from browser launch failures.

Exploration should use the configured or already installed Chromium, without a first-use download. For A/B checks, use fresh, nonpersistent, explicitly named sessions, verify the signed-in identity in each, and close only the sessions created by that task. Do not load replay `.auth/` snapshots or personal profiles. Do not put credentials in shell arguments or collect raw login bodies. Use synthetic payloads for body inspection or inspect only values that can be redacted before they reach the agent. Retain only the route, status, input shape, non-sensitive test identifiers, and relevant timing. Raw browser artifacts stay outside Git, case packages, reports, and the shared knowledge base. The skill guides the agent; it is not a security sandbox.

## Goals vs. Non-Goals

* **In scope:** Replace the AI exploration entry point and its instructions; cover snapshot-based navigation, scoped request and response inspection, separate test identities, and timing from submission to an observable completion state. Keep all existing auth-pool, fixture, package, retrieval, and replay behavior required by the finalized design.
* **Out of scope:** Replace Playwright Test, change `.auth/` storage or replay contracts, add a browser downloader or a second browser dependency, attach to personal browser sessions, maintain an MCP fallback, or publish a plugin release.

## Alternatives Weighed

* **Add the standalone `@playwright/cli` package.** Its distribution includes a matching skill, but the inspected version brings a second Playwright version and browser requirement. The currently pinned dependency already exposes the required command and skill assets.
* **Install the CLI globally or run the official skill installer on each machine.** Rejected by the requester: installing the plugin must supply both. Manual installs also let the skill drift from the CLI version.
* **Keep Playwright MCP or a separate Node exploration path as a fallback.** Rejected by the project rule against compatibility paths. The project should have one way to explore pages and a separate, unchanged runtime for deterministic replay.

## Key Decisions & Staging for Next Steps

1. Preserve the existing uncommitted changes. Verify checkouts or equivalent isolated snapshots with only Phase 1 items 1–6, then Phase 2 items 7–13, then Phase 3 items 14–36 plus the CLI and skill replacement. Run `pnpm run lint && pnpm run build && pnpm test` at each checkpoint. Item 12 needs the optional broken-export argument types declared for Phase 2 to compile; validate that the ZIP actually carries the login snippets in Phase 3 item 16.
2. In Phase 3, remove `@playwright/mcp`, the DSH registration, and project guidance for the old tool. Verify the installable DSH package in a clean profile, from a separate workspace with spaces in its path, without a global CLI or manually installed skill. Check skill discovery, readable references, exact version, and a browser launch against a local test fixture. Exercise snapshot navigation, one synthetic request and response with a returned ID, A/B isolation, and app completion timing. A mocked provider test is not a real host installation check.
3. After Phase 3, enforce and report at least 85% branch coverage for the new and changed core paths named in the design, accounting for tests that spawn processes. Run `aitest doctor` offline, with loopback allowed for its test fixture. The starting worktree passed lint, build, and 131 tests; it already contained changes from all three phases, so these results are not phase checkpoints. Baseline whole-file branch coverage includes 83.08% for `checker.ts` and 81.25% for `kb-search.ts`; it is not evidence that the final coverage requirement was met.
