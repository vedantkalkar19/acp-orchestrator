import { runAcpAgentPrompt } from "../acp/client.js";
import { runShellSlave } from "../runners/shellRunner.js";
import type {
  AgentNodeProfile,
  ExecutionPlan,
  OrchestratorConfig,
  OrchestratorEvent,
  PlannedTask,
  SlaveRunResult,
} from "../types.js";

export interface ExecuteOptions {
  signal?: AbortSignal;
  onEvent?: (event: OrchestratorEvent) => void;
}

export class MasterOrchestrator {
  constructor(private config: OrchestratorConfig) {}

  getConfig(): OrchestratorConfig {
    return this.config;
  }

  updateConfig(next: OrchestratorConfig): void {
    this.config = next;
  }

  private findSlave(name: string): AgentNodeProfile {
    return (
      this.config.slaves.find((s) => s.name === name) ??
      this.config.slaves[0]
    );
  }

  async planGoal(goal: string, cwd: string, opts?: ExecuteOptions): Promise<ExecutionPlan> {
    const defaultSlave = this.config.slaves[0];
    if (!defaultSlave) {
      throw new Error("No default slave nodes are configured.");
    }

    // Explicit @slave: directive parsing works across all master modes
    const explicitTasks = this.parseExplicitDirectives(goal);
    if (explicitTasks.length > 0) {
      return { goal, tasks: explicitTasks };
    }

    if (this.config.master.mode === "acp" && this.config.master.command) {
      opts?.onEvent?.({
        type: "log",
        message: `Asking Master ACP node "${this.config.master.name}" to plan...`,
      });

      const slaveList = this.config.slaves
        .map((s) => `- ${s.name} (mode: ${s.mode}${s.description ? `, ${s.description}` : ""})`)
        .join("\n");

      const planningPrompt = [
        `You are the Master Orchestrator node.`,
        `Available slave nodes:\n${slaveList}`,
        `\nUser goal:\n${goal}`,
        `\nRespond ONLY with valid JSON matching this schema:`,
        `{"tasks":[{"id":"t1","title":"short title","slave":"<slave-name>","prompt":"<task prompt>","dependsOn":[]}]}`,
      ].join("\n");

      const res = await runAcpAgentPrompt({
        profile: this.config.master,
        prompt: planningPrompt,
        cwd,
        signal: opts?.signal,
      });

      const parsed = this.extractPlanFromText(goal, res.output);
      if (parsed && parsed.tasks.length > 0) {
        return parsed;
      }

      opts?.onEvent?.({
        type: "log",
        message: `Master response was not structured JSON; delegating directly to "${defaultSlave.name}".`,
      });
    }

    return {
      goal,
      tasks: [
        {
          id: "t1",
          title: goal.slice(0, 60) || "Execute task",
          slave: defaultSlave.name,
          prompt: goal,
        },
      ],
    };
  }

  private parseExplicitDirectives(goal: string): PlannedTask[] {
    // Supports lines like: "@coder: implement auth"
    const lines = goal
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const tasks: PlannedTask[] = [];
    for (const line of lines) {
      const match = /^@([a-zA-Z0-9_-]+)\s*:\s*(.+)$/.exec(line);
      if (!match) continue;
      const [, slaveName, prompt] = match;
      const resolvedSlave = this.findSlave(slaveName);
      tasks.push({
        id: `t${tasks.length + 1}`,
        title: prompt.slice(0, 60),
        slave: resolvedSlave.name,
        prompt,
      });
    }
    return tasks;
  }

  private extractPlanFromText(goal: string, text: string): ExecutionPlan | null {
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
    const candidate = fenced ? fenced[1] : text;
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start === -1 || end === -1 || end <= start) {
      return null;
    }

