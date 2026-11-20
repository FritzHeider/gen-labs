# SPEC 01: System Architecture, Database Schema & 30-Feature Inventory

## 1. Complete 30-Improvement Architectural Matrix
GridForge Studio V2 expands the core 3×3 ideation engine with 30 production-grade capabilities:
1. **Progressive SSE Tile Streaming:** Tiles appear live on the 3×3 canvas as each completes rather than waiting for all 9.
2. **3 Additional Built-In Workflow Presets (7 Total):** Adds `anime_animation`, `game_environment`, and `architectural_viz` alongside `cinematic_default`, `youtube_thumbnail`, `narrative_storyboard`, and `product_commercial`.
3. **Custom User Workflow Preset Builder:** Creators can save custom 9-slot camera/shot matrices to PostgreSQL.
4. **AI Script-to-Grid Breakdown:** Converts pasted video scripts or screenplays into multi-grid 9-beat visual sequences.
5. **Style DNA Extractor:** Extracts reusable lighting, palette, and lens DNA from any uploaded image.
6. **Multi-Subject Asset Locker (Up to 3 Concurrent Tokens):** Combine Character A + Character B + Product Prop in the same grid.
7. **1-Click Subject Background Removal:** Generates clean alpha cutouts for Asset Locker items and grid tiles.
8. **Interactive 3D Spatial Camera Stage (Three.js):** Orbit/elevate a virtual 3D camera rig around the subject to set exact azimuth, elevation, and focal length.
9. **Granular Lens, Aperture & Seed Controls:** Override focal length (`14mm`–`135mm`), aperture (`f/1.2`–`f/16`), and deterministic seed per tile.
10. **Brush-Masked Regional Inpainting:** Paint a mask over any tile region to fix hands, swap props, or alter expressions without regenerating the whole frame.
11. **Drag-and-Drop Tile Reordering:** Rearrange any of the 9 tiles inside the grid and auto-rebuild the master contact sheet.
12. **Non-Destructive Undo/Redo Command Stack (`GridActionHistory`):** Full version history rollback across tile edits, reorders, and regenerations.
13. **A/B Before-After Split-Screen Comparator:** Interactive wipe slider comparing original vs. regenerated or 4K upscaled tiles.
14. **"Best-Of" Pinboard Grid Synthesizer:** Cherry-pick winning tiles from multiple branched grids into a new composite 3×3 grid.
15. **Custom `.cube` 3D LUT File Uploader & Real Trilinear Interpolation:** Upload industry `.cube` LUT files applied via `sharp`.
16. **EXIF/IPTC/XMP Metadata Embedding:** Automatically embeds shot type, lens, seed, and prompt metadata into exported PNG/JPEG files.
17. **Monocular 16-Bit Depth Map Extraction:** Generates depth maps for 2.5D parallax and After Effects / Blender workflows.
18. **Multi-Platform Safe-Zone Simulator:** Adds `9:16` YouTube Shorts, TikTok, and Instagram Reels UI overlays alongside YouTube Desktop & Mobile (`168×94px`).
19. **Colorblind & Low-Vision Thumbnail Legibility Simulator:** Simulates Deuteranopia, Protanopia, and low-contrast mobile screens.
20. **Multi-Clip Video Sequence Stitcher:** Chains multiple Start→End keyframe video clips into a unified rough-cut MP4 sequence.
21. **AI Ambient Foley & SFX Audio Track Generator:** Generates synchronized ambient soundscapes and muxes audio into video clips and animatics.
22. **NLE Timeline Export (`.edl` & `.fcpxml`):** Exports frame-accurate timelines for Adobe Premiere Pro, DaVinci Resolve, and Final Cut Pro.
23. **Custom Studio Branded Contact Sheets & PDF Headers:** Allows studios/agencies to brand PDF shot-lists and composite grids with custom studio names/logos.
24. **Password-Optional Client Review Share Links:** Generates shareable review URLs for directors and clients.
25. **Spatial `(x, y)` Pin-Comments & Tile Approval Workflow:** Collaborators click anywhere on a tile to leave pinned feedback and mark tiles Approved/Revision Needed.
26. **Multi-Provider Circuit-Breaker Failover:** Automatic Fal.ai ↔ Replicate and OpenAI ↔ Anthropic failover.
27. **Cost, Credit & Latency Telemetry Dashboard:** Real-time tracking of generation costs and latencies per project.
28. **Lossless PNG, JPEG & WebP Multi-Format Export:** Download upscaled 1K/2K/4K assets in WebP, JPEG, or 16-bit PNG.
29. **Keyboard-First Studio Shortcuts:** `1`–`9` tile focus, `R` re-roll, `B` branch, `U` upscale, `Space` preview, `Cmd+Z` undo.
30. **Face-Fidelity Restoration Toggle on 4K Upscale:** Dedicated facial micro-detail preservation mode for close-up thumbnails and portraits.

