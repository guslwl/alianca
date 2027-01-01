# AGENTS.md

Shared instructions and durable repository conventions for all AI coding agents working on this project.

## Project Overview

**Aliança** is a shared responsibility web application for small groups to track annual SMART goals through synchronized biweekly check-ins, built with Next.js (App Router), React, TypeScript, and PostgreSQL.

## Reference Documentation

Read these durable specifications before designing or implementing features:

- `docs/PRODUCT_GUIDELINES.md` — Product vision, behavioral principles, domain rules, and v1.0 vs. v1.1 scope.
- `docs/DESIGN_SYSTEM.md` — Visual identity ("Caderno de Confiança"), Light/Dark tokens, typography, components, and anti-slop rules.
- `docs/SYSTEM_DESIGN.md` — Stack, PostgreSQL schema (`node-pg-migrate`), state rules, Magic Link auth, and idempotent cron + outbox architecture.

## Architecture & Configuration

- **Framework**: Next.js with the App Router (`app/` at the repository root — no `src/` directory).
- **Language**: TypeScript with `strict: true` and `noEmit: true` (`tsconfig.json`).
- **Path Alias**: `@/*` resolves to the repository root (`./*`).
- **Next.js Config**: TypeScript configuration in `next.config.ts`.
- **Database**: Local PostgreSQL 19.0 running in Docker (`compose.yaml`), configured with local-only credentials in `.env.development`. Use `pg` (parameterized typed SQL) and `node-pg-migrate` for versioned migrations — **no ORM abstraction** and **no PL/pgSQL triggers** in v1.0.
- **Auth, Authorization & Email**: Native Magic Link authentication (`GET /auth/verify` → `POST /api/v1/sessions`, `node:crypto` + `sessions` table), centralized resource/context authorization (`models/authorization.ts`), and transactional email via SMTP/Mailpit in dev/test and Resend in production (`infra/email.ts`).
- **Module Organization**: Follow the repository's conventional layout — `infra/` (database, email, errors, controller, migrations), `models/` (domain rules, auth, authorization), and `app/api/v1/` (REST Route Handlers).
- **Package Manager**: `npm` (locked via `package-lock.json`). Use `npm` consistently to avoid lockfile drift.

## Common Commands

- `npm install` — Install dependencies.
- `npm run dev` — Start the local development server.
- `npm run build` — Build for production and validate TypeScript/Next.js compilation.
- `npm run start` — Start the production server after building.
- `npm run lint` — Run ESLint across the repository.
- `npm run format` — Format files with Prettier.
- `npm run format:check` — Check formatting with Prettier without modifying files.
- `npm run migrations:create <name>` — Create a new UP-only TypeScript migration in `infra/migrations/` via `node-pg-migrate`.
- `npm test` — Build the production app, start PostgreSQL via Docker, run Next.js and Vitest in parallel via `concurrently`, and tear down Docker services at the end.
- `npm run services:up` — Start local Docker services (PostgreSQL 19.0) and wait until healthy.
- `npm run services:stop` — Stop local Docker services without removing containers.
- `npm run services:down` — Stop and remove local Docker service containers.
- `npx tsc --noEmit` — Run standalone TypeScript type-checking.

## Development Guidelines

- **Type Safety**: Keep all code strictly typed and compatible with `tsconfig.json` (`strict: true`).
- **Next.js App Router**: Prefer Server Components by default; add `"use client"` only when client-side state, effects, event handlers, or browser APIs are needed.
- **Server-Side Privacy & Projections**: Never use `SELECT *` when passing data to Client Components; enforce privacy boundaries (`private_notes`, `hope_note`, `letter_content`, BeReal lock, and `why_is_public`) in SQL queries and domain DTOs.
- **Imports**: Use the `@/*` path alias for internal modules where helpful for clarity.
- **Minimalism**: Avoid adding new dependencies, tooling, or styling frameworks unless explicitly requested or justified by the task.
- **E2E Testing for Routes**: Every route (page or API Route Handler) must have an E2E test under `tests/` that exercises the real Next.js server (via `tests/helpers/server.ts`) and the real PostgreSQL database—do not mock the server or database.
- **Forward-Only Migrations (UP Only)**: Store migrations in `infra/migrations/` and write **UP** migrations only—never write **DOWN** migrations (`-- Down Migration` or `down` exports). Revert or evolve schema changes with a new forward migration.
- **Ignored Files**: Never commit generated artifacts or secrets (`.next/`, `out/`, `node_modules/`, `next-env.d.ts`, `*.tsbuildinfo`, or `.env*` files other than `.env.development`, which holds non-secret local development defaults).

## Interface Copy & UI Hygiene (`unslop-ui`)

When writing or editing UI screens, components, or interface copy:

- A heading says what the section is. No eyebrow label above it, no decorative `01 //` numbering, no subtitle that repeats the heading, and no boilerplate footnote under a CTA or form.
- Never describe what is already visible or leak internal design notes into UI text.
- Badges and status indicators render from real exception state only — never render default-state badges or decorative status dots.
- No colored edge accent stripe (`border-l-4`) for emphasis, no decorative emoji, and no icon in a tinted square beside every item.
- Never join facts with `·` or `|`. Show each fact once per page.
- One border level per card, one dominant element, and one filled primary button per view. Use sentence case for headings and labels; reserve `font-mono` for codes, commands, and copyable IDs.
- No modal opens another modal: use inline confirmation or a step in the same dialog. Persist active tabs and filters in the URL.
- No decorative fade-ins on re-render, no `transition-all`, and no font-weight shift on selection.
- Literal, human copy with one consistent name per concept across all screens; no em dashes (`—`) in UI copy and no exclamation marks in system/confirmation messages.

## Git & Pull Request Workflow

- **Workflow (GitHub Flow)**: Follow GitHub Flow with `main` as the default branch. Always update `main` from `origin/main` before creating a new branch, never push directly to `main`, and open a Pull Request to merge changes back into `main`.
- **Branch Naming**: Use descriptive prefixed branch names (e.g., `feat/...`, `fix/...`, `chore/...`, `docs/...`).
- **Commits & PR Titles**: Follow Conventional Commits (e.g., `feat:`, `fix:`, `chore:`, `docs:`).
- **Verification**: Run `npm run build` (and any relevant checks/tests for the change) before opening or merging a PR.
- **Post-Merge Cleanup**: After a Pull Request is merged, switch back to `main`, pull the latest changes, and delete both the local and remote branches.

## Maintaining This File

- Keep `AGENTS.md` generic and applicable to all agents across all sessions.
- Only record durable architectural choices, commands, and repository conventions—do not add transient project status, temporary workarounds, or agent/environment-specific details.
