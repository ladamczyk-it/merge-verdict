---
title: 'ADR 0002: Code decides the verdict'
sidebar_label: 'ADR 0002: Code decides verdict'
description: 'Why application code rather than the LLM judge determines APPROVE, REQUEST_CHANGES, or COMMENT from claim states, blocking severities, and diff coverage.'
keywords:
  - adr 0002
  - deterministic verdict
  - prompt injection
  - github review
sidebar_position: 2
---

# The code decides the verdict, not the judge

The judge has read untrusted text, so its words could be steered. The verdict is therefore computed from claim states, blocking severities and which files were read, and the judge only rules on deadlocks and writes the summary. The cost is that a sensible judge can't stop an approval it disagrees with.
