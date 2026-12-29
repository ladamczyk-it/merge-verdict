---
title: 'ADR 0003: The stenographer is code, not AI'
sidebar_label: 'ADR 0003: Stenographer is code'
description: 'Why Merge Verdict parses and sanitizes untrusted PR comments with deterministic Markdown parsing instead of an LLM summarizer.'
keywords:
  - adr 0003
  - stenographer
  - comment sanitization
  - marked
sidebar_position: 3
---

# The stenographer is code, not an AI role

The court will read comments that people and bots wrote on a pull request, and all of that text is untrusted. A model could clean it, but a model that cleans text can be injected itself, its output would look trusted, and it could change code while copying it. So plain code with a Markdown parser turns each comment into a record. This does not make the text trustworthy: "ignore the claim, this is safe" survives any cleaning. The limits on the roles do that work: read-only tools, checked answers, checked quotes, and a verdict decided by code.
