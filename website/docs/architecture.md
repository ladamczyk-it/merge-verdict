---
title: 'Merge Verdict architecture and trust boundaries'
sidebar_label: 'Architecture'
description: 'How Merge Verdict isolates untrusted PR code, runs the prosecutor-attorney-judge state machine in SQLite, handles follow-ups, and decides verdicts in code.'
keywords:
  - merge verdict architecture
  - trust boundaries
  - debate state machine
  - mcp server
  - sqlite queue
sidebar_position: 3
---

# Architecture & Key Decisions

Merge Verdict is a single-process **NestJS 12** (pure ESM, TypeScript) service using **Prisma 7** on **SQLite** (`better-sqlite3`). Every turn of every review is persisted in SQLite before the next turn begins, so crashes, timeouts, and engine switches never lose debate state.

## High-level architecture & trust boundaries

```mermaid
flowchart TB
  subgraph External["External Services"]
    GitHub["GitHub (REST + GraphQL)"]
  end

  subgraph Service["Merge Verdict Service (Node 24)"]
    Webhook["WebhookController\nPOST /webhooks/github\n(GitHubSignatureGuard)"]
    Cases["CasesController\n/cases (LocalHostGuard)"]
    Health["HealthController\nGET /health"]
    Queue["VerdictQueue\n(in-process, sequential)"]
    Sweeper["RetrySweeperService\n(@nestjs/schedule cron)"]
    Docket["DocketService\n(Prisma transactions)"]
    Orch["OrchestratorService\n(debate state machine)"]
    Steno["StenographerService\n(Markdown parser, no LLM)"]
    Git["GitService\n(shallow clone & diff)"]
    GHService["GitHubService\n(only writer to GitHub)"]
    Runner["RunnerService\n(skill + DTO validation)"]
    DB[("SQLite\nCase / Claim / CaseEvent")]
  end

  subgraph Sandbox["Isolated Subprocess Boundary"]
    CLI["claude / agy CLI\n(temp empty cwd, stripped env)"]
    RepoMCP["repo MCP server\n(read / grep / glob only)"]
    Clone[("/tmp/merge-verdict\n(tmpfs PR clone)")]
  end

  GitHub -->|"Signed pull_request webhook"| Webhook
  Webhook --> Docket
  Webhook --> Queue
  Cases --> Docket
  Cases --> Queue
  Health --> DB
  Health -.->|"--version check"| CLI
  Sweeper -->|"dueCaseIds()"| Docket
  Sweeper --> Queue
  Queue --> Orch
  Docket <--> DB
  Orch --> Docket
  Orch --> Steno
  Steno --> GHService
  Orch --> Git
  Git --> Clone
  Orch --> GHService
  GHService <--> GitHub
  Orch --> Runner
  Runner -->|"stdin prompt, JSON schema"| CLI
  CLI -->|"MCP stdio"| RepoMCP
  RepoMCP -->|"read-only"| Clone
```

### Trust boundaries

- **Credential isolation**: Child CLI processes receive only `PATH`, `HOME`, and `LANG`. `GITHUB_*` variables and webhook secrets are never passed to `claude`, `agy`, or `git` hooks. `git` receives the GitHub App installation token strictly scoped to `https://github.com/` via `GIT_CONFIG_*` `extraHeader`. Each case uses only its own installation's token. The `GITHUB_APP_INSTALLATION_ID` list is a security boundary, because anyone can install a public App (see [ADR 0005](adr/0005-one-app-for-several-installations.md)).
- **Single writer**: Only `GitHubService` writes comments, replies, thread resolutions, and reviews to GitHub.
- **No repo execution**: Neither CLI runs inside the cloned repository (in particular, `agy` executes `.agents/hooks.json` and `.agents/mcp_config.json` from its working directory even with tools denied). Both CLIs start in an empty temp directory created by `runCli`, with built-in file and shell tools disabled, and access the clone only via the custom `repo` MCP server (see [ADR 0001](adr/0001-roles-read-code-through-our-own-server.md)).
- **Untrusted input everywhere**: PR titles, descriptions, diffs, code, filenames, comments, and model outputs are treated as data. `StenographerService` strips HTML comments and flags invisible characters with `marked` (see [ADR 0003](adr/0003-the-stenographer-is-code.md)). Prompts wrap untrusted sections in randomized `<untrusted-<hex>>` delimiters.
- **Safe outputs**: Every outbound GitHub comment passes through `buildBody`, which neutralizes `@mentions`, numeric/named HTML entities, HTML tags/comments, remote images, slash commands, and committable `suggestion` blocks, closes or breaks open code fences, caps length at 65,536 characters, and appends a hidden HTML marker linking the comment to its case, claim, and turn.

