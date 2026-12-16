# GridForge Studio V2

GridForge Studio V2 is an AI storyboard, 3×3 visual grid ideation, spatial 3D camera blocking, selective 4K upscaling, Image-to-Video orchestration, and pre-production export studio built with **Next.js 15** (App Router, TypeScript strict mode).

## Tech Stack

- **Framework:** Next.js 15 (App Router, React 19, TypeScript strict mode)
- **UI & Styling:** Tailwind CSS v4, Lucide Icons, Radix UI (`@radix-ui/react-dialog`, `dropdown-menu`, `slider`, `tabs`), Framer Motion
- **3D & Canvas Graphics:** Three.js (`three` + `@types/three`) for the interactive 3D Spatial Camera Stage, plus HTML5 Canvas / SVG for brush-mask inpainting, 2.5D depth parallax, and safe-zone overlays
- **State & Streaming:** Zustand (undo/redo command history stack), TanStack Query, Server-Sent Events (SSE) for progressive tile streaming
- **Database & ORM:** Prisma ORM (`prisma/schema.prisma`) with SQLite default for local dev/test and PostgreSQL compatibility for production
- **Storage:** Local filesystem (`public/media`, served via `/media/[...path]`) or S3-compatible object storage (`@aws-sdk/client-s3`)
- **AI Orchestration & Failover:**
  - **Structured LLM Directors:** Gemini primary (`gemini-4-hydrogen`) with OpenAI (`gpt-4o`) and Anthropic (`claude-3-5-sonnet-20241022`) fallback using strict JSON parsing and Zod validation
  - **Media Providers:** Fal.ai primary (`flux-pro`, `flux-redux`, `flux-pro/v1/fill`, `clarity-upscaler`, `depth-anything-v2`, `bria-rmbg`, video & audio adapters) with Replicate fallback, circuit breaker, and `ProviderUsageLog` cost/latency telemetry
- **Media & Export Processing:** `sharp` (3×3 slicing, branded slate contact-sheet compositing, Adobe `.cube` 3D LUT trilinear interpolation, EXIF/XMP metadata embedding), `pdf-lib` (multi-page annotated storyboard PDF shot-list), `fluent-ffmpeg` + `@ffmpeg-installer/ffmpeg` (24fps Ken Burns MP4 animatics, multi-clip video stitching + AI Foley audio muxing), `archiver` (batch ZIP downloads)
- **Testing:** Vitest (`npm run test`) and Playwright (`npm run test:e2e`)

---

## Core Capabilities

### 1. Progressive 3×3 Grid Generation & Workflow Presets
- **7 Built-In Workflow Presets:** `cinematic_default`, `youtube_thumbnail`, `narrative_storyboard`, `product_commercial`, `anime_animation`, `game_environment`, and `architectural_viz`.
- **Custom 9-Slot Presets:** Create, edit, and reuse custom 9-slot shot/lens/camera templates via `/api/presets`.
- **Real-Time SSE Streaming:** `POST /api/grids/generate` + `GET /api/grids/[gridId]/stream` emits `plan_ready`, `tile_started`, `tile_completed`, `tile_failed`, `composite_ready`, and terminal `grid_completed` / `grid_failed` events so tiles appear on canvas as each completes.
- **Aspect Ratios & Anchor Slots:** Supports `16:9`, `9:16`, `1:1`, and `2.39:1` with optional reference-image locking on slots `1`–`9`.

### 2. Style DNA, Asset Locker & `.cube` 3D LUT Grading
- **Style DNA Extraction:** `POST /api/styles/extract-dna` analyzes uploaded reference images into a reusable 5-swatch palette, lighting, subject/environment DNA, lens geometry, and suggested LUT.
- **Multi-Subject Asset Locker:** Lock up to 3 concurrent `AssetLockerItem` tokens per grid (`character`, `mascot`, `product`, `environment`, `style_dna`) with per-frame `1`–`9` presence rules and automatic BRIA-RMBG background removal (`POST /api/assets/[assetId]/remove-bg`).
- **Real 3D `.cube` Color Grading:** Apply 5 built-in LUT presets (`Natural`, `cinematic_teal_orange`, `bleach_bypass`, `warm_vintage`, `noir_monochrome`) or upload/link any Adobe 3D `.cube` LUT (`LUT_3D_SIZE`).