    try {
      const raw = JSON.parse(candidate.slice(start, end + 1)) as {
        tasks?: Array<Partial<PlannedTask>>;
      };
      if (!Array.isArray(raw.tasks) || raw.tasks.length === 0) {
        return null;
      }

      const tasks: PlannedTask[] = raw.tasks.map((t, idx) => {
        const slaveProfile = this.findSlave(t.slave ?? "");
        return {
          id: t.id || `t${idx + 1}`,
          title: t.title || `Task ${idx + 1}`,
          slave: slaveProfile.name,
          prompt: t.prompt || goal,
          ...(t.cwd ? { cwd: t.cwd } : {}),
          ...(Array.isArray(t.dependsOn) ? { dependsOn: t.dependsOn } : {}),
        };
      });

      return { goal, tasks };
    } catch {
      return null;
    }
  }

  async executeGoal(goal: string, cwd: string, opts?: ExecuteOptions): Promise<string> {
    const plan = await this.planGoal(goal, cwd, opts);
    opts?.onEvent?.({ type: "plan", plan });

    const results = new Map<string, SlaveRunResult>();
    const remaining = new Map(plan.tasks.map((t) => [t.id, t]));
    const maxConcurrency = Math.max(1, this.config.maxConcurrency || 3);

    while (remaining.size > 0) {
      if (opts?.signal?.aborted) {
        break;
      }

      const ready = [...remaining.values()].filter((task) =>
        (task.dependsOn ?? []).every((depId) => results.has(depId)),
      );

      if (ready.length === 0) {
        throw new Error("Circular or unresolved task dependency detected in execution plan.");
      }

      const batch = ready.slice(0, maxConcurrency);
      for (const task of batch) {
        remaining.delete(task.id);
      }

      const batchResults = await Promise.all(
        batch.map((task) => this.runSlaveTask(task, cwd, results, opts)),
      );

      for (const res of batchResults) {
        results.set(res.taskId, res);
      }
    }

    return [...results.values()]
      .map(
        (r) =>
          `[${r.taskId} | ${r.slaveName} | ${r.status} | ${r.durationMs}ms]\n${
            r.error ? `Error: ${r.error}\n` : ""
          }${r.output.trim() || "(no output)"}`,
      )
      .join("\n\n");
  }

  private async runSlaveTask(
    task: PlannedTask,
    cwd: string,
    priorResults: Map<string, SlaveRunResult>,
    opts?: ExecuteOptions,
  ): Promise<SlaveRunResult> {
    const profile = this.findSlave(task.slave);
    const start = Date.now();
    opts?.onEvent?.({
      type: "slave_start",
      taskId: task.id,
      slave: profile.name,
      title: task.title,
    });

    const depContext = (task.dependsOn ?? [])
      .map((id) => priorResults.get(id))
      .filter((r): r is SlaveRunResult => Boolean(r))
      .map((r) => `Output from ${r.taskId} (${r.slaveName}):\n${r.output}`)
      .join("\n\n");

    const effectivePrompt = depContext
      ? `${task.prompt}\n\n--- Context from prior tasks ---\n${depContext}`
      : task.prompt;

    try {
      let output = "";
      if (profile.mode === "acp") {
        const res = await runAcpAgentPrompt({
          profile,
          prompt: effectivePrompt,
          cwd: task.cwd ?? cwd,
          signal: opts?.signal,
          onChunk: (text) => {
            opts?.onEvent?.({
              type: "slave_chunk",
              taskId: task.id,
              slave: profile.name,
              text,
            });
          },
        });
        output = res.output;
      } else {
        const visibility = profile.shellVisibility ?? this.config.defaultShellVisibility;
        const res = await runShellSlave({
          profile,
          promptOrCommand: task.prompt,
          cwd: task.cwd ?? cwd,
          visibility,
          signal: opts?.signal,
          onChunk: (text) => {
            opts?.onEvent?.({
              type: "slave_chunk",
              taskId: task.id,
              slave: profile.name,
              text,
            });
          },
        });
        output = res.output;
        if (res.exitCode !== 0) {
          throw new Error(`Exited with code ${res.exitCode}`);
        }
      }

      const result: SlaveRunResult = {
        taskId: task.id,
        slaveName: profile.name,
        status: "completed",
        output,
        durationMs: Date.now() - start,
      };
      opts?.onEvent?.({ type: "slave_done", result });
      return result;
    } catch (err) {
      const result: SlaveRunResult = {
        taskId: task.id,
        slaveName: profile.name,
        status: opts?.signal?.aborted ? "cancelled" : "failed",
        output: "",
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - start,
      };
      opts?.onEvent?.({ type: "slave_done", result });
      return result;
    }
  }
}