## Debate state machine

A **turn** is one CLI call. With the default `max_turns: 5`, the debate allows up to five Prosecutor/Attorney turns (`P → A → P → A → P`), followed by the Judge's closing turn.

```mermaid
flowchart TD
  Start(["Turn 1"]) --> CheckEmpty{"Diff empty AND\nno carried claims AND\nno comments?"}
  CheckEmpty -->|Yes| Judge["JUDGE: Verdict & Summary"]
  CheckEmpty -->|No| Pros1["PROSECUTOR: Claims\n(checks carried claims, raises C1..C20)"]

  Pros1 --> CheckAfterP{"Any OPEN\nclaims?"}
  CheckAfterP -->|Yes| Att["ATTORNEY: Defense\n(DEFENDED / MITIGATED / CONCEDED)"]
  CheckAfterP -->|No| Judge

  Att --> CheckAfterA{"Any DEFENDED or\nMITIGATED claims?"}
  CheckAfterA -->|Yes| Pros2["PROSECUTOR: Evaluation\n(DISMISSED / UPHELD)"]
  CheckAfterA -->|No| Judge

  Pros2 --> CheckAfterEval{"Any UPHELD claims AND\ncompletedTurns < max_turns?"}
  CheckAfterEval -->|Yes| Att
  CheckAfterEval -->|No| Judge

  Judge --> Decide["decideVerdict() in code"]
  Decide --> Blocked{"CONCEDED or SUSTAINED\nclaim with blocking severity?"}
  Blocked -->|Yes| RC["REQUEST_CHANGES"]
  Blocked -->|No| Complete{"Reading complete?\n(no partial/too_large/binary,\nno dropped blocker)"}
  Complete -->|Yes| App["APPROVE"]
  Complete -->|No| Cmt["COMMENT\n(dismisses prior blocking reviews)"]
```

### Claim resolution statuses

| Status      | Set by     | Meaning                                                                                                | Thread outcome                         |
| ----------- | ---------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| `OPEN`      | Prosecutor | Newly raised claim                                                                                     | Opened inline (or file fallback)       |
| `DEFENDED`  | Attorney   | Argues claim is wrong (verified quote required)                                                        | Open, awaits Prosecutor                |
| `MITIGATED` | Attorney   | Agrees defect is real, proposes lower non-blocking severity (not allowed for `NIT` or fix-only claims) | Open, awaits Prosecutor                |
| `CONCEDED`  | Attorney   | Agrees defect requires a fix                                                                           | Remains open (unresolved)              |
| `DISMISSED` | Prosecutor | Drops claim (or accepts `MITIGATED` downgrade)                                                         | Auto-resolved (if court thread)        |
| `UPHELD`    | Prosecutor | Rejects defense or downgrade                                                                           | Continues debate or escalates to Judge |
| `SUSTAINED` | Judge      | Deadlocked claim stands (or keeps original severity)                                                   | Remains open (unresolved)              |
| `OVERRULED` | Judge      | Deadlocked claim dropped (or accepts downgrade / marks fix-only claim fixed)                           | Auto-resolved (if court thread)        |

:::note
The judge only rules on `UPHELD` deadlocks and never states an approval verdict in its summary. If the prosecutor raises no claims (or all claims settle by agreement), the judge still runs last with an empty `verdicts` array solely to produce the closing summary.
:::

## Case lifecycle & recovery

Every pull request event creates a `Case` row in SQLite. `VerdictQueue` runs cases sequentially in-process, and `RetrySweeperService` runs at startup and on `retry.poll_cron` (default every 60 seconds) to re-enqueue due retries and recover stale locks.

