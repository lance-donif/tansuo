import { createUserMessage, type UserMessage } from "@deepseek-ai/dsh-llm";

declare module "@deepseek-ai/dsh-llm" {
  interface MessageSourceMap {
    "plugin:ai-tester": {
      kind: "plugin:ai-tester";
      form: "snapshot";
      sections: { name: string; text: string }[];
    };
  }
}

export const SKILL_MARKER = "<!-- ai-tester:local-workflow -->";
type Session = object;
type Message = {
  role: string;
  source: { kind: string };
  content: readonly { type: string; text?: string }[];
  isError?: boolean;
};
type Event =
  | { type: "tool/result"; data: {message: Message} }
  | { type: "workspace-root/change" | "turn/start" | "turn/end" }
  | { type: "compaction/end"; data: {error?: string} }
  | { type: "request/context"; data: {provider: string; model: string} };
type Decision = {kind:"reject"} | {kind:"enter"; messages:readonly Message[]};
interface Step {
  agent: {session: Session};
  modelSelection: {provider: string; model: string};
  signal: AbortSignal;
}
export interface ContextScope {
  on(event: "session/event", listener: (session:Session, event:Event) => void): void;
  on(event: "agent/pre-step", listener: (step:Step, next:()=>Promise<Decision>) => Promise<Decision>,
    options: {prepend:boolean}): void;
  tokenMeter: {
    contextPressure(session:Session): {contextWindow?:number; pressureTokens?:number};
    measure(session:Session): {totalTokens:number};
    estimateMessage(message:Message): number;
  };
}

// Leave the host room for tool schemas, output, and its own compaction policy.
// This caps one serialized CLI result in bytes, not the model's token count.
export function pageBudget(window: number | undefined, used: number): number {
  if (!Number.isFinite(used) || used < 0) return 0;
  const capacity = window && Number.isSafeInteger(window) && window > 0 ? window : 128_000;
  if (used * 100 >= capacity * 70) return 0;
  if (used * 100 >= capacity * 55) return 2048;
  return capacity >= 1_000_000 ? 16384 : capacity >= 256_000 ? 8192 : 4096;
}

function isTesterSkill(message: Message): boolean {
  if (message.isError || (message.role !== "tool" && message.source.kind !== "skill-invocation")) return false;
  const first = message.content[0];
  return first?.type === "text" && first.text?.startsWith("<skill_content ") === true &&
    first.text.slice(0, 1024).includes(SKILL_MARKER);
}

function isContinuation(messages: readonly Message[]): boolean {
  const inputs = messages.filter(m => m.source.kind === "user");
  if (inputs.length !== 1 || inputs[0].content.length !== 1) return false;
  const text = inputs[0].content[0].text?.trim();
  return !!text && /^(?:继续(?:测试|执行|上一轮测试)?|接着测|continue|resume)[。.!！]?$/i.test(text);
}

type TaskState = {last?: number; resume?: "compact" | "continue"};

function reminder(bytes: number, resume: TaskState["resume"]): UserMessage {
  const text = [
    resume === "compact" ? "上下文已压缩。" : "",
    resume ? "先核对本轮目标和 meta/test-plan.md 的进度、游标及证据，沿用已有任务 ID，勿重复提交。只按用户授权继续。" : "",
    bytes ? "执行测试时，探索后按授权范围归档、校验、回放。修复后先单例复测，按 summary.json 区分已通过、失败和未执行。" : "",
    bytes ? `测试资料每次最多 ${bytes} 字节。用 aitest context <project> ${bytes} [cursor] 分页读取需求，每批写回本地进度。只加载当前步骤所需技能。`
      : "上下文余量不足。先保存当前节点、下一游标、未完成项、运行 ID 和证据路径到 meta/test-plan.md。暂停大段读取，交由宿主压缩。",
  ].filter(Boolean).join("\n");
  return createUserMessage({
    content: [{type:"text", text}],
    source: {kind:"plugin:ai-tester", form:"snapshot", sections:[{name:"ai-tester", text}]},
  });
}

export function registerContext(scope: ContextScope): void {
  const active = new WeakMap<Session, TaskState>();
  const previous = new WeakSet<Session>();
  const routes = new WeakMap<Session, Step["modelSelection"]>();
  scope.on("session/event", (session,event) => {
    switch (event.type) {
      case "turn/end":
        if (active.has(session)) previous.add(session);
        else previous.delete(session);
        active.delete(session);
        break;
      case "workspace-root/change":
        previous.delete(session);
        routes.delete(session);
        active.delete(session);
        break;
      case "turn/start":
        active.delete(session);
        break;
      case "request/context":
        routes.set(session, {provider:event.data.provider, model:event.data.model});
        break;
      case "tool/result":
        if (!active.has(session) && isTesterSkill(event.data.message)) active.set(session,{});
        break;
      case "compaction/end": {
        const state = active.get(session);
        if (state && event.data.error === undefined) state.resume = "compact";
        break;
      }
    }
  });

  scope.on("agent/pre-step", async ({agent, signal, modelSelection}, next) => {
    const decision = await next();
    if (decision.kind === "reject" || signal.aborted) return decision;
    const {session} = agent;
    if (!active.has(session)) {
      if (decision.messages.some(isTesterSkill)) active.set(session,{});
      else if (previous.has(session) && isContinuation(decision.messages)) active.set(session,{resume:"continue"});
    }
    previous.delete(session);
    const state = active.get(session);
    if (!state) return decision;
    const meter = scope.tokenMeter;
    const route = routes.get(session);
    const sameRoute = route?.provider === modelSelection.provider && route.model === modelSelection.model;
    const capacity = sameRoute ? meter.contextPressure(session).contextWindow : undefined;
    const pending = decision.messages.reduce((sum,m) => sum + meter.estimateMessage(m),0);
    const used = meter.measure(session).totalTokens + pending;
    const bytes = pageBudget(capacity,used);
    if (state.last === bytes && !state.resume) return decision;
    const note = reminder(bytes,state.resume);
    if (used + meter.estimateMessage(note) + 512 >= (capacity ?? 128_000)) return decision;
    state.last = bytes;
    state.resume = undefined;
    return {...decision, messages:[...decision.messages,note]};
  }, {prepend:true});
}