### 3. Interactive Canvas, 3D Camera Stage & Brush-Mask Inpainting
- **Drag-Reorder & Non-Destructive History:** Swap or permute tiles (`POST /api/grids/[gridId]/reorder`) with automatic contact-sheet re-stitching and full `GridActionHistory` Undo/Redo (`POST /api/grids/[gridId]/history/[actionId]/restore`).
- **A/B Wipe Comparator & Tile Inspector:** Compare `previousImageUrl` vs. current tile with an interactive wipe slider and inspect seed, focal length, aperture, motion cue, and generation prompt.
- **3D Spatial Camera Stage (`SpatialCameraModal`):** Three.js 3D frustum stage (with 2D SVG fallback) for orbiting azimuth (`-180°` to `180°`), elevation (`-45°` to `85°`), focal length (`14mm`–`135mm`), aperture (`f/1.2`–`f/16`), camera adjustment presets, and deterministic seed locking via `POST /api/grids/[gridId]/frames/[frameIndex]/regenerate`.
- **Brush-Mask Inpainting & Depth/Cutout:** Paint alpha masks in `InpaintModal` (adjustable brush, eraser, edge blur, invert mask) with server-side pixel-exact unmasked preservation (`POST /api/grids/[gridId]/frames/[frameIndex]/inpaint`). Extract 16-bit grayscale depth maps and transparent RGBA subject cutouts (`POST /api/frames/[frameId]/depth-and-cutout`) with interactive 2.5D depth-parallax preview.
- **Recursive Branching & Pinboard:** Branch any frame into a child 3×3 grid (`POST /api/grids/[gridId]/frames/[frameIndex]/branch`) and aggregate cherry-picked frames across grids into a synthesized "Best-Of" grid (`POST /api/projects/[projectId]/pinboard-grid`).

### 4. Upscaling, Video Orchestration & Pre-Production Exports
- **Selective 1K / 2K / 4K Upscaling:** Upscale tiles (`POST /api/frames/[frameId]/upscale`) with `faceEnhance`, EXIF/XMP prompt metadata embedding (`png`, `jpg`, `webp`), and batch ZIP export (`GET /api/grids/[gridId]/download-zip`).
- **Multi-Platform Thumbnail Safe-Zone & Colorblind Simulator:** Preview `youtube_desktop`, exact `168×94px` `youtube_mobile`, `shorts_tiktok`, and `instagram_reels` crops with collision detection, draggable WCAG-graded headline typography, and SVG `feColorMatrix` vision simulation (`deuteranopia`, `protanopia`, `grayscale`, `low_contrast_mobile`).
- **AI Script-to-Grid Breakdown:** Parse screenplays, YouTube scripts, or commercial voiceovers into sequential 9-beat scenes (`POST /api/scripts/parse-to-grids`).
- **Image-to-Video & AI Foley Audio:** Generate keyframe transitions (`POST /api/videos/transition`) and chain multi-clip sequences (`POST /api/videos/sequence`) with optional Track A1 AI Foley/SFX audio muxing.
- **Studio & NLE Exports:**
  - Annotated multi-page storyboard PDF shot-list (`POST /api/grids/[gridId]/export/pdf`) and branded contact sheet (`POST /api/grids/[gridId]/export/contact-sheet`)
  - 24fps Ken Burns MP4 animatic (`POST /api/grids/[gridId]/export/animatic`)
  - Industry-standard CMX 3600 `.edl` and Final Cut Pro `.fcpxml` v1.10 timelines (`GET /api/grids/[gridId]/export/nle`)

