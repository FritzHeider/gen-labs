# SPEC 04: 4K Upscaling, Depth/Cutout Extraction, Multi-Clip Video & Foley Audio

## 1. Selective High-Res Upscaling (`POST /api/frames/[frameId]/upscale`)
- Accepts `{ resolutionTier: "1K" | "2K" | "4K", format?: "png" | "jpg" | "webp", faceEnhance?: boolean }`.
- Executes Engine 2 (`Selective 4K Detail-Preserving Upscaler`) + ControlNet Tile upscale, embeds full EXIF/XMP camera/prompt metadata via `sharp`, and saves downloadable master file.

## 2. Monocular Depth Map & Transparent Cutout (`POST /api/frames/[frameId]/depth-and-cutout`)
- Runs Depth-Anything-V2 adapter to produce a 16-bit grayscale depth map (`depthMapUrl`) and BRIA-RMBG adapter to produce a clean RGBA transparent PNG subject cutout (`cutoutImageUrl`).

## 3. Multi-Clip Video Sequence & AI Foley Audio (`POST /api/videos/sequence`)
- Accepts `{ projectId: string, frameIds: string[], durationPerClip: 3 | 5, pacingStyle: string, generateFoleyAudio: boolean }`.
- Generates sequential Start→End keyframe transitions (`frameIds[0]→frameIds[1]`, `frameIds[1]→frameIds[2]`, etc.) via Engine 3.
- If `generateFoleyAudio === true`, calls `AudioProvider.generateFoley(foley_audio_prompt, totalDuration)` and muxes the audio stream with the concatenated MP4 clips via `fluent-ffmpeg`.
