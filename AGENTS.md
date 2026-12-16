# AGENTS.md — Operational Guide & Engineering Standards (V2)

## Project Identity
**GridForge Studio V2** — An enterprise-grade AI image generation, 3×3 visual grid ideation, spatial 3D camera blocking, selective 4K upscaling, Image-to-Video storyboard orchestration, and pre-production export platform.

## Tech Stack (Mandatory — Do Not Substitute)
- **Framework:** Next.js 15 (App Router, TypeScript strict mode)
- **UI & Styling:** Tailwind CSS v4, Lucide Icons, Radix UI primitives, Framer Motion
- **3D & Canvas Graphics:** Three.js (`three` + `@types/three`) for interactive 3D Spatial Camera Stage & Depth Parallax; HTML5 Canvas / SVG for Mask Inpainting Brush & Safe-Zones
- **State Management:** Zustand (canvas, undo/redo command stack, selection state) + TanStack Query + Server-Sent Events (SSE) for real-time progressive tile streaming
- **Database & ORM:** PostgreSQL + Prisma ORM (with SQLite compatibility for local test execution)
- **Object Storage:** S3-compatible storage (`@aws-sdk/client-s3`) with local filesystem adapter (`public/media`) when `STORAGE_DRIVER=local`
- **AI Orchestration & Multi-Provider Failover:**
  - Structured LLM Director: OpenAI SDK (`gpt-4o` / `o3-mini` with strict JSON Schema output) + Anthropic fallback
  - Image Generation, Inpainting & ControlNet: Fal.ai (`flux-pro`, `flux-redux`, `flux-fill`, `clarity-upscaler`, `depth-anything-v2`, `bria-rmbg`) + Replicate fallback
  - Image-to-Video & Audio: Kling / Runway / Veo video adapter + ElevenLabs / MMAudio ambient Foley SFX adapter
- **Media & Export Processing:** `sharp` (3×3 slicing, compositing, `.cube` 3D LUT interpolation, EXIF/XMP metadata embedding, contact sheet headers), `pdf-lib` (annotated storyboard shot-list PDF), `fluent-ffmpeg` + `@ffmpeg-installer/ffmpeg` (Ken Burns MP4 animatic with audio track & EDL/FCPXML timecode export)
- **Testing:** Vitest (unit & API integration tests) + Playwright (E2E canvas flows)

## Commands
- `npm install` — Install dependencies
- `npx prisma generate && npx prisma db push` — Sync database schema
- `npm run typecheck` — Run `tsc --noEmit`
- `npm run lint` — Run ESLint
- `npm run test` — Run Vitest test suite
- `npm run build` — Production Next.js build

## Non-Negotiable Engineering Rules
1. **Zero Placeholders:** Never write `// TODO`, `// implement later`, mock lorem ipsum functions, or hardcoded dummy JSON responses in production routes. Every service must execute real logic, real `sharp` image transforms, real `pdf-lib` rendering, real `ffmpeg` video rendering, real XML/EDL generation, and real provider HTTP calls (with clean dependency-injected mock adapters ONLY inside `tests/`).
2. **Atomic Task Execution:** In each Ralph iteration, pick the single highest-priority unchecked task in `IMPLEMENTATION_PLAN.md`, implement it completely across backend and frontend, verify all backpressure commands pass, check off the task in `IMPLEMENTATION_PLAN.md`, and commit.
   - **Who commits:** The Verifier commits each task right after all backpressure commands pass and before emitting `task.completed`. Before selecting a new task, run `git status`; if a verified task is still uncommitted, commit it first. Stage only the files that belong to the task, and leave out `prisma/dev.db` and generated media. Commit locally to the current branch only: never push, merge, or switch branches.
3. **Completion Signal:** Output `LOOP_COMPLETE` ONLY when every single phase and task in `IMPLEMENTATION_PLAN.md` is checked `[x]` and `npm run typecheck && npm run lint && npm run test && npm run build` exits with code `0`.
