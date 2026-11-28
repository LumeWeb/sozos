# Sozos

Copy files from a cloud drive into Sia Storage.

This repository is a pnpm workspace: the package layout, one dependency version
per catalog entry, the formatter and linter, and the checks that run on every
push and pull request.

## What is here

- `pnpm-workspace.yaml` — `apps/*` and `libs/*`, and the single catalog that
  decides every third-party version.
- `turbo.json` — the task graph the package scripts run through.
- `tsconfig.base.json` — the compiler options every package extends.

## Checks

```sh
pnpm install --frozen-lockfile
pnpm fmt:check # prettier
```

CI runs these on every push and pull request.
