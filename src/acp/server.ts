import { randomUUID } from "node:crypto";
import { agent, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import { nodeToAcpStream } from "./stream.js";
import type { OrchestratorConfig, OrchestratorEvent } from "../types.js";
import type { MasterOrchestrator } from "../orchestrator/master.js";

interface SessionState {
  id: string;
  cwd: string;
  abortController?: AbortController;
}

/**
 * Starts the Master Orchestrator as a standard ACP v1 Agent over stdio NDJSON.
 * Compatible with T3 Code, Orca, Herdr, Zed, and other ACP clients.
 */
export async function startAcpServer(
  orchestrator: MasterOrchestrator,
  config: OrchestratorConfig,
): Promise<void> {
  const sessions = new Map<string, SessionState>();

  const app = agent()
    .onRequest("initialize", async () => {
      return {
        protocolVersion: PROTOCOL_VERSION,
        agentInfo: {
          name: "acp-orchestrator",
          title: "ACP Master-Slave Orchestrator",
          version: "0.1.0",
        },
        agentCapabilities: {
          loadSession: false,
          promptCapabilities: {
            embeddedContext: true,
          },
        },
      };
    })
    .onRequest("session/new", async (ctx) => {
      const sessionId = randomUUID();
      sessions.set(sessionId, {
        id: sessionId,
        cwd: ctx.params.cwd || process.cwd(),
      });
      return { sessionId };
    })
    .onNotification("session/cancel", async (ctx) => {
      const session = sessions.get(ctx.params.sessionId);
      session?.abortController?.abort();
    })
    .onRequest("session/prompt", async (ctx) => {
      const session = sessions.get(ctx.params.sessionId);
      if (!session) {
        throw new Error(`Unknown session: ${ctx.params.sessionId}`);
      }

      const userText = ctx.params.prompt
        .filter((block): block is { type: "text"; text: string } => block.type === "text")
        .map((block) => block.text)
        .join("\n")
        .trim();

      const abortController = new AbortController();
      session.abortController = abortController;

      const sendChunk = async (text: string) => {
        await ctx.client.notify("session/update", {
          sessionId: session.id,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text },
          },
        });
      };

      const onEvent = (event: OrchestratorEvent) => {
        if (event.type === "log") {
          void sendChunk(`[master] ${event.message}\n`);
        } else if (event.type === "plan") {
          void ctx.client.notify("session/update", {
            sessionId: session.id,
            update: {
              sessionUpdate: "plan",
              entries: event.plan.tasks.map((t) => ({
                content: `[${t.slave}] ${t.title}`,
                priority: "medium",
                status: "pending",
              })),
            },
          });
        } else if (event.type === "slave_start") {
          void sendChunk(`\n--- Spawning slave "${event.slave}" (${event.taskId}): ${event.title} ---\n`);
        } else if (event.type === "slave_chunk") {
          void sendChunk(event.text);
        } else if (event.type === "slave_done") {
          const { result } = event;
          void sendChunk(
            `\n--- Slave "${result.slaveName}" (${result.taskId}) ${result.status} in ${result.durationMs}ms ---\n`,
          );
        }
      };

      try {
        await sendChunk(
          `Master "${config.master.name}" (${config.master.mode}) orchestrating with slaves [${config.slaves
            .map((s) => s.name)
            .join(", ")}]...\n\n`,
        );

        const summary = await orchestrator.executeGoal(userText, session.cwd, {
          signal: abortController.signal,
          onEvent,
        });

        await sendChunk(`\n\n=== Final Orchestration Summary ===\n${summary}\n`);
        return {
          stopReason: abortController.signal.aborted ? "cancelled" : "end_turn",
        };
      } finally {
        session.abortController = undefined;
      }
    });

  const stream = nodeToAcpStream(process.stdout, process.stdin);
  const connection = app.connect(stream);
  await connection.closed;
}
