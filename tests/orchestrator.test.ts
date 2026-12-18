import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { client, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import { nodeToAcpStream } from "../src/acp/stream.js";
import { MasterOrchestrator } from "../src/orchestrator/master.js";
import type { OrchestratorConfig } from "../src/types.js";

describe("MasterOrchestrator", () => {
  const testConfig: OrchestratorConfig = {
    master: {
      name: "test-master",
      mode: "builtin",
    },
    slaves: [
      {
        name: "alpha",
        mode: "shell",
        shellVisibility: "headless",
      },
      {
        name: "beta",
        mode: "shell",
        shellVisibility: "headless",
      },
    ],
    defaultShellVisibility: "headless",
    maxConcurrency: 2,
  };

  it("plans explicit @slave directives and executes them in separate shells", async () => {
    const orchestrator = new MasterOrchestrator(testConfig);
    const goal = [
      "@alpha: Write-Output 'hello-from-alpha'",
      "@beta: Write-Output 'hello-from-beta'",
    ].join("\n");

    const summary = await orchestrator.executeGoal(goal, process.cwd());
    expect(summary).toContain("hello-from-alpha");
    expect(summary).toContain("hello-from-beta");
    expect(summary).toContain("alpha | completed");
    expect(summary).toContain("beta | completed");
  });

  it("serves ACP initialize, session/new, and session/prompt over stdio", async () => {
    const cliPath = resolve(process.cwd(), "dist/cli.js");
    const child = spawn(process.execPath, [cliPath, "--acp"], {
      stdio: ["pipe", "pipe", "pipe"],
    });

    try {
      const stream = nodeToAcpStream(child.stdin!, child.stdout!);
      const updates: string[] = [];

      const app = client().onNotification("session/update", (ctx) => {
        if (
          ctx.params.update.sessionUpdate === "agent_message_chunk" &&
          ctx.params.update.content?.type === "text"
        ) {
          updates.push(ctx.params.update.content.text);
        }
      });

      const stopReason = await app.connectWith(stream, async (ctx) => {
        const init = await ctx.request("initialize", {
          protocolVersion: PROTOCOL_VERSION,
          clientInfo: { name: "vitest-acp-client", version: "0.1.0" },
          clientCapabilities: {},
        });
        expect(init.agentInfo?.name).toBe("acp-orchestrator");

        const session = await ctx.request("session/new", {
          cwd: process.cwd(),
          mcpServers: [],
        });
        expect(session.sessionId).toBeTruthy();

        const promptRes = await ctx.request("session/prompt", {
          sessionId: session.sessionId,
          prompt: [{ type: "text", text: "Write-Output 'acp-roundtrip-ok'" }],
        });
        return promptRes.stopReason;
      });

      expect(stopReason).toBe("end_turn");
      expect(updates.join("")).toContain("acp-roundtrip-ok");
    } finally {
      if (!child.killed) {
        child.kill();
      }
    }
  }, 15000);
});
