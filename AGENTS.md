# Mimi Seed SDK — Codex contributor guide

This repository is the public developer-tooling source of truth for Mimi Seed. It contains two independently
built npm packages: the `mimi-seed` CLI and the `@yoonion/mimi-seed-mcp` local stdio MCP server.

## Start here

Before non-trivial work, read [`docs/domain/_index.md`](docs/domain/_index.md). It routes each task to the
smallest relevant structural document and records which files are authoritative. Do not load the whole domain
folder by default.

Use the following task map after reading the index:

| Task | Read first |
|---|---|
| "How do I do this?" — ordered per-task checklist and the guard that catches a miss | [`docs/domain/recipes.md`](docs/domain/recipes.md) |
| A test went red, or which guard owns which fact | [`docs/domain/testing.md`](docs/domain/testing.md) |
| Package layout, MCP bootstrap, register pattern | [`docs/domain/architecture.md`](docs/domain/architecture.md) |
| Add, rename, or debug an MCP tool | [`docs/domain/tool-catalog.md`](docs/domain/tool-catalog.md) |
| Credentials, OAuth, service accounts, JWT | [`docs/domain/auth-credentials.md`](docs/domain/auth-credentials.md) |
| Google or Apple API calls and error translation | [`docs/domain/external-apis.md`](docs/domain/external-apis.md) |
| CLI commands, init, setup, deploy | [`docs/domain/cli-deploy.md`](docs/domain/cli-deploy.md) |
| Skills, manifests, or Codex plugin packaging | [`docs/domain/skills-plugins.md`](docs/domain/skills-plugins.md) |
| Unexpected behavior or a known trap | [`docs/domain/pitfalls.md`](docs/domain/pitfalls.md) |

[`docs/agent-guide.md`](docs/agent-guide.md) is for an agent **using** Mimi Seed tools at runtime. It is not the
implementation guide for this repository.

This file and [`CLAUDE.md`](CLAUDE.md) (Claude Code) carry the same contract — keep them aligned when either
changes.

## Repository map and ownership

| Path | Owner / purpose |
|---|---|
| `packages/cli/` | `mimi-seed`: onboarding, local/CI orchestration, remote HTTP MCP setup |
| `packages/mcp-server/` | `@yoonion/mimi-seed-mcp`: local stdio MCP, domain tools, auth setup binaries |
| `packages/core/` | Private, never-published shared source both packages compile in (Release Doctor, `.mimi-seed.json` reader, atomic writes, AI contract, …); imported as `#core/<path>.js` |
| `skills/` | Claude Code and Codex skill sources |
| `.codex-plugin/`, `.mcp.json` | Codex plugin and MCP registration sources |
| `.agents/plugins/marketplace.json` | Codex marketplace manifest |
| `plugins/mimi-seed/` | Generated Codex distribution; never edit directly |
| `docs/domain/` | Contributor ontology: architecture, ownership, SSOTs, and pitfalls |
| `docs/agent-guide.md` | Runtime tool-calling contract for AI agents |
| `docs/{from-source,credentials,troubleshooting}*.md` | Public onboarding docs; English/Korean mirrors |

The private web console is a separate repository with a different transport and auth model. Keep SDK package
implementation here; describe only the public boundary to the web console.

## Codex integration contracts

- `mimi-seed init` scaffolds `AGENTS.md` in a user's project alongside Claude Code context.
- `mimi-seed mcp codex --write` writes the remote HTTP MCP registration to `~/.codex/config.toml`.
- A complete from-source Codex setup installs the repository marketplace/plugin, not only an MCP block, so the
  user receives both the server and `skills/`. See [`docs/from-source.md`](docs/from-source.md).
- Plugin or MCP registration changes must keep Codex and Claude Code guidance aligned where their behavior is
  equivalent, while preserving client-specific instructions where it differs.

## Working rules

1. Check `git status --short` before editing. Preserve unrelated user changes and do not rewrite generated or
   lock files unless the task requires it.
2. Treat code as the final source of truth. Use the SSOT and drift table in the domain index before updating a
   mirrored document.
