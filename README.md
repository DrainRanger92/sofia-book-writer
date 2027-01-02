# Sofia — a voice-first book assistant on Telegram, built by an agentic SDLC

**София (Sofia)** is a Telegram bot with a Mini App where an author writes a book by voice: dictations are transcribed and formatted into chapters, the text is edited by voice with a confirmation step, and a book, a chapter or a single sheet is exported to Markdown or DOCX.

This repository is two things at once:

- **the product** — `app/`: Telegram bot (grammy), Telegram Mini App (React 19), HTTP API and PostgreSQL 16, deployment for one server;
- **the delivery pipeline that builds it** — `orchestrator/` (Python package `aidevteam`), `specs/`, `dsh/`: an agent loop that takes a vague request, turns it into specs and tasks, implements them through LLM agents behind deterministic gates, writes its own ADRs and memory, and commits to `main`.

| Desk — day theme | Sheets feed |
| --- | --- |
| ![Desk, day theme](docs/screenshots/desk-day.png) | ![Sheets feed](docs/screenshots/desk-sheets.png) |

*Screens from the interactive design mockup (`specs/inbox/evidence/2026-12-21-sofia-desk-mockup/`); the app implements this single screen 1:1.*

## Status — 28 Dec 2026

- Active development: app **v0.113.0**, pipeline cycle **61**. **Beta in production** on a live server: **100 users**, no revenue yet.
- Built from the first commit in 13 days (11–24 Dec 2026): **169 commits**, **61 cycles**, **177 tasks closed**.

## What the numbers look like (as of 28 Dec 2026)

| Artifact | Count | Check it |
| --- | --- | --- |
| Pipeline cycles | 61 | `head -3 app/CHANGELOG.md` |
| Closed tasks | 177 | `grep -h 'статус: done' specs/*/tasks.md \| wc -l` |
| Specs (spec → plan → tasks) | 15 | `ls -d specs/0*/ \| wc -l` |
| Architecture decision records | 120 | `ls app/memory/decisions \| wc -l` |
| Cycle facts and cost reports | 253 | `ls app/memory/facts \| wc -l` |
| Project skills the agents load | 43 | `ls -d app/skills/*/ \| wc -l` |
| Test files / test cases | 169 / ~1,900 | `find app -name '*.test.ts*' \| wc -l` |
| Orchestrator | 3,300 LOC of Python + 15 test modules | `find orchestrator -name 'test_*.py' \| wc -l` |
| Commits signed `aidevteam-agent` | 107 of 169 | `git log --author=aidevteam-agent --oneline \| wc -l` |

## How the loop works

One `./aidevteam run` is one cycle; `./aidevteam watch` repeats while there is work:

`ANALYZE → PLAN → EXECUTE → REVIEW → VERIFY → LEARN → VERSION → COMMIT`

- **Roles** (`dsh/roles/`): analyst, planner, developer, reviewer — overlays for a headless agent CLI; all roles share one model route set in `aidevteam.toml`.
- **EXECUTE** — the developer implements the tasks of the current increment inside `app/`; a run that changed no file counts as a failure.
- **REVIEW** — an independent reviewer reads the diff against the acceptance criteria and must end with `VERDICT: APPROVE` or `VERDICT: ISSUES`; on issues the developer fixes them. The reviewer runs read-only and the cycle fails if the worktree changed during review. Rejected work after the iteration limit becomes a draft task, not a silent pass.
- **VERIFY** — deterministic gates the orchestrator runs itself: `npm test` (vitest, ~1,900 cases), `npm run lint` (tsc for server and web), a smoke start of the app with `GET /health` → 200 on a free port; for `sdlc:` tasks also the orchestrator's pytest suite and `aidevteam --version`. Protected paths (`orchestrator/`, `dsh/`, `docker/`, `aidevteam.toml`, the wrapper) cannot be changed by `app:` tasks.
- **LEARN** — the analyst writes the retrospective into `app/memory/facts/`, records architecture decisions as ADRs, adds a skill when a pattern repeats, updates the index. LEARN may write only markdown under `app/memory/` and `app/skills/`; anything else is reverted.
- **VERSION / COMMIT** — version and `app/CHANGELOG.md` are bumped; agent commits are signed `aidevteam-agent`, so `git log` shows what the agents wrote and what the owner wrote.
- **Failures and observability** — a broken cycle leaves its work behind; the state journal and WIP commits let the next cycle resume instead of starting over. Every cycle leaves a cost note (tokens, steps, tool calls, failures), and failures are analyzed from the traces of the agent sessions (per-role steps, tool calls, tokens); the fix goes into the harness — a skill, prompt or gate — not only into a note. Cycle 60 is a fair example: 12 transport failures (ETIMEDOUT) cost 62.7M tokens before the increment finally landed.
- **Model economics** — the loop runs on an efficient worker model: **DeepSeek V4.1 Flash 1214** via OpenCode Go. All **580 agent sessions** of the build (11–27 Dec 2026, 29,799 model responses) moved **4.61B tokens**: 111.8M input, 28.9M output, 4.47B cache reads. At Go's token prices ($0.15 input / $0.60 output / $0.003 cache read per 1M tokens; weekdays 01:00–04:00 and 06:00–10:00 UTC ×2) that is **$58.41 of metered usage**, covered by one **$10/month Go subscription** (the DeepSeek V4.1 Flash monthly allowance is $100; the busiest 5-hour window drew $4.54 of its $20 cap, the busiest week $38.02 of its $50 cap). The frontier model (Astra) was used only for use-case discovery and the first `product.md`.

