import { spawn } from "node:child_process";
import { client, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import { nodeToAcpStream } from "./stream.js";
import type { AgentNodeProfile } from "../types.js";

export interface AcpPromptOptions {
  profile: AgentNodeProfile;
  prompt: string;
  cwd: string;
  signal?: AbortSignal;
  onChunk?: (text: string) => void;
}

export interface AcpPromptResult {
  output: string;
  stopReason: string;
}

/**
 * Spawns an ACP-compatible agent in a child process over stdio NDJSON,
 * initializes the connection, opens a session, sends the prompt, and
 * collects streamed text chunks until the turn completes.
 */
export async function runAcpAgentPrompt(options: AcpPromptOptions): Promise<AcpPromptResult> {
  const { profile, prompt, cwd, signal, onChunk } = options;
  if (!profile.command) {
    throw new Error(`ACP node "${profile.name}" is missing a command.`);
  }

  const child = spawn(profile.command, profile.args ?? [], {
    cwd: profile.cwd ?? cwd,
    env: { ...process.env, ...profile.env },
    stdio: ["pipe", "pipe", "pipe"],
    shell: process.platform === "win32",
  });

  let stderrBuffer = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderrBuffer += chunk.toString("utf8");
  });

  const abortHandler = () => {
    if (!child.killed) {
      child.kill();
    }
  };
  signal?.addEventListener("abort", abortHandler, { once: true });

  const chunks: string[] = [];

  try {
    if (!child.stdin || !child.stdout) {
      throw new Error(`Failed to open stdio pipes for ACP node "${profile.name}".`);
    }

    const stream = nodeToAcpStream(child.stdin, child.stdout);

    const app = client()
      .onNotification("session/update", (ctx) => {
        const update = ctx.params.update;
        if (
          update.sessionUpdate === "agent_message_chunk" &&
          update.content?.type === "text"
        ) {
          chunks.push(update.content.text);
          onChunk?.(update.content.text);
        }
      })
      .onRequest("session/request_permission", async (ctx) => {
        const options = ctx.params.options ?? [];
        const firstAllow =
          options.find((opt) => opt.kind === "allow_always" || opt.kind === "allow_once") ??
          options[0];

        if (!firstAllow) {
          return { outcome: { outcome: "cancelled" } };
        }
        return {
          outcome: {
            outcome: "selected",
            optionId: firstAllow.optionId,
          },
        };
      });

    const result = await app.connectWith(stream, async (ctx) => {
      await ctx.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: {
          name: "acp-orchestrator-master",
          version: "0.1.0",
        },
        clientCapabilities: {},
      });

      const session = await ctx.request("session/new", {
        cwd: profile.cwd ?? cwd,
        mcpServers: [],
      });

      const promptRes = await ctx.request("session/prompt", {
        sessionId: session.sessionId,
        prompt: [{ type: "text", text: prompt }],
      });

      return {
        output: chunks.join(""),
        stopReason: promptRes.stopReason ?? "end_turn",
      };
    });

    return result;
  } catch (err) {
    const details = stderrBuffer.trim() ? `\nStderr: ${stderrBuffer.trim()}` : "";
    throw new Error(
      `ACP agent "${profile.name}" failed: ${err instanceof Error ? err.message : String(err)}${details}`,
    );
  } finally {
    signal?.removeEventListener("abort", abortHandler);
    if (!child.killed) {
      child.kill();
    }
  }
}
