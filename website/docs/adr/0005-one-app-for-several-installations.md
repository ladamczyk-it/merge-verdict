---
title: 'ADR 0005: One public App for multiple orgs'
sidebar_label: 'ADR 0005: Multiple installations'
description: 'Why Merge Verdict runs one public GitHub App across organizations and treats GITHUB_APP_INSTALLATION_ID as a strict security boundary.'
keywords:
  - adr 0005
  - github app
  - multi-org
  - installation id
sidebar_position: 5
---

# One public App and one server for several installations

The court reviews pull requests of several organizations. A private GitHub App can be installed only on the account that owns it, so the App is public and one server handles all its installations. Anyone can install a public App, and GitHub signs their events with our secret too, so the list of installation ids in `GITHUB_APP_INSTALLATION_ID` is a security boundary: unlisted installations never open a case, clone code, or run an AI CLI (they may only receive a single unconfigured notice comment on PR open/reopen/ready-for-review pointing to the setup docs), and a case whose installation was taken off the list fails for good.

## Considered Options

- **One private App and one server per organization:** no code, but separate secrets, ports, data folders and CLI logins, and two servers could use the same subscriptions at once.
- **One private App per organization on one server:** several keys and webhook secrets, and another bot name in each organization.
- **A list of organization names:** readable and survives a reinstall, but a name can be changed and then registered by somebody else.
