export type NodeTransportMode = "acp" | "shell" | "builtin";
export type ShellVisibility = "headless" | "window";

export interface AgentNodeProfile {
  /** Unique profile name, e.g. "master", "coder", "researcher" */
  name: string;
  /** Human-readable description of what this node does */
  description?: string;
  /** How to communicate with this node */
  mode: NodeTransportMode;
  /** Executable or command to spawn (not required when mode === "builtin") */
  command?: string;
  /** Arguments passed to the command */
  args?: string[];
  /** Working directory override (defaults to session cwd) */
  cwd?: string;
  /** Extra environment variables */
  env?: Record<string, string>;
  /** Whether to run in a headless piped shell or a visible terminal window */
  shellVisibility?: ShellVisibility;
}

export interface OrchestratorConfig {
  /** Default Master node responsible for planning and orchestrating */
  master: AgentNodeProfile;
  /** Default Slave nodes available for the master to spawn */
  slaves: AgentNodeProfile[];
  /** Default shell visibility when spawning slaves */
  defaultShellVisibility: ShellVisibility;
  /** Maximum concurrent slave processes */
  maxConcurrency: number;
}

export interface PlannedTask {
  id: string;
  title: string;
  /** Name of the slave profile to spawn */
  slave: string;
  /** Prompt or shell command for the slave */
  prompt: string;
  /** Optional working directory */
  cwd?: string;
  /** Optional dependency task IDs that must finish first */
  dependsOn?: string[];
}

export interface ExecutionPlan {
  goal: string;
  tasks: PlannedTask[];
}

export interface SlaveRunResult {
  taskId: string;
  slaveName: string;
  status: "completed" | "failed" | "cancelled";
  output: string;
  error?: string;
  durationMs: number;
}

export type OrchestratorEvent =
  | { type: "log"; message: string }
  | { type: "plan"; plan: ExecutionPlan }
  | { type: "slave_start"; taskId: string; slave: string; title: string }
  | { type: "slave_chunk"; taskId: string; slave: string; text: string }
  | { type: "slave_done"; result: SlaveRunResult };
