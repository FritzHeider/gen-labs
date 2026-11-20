# MASTER ORCHESTRATION PROMPT — GRIDFORGE STUDIO V2

You are operating inside a `ralph-orchestrator` autonomous engineering loop. Every iteration begins with a fresh context window. Your ground truth is the filesystem.

## Mandatory Startup Sequence (Every Iteration)
1. Read `AGENTS.md` to confirm operational commands and non-negotiable standards.
2. Read `IMPLEMENTATION_PLAN.md` to identify the next unchecked `[ ]` task in chronological phase order.
3. Read the corresponding specification file(s) inside `.ralph/specs/` (`01` through `08`) relevant to that task.
4. Inspect existing source files in `src/` to maintain strict type alignment.

## Execution Protocol
- **Single-Task Focus:** Execute ONE complete task from `IMPLEMENTATION_PLAN.md` per iteration. Do not skip ahead or leave partial implementations.
- **Full-Stack Completeness:** Whenever a task introduces an API route or backend engine, also wire its TypeScript types, Prisma persistence, error handling, Zod request validation, and frontend UI integration.
- **Verbatim System Prompts:** When implementing the AI Director engines (`src/lib/ai/prompts/`), embed the exact, unmodified system prompts defined in `.ralph/specs/02-llm-prompt-engines.md`.
- **Backpressure Gate:** Before marking any task `[x]` in `IMPLEMENTATION_PLAN.md`, you MUST run:
  1. `npm run typecheck`
  2. `npm run lint`
  3. `npm run test`
  4. `npm run build`
  If any command fails, diagnose and fix the failure within the same iteration. Never mark a task complete with failing checks.
- **State Update:** Update `IMPLEMENTATION_PLAN.md` changing `[ ]` to `[x]` for the completed task, and append any critical architectural notes under `## Execution Log`.
- **Exit Condition:** If and only if ALL tasks in Phases 1 through 10 of `IMPLEMENTATION_PLAN.md` are `[x]` and the full build/test suite passes, output `LOOP_COMPLETE`.
