# IMPLEMENTATION_PLAN.md — GridForge Studio V2 (Full 30-Improvement Roadmap)

## Phase 1: Foundation, Expanded Database Schema & Media Engine
- [x] **1.1 Project Bootstrap & Full Dependency Suite:** Initialize Next.js 15 TypeScript app, Tailwind v4, ESLint, Vitest, Playwright, `three`, `@types/three`, `sharp`, `pdf-lib`, `fluent-ffmpeg`, `@ffmpeg-installer/ffmpeg`, `zod`, `zustand`, `@tanstack/react-query`, `@aws-sdk/client-s3`, `archiver`. Configure `package.json` scripts (`typecheck`, `lint`, `test`, `build`).
- [x] **1.2 Prisma Schema & Repository Layer (V2):** Implement `prisma/schema.prisma` (`Project`, `GridGeneration`, `GridFrame`, `GridActionHistory`, `UpscaledAsset`, `VideoTransition`, `AssetLockerItem`, `CustomWorkflowPreset`, `ShareLink`, `FrameComment`, `ProviderUsageLog`) per `.ralph/specs/01-architecture-and-schema.md`. Generate Prisma client and write repository helpers + tests.
- [ ] **1.3 Unified Storage & Sharp Media Processor (`.cube` LUTs + EXIF + Contact Sheet):** Implement `src/lib/storage/media-store.ts` (local + S3) and `src/lib/media/image-processor.ts` (3×3 slicing, compositor with slate header, real `.cube` 3D LUT parser/applier, EXIF/IPTC prompt metadata injector).

## Phase 2: Verbatim AI Director Engines & Multi-Provider Failover
- [ ] **2.1 Verbatim V2 LLM System Prompts & Zod Schemas:** Create `src/lib/ai/prompts/grid-director.ts`, `src/lib/ai/prompts/upscale-director.ts`, and `src/lib/ai/prompts/video-director.ts` containing the full prompts (including 7 workflow presets, camera focal/aperture/DOF parameters, negative prompt hygiene, and lighting mood) and strict Zod schemas from `.ralph/specs/02-llm-prompt-engines.md`.
- [ ] **2.2 Multimodal LLM Client & Seed/Style Extraction:** Implement `src/lib/ai/llm-client.ts` with OpenAI primary + Anthropic fallback, multimodal reference image analysis, and `POST /api/styles/extract-dna` (extracts reusable `StyleDNA` JSON + palette swatches from any uploaded reference image).
- [ ] **2.3 Multi-Provider AI Adapters & Circuit-Breaker Failover:** Implement `src/lib/ai/providers/registry.ts` with automatic failover (Fal.ai → Replicate) and cost/latency telemetry logging (`ProviderUsageLog`) for: Image Generation, ControlNet Tile Upscaling, Masked Inpainting, Depth Map Estimation, Background Removal, Image-to-Video, and Ambient Foley Audio.

## Phase 3: Progressive 3×3 Grid Streaming, Custom Presets & Multi-Asset Composition
- [ ] **3.1 Progressive SSE Grid Generation (`POST /api/grids/generate` & `GET /api/grids/[gridId]/stream`):** Implement real-time Server-Sent Events streaming so each of the 9 tiles renders onto the user's canvas the instant it finishes, supporting all 7 built-in workflow presets (`cinematic_default`, `youtube_thumbnail`, `narrative_storyboard`, `product_commercial`, `anime_animation`, `game_environment`, `architectural_viz`) plus user-defined `CustomWorkflowPreset` templates.
- [ ] **3.2 Multi-Subject Asset Locker & Spatial Slot Assignment:** Upgrade Asset Locker API (`CRUD /api/assets`) to support up to 3 simultaneous `AssetLockerItem` tokens per grid (e.g., Character A + Character B + Product Prop) with per-frame presence rules and automatic background removal (`POST /api/assets/[assetId]/remove-bg`).
- [ ] **3.3 Undo/Redo Command Stack & Frame Reordering API:** Implement `POST /api/grids/[gridId]/reorder` (drag-and-drop swap of tile positions 1–9 with automatic contact-sheet re-stitching) and `POST /api/grids/[gridId]/history/[actionId]/restore` (non-destructive version history rollback).

