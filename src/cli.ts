#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { startAcpServer } from "./acp/server.js";
import {
  createDefaultConfig,
  loadConfig,
  promptForDefaults,
  resolveConfigPath,
  saveConfig,
} from "./config.js";
import { MasterOrchestrator } from "./orchestrator/master.js";
import type { OrchestratorEvent } from "./types.js";

interface CliArgs {
  acp: boolean;
  setup: boolean;
  configPath?: string;
  prompt?: string;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { acp: false, setup: false };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--acp") {
      args.acp = true;
    } else if (token === "--setup") {
      args.setup = true;
    } else if (token === "--config" && argv[i + 1]) {
      args.configPath = argv[++i];
    } else if (token === "--prompt" && argv[i + 1]) {
      args.prompt = argv[++i];
    }
  }
  return args;
}

function printEvent(event: OrchestratorEvent): void {
  if (event.type === "log") {
    console.log(`[master] ${event.message}`);
  } else if (event.type === "plan") {
    console.log(`\n[plan] ${event.plan.tasks.length} task(s):`);
    for (const t of event.plan.tasks) {
      console.log(`  - ${t.id}: [${t.slave}] ${t.title}`);
    }
  } else if (event.type === "slave_start") {
    console.log(`\n[spawn] ${event.slave} (${event.taskId}) -> ${event.title}`);
  } else if (event.type === "slave_chunk") {
    process.stdout.write(event.text);
  } else if (event.type === "slave_done") {
    const { result } = event;
    console.log(`\n[done] ${result.slaveName} (${result.taskId}): ${result.status} (${result.durationMs}ms)`);
    if (result.error) {
      console.error(`[error] ${result.error}`);
    }
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const configPath = resolveConfigPath(args.configPath);
  let config = loadConfig(configPath);

  if (args.acp) {
    // In ACP server mode (launched by T3 Code, Orca, Herdr, etc.), never block stdin with prompts.
    const effectiveConfig = config ?? createDefaultConfig();
    const orchestrator = new MasterOrchestrator(effectiveConfig);
    await startAcpServer(orchestrator, effectiveConfig);
    return;
  }

  if (!config || args.setup) {
    config = await promptForDefaults(config);
    saveConfig(configPath, config);
    console.log(`\nSaved configuration to ${configPath}`);
  }

  const orchestrator = new MasterOrchestrator(config);

  if (args.prompt) {
    const summary = await orchestrator.executeGoal(args.prompt, process.cwd(), {
      onEvent: printEvent,
    });
    console.log(`\n=== Summary ===\n${summary}`);
    return;
  }

  console.log(`\nMaster: ${config.master.name} (${config.master.mode})`);
  console.log(`Slaves: ${config.slaves.map((s) => `${s.name}(${s.mode})`).join(", ")}`);
  console.log(`Commands: /nodes, /setup, /exit  |  Prefix with @<slave>: <task> to target a slave.\n`);

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    while (true) {
      const line = (await rl.question("orchestrator> ")).trim();
      if (!line) continue;
      if (line === "/exit" || line === "/quit") break;
      if (line === "/nodes") {
        const cur = orchestrator.getConfig();
        console.log("Master:", cur.master);
        console.log("Slaves:", cur.slaves);
        continue;
      }
      if (line === "/setup") {
        rl.pause();
        const updated = await promptForDefaults(orchestrator.getConfig());
        saveConfig(configPath, updated);
        orchestrator.updateConfig(updated);
        console.log(`Updated configuration saved to ${configPath}\n`);
        rl.resume();
        continue;
      }

      await orchestrator.executeGoal(line, process.cwd(), { onEvent: printEvent });
      console.log("");
    }
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
