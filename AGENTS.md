# AGENTS.md

Shared instructions and durable repository conventions for all AI coding agents working on this project.

## Project Overview

**Aliança** is a shared responsibility web application for achieving goals, built with Next.js (App Router), React, and TypeScript.

## Architecture & Configuration

- **Framework**: Next.js with the App Router (`app/` at the repository root — no `src/` directory).
- **Language**: TypeScript with `strict: true` and `noEmit: true` (`tsconfig.json`).
- **Path Alias**: `@/*` resolves to the repository root (`./*`).
- **Next.js Config**: TypeScript configuration in `next.config.ts`.
- **Database**: Local PostgreSQL 19.0 running in Docker (`compose.yaml`), configured with local-only credentials in `.env.development`.
- **Package Manager**: `npm` (locked via `package-lock.json`). Use `npm` consistently to avoid lockfile drift.

## Common Commands

- `npm install` — Install dependencies.
- `npm run dev` — Start the local development server.
- `npm run build` — Build for production and validate TypeScript/Next.js compilation.
- `npm run start` — Start the production server after building.
- `npm run lint` — Run ESLint across the repository.
- `npm run format` — Format files with Prettier.
- `npm run format:check` — Check formatting with Prettier without modifying files.
- `npm test` — Build the production app and run Vitest tests (requires local Docker services running via `npm run services:up`).
- `npm run services:up` — Start local Docker services (PostgreSQL 19.0) and wait until healthy.
- `npm run services:stop` — Stop local Docker services without removing containers.
- `npm run services:down` — Stop and remove local Docker service containers.
- `npx tsc --noEmit` — Run standalone TypeScript type-checking.

## Development Guidelines

- **Type Safety**: Keep all code strictly typed and compatible with `tsconfig.json` (`strict: true`).
- **Next.js App Router**: Prefer Server Components by default; add `"use client"` only when client-side state, effects, event handlers, or browser APIs are needed.
- **Imports**: Use the `@/*` path alias for internal modules where helpful for clarity.
- **Minimalism**: Avoid adding new dependencies, tooling, or styling frameworks unless explicitly requested or justified by the task.
- **E2E Testing for Routes**: Every route (page or API Route Handler) must have an E2E test under `tests/` that exercises the real Next.js server (via `tests/helpers/server.ts`) and the real PostgreSQL database—do not mock the server or database.
- **Ignored Files**: Never commit generated artifacts or secrets (`.next/`, `out/`, `node_modules/`, `next-env.d.ts`, `*.tsbuildinfo`, or `.env*` files other than `.env.development`, which holds non-secret local development defaults).

## Git & Pull Request Workflow

- **Workflow (GitHub Flow)**: Follow GitHub Flow with `main` as the default branch. Always update `main` from `origin/main` before creating a new branch, never push directly to `main`, and open a Pull Request to merge changes back into `main`.
- **Branch Naming**: Use descriptive prefixed branch names (e.g., `feat/...`, `fix/...`, `chore/...`, `docs/...`).
- **Commits & PR Titles**: Follow Conventional Commits (e.g., `feat:`, `fix:`, `chore:`, `docs:`).
- **Verification**: Run `npm run build` (and any relevant checks/tests for the change) before opening or merging a PR.
- **Post-Merge Cleanup**: After a Pull Request is merged, switch back to `main`, pull the latest changes, and delete both the local and remote branches.

## Maintaining This File

- Keep `AGENTS.md` generic and applicable to all agents across all sessions.
- Only record durable architectural choices, commands, and repository conventions—do not add transient project status, temporary workarounds, or agent/environment-specific details.