## Phase 4: Precision Tile Editing, Masked Inpainting & 3D Camera Controls
- [ ] **4.1 Single-Tile Camera Rig Controls (`POST /api/grids/[gridId]/frames/[frameIndex]/regenerate`):** Implement granular camera & lighting adjustments (`zoom_in`, `zoom_out`, `orbit_left`, `orbit_right`, `low_angle`, `high_angle`, `golden_hour`, `dramatic_rim`, `dutch_tilt`, `macro_shift`) plus custom focal length (`14mm`–`135mm`), aperture (`f/1.2`–`f/16`), and deterministic seed locking.
- [ ] **4.2 Brush-Masked Regional Inpainting (`POST /api/grids/[gridId]/frames/[frameIndex]/inpaint`):** Accept base64 PNG alpha mask + localized prompt to surgically edit specific regions of a single tile (e.g., hand fix, prop swap, facial expression tweak) while keeping unmasked pixels 100% intact.
- [ ] **4.3 Recursive Frame Branching & Multi-Grid Pinboard (`POST /api/grids/[gridId]/frames/[frameIndex]/branch`):** Implement "Expand from This Frame" branching plus `POST /api/projects/[projectId]/pinboard-grid` allowing creators to cherry-pick favorite frames across multiple parent/child grids into a synthesized "Best-Of" 3×3 master grid.

## Phase 5: Selective 1K/2K/4K Upscaling, Depth Maps & Background Removal
- [ ] **5.1 Selective 1K/2K/4K Upscaling & Face/Texture Fidelity (`POST /api/frames/[frameId]/upscale`):** Implement 1K, 2K, and 4K upscaling with optional face-restoration toggle, lossless PNG + JPEG + WebP export, and batch ZIP download (`GET /api/grids/[gridId]/download-zip`).
- [ ] **5.2 Monocular Depth Map & Alpha Cutout Extraction (`POST /api/frames/[frameId]/depth-and-cutout`):** Generate 16-bit grayscale depth maps (for 3D parallax / After Effects displacement) and transparent PNG subject cutouts (for instant YouTube thumbnail compositing) from any tile.

## Phase 6: Image-to-Video Transitions, Multi-Clip Stitcher & AI Foley Audio
- [ ] **6.1 Start-to-End Keyframe Video Transition (`POST /api/videos/transition`):** Implement Image-to-Video transition generation between any Start Frame `[A]` and End Frame `[B]` with camera trajectory calculation and motion curve presets.
- [ ] **6.2 Multi-Clip Sequence Stitcher & AI Ambient Foley (`POST /api/videos/sequence`):** Chain multiple generated video clips (`Frame 1 → Frame 4 → Frame 5 → Frame 9`) into a unified rough-cut MP4 sequence, optionally layered with AI-generated ambient Foley/SFX audio (`ffmpeg` audio muxing).

## Phase 7: Studio Exports (PDF Shot-List, MP4 Animatic, NLE XML/EDL & Script Import)
- [ ] **7.1 AI Script-to-Grid Breakdown (`POST /api/scripts/parse-to-grids`):** Parse pasted screenplay scenes, YouTube video scripts, or commercial voiceover scripts into sequential 9-beat storyboard grids automatically.
- [ ] **7.2 Annotated PDF Shot-List & Branded Contact Sheet (`POST /api/grids/[gridId]/export/pdf`):** Render multi-page studio storyboard PDFs with custom studio logo/header, lens/camera specs, safe-zone notes, and director notes.
- [ ] **7.3 Ken Burns MP4 Animatic & NLE Timecode Export (`POST /api/grids/[gridId]/export/animatic` & `GET /api/grids/[gridId]/export/nle`):** Export 24fps MP4 animatics with per-frame Ken Burns zoom/pan + optional voiceover/Foley audio, AND export industry-standard CMX 3600 `.edl` and Final Cut Pro `.fcpxml` timelines for Premiere Pro / DaVinci Resolve.

## Phase 8: Collaboration, Share Links, Frame Annotations & Telemetry
- [ ] **8.1 Client Review Share Links & Frame Pin-Comments (`POST /api/grids/[gridId]/share` & `POST /api/frames/[frameId]/comments`):** Generate password-optional read-only review links where clients/directors can drop spatial `(x, y)` pin comments and approve/reject individual tiles.
- [ ] **8.2 Cost & Generation Telemetry Dashboard (`GET /api/projects/[projectId]/telemetry`):** Track per-grid and per-project AI compute credits, provider latency, and resolution breakdown.

