import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import type { AgentNodeProfile, NodeTransportMode, OrchestratorConfig, ShellVisibility } from "./types.js";

export const DEFAULT_CONFIG_FILENAME = "orchestrator.config.json";

export function createDefaultConfig(): OrchestratorConfig {
  return {
    master: {
      name: "master-planner",
      description: "Built-in master planner & coordinator",
      mode: "builtin",
    },
    slaves: [
      {
        name: "shell-worker",
        description: "Executes shell tasks in a separate shell",
        mode: "shell",
        shellVisibility: "headless",
      },
    ],
    defaultShellVisibility: "headless",
    maxConcurrency: 3,
  };
}

export function resolveConfigPath(customPath?: string): string {
  return resolve(process.cwd(), customPath ?? DEFAULT_CONFIG_FILENAME);
}

export function loadConfig(configPath: string): OrchestratorConfig | null {
  if (!existsSync(configPath)) {
    return null;
  }
  const raw = readFileSync(configPath, "utf8");
  return JSON.parse(raw) as OrchestratorConfig;
}

export function saveConfig(configPath: string, config: OrchestratorConfig): void {
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

function parseCommandLine(input: string): { command?: string; args: string[] } {
  const parts = input.trim().match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
  if (parts.length === 0) {
    return { args: [] };
  }
  const cleaned = parts.map((p) => p.replace(/^["']|["']$/g, ""));
  return { command: cleaned[0], args: cleaned.slice(1) };
}

/**
 * Interactive setup wizard that asks the user for a Default Master Node
 * and Default Slave Nodes before commencing orchestration.
 */
export async function promptForDefaults(existing?: OrchestratorConfig | null): Promise<OrchestratorConfig> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const base = existing ?? createDefaultConfig();

  try {
    console.log("\n=== ACP Master-Slave Orchestrator Setup ===");
    console.log("Configure your Default Master Node and Default Slave Nodes before commencing.\n");

    const masterModeInput = (
      await rl.question(
        `Default Master mode [builtin / acp / shell] (default: ${base.master.mode}): `,
      )
    ).trim() as NodeTransportMode | "";

    const masterMode: NodeTransportMode =
      masterModeInput === "acp" || masterModeInput === "shell" || masterModeInput === "builtin"
        ? masterModeInput
        : base.master.mode;

    const masterName =
      (await rl.question(`Default Master name (default: ${base.master.name}): `)).trim() ||
      base.master.name;

    let masterCommand = base.master.command;
    let masterArgs = base.master.args ?? [];
    if (masterMode !== "builtin") {
      const defaultCmd = [base.master.command, ...(base.master.args ?? [])].filter(Boolean).join(" ");
      const cmdInput = (
        await rl.question(
          `Master ${masterMode.toUpperCase()} command (e.g. "claude-code-acp" or "codex-acp")${defaultCmd ? ` [${defaultCmd}]` : ""}: `,
        )
      ).trim();
      if (cmdInput) {
        const parsed = parseCommandLine(cmdInput);
        masterCommand = parsed.command;
        masterArgs = parsed.args;
      }
    }

    const master: AgentNodeProfile = {
      name: masterName,
      description: `Master orchestrator (${masterMode})`,
      mode: masterMode,
      ...(masterCommand ? { command: masterCommand, args: masterArgs } : {}),
    };

    const visInput = (
      await rl.question(
        `Default Slave shell visibility [headless / window] (default: ${base.defaultShellVisibility}): `,
      )
    ).trim() as ShellVisibility | "";
    const defaultShellVisibility: ShellVisibility =
      visInput === "window" || visInput === "headless" ? visInput : base.defaultShellVisibility;

    const slaves: AgentNodeProfile[] = [];
    console.log("\nNow add Default Slave Nodes that the Master can spawn (leave name blank to finish).");

    let index = 1;
    while (true) {
      const existingSlave = base.slaves[index - 1];
      const hint = existingSlave ? ` (default: ${existingSlave.name}, or type "done")` : "";
      const nameInput = (await rl.question(`Slave #${index} name${hint}: `)).trim();

      if (!nameInput && slaves.length > 0) {
        break;
      }
      if (nameInput.toLowerCase() === "done") {
        if (slaves.length === 0) {
          slaves.push(...base.slaves);
        }
        break;
      }

      const slaveName = nameInput || existingSlave?.name || `slave-${index}`;
      const defaultMode = existingSlave?.mode ?? "acp";
      const modeInput = (
        await rl.question(`  Mode for "${slaveName}" [acp / shell] (default: ${defaultMode}): `)
      ).trim() as NodeTransportMode | "";
      const mode: NodeTransportMode = modeInput === "shell" || modeInput === "acp" ? modeInput : defaultMode;

      const defaultCmd = [existingSlave?.command, ...(existingSlave?.args ?? [])]
        .filter(Boolean)
        .join(" ");
      const cmdInput = (
        await rl.question(
          `  Command for "${slaveName}"${mode === "shell" ? " (optional prefix, blank runs task directly)" : ""}${defaultCmd ? ` [${defaultCmd}]` : ""}: `,
        )
      ).trim();

      const parsed = cmdInput
        ? parseCommandLine(cmdInput)
        : { command: existingSlave?.command, args: existingSlave?.args ?? [] };

      const slaveVisInput = (
        await rl.question(
          `  Shell visibility for "${slaveName}" [headless / window] (default: ${defaultShellVisibility}): `,
        )
      ).trim() as ShellVisibility | "";
      const shellVisibility: ShellVisibility =
        slaveVisInput === "window" || slaveVisInput === "headless"
          ? slaveVisInput
          : defaultShellVisibility;

      slaves.push({
        name: slaveName,
        mode,
        ...(parsed.command ? { command: parsed.command, args: parsed.args } : {}),
        shellVisibility,
      });

      const addMore = (await rl.question("Add another slave node? [y/N]: ")).trim().toLowerCase();
      if (addMore !== "y" && addMore !== "yes") {
        break;
      }
      index += 1;
    }

    return {
      master,
      slaves: slaves.length > 0 ? slaves : base.slaves,
      defaultShellVisibility,
      maxConcurrency: base.maxConcurrency,
    };
  } finally {
    rl.close();
  }
}
