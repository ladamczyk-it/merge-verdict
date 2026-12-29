---
title: 'Merge Verdict domain glossary'
sidebar_label: 'Glossary'
description: 'Exact terminology used across Merge Verdict: role, task, engine, case, claim, turn, deadlock, ruling, verdict, stenographer, and carried claims.'
keywords:
  - merge verdict glossary
  - domain terms
  - stenographer
  - deadlock
  - carried claim
sidebar_position: 7
---

# Merge Verdict

Reviews a pull request as a debate between AI roles and publishes one verdict.

## Language

**Role**:
A side in the debate: prosecutor, attorney or judge.
_Avoid_: Agent, persona

**Task**:
The kind of answer asked of a role: claims, evaluation, defense or verdict. The prosecutor has two, the others one each.
_Avoid_: Step, job

**Engine**:
The AI CLI that performs a role's tasks, chosen per role.
_Avoid_: Runner, provider

**Repository tools**:
The only means a role has to look at the code under review: search, list and read, limited to that code.
_Avoid_: File access, CLI tools

**Preflight facts**:
What is known about every changed file before the debate starts: its category, its size, and whether the roles were shown its changes.
_Avoid_: Metadata, stats

**Anchor**:
The place in a pull request a comment is attached to: a range of lines, or a whole file.
_Avoid_: Position, location

**Thread**:
The discussion of one claim, attached to an anchor in the pull request.
_Avoid_: Conversation, discussion

**Marker**:
The hidden note in everything the court posts that says which case, claim and turn it belongs to.
_Avoid_: Tag, signature

**Case**:
One review of one commit of a pull request against one base branch, with its own number.
_Avoid_: Review, run

**Installation**:
Merge Verdict's GitHub App as installed on one organization or personal account. A case belongs to the installation whose event opened it.
_Avoid_: Organization, tenant, account

**Claim**:
One problem the prosecutor raises, debated and decided on its own.
_Avoid_: Issue, finding

**Turn**:
One answer from one role.
_Avoid_: Round, step

**Deadlock**:
A claim the two sides still disagree on when the debate's turns run out.
_Avoid_: Conflict, tie

**Verdict**:
The outcome of a case: approved, changes requested, or reviewed without approval.
_Avoid_: Ruling, result

**Ruling**:
The judge's decision on one deadlocked claim.
_Avoid_: Verdict

**Summary**:
The judge's closing text. It never decides the verdict.
_Avoid_: Verdict, report

**Take**:
To start or resume work on a case, so that nobody else works on it at the same time.
_Avoid_: Claim (a claim is a problem the prosecutor raises), lock, pick up

**Retry**:
Another attempt at a case after a failure or a crash. It repeats only the turn that was not finished.
_Avoid_: Rerun, restart

**Supersede**:
To end a running case because its pull request has moved on to another commit or base branch, or went back to draft.
_Avoid_: Cancel, replace

**Stenographer**:
The part of the court that turns what people and bots wrote on a pull request into records. It is code, not a role.
_Avoid_: Role, summarizer

**Record**:
One comment by somebody whose comments count, cleaned and in a fixed shape. It is still untrusted.
_Avoid_: Comment, transcript

**Follow-up**:
A case on a pull request that already had one. It checks the carried claims before it looks for new problems.
_Avoid_: Re-review, rerun

**Carried claim**:
A claim an earlier case left open, continued in the new case under a new code and in its old thread.
_Avoid_: Old issue, inherited claim

**Settled claim**:
A claim that was conceded or sustained in a case that reached its summary. A follow-up asks only whether it is fixed, unless a person replied to it.
_Avoid_: Closed claim, resolved claim (a thread is resolved, not a claim)
