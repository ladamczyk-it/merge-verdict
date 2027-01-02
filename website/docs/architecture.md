---
title: 'Merge Verdict architecture and trust boundaries'
sidebar_label: 'Architecture'
description: 'How Merge Verdict isolates untrusted PR code, runs the prosecutor-attorney-judge state machine in SQLite, handles follow-ups, and decides verdicts in code.'
keywords:
  - Merge Verdict architecture
  - adversarial review
  - trust boundaries
  - debate state machine
  - repo MCP server
  - SQLite queue
  - follow-up PR review
  - credential isolation
sidebar_position: 3
---

# Architecture & Key Decisions

Merge Verdict is a single-process **NestJS 12** (pure ESM, TypeScript) service using **Prisma 7** on **SQLite** (`better-sqlite3`). Every turn of every review is persisted in SQLite before the next turn begins, so crashes, timeouts, and engine switches never lose debate state.

## High-level architecture & trust boundaries

![High-level architecture and trust boundaries of merge-verdict across GitHub webhooks, queue, orchestrator, and sandboxed runners.](/diagrams/architecture-trust-boundaries.svg)

### Trust boundaries

- **Credential isolation**: Child CLI processes receive only `PATH`, `HOME`, and `LANG`, plus their own optional auth environment variable during review turns (`ANTHROPIC_API_KEY` preferred over `CLAUDE_CODE_OAUTH_TOKEN` for `claude`, or `GEMINI_API_KEY` for `agy`; `--version` health probes receive no auth variables). Neither CLI receives the other CLI's key, and `GITHUB_*` variables and webhook secrets are never passed to `claude`, `agy`, or `git` hooks. `git` receives the GitHub App installation token strictly scoped to `https://github.com/` via `GIT_CONFIG_*` `extraHeader`. Each case uses only its own installation's token. The `GITHUB_APP_INSTALLATION_ID` list is a security boundary, because anyone can install a public App.
- **Single writer**: Only `GitHubService` writes comments, replies, thread resolutions, and reviews to GitHub.
- **No repo execution**: Neither CLI runs inside the cloned repository (in particular, `agy` executes `.agents/hooks.json` and `.agents/mcp_config.json` from its working directory even with tools denied). Both CLIs start in an empty temp directory created by `runCli`, with built-in file and shell tools disabled, and access the clone only via the custom `repo` MCP server.
- **Untrusted input everywhere**: PR titles, descriptions, diffs, code, filenames, comments, and model outputs are treated as data. `StenographerService` strips HTML comments and flags invisible characters with `marked`. Prompts wrap untrusted sections in randomized `<untrusted-<hex>>` delimiters.
- **Safe outputs**: Every outbound GitHub comment passes through `buildBody`, which neutralizes `@mentions`, numeric/named HTML entities, HTML tags/comments, remote images, slash commands, and committable `suggestion` blocks, closes or breaks open code fences, caps length at 65,536 characters, and appends a hidden HTML marker linking the comment to its case, claim, and turn.

## Debate state machine

A **turn** is one CLI call. With the default `max_turns: 5`, the debate allows up to five Prosecutor/Attorney turns (`P → A → P → A → P`), followed by the Judge's closing turn.

![State transitions of a merge-verdict council debate from initial reviews through rebuttals, judge verdict, and PR publication.](/diagrams/debate-state-machine.svg)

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

Every accepted `pull_request` webhook creates a `Case` row in SQLite scheduled to start after `webhook_delay_seconds` (`startAfter`); a `/mv-review` `issue_comment` webhook starts immediately without waiting (and ends the wait of a `QUEUED` case already waiting for the same commit). The opener comment is posted only once the wait ends and the case is taken. `VerdictQueue` runs cases sequentially in-process, and `RetrySweeperService` runs at startup and on `retry.poll_cron` (default every 60 seconds) to re-enqueue due delayed cases and retries, post due post-verdict hints (`hintDueAt`), and recover stale locks.

![Lifecycle states and crash recovery transitions for a merge-verdict review case.](/diagrams/case-lifecycle.svg)

- **Atomic turns**: Each completed turn updates `Case`, `Claim`, and inserts a unique `(caseId, turn)` row into `CaseEvent` inside one Prisma transaction. A retry repeats only the unfinished turn.
- **Stale lock recovery**: A case stuck in `IN_PROGRESS` or `AWAITING_JUDGE` whose `lockedAt` is older than 10 minutes is retaken automatically on the next sweep. `retry.cli_timeout_seconds` is capped at `480` (8 minutes) so a running CLI cannot collide with the stale lock window.
- **Live draft & head checks**: Before every turn and right before posting the final review, `OrchestratorService` queries GitHub for the PR's current state. If the PR became a draft or moved to a new `headSha`, the case is marked `SUPERSEDED` and stops immediately.
- **Unreviewable PRs**: If a PR exceeds hard limits (for example, an `agy` prompt over 131,071 bytes), the service posts a `COMMENT` notice explaining why it could not be reviewed and fails permanently instead of burning retries.
- **Clean resolution**: Closing a case clears `lastError`, so a case that recovered after transient errors does not retain stale failure text.

## Follow-up reviews

Once a pull request has a resolved verdict, subsequent pushes do not automatically open a new case; Merge Verdict waits `webhook_delay_seconds` and posts one hint comment, and a user with write access starts the next round immediately (skipping `webhook_delay_seconds`) by commenting `/mv-review` (pushes while a case is still unfinished continue to supersede and restart it automatically). When a PR already has a prior case, the new case runs as a **follow-up**:

