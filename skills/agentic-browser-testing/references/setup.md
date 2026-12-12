# Agentic Browser Test Setup

Concrete setup for running a goal-driven browser agent through the Playwright CLI that the
AI Tester plugin provides, plus the bounded host-adapter configuration referenced from
SKILL.md.

## 1. Use the Playwright CLI the plugin provides

There is no browser server to install or register. Installing the `ai-tester` DSH plugin
brings a pinned Playwright: its CLI, its Chromium build, and the official `playwright-cli`
skill. The agent drives the browser by running CLI commands through the plugin's launcher:

```text
"<node>" "<plugin>/dist/plugins/dsh-ai-tester/playwright-cli.js" --run <run-id> --role <role> <command> [args]
```

The exact prefix on this machine is printed in the "本机 Runtime 与约定" block of every AI
Tester skill, and the rules that override the upstream examples sit at the top of the
`playwright-cli` skill. Each `--run` + `--role` pair gets:

- **A private browser.** Visible by default, non-persistent Chromium from the project's
  `browser_executable_path` or the build installed for the plugin's Playwright version.
  The workbench saves the headless switch in the local project config. Only new sessions use it.
  A missing browser is an error.
- **A private configuration.** Browser, launch options and output directory come from a
  per-task config. Global Playwright CLI configuration and browser-selection environment
  variables are removed before the command runs, so the agent cannot swap the browser,
  profile or launch options from the environment.
- **A bounded surface.** `attach`, the `open` flags `--browser` / `--profile` /
  `--persistent` / `--headed` / `--headless` / `--device` / `--mobile` / `--config`, the storage commands
  (`state-load`, `state-save`, `cookie-*`, `localstorage-*`, `sessionstorage-*`) and the
  workspace-wide commands (`install`, `install-browser`, `show`, `tray`, `close-all`,
  `kill-all`, `delete-data`) are rejected.
- **Disposable output.** Snapshots and screenshots land in a per-task temporary directory;
  the paths the CLI prints are absolute and can be read directly. Raw exploration output
  never goes into the project, a case package, a report or the knowledge base.
- **An idle timeout.** A session with no command for 5 minutes is closed. Always finish
  with `close` for your own `--run` and `--role`, whether the goal passed or failed.

Core commands the agent uses (all snapshot/ref based):

| Command | Purpose |
|---------|---------|
| `open <url>` | Start the session's browser on the seeded entry URL |
| `snapshot` | Capture the accessibility tree (role / ref / accessible name) |
| `click <ref>` | Click an element by its `ref` from the latest snapshot |
| `fill <ref> <text>` | Fill a field by `ref` (`type` sends the text keystroke by keystroke) |
| `find <text>` | Search the current snapshot for text and return matching nodes with context |
| `requests`, `request <n>` | List network requests since the page loaded, then show one in full |

There is no sleep command: `click` and `fill` wait for the element to be actionable, and a
changed page is read with a fresh `snapshot`. If a flow depends on a breakpoint, set the
viewport explicitly with `resize <w> <h>` at the start of the run.

`screenshot` exists but is for human-readable evidence/debugging only — never as the
assertion input.

## 2. The goal prompt (the whole point — no script)

The agent receives a natural-language goal plus an **explicit success assertion**. It
explores via `snapshot` and decides its own clicks. There is no `page.goto`,
no `page.locator`, no `data-testid` hunting.

```text
GOAL: Complete a guest checkout for one in-stock item and reach the order
      confirmation page.

START: open {{SEEDED_URL}}/products/seed-sku-001  (seeded, in stock)

RULES:
- Read the page snapshot to find controls; act by ref from the latest snapshot.
- Run every browser command through the AI Tester launcher with this task's
  --run and --role, and finish with close.
- Bounded to {{MAX_STEPS}} browser commands. If you cannot progress, FAIL — do not loop.
- Do NOT invent data; use the seeded fixture values only.

SUCCESS (all must hold — assert against the final snapshot, not a screenshot):
- URL matches /order/confirmation/.+
- Snapshot contains text "Order confirmed" AND an order number matching /#\d{6,}/
NEGATIVE (forbidden state — fail fast if seen):
- Still on a URL matching /checkout|/cart  → FAIL
- Snapshot contains role="alert" with "payment failed" → FAIL

OUTPUT: observations, evidence references (snapshot paths, request numbers), and whether
the exploration is complete. The host adapter records the actual step count and run identity.
A separate oracle decides pass/fail.
```

The harness, not this prompt or the model, must execute the success and forbidden-state checks.
See [gate-contract.md](gate-contract.md).

## 3. Host-adapter contract

The following is an illustrative adapter configuration, not a supplied runner. Connect each
field to a supported setting in your installed host, enforce step/time/token limits in code,
and fail as blocked if the adapter or model is unavailable:

```jsonc
// agent-run.config.json
{
  "model": "claude-haiku-4-5-20251001",  // PINNED id, not "latest"
  "temperature": 0,                        // only if the selected model supports this parameter
  "maxSteps": 18,                          // step budget — hard cap, fail past it
  "maxTokens": 120000,                     // token budget guardrail
  "timeoutMs": 120000,                     // wall-clock cap enforced by the host
  "seed": "checkout-seed-001",             // seeded fixture / DB reset key
  "promptCache": true                      // cache the static goal + tool defs
}
```

Repeatability controls:

1. **Pinned model and supported sampling settings** — reduce variability; they do not guarantee the same trajectory.
2. **Seeded data + DB reset** before each run — the app stops being a variable.
3. **Bounded step budget** — caps non-determinism and cost; a runaway is a failure, not a retry.
4. **Explicit pass/fail assertion** — a true/false oracle, not "no error."
5. **Snapshot-based assertion** — assert against the accessibility tree, never pixels.

What NOT to do: bumping temperature for "smarter" exploration, `retry-until-pass`,
sleep-and-recheck loops, or screenshot-diff assertions. Those mask flakiness instead of
removing it.

## 4. Cost and latency controls

Compare observed latency and cost with a scripted test. Control unnecessary work with
budgets and a scoped entry point:

| Lever | How |
|-------|-----|
| Step budget | `maxSteps` low and enforced; a step is an LLM round-trip — the main cost driver |
| Model tiering | Choose an available model using measured task accuracy, cost and latency |
| Prompt caching | Cache the static system prompt, tool schemas, and goal — they repeat every run |
| Scope | One narrow goal per run; start at a **seeded entry point** deep-linked past login instead of re-driving login each time |
| Snapshot over screenshot | Use semantic controls where available; measure payload sizes on the actual page |

Backwards moves to avoid: "use a bigger model for every step," "raise max steps,"
"screenshot every step." Those raise cost and latency without buying reliability.
