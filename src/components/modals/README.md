# Modal Components

## ThumbnailPreviewModal (`ThumbnailPreviewModal.tsx`, Task 9.5)

Multi-Platform Safe-Zone, Draggable Typography & Colorblind Contrast Simulator opened from any tile's preview button (`grid-preview-{n}`), pressing `Space` on a focused tile, or from `TileInspectorPanel` (`inspector-open-preview`).

- **4 Platform Presets:** **YouTube Desktop (16:9)**, **YouTube Mobile (`168×94px`)** (renders an exact `168×94px` miniature feed card synchronized with the editing stage), **YouTube Shorts / TikTok (`9:16`)**, and **Instagram Reels (`9:16`)** with a horizontal `9:16` crop-pan slider (`thumbnail-crop-pan`) and toggleable blocked UI safe-zones.
- **Draggable Headline Typography:** Pointer-capture dragging clamped within the frame, editable text, font size (`16–96px`), color swatches, backdrop plate (`none` / `pill` / `outline`), alignment/case controls, 1-click safe-zone snap presets, and live safe-zone collision warnings.
- **Real-Time Vision & WCAG Contrast Simulator:** Applies SVG `<feColorMatrix>` filters (`colorInterpolationFilters="sRGB"`) for Normal, Deuteranopia, Protanopia, Grayscale Value Check, and Low-Contrast Mobile Glare over the composite preview, paired with live offscreen canvas background pixel sampling and WCAG contrast ratio / grade (`AAA` / `AA` / `AA Large` / `Fail`) + 1-click **Boost Accessible Contrast**.