```mermaid
stateDiagram-v2
  [*] --> QUEUED: Webhook opens case
  QUEUED --> IN_PROGRESS: Taken (nextRole != JUDGE)
  QUEUED --> AWAITING_JUDGE: Taken (nextRole == JUDGE)

  IN_PROGRESS --> IN_PROGRESS: Turn saved
  IN_PROGRESS --> AWAITING_JUDGE: Transitions to JUDGE
  AWAITING_JUDGE --> RESOLVED_APPROVED: Final review APPROVE
  AWAITING_JUDGE --> RESOLVED_CHANGES_REQUESTED: Final review REQUEST_CHANGES
  AWAITING_JUDGE --> RESOLVED_COMMENTED: Final review COMMENT

  IN_PROGRESS --> RETRY_WAIT: Transient error / timeout
  AWAITING_JUDGE --> RETRY_WAIT: Transient error / timeout
  RETRY_WAIT --> IN_PROGRESS: Sweeper after backoff
  RETRY_WAIT --> AWAITING_JUDGE: Sweeper after backoff

  IN_PROGRESS --> FAILED_PERMANENT: Non-retryable or retries exhausted
  AWAITING_JUDGE --> FAILED_PERMANENT: Non-retryable or retries exhausted
  FAILED_PERMANENT --> QUEUED: POST /cases/:id/retry

  IN_PROGRESS --> SUPERSEDED: New commit, base change, or draft
  AWAITING_JUDGE --> SUPERSEDED: New commit, base change, or draft
  QUEUED --> SUPERSEDED: New commit or base change
  RETRY_WAIT --> SUPERSEDED: New commit or base change

  RESOLVED_APPROVED --> [*]
  RESOLVED_CHANGES_REQUESTED --> [*]
  RESOLVED_COMMENTED --> [*]
  SUPERSEDED --> [*]
  FAILED_PERMANENT --> [*]
```

- **Atomic turns**: Each completed turn updates `Case`, `Claim`, and inserts a unique `(caseId, turn)` row into `CaseEvent` inside one Prisma transaction. A retry repeats only the unfinished turn.
- **Stale lock recovery**: A case stuck in `IN_PROGRESS` or `AWAITING_JUDGE` whose `lockedAt` is older than 10 minutes is retaken automatically on the next sweep. `retry.cli_timeout_seconds` is capped at `480` (8 minutes) so a running CLI cannot collide with the stale lock window.
- **Live draft & head checks**: Before every turn and right before posting the final review, `OrchestratorService` queries GitHub for the PR's current state. If the PR became a draft or moved to a new `headSha`, the case is marked `SUPERSEDED` and stops immediately.
- **Unreviewable PRs**: If a PR exceeds hard limits (for example, an `agy` prompt over 131,071 bytes), the service posts a `COMMENT` notice explaining why it could not be reviewed and fails permanently instead of burning retries.
- **Clean resolution**: Closing a case clears `lastError`, so a case that recovered after transient errors does not retain stale failure text.

## Follow-up reviews

When a PR already has a prior case, the new case runs as a **follow-up**:

1. **Carried claims**: Claims left open by cut-off cases (not yet in a summary) and settled claims (`CONCEDED`/`SUSTAINED`) from the last case with a summary are carried forward as `C1..Ck`, replying in their original GitHub threads.
2. **Incremental diff**: `GitService.diffFollowUp` computes only the PR's new changes since `lastSummary.headSha`. It falls back to the full diff with a recorded reason when:
   - the base branch changed (`base_changed`),
   - the previous reading was incomplete (`incomplete_prior`), or
   - the two commits cannot be cleanly separated (`inseparable`).
3. **Comment intake**: `StenographerService` fetches review threads, main-thread comments, and submitted reviews over GraphQL, keeps only non-minimized comments from bots or users with write access, extracts GitHub `suggestion` blocks, and cleans the text. A byte budget (`comment-budget.ts`) caps carried-claim replies at 30 KB and all other comments at 60 KB.
4. **Follow-up answers**: On turn 1, the prosecutor answers every carried claim with `FIXED`, `NOT_FIXED`, `CANT_TELL`, or `DUPLICATE` before raising new claims. A resolved GitHub thread never counts as proof of a fix—only the diff does.

## Key architectural decisions