### 5. Client Review Links & Telemetry
- **Client Review Share Links:** Generate password-optional read-only review links (`/review/[token]`, `POST /api/grids/[gridId]/share`) with spatial `(x, y)` pin-comments and per-frame approval status (`pending`, `approved`, `revision_needed`).
- **Cost & Latency Telemetry:** Inspect per-project and per-grid provider usage, compute credits, latency, and resolution breakdown (`GET /api/projects/[projectId]/telemetry`).

---

## Keyboard Shortcuts (`GridCanvas`)

- `Cmd/Ctrl + Z` — Undo last grid action (outside form inputs)
- `Cmd/Ctrl + Shift + Z` — Redo last undone grid action (outside form inputs)
- With a completed grid tile focused:
  - `I` — Open Seed / Lens / Prompt Inspector
  - `C` — Open 3D Spatial Camera Stage
  - `M` — Open Brush-Mask Inpainting & Depth/Cutout Modal
  - `B` — Expand / Branch from This Frame
  - `U` — Open 1K/2K/4K Upscale & Export Panel
  - `V` — Open Image-to-Video Transition Panel
  - `Space` — Open Multi-Platform Thumbnail Safe-Zone & Colorblind Simulator
  - `Shift + ArrowLeft / ArrowRight / ArrowUp / ArrowDown` — Swap tile with neighbor

---

## Quickstart

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure Environment
```bash
cp .env.example .env
```
Populate at least one LLM key (`GEMINI_API_KEY`, `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`; the first one set, in that order, is used first) and at least one media provider key (`FAL_KEY` or `REPLICATE_API_TOKEN`). With missing credentials, AI routes respond with HTTP `503` (there is no offline mock fallback in `src/`).

### 3. Initialize Database (Prisma)
```bash
npx prisma generate
npx prisma db push
```
By default `.env.example` uses SQLite (`DATABASE_URL="file:./dev.db"`). For PostgreSQL in production, update the `datasource db` provider in `prisma/schema.prisma` to `"postgresql"` and supply a PostgreSQL `DATABASE_URL`.

### 4. Run the Development or Production Server
```bash
# Development
npm run dev

# Production
npm run build
npm run start
```
Open `http://localhost:3000`.

---

## Available Scripts

| Command | Description |
| :--- | :--- |
| `npm run dev` | Start Next.js development server |
| `npm run build` | Build production Next.js bundle |
| `npm run start` | Start production Next.js server |
| `npm run typecheck` | Run TypeScript compiler check (`tsc --noEmit`) |
| `npm run lint` | Run ESLint (`next lint`) |
| `npm run test` | Run Vitest unit and API integration suite (`tests/unit`, `tests/api`) |
| `npm run test:e2e` | Run Playwright E2E suite (`tests/e2e`) against `next start` + local provider stub server. The production bundle is rebuilt whenever `src/`, the Prisma schema or the build configuration changed since the harness last built it; `E2E_FORCE_BUILD=1` always rebuilds |

---

## Environment & Production Notes

