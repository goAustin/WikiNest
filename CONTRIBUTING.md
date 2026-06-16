# Contributing

Thanks for taking the time to contribute.

## Development Setup

Install dependencies:

```bash
pnpm install
cd ui
pnpm install
```

Copy the environment template if you need live model-backed workflows:

```bash
cp .env.example .env
```

Deterministic checks should pass without API keys.

## Validation

Run the focused checks before opening a pull request:

```bash
pnpm typecheck
pnpm check:api
pnpm check:schema
pnpm check:skills
pnpm check:gaps
cd ui
pnpm typecheck
pnpm build
```

If your change touches model providers, ingest, OpenCLI, or live browser flows, also run the relevant script and describe the required local setup in the pull request.

## Pull Requests

- Keep changes scoped to the issue or feature being addressed.
- Include tests or deterministic checks for behavior changes.
- Update public docs when setup, commands, or user-visible behavior changes.
- Do not commit `.env`, `workspace/`, `.kb/`, `docs/`, private planning files, or generated local artifacts.
- Mention any checks you could not run and why.

## Coding Style

Prefer small, direct changes that match the surrounding code. Avoid unrelated formatting churn and speculative abstractions.
