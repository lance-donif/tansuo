import { fork } from "node:child_process";
import { realpathSync } from "node:fs";

type Result = { kind: "success" | "error"; text: string };
interface Invocation {
  agent: { session: object };
  rawInput: string;
}

export interface WorkbenchScope {
  workingDirectory: {
    get(session: object): string;
    host?(session: object): unknown;
  };
  commands: {
    register(command: {
      name: string;
      description: string;
      handler(input: Invocation): Promise<Result>;
    }): () => void;
  };
  effect(init: () => () => void | Promise<void>): void;
}

// Each workspace owns its cwd, Playwright workers and replay queue. Never chdir the DSH host.
function start(cwd: string, remove: () => void) {
  const child = fork(new URL("../../web/workspace.js", import.meta.url), [], {
    cwd, execArgv: [], stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const closed = new Promise<void>(resolve => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });
  const url = new Promise<string>((resolve, reject) => {
    child.once("message", value => {
      if (typeof value === "string") resolve(value);
      else reject(new Error("工作台未能启动，请检查本机项目配置。"));
    });
    child.once("error", reject);
    void closed.then(() => {
      remove();
      reject(new Error("工作台已退出，请检查本机项目配置。"));
    });
  });
  return { url, close: async () => {
    if (child.connected) child.disconnect();
    await closed;
  } };
}

export function registerWorkbench(scope: WorkbenchScope): void {
  const instances = new Map<string, ReturnType<typeof start>>();
  scope.effect(() => async () => {
    await Promise.all([...instances.values()].map(instance => instance.close()));
  });
  scope.effect(() => scope.commands.register({
    name: "aitest",
    description: "打开当前本地工作区的 AI 测试工作台",
    async handler({agent, rawInput}) {
      if (rawInput.trim()) return {kind:"error", text:"请直接输入 /aitest"};
      if (scope.workingDirectory.host?.(agent.session)) {
        return {kind:"error", text:"测试工作台仅支持本机工作区。"};
      }
      try {
        const cwd = realpathSync(scope.workingDirectory.get(agent.session));
        let instance = instances.get(cwd);
        if (!instance) {
          instance = start(cwd, () => instances.delete(cwd));
          instances.set(cwd, instance);
        }
        return {kind:"success", text:"AI 测试工作台 " + await instance.url};
      } catch {
        return {kind:"error", text:"工作台启动失败，请检查工作区目录和 aitest.config.yaml。"};
      }
    },
  }));
}
