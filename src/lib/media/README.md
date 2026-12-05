# Media Processing Engine

## Depth and cutout conversion (`derived-images.ts`)

- `convertDepthMapTo16BitPng(bytes, { width, height })`: a provider's depth picture → single-channel 16-bit PNG at the given size, min–max stretched; throws for a colour-mapped or flat picture. `encodeGrey16Png` writes the PNG directly (zlib), because sharp reads raw input buffers as 8-bit samples. `readGrey16` reads any picture as 16-bit grey samples.
- `normalizeCutoutPng(bytes, size?)`: checks a background-removal result (alpha channel, some transparent and some visible pixels) and returns RGBA PNG. Used by the frame cutout and the asset locker cutout.
