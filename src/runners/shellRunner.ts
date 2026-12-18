import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentNodeProfile, ShellVisibility } from "../types.js";

export interface ShellRunOptions {
  profile: AgentNodeProfile;
  promptOrCommand: string;
  cwd: string;
  visibility: ShellVisibility;
  signal?: AbortSignal;
  onChunk?: (text: string) => void;
}

export interface ShellRunResult {
  output: string;
  exitCode: number;
}

function buildShellCommand(profile: AgentNodeProfile, promptOrCommand: string): string {
  if (!profile.command) {
    return promptOrCommand;
  }
  const args = (profile.args ?? []).join(" ");
  const base = args ? `${profile.command} ${args}` : profile.command;
  // Pass the prompt as an argument or via env var $env:ACP_PROMPT / $ACP_PROMPT
  return base.includes("{prompt}")
    ? base.replaceAll("{prompt}", promptOrCommand)
    : `${base} ${JSON.stringify(promptOrCommand)}`;
}

/**
 * Spawns a slave task in a separate shell (either headless piped or a visible terminal window).
 */
export async function runShellSlave(options: ShellRunOptions): Promise<ShellRunResult> {
  const { profile, promptOrCommand, cwd, visibility, signal, onChunk } = options;
  const effectiveCwd = profile.cwd ?? cwd;
  const fullCommand = buildShellCommand(profile, promptOrCommand);
  const env = {
    ...process.env,
    ...profile.env,
    ACP_PROMPT: promptOrCommand,
    ACP_SLAVE_NAME: profile.name,
  };

  if (visibility === "window" && process.platform === "win32") {
    return runWindowsVisibleShell(fullCommand, effectiveCwd, env, profile.name, signal, onChunk);
  }

  return runHeadlessShell(fullCommand, effectiveCwd, env, signal, onChunk);
}

function runHeadlessShell(
  fullCommand: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
  onChunk?: (text: string) => void,
): Promise<ShellRunResult> {
  return new Promise((resolve, reject) => {
    const isWin = process.platform === "win32";
    const shellExe = isWin ? "powershell.exe" : "/bin/sh";
    const shellArgs = isWin
      ? ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", fullCommand]
      : ["-c", fullCommand];

    const child = spawn(shellExe, shellArgs, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const chunks: string[] = [];
    const push = (buf: Buffer) => {
      const text = buf.toString("utf8");
      chunks.push(text);
      onChunk?.(text);
    };

    child.stdout?.on("data", push);
    child.stderr?.on("data", push);

    const onAbort = () => {
      if (!child.killed) {
        child.kill();
      }
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    child.on("error", (err) => {
      signal?.removeEventListener("abort", onAbort);
      reject(err);
    });

    child.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      const output = chunks.join("");
      if (signal?.aborted) {
        reject(new Error("Shell slave cancelled"));
        return;
      }
      resolve({ output, exitCode: code ?? 0 });
    });
  });
}

function runWindowsVisibleShell(
  fullCommand: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  slaveName: string,
  signal?: AbortSignal,
  onChunk?: (text: string) => void,
): Promise<ShellRunResult> {
  return new Promise((resolve, reject) => {
    const tempDir = mkdtempSync(join(tmpdir(), "acp-slave-"));
    const logFile = join(tempDir, "output.log");
    const title = `ACP Slave: ${slaveName}`;

    // Run inside a new PowerShell window that waits for completion and logs output
    const wrapped = [
      `$Host.UI.RawUI.WindowTitle = ${JSON.stringify(title)};`,
      `Write-Host "[${slaveName}] Running in ${cwd}..." -ForegroundColor Cyan;`,
      `& { ${fullCommand} } *>&1 | Tee-Object -FilePath ${JSON.stringify(logFile)};`,
      `exit $LASTEXITCODE`,
    ].join(" ");

    const encoded = Buffer.from(wrapped, "utf16le").toString("base64");
    const child = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        `Start-Process -Wait -PassThru -FilePath powershell.exe -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${encoded}' -WorkingDirectory ${JSON.stringify(cwd)} | ForEach-Object { exit $_.ExitCode }`,
      ],
      { cwd, env, stdio: ["ignore", "pipe", "pipe"] },
    );

    const onAbort = () => {
      if (!child.killed) {
        child.kill();
      }
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    child.on("error", (err) => {
      signal?.removeEventListener("abort", onAbort);
      rmSync(tempDir, { recursive: true, force: true });
      reject(err);
    });

    child.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      let output = "";
      try {
        output = readFileSync(logFile, "utf8");
        if (output) onChunk?.(output);
      } catch {
        // Log file may not exist if process failed to start
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
      if (signal?.aborted) {
        reject(new Error("Visible shell slave cancelled"));
        return;
      }
      resolve({ output, exitCode: code ?? 0 });
    });
  });
}
