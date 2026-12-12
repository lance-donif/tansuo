import { choice, expect, host, test } from "@anomaly/tear/mbt";
import { nextInput } from "../../src/core/flow.ts";

type Act = { op: "select" | "question" | "new-turn"; chat: number };
type Chat = { used: number; history: string[] };
const chats = (): Chat[] => [0, 1].map(() => ({ used: 0, history: [] }));
const dialog = host<Chat[], Act, string, string[][]>({
  clock: "virtual",
  open: chats,
  act(app, action) {
    const { chat, op } = action;
    const session = app[chat];
    if (op === "new-turn") {
      session.used = 0;
      return "";
    }
    const first = chat + "-first";
    const answer = nextInput(op === "select" ? { kind: "choice", options: [first, "other"] }
      : { kind: "question" }, Array.from({ length: 12 }, (_,i) => "preset-" + i), session.used);
    session.history.push(answer);
    if (op === "question") session.used++;
    return answer;
  },
  observe: app => app.map(c => c.history),
  close() {},
});

export default test<Act, Chat[], { dialog: typeof dialog }>({
  id: "chat-first-choice-and-scripted-answer",
  maxSteps: 12,
  hosts: { dialog },
  state: chats,
  choices: () => [0, 1].flatMap(chat => (["select", "question", "new-turn"] as const)
    .map(op => choice<Act>({ op, chat }))),
  act(w, action) {
    const { chat, op } = action;
    const model = w.state[chat];
    if (op === "new-turn") model.used = 0;
    else model.history.push(op === "select" ? chat + "-first" : "preset-" + model.used++);
    w.hosts.dialog.send(action);
  },
  check(w) {
    expect(w.snapshots.dialog, "independent-dialogues").toEqual(w.state.map(c => [...c.history]));
  },
});
