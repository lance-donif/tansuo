import type { Locator } from "@playwright/test";
import { ask, waitForTask, type TurnOptions } from "../core/flow.ts";

interface ChatPanel {
  input: Locator;
  send: Locator;
  /** Append-only assistant messages marked complete by the application. */
  replies: Locator;
  choices: string;
  question?: string;
  timeoutMs?: number;
}

async function askUI(panel: ChatPanel, prompt: string, options?: TurnOptions): Promise<Locator> {
  let choice: Locator | undefined;
  return ask<Locator>(prompt, async input => {
    const index = await panel.replies.count();
    if (choice) {
      await choice.click();
      choice = undefined;
    } else {
      await panel.input.fill(input);
      await panel.send.click();
    }
    const reply = panel.replies.nth(index);
    await reply.waitFor({ state: "visible", timeout: panel.timeoutMs ?? 120_000 });
    const choices = reply.locator(panel.choices).filter({ visible: true });
    if (await choices.count()) {
      choice = choices.first();
      return { kind: "choice", options: [await choice.innerText() || "1"] };
    }
    if (panel.question && await reply.locator(panel.question).isVisible()) return { kind: "question" };
    return { kind: "answer", value: reply };
  }, options);
}

export const flow = { ask, askUI, waitForTask };