1. **Carried claims**: Claims left open by cut-off cases (not yet in a summary) and settled claims (`CONCEDED`/`SUSTAINED`) from the last case with a summary are carried forward as `C1..Ck`, replying in their original GitHub threads.
2. **Incremental diff**: `GitService.diffFollowUp` computes only the PR's new changes since `lastSummary.headSha`. It falls back to the full diff with a recorded reason when:
   - the base branch changed (`base_changed`),
   - the previous reading was incomplete (`incomplete_prior`), or
   - the two commits cannot be cleanly separated (`inseparable`).
3. **Comment intake**: `StenographerService` fetches review threads, main-thread comments, and submitted reviews over GraphQL, keeps only non-minimized comments from bots or users with write access, omits pure `/mv-review` command comments, extracts GitHub `suggestion` blocks, and cleans the text. A byte budget (`comment-budget.ts`) caps carried-claim replies at 30 KB and all other comments at 60 KB.
4. **Follow-up answers**: On turn 1, the prosecutor answers every carried claim with `FIXED`, `NOT_FIXED`, `CANT_TELL`, or `DUPLICATE` before raising new claims. A resolved GitHub thread never counts as proof of a fix—only the diff does.

## Key architectural decisions

| Decision                         | Choice                                                                                                                    | Why                                                                                                                                                                                                                                                                                       |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Queue & state store**          | SQLite `Case` table + in-process `VerdictQueue` (no Redis/BullMQ)                                                         | Fewer moving parts and ideal for a self-hosted single-node service. Restarting never loses cases because the sweeper re-enqueues `QUEUED` and due `RETRY_WAIT` rows. Trade-off: one process and one review at a time.                                                                     |
| **Code access for roles**        | Custom `repo` MCP server with `read`, `grep`, `glob`                                                                      | `agy` runs hooks/MCP config from its cwd and lacks non-shell search. Starting both CLIs in an empty dir with native tools off eliminates shell and hook execution risks.                                                                                                                  |
| **Verdict authority**            | Computed by `decideVerdict()` in code                                                                                     | The judge reads untrusted text and could be steered. Code derives `APPROVE` / `REQUEST_CHANGES` / `COMMENT` from claim states, `block_on_severities`, and diff coverage.                                                                                                                  |
| **Comment cleaning**             | Plain code + `marked` parser                                                                                              | An LLM summarizer could itself be prompt-injected and make untrusted text look trustworthy.                                                                                                                                                                                               |
| **GitHub authentication**        | GitHub App only (`Pull requests: write`, `Contents: write`, `Issues: read`), one public App for every listed installation | Comments appear as `<app>[bot]`, never a personal account. `Contents: write` is required because GitHub refuses to resolve/reopen review threads with read-only Contents, and `Issues: read` enables the `Issue comment` event for `/mv-review`. One server serves several organizations. |
| **Engine mixing**                | Orchestrator owns state in SQLite; no `--resume` sessions                                                                 | Lets `claude` and `agy` alternate across turns in the same case and keeps turn outputs validated against strict JSON schemas + DTOs.                                                                                                                                                      |
| **CLI auth flags**               | No `claude --bare`; use `--restricted --strict-mcp-config`                                                                | `claude --bare` ignores subscription login on Claude Code 2.1.356. `--restricted --strict-mcp-config` isolates the run while keeping subscription auth working.                                                                                                                           |
| **Container CLI logins**         | Separate `./data/claude` and `./data/agy` folders                                                                         | Avoids mounting host `~/.claude` or `~/.gemini` and prevents host/container token refresh races (which previously invalidated `agy`'s login). `docker/` files override `settings.json` and `CLAUDE.md` read-only; `tmpfs` keeps session caches ephemeral.                                 |
| **`MITIGATED` status**           | Middle ground between `DEFENDED` and `CONCEDED`                                                                           | Reduces deadlocks and false `REQUEST_CHANGES` on real but low-risk issues (e.g., dev scripts or tests). Original `severity` is preserved and `proposedSeverity` records the downgrade.                                                                                                    |
| **Diff hygiene & preflight**     | Ignore globs + `max_diff_bytes` + deterministic preflight facts                                                           | Keeps noisy lockfiles and generated files out of the prompt and tells the prosecutor which files are `full`, `partial`, `too_large`, `ignored`, or `binary` without spending an LLM call.                                                                                                 |
| **Suggestions & markers**        | Plain code blocks (no GitHub commit button); hidden markers; `"Case 12"` (no `#`)                                         | Avoids accidental one-click commits of unverified code, prevents GitHub from auto-linking `Case #12` to issue/PR 12, and tracks every posted message back to its case/claim/turn.                                                                                                         |
| **GitHub IDs**                   | Stored as `BigInt` in Prisma/SQLite                                                                                       | Modern GitHub IDs exceed 32-bit signed integers. API responses convert them to JSON numbers.                                                                                                                                                                                              |
| **No static analysis execution** | Does not run ESLint, `tsc`, etc. on the PR                                                                                | Their config files are executable code from the untrusted pull request.                                                                                                                                                                                                                   |
| **Citation verification**        | `checkCitation()` reads the real file from the clone                                                                      | Rejects hallucinated file paths, line ranges, or quotes (ignoring whitespace differences) and retries the turn.                                                                                                                                                                           |
| **Release packaging**            | Multi-arch GHCR image + cloned repo for Compose                                                                           | Bundles Node 24, `git`, `openssl`, `better-sqlite3`, Prisma, and Claude Code for `amd64` + `arm64` (including Raspberry Pi) without refactoring config mounts yet.                                                                                                                        |
