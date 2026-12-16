# 3D Spatial Stage Components

## SpatialCameraModal (`src/components/stage3d/SpatialCameraModal.tsx`)

Interactive Three.js 3D viewport for positioning virtual cameras around the active tile subject before single-tile regeneration (`Task 9.3`).

- **3D Studio Scene (`three`):** Dark studio background (`#090d16`), `GridHelper` studio floor, horizontal equatorial orbit ring, dynamic elevation meridian arc, sightline ray, central subject proxy plane textured with the active tile's `imageUrl` (`SRGBColorSpace`), and 9 color-coded virtual camera frustum cones representing slots `1..9`.
- **Interactive Controls:** Left-drag on the viewport orbits the active virtual camera gimbal (`cameraAzimuthDeg` `-180°..+180°`, `cameraElevationDeg` `-45°..+85°`) live; `Orbit Stage` mode or Shift/Right-drag orbits the observer camera; scroll wheel zooms observer distance; clicking any frustum cone switches the active slot; arrow keys nudge azimuth/elevation when focused.
- **Optical & Rig Sliders:** Focal length (`14mm`–`135mm`) scales the active 3D frustum cone half-angle in real time; aperture (`f/1.2`–`f/16`), optional lighting/rig preset, seed/lock-seed, and director instruction override wire into `POST /api/grids/[gridId]/frames/[frameIndex]/regenerate` and the undo/redo command stack.
- **WebGL Fallback:** If `WebGLRenderer` creation fails in restricted environments, renders an interactive 2D SVG orbital gimbal (`data-testid="spatial-stage-fallback"`) with identical pointer drag and slot markers.