Alongside the gates there is a separate testing layer: an offline eval of the LLM edit plan, run on demand and not a gate — it is outside `npm test`, `npm run lint`, `npm run build` and the orchestrator gates. The case, flags and report fields are described in `app/README.md` and the slice README `app/scripts/eval/edit-plan/README.md`.

## Why a sequential code factory, not parallel workers

The choice is deliberate. When a spec is fixed by someone else and speed is the constraint (the previous project, LUMUS), parallel workers in isolated git worktrees pay off. Sofia is my own idea whose shape is still being discovered: the bottleneck is finding the requirements, not producing code, so one analyst → planner → developer → reviewer conveyor with gates and a memory that improves each cycle is the cheaper design. The loop spends as much time renegotiating `specs/` as writing code.

## The product

- **One screen, "Desk"** (`/`): book cloud, search, lamp, sheets ribbon and a microphone; books, chapters, sheets, recording, editing, search, export and actions open as overlays and sheets with history and the Telegram BackButton.
- **Books and chapters**: create, rename, reorder by drag, move between books, read by paragraphs, word counts.
- **Dictation**: recording in ~25-second segments with live transcription, pause and resume, automatic split into parts at 60 minutes; voice in the TMA goes through ASR only.
- **Sheets** (Листы): a date-grouped feed of dictations; a sheet is attached to a chapter or dragged onto a book to become a chapter.
- **Voice edits**: "shorten the paragraph", "move", "delete the last one" come back as a plan that must be confirmed; the last edit can be undone.
- **Search**: hybrid search across sheets and chapters.
- **Export**: a book, chapter or sheet as Markdown or DOCX, delivered into the chat.
- **Offline**: an outbox queue with conflict handling for the TMA.
- **Design**: the «Рукопись» theme — day «Бумага», evening «Свеча» under the lamp; design tokens, contrast and reduced-motion, local fonts (Old Standard TT, PT Serif, Manrope).

The interface is Russian, like the authors it is made for.

## Architecture

- `app/src` — ports and adapters: domain and services, HTTP API, PostgreSQL migrations and repositories, adapters for Telegram (grammy), speech recognition (Gemini, Groq), LLM (Gemini, OpenCode), export (Markdown/DOCX) and audio storage.
- `app/web` — React 19 + Vite TMA, single screen with an overlay stack, drag and drop, offline outbox.
- `app/deploy` — multi-stage Dockerfile, Compose (app + `postgres:16-alpine` + Caddy with automatic HTTPS), health and ready probes, log rotation, backup and rollback runbook; `app/deploy/phone` — a container-less stand on a Linux phone.
- `orchestrator/src/aidevteam` — cycle, gates, tasks, state, git operations, watch.
- `specs/` — vision and 15 specs (`spec.md`, `plan.md`, `tasks.md`); `specs/inbox/` — drafts and evidence.
- `app/memory` — ADRs, facts, index; `app/skills` — 43 skills the agents load.

Read more: `app/README.md` (product manual, TMA scenarios, pilot checklist), `app/deploy/README.md`, `specs/product.md`, `specs/inbox/evidence/` for the interactive mockup and its design system.

## Run it

The pipeline (Python ≥ 3.9, git, agent CLI):

```sh
cp .env.example .env     # provider key, never committed
./aidevteam doctor       # components and the role map
./aidevteam status
./aidevteam next         # preview of the next cycle, deterministic, no LLM
./aidevteam run          # one cycle
./aidevteam watch        # run a cycle whenever work appears
```

The app (Node.js 22, PostgreSQL 16):

```sh
cd app && npm ci && cp .env.example .env && npm run migrate
npm run dev              # health on APP_PORT
npm test                 # no network, no tokens
```

Container mode for the pipeline: `AIDEVTEAM_DOCKER=1 ./aidevteam run`.

## Scope, honestly

This is a personal product and a method demo, not a customer deployment. The owner (one person) holds the product idea, vision and specs, acceptance criteria and acceptance, the UI and its design system, the architecture of the pipeline, and the final review and merge. Agents write the code inside the loop and are signed separately in the history. There is no revenue yet; the beta in production runs with 100 users. The numbers above are repository artifacts as of 28 December 2026.

Interface, specs, ADRs and commit messages are in Russian; this README is in English, the Russian version is [README.ru.md](README.ru.md).
