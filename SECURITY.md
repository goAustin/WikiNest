# Security Policy

## Reporting a Vulnerability

Please report security issues privately instead of opening a public issue. If this repository is hosted on GitHub, use GitHub private vulnerability reporting when available. Otherwise, contact the maintainers through the repository owner profile.

Include:

- Affected version or commit.
- Steps to reproduce.
- Impact and any known mitigations.
- Whether credentials, local files, or model-provider accounts may be exposed.

## Sensitive Data

Never commit:

- `.env` files or provider API keys.
- Runtime vault data under `workspace/`.
- Generated search indexes under `.kb/`.
- Private planning documents or local agent instructions.

Before making a fork or mirror public, scan the full Git history for secrets and private documents.