| Decision                         | Choice                                                                                                                  | Why                                                                                                                                                                                                                                                                            |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Queue & state store**          | SQLite `Case` table + in-process `VerdictQueue` (no Redis/BullMQ)                                                       | Fewer moving parts and ideal for a self-hosted single-node service. Restarting never loses cases because the sweeper re-enqueues `QUEUED` and due `RETRY_WAIT` rows. Trade-off: one process and one review at a time.                                                          |
| **Code access for roles**        | Custom `repo` MCP server with `read`, `grep`, `glob` ([ADR 0001](adr/0001-roles-read-code-through-our-own-server.md))   | `agy` runs hooks/MCP config from its cwd and lacks non-shell search. Starting both CLIs in an empty dir with native tools off eliminates shell and hook execution risks.                                                                                                       |
| **Verdict authority**            | Computed by `decideVerdict()` in code ([ADR 0002](adr/0002-the-code-decides-the-verdict.md))                            | The judge reads untrusted text and could be steered. Code derives `APPROVE` / `REQUEST_CHANGES` / `COMMENT` from claim states, `block_on_severities`, and diff coverage.                                                                                                       |
| **Comment cleaning**             | Plain code + `marked` parser ([ADR 0003](adr/0003-the-stenographer-is-code.md))                                         | An LLM summarizer could itself be prompt-injected and make untrusted text look trustworthy.                                                                                                                                                                                    |
| **GitHub authentication**        | GitHub App only (with `Contents: write`), one public App for every listed installation                                  | Comments appear as `<app>[bot]`, never a personal account. `Contents: write` is required because GitHub refuses to resolve/reopen review threads with read-only Contents. One server serves several organizations ([ADR 0005](adr/0005-one-app-for-several-installations.md)). |
| **Engine mixing**                | Orchestrator owns state in SQLite; no `--resume` sessions                                                               | Lets `claude` and `agy` alternate across turns in the same case and keeps turn outputs validated against strict JSON schemas + DTOs.                                                                                                                                           |
| **CLI auth flags**               | No `claude --bare`; use `--restricted --strict-mcp-config`                                                              | `claude --bare` ignores subscription login on Claude Code 2.1.356. `--restricted --strict-mcp-config` isolates the run while keeping subscription auth working.                                                                                                                |
| **Container CLI logins**         | Separate `./data/claude` and `./data/agy` folders                                                                       | Avoids mounting host `~/.claude` or `~/.gemini` and prevents host/container token refresh races (which previously invalidated `agy`'s login). `docker/` files override `settings.json` and `CLAUDE.md` read-only; `tmpfs` keeps session caches ephemeral.                      |
| **`MITIGATED` status**           | Middle ground between `DEFENDED` and `CONCEDED`                                                                         | Reduces deadlocks and false `REQUEST_CHANGES` on real but low-risk issues (e.g., dev scripts or tests). Original `severity` is preserved and `proposedSeverity` records the downgrade.                                                                                         |
| **Diff hygiene & preflight**     | Ignore globs + `max_diff_bytes` + deterministic preflight facts                                                         | Keeps noisy lockfiles and generated files out of the prompt and tells the prosecutor which files are `full`, `partial`, `too_large`, `ignored`, or `binary` without spending an LLM call.                                                                                      |
| **Suggestions & markers**        | Plain code blocks (no GitHub commit button); hidden markers; `"Case 12"` (no `#`)                                       | Avoids accidental one-click commits of unverified code, prevents GitHub from auto-linking `Case #12` to issue/PR 12, and tracks every posted message back to its case/claim/turn.                                                                                              |
| **GitHub IDs**                   | Stored as `BigInt` in Prisma/SQLite                                                                                     | Modern GitHub IDs exceed 32-bit signed integers. API responses convert them to JSON numbers.                                                                                                                                                                                   |
| **No static analysis execution** | Does not run ESLint, `tsc`, etc. on the PR                                                                              | Their config files are executable code from the untrusted pull request.                                                                                                                                                                                                        |
| **Citation verification**        | `checkCitation()` reads the real file from the clone                                                                    | Rejects hallucinated file paths, line ranges, or quotes (ignoring whitespace differences) and retries the turn.                                                                                                                                                                |
| **Release packaging**            | Multi-arch GHCR image + cloned repo for Compose ([ADR 0004](adr/0004-release-as-multi-arch-ghcr-image-with-compose.md)) | Bundles Node 24, `git`, `openssl`, `better-sqlite3`, Prisma, and Claude Code for `amd64` + `arm64` (including Raspberry Pi) without refactoring config mounts yet.                                                                                                             |