3. Keep changes in the owning package. The two packages are not a workspace and do not import each other. Code
   both need lives once in `packages/core` (dependency-free, imported as `#core/<path>.js`; the CLI bundles it,
   mcp-server compiles it into `dist/core`). Never copy code between the packages — move it into core
   (`docs/domain/recipes.md` §8), then build and test both packages.
4. Keep register files thin: schemas and MCP handlers live in `registers/`; business logic lives in the domain's
   `tools.ts` or focused module. A **new** register module is wired into `packages/mcp-server/src/server.ts`
   (`buildServer`), not `src/index.ts` — or, for a social domain (`"server": "social"` in the manifest), into
   `src/social-server.ts`; the main server never imports social code (`social-boundary.test.ts`). Tools register through the `ToolRegistrar` (`lib/tool-registrar.ts`);
   a tool's read / write / destructive classification lives in `tool-manifest.json` and drives its annotations
   and confirm guard.
5. Preserve ESM conventions: TypeScript source imports use `.js` specifiers. Tool names are `snake_case`, files
   are `kebab-case`, and domain directories are lowercase.
6. This is a public repository. Never commit, print, or document secrets, real app/account identifiers, local
   credential contents, or private console internals. Tests and examples must use obvious placeholders.
7. User-facing onboarding applies to Claude Code and Codex when both support the workflow.

Package-specific rules live in [`packages/cli/AGENTS.md`](packages/cli/AGENTS.md) and
[`packages/mcp-server/AGENTS.md`](packages/mcp-server/AGENTS.md). They apply in addition to this file.

## Documentation and generated files

- Do not repeat parameters already defined by a tool schema, or flags already defined by the `usage.<command>`
  entries in `packages/cli/src/help.ts`; link to the owning source instead.
- Never put release version numbers in domain docs. The root `package.json` and version scripts own them.
- Use “150+” in prose and name domains rather than counting them. Exact tool **and domain** counts belong only
  in `tool-manifest.json` and the blocks generated from it (`docs/domain/tool-catalog.md`, the README tool tables)
  — `docs-drift.test.ts` rejects a hard-coded count in any other contributor or agent-facing document.
- Text between `<!-- generated:… -->` markers (tool catalog, README tool tables, agent-guide `select:` batches) is
  written by `scripts/gen-docs.mjs` from `tool-manifest.json` + `scripts/docs-spec.mjs`. Edit those inputs, then
  `npm run plugin:sync`; `npm run plugin:check` fails on a stale block.
- Keep English and `.ko` onboarding documents structurally equivalent when changing user-facing guidance.
- Changes to `.codex-plugin/`, `.mcp.json`, `skills/`, `docs/`, `LICENSE`, `SECURITY.md`, `.codexignore`, or
  `tool-manifest.json` require
  `npm run plugin:sync`. Commit what it regenerated (generated doc blocks, `plugins/mimi-seed/`); do not hand-edit it.
- `packages/core` may import only `node:` builtins and its own files, and never calls `fetch`;
  `core-boundary.test.ts` enforces it, because the installed packages have no `node_modules` for core.

## Verification

Run the narrowest relevant checks first, then the owning package's full checks:

```powershell
# CLI change
npm run build --prefix packages/cli
npm test --prefix packages/cli

# MCP server change
npm run build --prefix packages/mcp-server
npm test --prefix packages/mcp-server

# Plugin, skills, copied docs, manifests, or release metadata
npm run plugin:check

# Cross-package or release-ready verification
npm test
```

The root `npm test` checks Codex plugin drift, runs the `scripts/*.test.mjs` repository guards (`npm run
test:scripts`, e.g. each package's lockfile root against its `package.json`), and runs both package test suites. The root `npm run build` is a
bootstrap operation that installs and builds both packages; prefer package-scoped builds during normal edits.

`packages/cli` builds with `tsup`, which does **not** type-check, and the `packages/mcp-server` build config
excludes `src/__tests__`; so both packages' `npm test` run `npm run typecheck` (`tsc --noEmit`, tests included —
mcp-server via `tsconfig.lint.json`) before lint and vitest, and you can run that step alone while iterating. To run a
single test file: `npx vitest run src/__tests__/<file>.test.ts` from inside the package. Test names and failure
messages are Korean and usually name the fix; [`docs/domain/testing.md`](docs/domain/testing.md) maps every guard
to the fact it protects.
