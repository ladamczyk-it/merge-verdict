# Merge Verdict Documentation

Merge Verdict reviews GitHub pull requests through a structured debate between three AI roles: a **prosecutor** raises claims, an **attorney** checks the code and defends or concedes them, and a **judge** rules on deadlocks and writes the closing summary.

The service runs as a self-hosted Docker container backed by SQLite and uses your own **Claude Code** and **Antigravity (`agy`)** CLI subscriptions—no separate LLM API keys or Redis required.

> [!WARNING]
> **Code and pull request text are sent to Anthropic and Google.** The container that inspects this untrusted code also holds your logins to both CLIs (`data/claude` and `data/agy`, which are also reachable through the `/data` mount). In addition, `agy` can search the web during a review and no deny rule currently disables it. Review only repositories where this data flow is acceptable.

## How a review works

```mermaid
flowchart LR
  GH["GitHub PR event"] -->|"POST /webhooks/github\n(HMAC verified)"| WH["Webhook Intake"]
  WH -->|"Creates Case"| DB[("SQLite\n(Case queue)")]
  DB -->|"One case at a time"| ORC["Orchestrator"]
  ORC -->|"Debate turns"| CLI["Claude Code & agy\n(isolated temp dir)"]
  CLI -->|"read / grep / glob"| MCP["repo MCP server\n(PR clone only)"]
  ORC -->|"Inline threads &\nfinal verdict"| GH
```

1. **Intake**: GitHub sends a `pull_request` webhook. Merge Verdict verifies the signature, checks the installation ID against the configured list, action, draft status, bot filter, and author write access, then opens a **case** in SQLite with that installation ID.
2. **Checkout & preflight**: The service makes a shallow clone in `/tmp/merge-verdict`, filters ignored files, trims the diff to `max_diff_bytes`, and computes deterministic **preflight facts** (file categories, line counts, diff coverage).
3. **Debate in inline threads**:
   - The **prosecutor** raises numbered claims (`C1`, `C2`, ...) from the diff and preflight facts (and checks carried claims on follow-up reviews).
   - The **attorney** inspects the clone through the read-only `repo` MCP server and answers each claim as `DEFENDED`, `MITIGATED` (valid issue, lower severity), or `CONCEDED`. Cited quotes are verified against the real files.
   - The **prosecutor** evaluates those answers (`DISMISSED` or `UPHELD`).
   - Debate repeats until all claims settle or `max_turns` is reached.
   - The **judge** always runs last to rule on any remaining `UPHELD` deadlocks (`SUSTAINED` or `OVERRULED`) and write the case **summary**.
4. **Code-decided verdict**: Application code—not the judge—computes the final GitHub review event (`APPROVE`, `REQUEST_CHANGES`, or `COMMENT`) from claim states, `block_on_severities`, and whether reading the diff was complete.
5. **Follow-up reviews**: When a PR receives new commits, reopens, leaves draft, or changes base branch, a new case checks open and settled claims from prior cases inside their original threads before reviewing new changes.

## Documentation map

- **[Installation Guide](install.md)** — End-to-end setup with Docker Compose, GitHub App setup, CLI authentication, webhook wiring, and **Raspberry Pi** notes.
- **[Architecture & Decisions](architecture.md)** — Component trust boundaries, debate and case state machines, follow-up reviews, safety guardrails, and a summary of key architectural decisions.
- **[Configuration & Operations](configuration.md)** — Environment variables, `verdict.config.yaml` options, HTTP routes, health checks, upgrades, and recovery.
- **[Contributing & Releasing](contributing.md)** — Local dev checks, cutting a release with `scripts/release.sh`, and the GHCR release workflow.
- **[Domain Glossary](../GLOSSARY.md)** — Exact project terms (case, claim, turn, deadlock, ruling, verdict, stenographer, carried claim, etc.).
- **Architecture Decision Records (ADRs)**:
  - [0001: Roles read code only through our own server](adr/0001-roles-read-code-through-our-own-server.md)
  - [0002: The code decides the verdict, not the judge](adr/0002-the-code-decides-the-verdict.md)
  - [0003: The stenographer is code, not an AI role](adr/0003-the-stenographer-is-code.md)
  - [0004: Release as a multi-arch GHCR image with repo-based Docker Compose](adr/0004-release-as-multi-arch-ghcr-image-with-compose.md)