## Phase 9: Creator Studio V2 Frontend Workspace
- [ ] **9.1 Studio Shell, Script Importer & 7-Preset Command Bar:** Build dark-mode studio workspace with plain-language prompt bar, Script-to-Grid modal, 7 built-in + custom workflow preset builder, `.cube` LUT uploader/selector, and real-time SSE progressive tile loader.
- [ ] **9.2 Interactive 3×3 Grid Canvas, Drag-Reorder, Undo/Redo & Tile Inspector:** Build `GridCanvas.tsx` supporting drag-and-drop tile reordering, `Cmd+Z` / `Cmd+Shift+Z` undo/redo, A/B before-after comparison slider, seed/lens inspector, and hover toolbar.
- [ ] **9.3 Interactive 3D Spatial Camera Stage (`SpatialCameraModal.tsx`):** Build a Three.js 3D viewport placing the reference subject at origin with virtual camera frustums for all 9 grid frames—allowing creators to orbit/elevate a virtual 3D camera widget to set exact azimuth, elevation, and focal length before regenerating a tile.
- [ ] **9.4 Brush-Mask Inpainting Canvas & Cutout/Depth Inspector (`InpaintModal.tsx`):** Build HTML5 canvas brush tool (adjustable brush size, eraser, invert mask) over any tile for regional inpainting, plus 2.5D depth-parallax preview and 1-click transparent cutout download.
- [ ] **9.5 YouTube Thumbnail Safe-Zone, Multi-Platform & Colorblind Simulator (`ThumbnailPreviewModal.tsx`):** Build live previewer supporting YouTube Desktop, YouTube Mobile (`168×94px`), YouTube Shorts/TikTok (`9:16`), Instagram Reels safe-zones, draggable headline typography, and WCAG deuteranopia/protanopia contrast simulation.
- [ ] **9.6 Multi-Asset Locker, Branching Tree, Pinboard & Client Review Drawer:** Build UI panels for Multi-Subject Asset Locker, interactive Parent/Child Branching Tree + "Best-Of" Pinboard aggregator, and Client Pin-Comment review mode.
- [ ] **9.7 Video Sequence Timeline, NLE Export & PDF/Animatic Modal:** Build multi-clip timeline sequencer with AI Foley audio toggle, inline MP4 player, and 1-click PDF / MP4 / `.edl` / `.fcpxml` export controls.

## Phase 10: End-to-End Verification & Production Hardening
- [ ] **10.1 Full Integration & E2E Test Suite:** Write Playwright and Vitest tests covering SSE progressive grid generation, 7 workflow presets, drag-reorder + undo/redo, 3D camera rig parameters, brush-mask inpainting, 4K upscaling, depth/cutout extraction, multi-clip video + Foley audio, PDF/MP4/EDL/FCPXML exports, and client pin-comments.
- [ ] **10.2 Final Production Audit:** Verify zero stubs/placeholders across `src/`, complete `.env.example` and `README.md`, and confirm clean `typecheck`, `lint`, `test`, and `build`.

## Execution Log
- Initialized GridForge Studio V2 master plan incorporating all 30 platform upgrades.
- Task 1.1 completed: Initialized Next.js 15 App Router project with TypeScript strict mode, Tailwind CSS v4, and complete dependency suite (`three`, `sharp`, `pdf-lib`, `fluent-ffmpeg`, `@ffmpeg-installer/ffmpeg`, `zod`, `zustand`, `@tanstack/react-query`, `@aws-sdk/client-s3`, `archiver`, `@prisma/client`). Verified all 4 backpressure checks (`typecheck`, `lint`, `test`, `build`) exit with code 0.
- Task 1.2 completed: Implemented prisma/schema.prisma with all 11 models per spec (Project, GridGeneration, GridFrame, GridActionHistory, UpscaledAsset, VideoTransition, AssetLockerItem, CustomWorkflowPreset, ShareLink, FrameComment, ProviderUsageLog). Generated Prisma client, configured portable SQLite dev/test & PostgreSQL prod compatibility, built type-safe repository layer across all entities, and added 14 Vitest unit tests (24/24 passing across project). All 4 backpressure checks (typecheck, lint, test, build) exit with code 0.
