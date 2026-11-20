# SPEC 05: Creator Studio V2 UI, 3D Camera Stage, NLE Exports & Client Review

## 1. Interactive 3D Spatial Camera Stage (`SpatialCameraModal.tsx`)
- Built with Three.js (`three`):
  - Renders a dark studio stage grid, a central subject proxy plane textured with the current tile image, and 9 color-coded camera frustum cones representing the current 3×3 grid.
  - Dragging the active camera gimbal updates `cameraAzimuthDeg` (`-180°` to `+180°`) and `cameraElevationDeg` (`-45°` to `+85°`) live, paired with focal length (`14mm`–`135mm`) and aperture (`f/1.2`–`f/16`) sliders and a **Render Camera Angle** button.

## 2. Multi-Platform & Colorblind Safe-Zone Previewer (`ThumbnailPreviewModal.tsx`)
- Supports 4 platform presets: **YouTube Desktop (16:9)**, **YouTube Mobile (`168×94px`)**, **YouTube Shorts / TikTok (`9:16`)**, and **Instagram Reels (`9:16`)**.
- Includes a **Accessibility / Contrast Filter** toggle applying real-time SVG color matrices for **Deuteranopia**, **Protanopia**, and **Grayscale Value Check** so creators verify thumbnail pop across all viewers.

## 3. NLE Timeline Export (`GET /api/grids/[gridId]/export/nle?format=edl|fcpxml`)
- **`edl`:** Generates a valid CMX 3600 Edit Decision List (`TITLE:`, `FCM: NON-DROP FRAME`, `001 AX V C 00:00:00:00 00:00:02:12 ...` + `* FROM CLIP NAME: Frame_01_Establishing_Wide.png`).
- **`fcpxml`:** Generates valid Final Cut Pro / DaVinci Resolve `fcpxml` v1.10 XML with `<resources>`, `<asset>` entries pointing to each frame's filename, and `<spine>` `<asset-clip>` elements at 24fps.

## 4. Client Review Share Links & Spatial Pin-Comments
- `POST /api/grids/[gridId]/share` creates a tokenized review route `/review/[token]`.
- Clicking any point `(posX, posY)` on a tile opens a spatial pin-comment thread (`POST /api/frames/[frameId]/comments`) and allows reviewers to toggle `approved` / `revision_needed` status badges.
