# ACP Master-Slave Agent Orchestrator

A TypeScript/Node.js **Master-Slave Agent Orchestrator** built on the official **Agent Client Protocol (`@agentclientprotocol/sdk`)**.

- **Master Node**: Plans goals and orchestrates execution (using an ACP agent or the built-in planner).
- **Slave Nodes**: Spawned in separate shells (headless piped shells by default, or visible PowerShell windows on Windows), supporting both **ACP-compatible agents** and **shell workers**.
- **Interactive Setup**: Before commencing in CLI mode, prompts you to configure your **Default Master Node** and **Default Slave Nodes** (saved to `orchestrator.config.json`).
- **ACP Server Mode (`--acp`)**: Exposes the Master Orchestrator itself as a standard ACP v1 Agent over `stdio` NDJSON, making it compatible with **T3 Code**, **Orca**, **Herdr**, **Zed**, and any other ACP client.

## Quick Start

```bash
npm install
npm run build
npm start
```

On first run, the orchestrator asks you to configure:
1. **Default Master Node** (`builtin`, `acp`, or `shell`)
2. **Default Slave Nodes** (name, `acp` or `shell` mode, command, and `headless` vs `window` shell visibility)

### CLI Options

- `npm start` — Interactive REPL (runs setup if `orchestrator.config.json` does not exist)
- `npm start -- --setup` — Re-run the Default Master & Slave setup wizard
- `npm start -- --prompt "@coder: refactor auth"` — Run a single goal and exit
- `npm start -- --config ./my-config.json` — Use a custom config file
- `npm run acp` (or `node dist/cli.js --acp`) — Run as an ACP Agent over `stdio`

### Targeting Slaves Explicitly

In the REPL or from an ACP client, you can target specific slaves using `@<slave-name>: <task>` lines:

```text
@coder: Implement the login endpoint
@shell-worker: npm test
```

## Integrating with T3 Code, Orca, Herdr, and ACP Clients

Point your ACP host to launch:

- **Command**: `node`
- **Args**: `["C:/Users/vnkal/Documents/projects/TP/Agents and scraper/dist/cli.js", "--acp"]`
- **Transport**: `stdio` (NDJSON)

### Example ACP Agent Entry (T3 Code / Orca / Herdr / Zed)

```json
{
  "name": "acp-orchestrator",
  "command": "node",
  "args": [
    "C:/Users/vnkal/Documents/projects/TP/Agents and scraper/dist/cli.js",
    "--acp"
  ]
}
```

## Testing

```bash
npm run build
npm test
```