## 2. Database Schema (`prisma/schema.prisma`)
```prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

model Project {
  id          String              @id @default(cuid())
  title       String
  description String?
  studioBrand String?
  createdAt   DateTime            @default(now())
  updatedAt   DateTime            @updatedAt
  grids       GridGeneration[]
  videos      VideoTransition[]
  shareLinks  ShareLink[]
  usageLogs   ProviderUsageLog[]
}

model GridGeneration {
  id                String               @id @default(cuid())
  projectId         String
  project           Project              @relation(fields: [projectId], references: [id], onDelete: Cascade)
  parentGridId      String?
  parentGrid        GridGeneration?      @relation("GridBranching", fields: [parentGridId], references: [id], onDelete: SetNull)
  childGrids        GridGeneration[]     @relation("GridBranching")
  branchedFromSlot  Int?
  userPrompt        String
  referenceImageUrl String?
  anchorSlot        Int                  @default(5)
  workflowPreset    String               @default("cinematic_default")
  customPresetId    String?
  colorLut          String               @default("Natural")
  customLutUrl      String?
  aspectRatio       String               @default("16:9")
  assetTokenIds     String               @default("[]")
  globalStyleJson   String
  compositeGridUrl  String?
  status            String               @default("completed")
  createdAt         DateTime             @default(now())
  frames            GridFrame[]
  history           GridActionHistory[]
}

model GridFrame {
  id                 String            @id @default(cuid())
  gridId             String
  grid               GridGeneration    @relation(fields: [gridId], references: [id], onDelete: Cascade)
  frameIndex         Int               // 1 through 9
  gridCoordinate     String
  isAnchorReference  Boolean           @default(false)
  approvalStatus     String            @default("pending") // "pending" | "approved" | "revision_needed"
  shotType           String
  lensAndCamera      String
  focalLengthMm      Int               @default(50)
  aperture           String            @default("f/2.8")
  cameraAzimuthDeg   Float             @default(0)
  cameraElevationDeg Float             @default(0)
  seed               Int?
  safeZoneNotes      String
  animaticMotionCue  String
  videoHandoffTags   String            @default("[]")
  directorNote       String
  generationPrompt   String
  imageUrl           String
  previousImageUrl   String?
  depthMapUrl        String?
  cutoutImageUrl     String?
  width              Int
  height             Int
  version            Int               @default(1)
  updatedAt          DateTime          @updatedAt
  upscales           UpscaledAsset[]
  comments           FrameComment[]
  startForVideos     VideoTransition[] @relation("StartFrame")
  endForVideos       VideoTransition[] @relation("EndFrame")

  @@unique([gridId, frameIndex])
}

model GridActionHistory {
  id           String         @id @default(cuid())
  gridId       String
  grid         GridGeneration @relation(fields: [gridId], references: [id], onDelete: Cascade)
  actionType   String         // "regenerate_tile" | "inpaint_tile" | "reorder_tiles" | "update_notes"
  snapshotJson String         // Serialized array of all 9 GridFrame states before action
  createdAt    DateTime       @default(now())
}

model UpscaledAsset {
  id                String    @id @default(cuid())
  frameId           String
  frame             GridFrame @relation(fields: [frameId], references: [id], onDelete: Cascade)
  resolutionTier    String    // "1K" | "2K" | "4K"
  format            String    @default("png") // "png" | "jpg" | "webp"
  faceEnhance       Boolean   @default(true)
  width             Int
  height            Int
  imageUrl          String
  upscaleConfigJson String
  createdAt         DateTime  @default(now())
}

model VideoTransition {
  id              String     @id @default(cuid())
  projectId       String
  project         Project    @relation(fields: [projectId], references: [id], onDelete: Cascade)
  startFrameId    String
  startFrame      GridFrame  @relation("StartFrame", fields: [startFrameId], references: [id], onDelete: Cascade)
  endFrameId      String?
  endFrame        GridFrame? @relation("EndFrame", fields: [endFrameId], references: [id], onDelete: SetNull)
  durationSeconds Int        @default(5)
  pacingStyle     String     @default("smooth_cinematic")
  includeFoley    Boolean    @default(false)
  foleyPrompt     String?
  directorJson    String
  videoUrl        String
  status          String     @default("completed")
  createdAt       DateTime   @default(now())
}

model AssetLockerItem {
  id                String   @id @default(cuid())
  name              String
  category          String   // "character" | "mascot" | "product" | "environment" | "style_dna"
  referenceImageUrl String
  cutoutImageUrl    String?
  lockedVisualDna   String
  createdAt         DateTime @default(now())
}

model CustomWorkflowPreset {
  id          String   @id @default(cuid())
  name        String
  description String
  slotsJson   String   // JSON array of 9 slot definitions
  createdAt   DateTime @default(now())
}

model ShareLink {
  id           String    @id @default(cuid())
  projectId    String
  project      Project   @relation(fields: [projectId], references: [id], onDelete: Cascade)
  token        String    @unique
  passwordHash String?
  allowComment Boolean   @default(true)
  expiresAt    DateTime?
  createdAt    DateTime  @default(now())
}

model FrameComment {
  id         String    @id @default(cuid())
  frameId    String
  frame      GridFrame @relation(fields: [frameId], references: [id], onDelete: Cascade)
  authorName String
  posX       Float     // 0.0 to 1.0 normalized coordinate
  posY       Float     // 0.0 to 1.0 normalized coordinate
  body       String
  resolved   Boolean   @default(false)
  createdAt  DateTime  @default(now())
}

model ProviderUsageLog {
  id           String   @id @default(cuid())
  projectId    String?
  project      Project? @relation(fields: [projectId], references: [id], onDelete: SetNull)
  operation    String   // "grid_llm" | "tile_image" | "tile_inpaint" | "upscale_4k" | "video_gen" | "foley_audio"
  provider     String   // "openai" | "anthropic" | "fal" | "replicate"
  latencyMs    Int
  estimatedUsd Float
  success      Boolean  @default(true)
  createdAt    DateTime @default(now())
}
```
