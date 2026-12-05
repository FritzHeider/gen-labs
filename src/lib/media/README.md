# Media Processing Engine

## Depth and cutout conversion (`derived-images.ts`)

- `convertDepthMapTo16BitPng(bytes, { width, height })`: a provider's depth picture → single-channel 16-bit PNG at the given size, min–max stretched; throws for a colour-mapped or flat picture. `encodeGrey16Png` writes the PNG directly (zlib), because sharp reads raw input buffers as 8-bit samples. `readGrey16` reads any picture as 16-bit grey samples.
- `normalizeCutoutPng(bytes, size?)`: checks a background-removal result (alpha channel, some transparent and some visible pixels) and returns RGBA PNG. Used by the frame cutout and the asset locker cutout.

## Video clips (`video-clip.ts`)

Runs the ffmpeg binary of `@ffmpeg-installer/ffmpeg` (no ffprobe in that package) in a temporary
directory that is always removed. `next.config.ts` lists the package under `serverExternalPackages`,
because it finds its binary by path at run time.

- `probeVideo(bytes)`: width, height, frame count (by decoding), length, fps, audio yes / no. Throws
  `VideoClipError` for bytes that are not a video, a picture, a file with no video stream, a clip
  under 1 s or one that cannot be decoded.
- `normaliseClip(bytes, { durationSeconds })`: the one stored form of a clip: MP4, H.264 yuv420p,
  24 fps, even dimensions, no audio, `moov` first, exactly the asked length. The clip is retimed, not
  cut: source frame 0 stays first and the last source frame becomes the last frame (a 5 s provider
  clip stored as 3 s still ends on the end keyframe). Frames are spaced evenly by index, so the
  timing of a variable-rate source is flattened.
- `extractFrame(bytes, "first" | "last")`: one frame as JPEG (poster; used by tests to check both ends).