- **Storage (`STORAGE_DRIVER`):**
  - `local` (default): Writes generated media under `public/media/` and serves dynamic files written after boot via `GET /media/[...path]` (`src/app/media/[...path]/route.ts`).
  - `s3`: Uses `@aws-sdk/client-s3` with `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and `S3_PUBLIC_BASE_URL`.
- **Client Review Signing (`SHARE_TOKEN_SECRET`):**
  - Always set a strong `SHARE_TOKEN_SECRET` (or `AUTH_SECRET`) in production. When omitted, `src/lib/review/share-auth.ts` generates a random in-memory secret per process, which invalidates active client review cookies/tokens on restart or across workers.
- **Studio Access Key (`STUDIO_ACCESS_KEY`):**
  - Set `STUDIO_ACCESS_KEY` whenever review links go to people who must not act as the Studio. Review pages share the Studio's origin and there are no user accounts: with the key set, `POST /api/studio/session` issues the Studio session cookie only to a caller presenting the key (the Studio prompts the operator once per browser), and that session is required for share-link create/list/revoke, comment resolve/edit/delete, and comment/approval writes without a share token. Without the key, any caller that can reach the server can obtain the session, so `allowComment=false` is not enforced against a reviewer who calls the API directly. The other Studio routes (for example `GET /api/grids/[gridId]`) are not gated by this key.
- **Process Topology (SSE & Grid Locks):**
  - `GridStreamManager` (`src/lib/grids/grid-stream-manager.ts`) and per-grid mutation locks (`withGridLock`) run in-process. Deploy as a single Node.js instance (or ensure sticky routing to the originating instance during active generation streams).
- **Provider Gateway & Timeout Overrides:**
  - Set `GEMINI_BASE_URL`, `OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL`, `FAL_BASE_URL`, `FAL_QUEUE_BASE_URL`, or `REPLICATE_BASE_URL` for proxies/gateways (plain `http(s)` URLs without query strings or credentials).
  - Tune per-attempt deadlines with `LLM_TIMEOUT_MS` (default `90000`), `AI_PROVIDER_TIMEOUT_MS`, or `AI_PROVIDER_TIMEOUT_MS_<OPERATION>` (`TILE_IMAGE`, `TILE_INPAINT`, `DEPTH_MAP`, `REMOVE_BG` `45000`; `UPSCALE_4K`, `FOLEY_AUDIO` `120000`; `VIDEO_GEN` `600000`).

---

## API Routes Overview

- **Projects & Telemetry:** `GET/POST /api/projects`, `GET /api/projects/[projectId]/grids`, `POST /api/projects/[projectId]/pinboard-grid`, `GET /api/projects/[projectId]/telemetry`
- **Grids, Presets & Streaming:** `POST /api/grids/generate`, `GET /api/grids/[gridId]`, `GET /api/grids/[gridId]/stream`, `GET/POST /api/presets`, `GET/PATCH/DELETE /api/presets/[presetId]`
- **Canvas Editing & History:** `POST /api/grids/[gridId]/reorder`, `GET /api/grids/[gridId]/history`, `POST /api/grids/[gridId]/history/[actionId]/restore`, `POST /api/grids/[gridId]/frames/[frameIndex]/regenerate`, `POST /api/grids/[gridId]/frames/[frameIndex]/inpaint`, `POST /api/grids/[gridId]/frames/[frameIndex]/branch`
- **Assets & Style DNA:** `POST /api/styles/extract-dna`, `GET/POST /api/assets`, `GET/PATCH/DELETE /api/assets/[assetId]`, `POST /api/assets/[assetId]/remove-bg`
- **Upscaling & Derived Maps:** `GET/POST /api/frames/[frameId]/upscale`, `GET/POST /api/frames/[frameId]/depth-and-cutout`, `GET /api/grids/[gridId]/download-zip`
- **Video, Audio & Scripts:** `POST /api/videos/transition`, `GET /api/videos/transition/[transitionId]`, `POST /api/videos/sequence`, `GET /api/videos/sequence/[sequenceId]`, `POST /api/scripts/parse-to-grids`
- **Exports & Client Review:** `POST /api/grids/[gridId]/export/pdf`, `POST /api/grids/[gridId]/export/contact-sheet`, `POST /api/grids/[gridId]/export/animatic`, `GET /api/grids/[gridId]/export/nle`, `GET/POST /api/grids/[gridId]/share`, `DELETE /api/grids/[gridId]/share/[shareId]`, `GET/POST /api/frames/[frameId]/comments`, `PATCH/DELETE /api/frames/[frameId]/comments/[commentId]`, `PATCH /api/frames/[frameId]/approval`, `GET /api/review/[token]`, `POST /api/review/[token]/verify`
