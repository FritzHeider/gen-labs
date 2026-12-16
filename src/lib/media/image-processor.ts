import sharp from 'sharp';
import { CubeLut, applyLutToImage } from './cube-lut';

export interface GridTileSlice {
  slot: number; // 1 to 9
  row: number; // 0 to 2
  col: number; // 0 to 2
  left: number;
  top: number;
  width: number;
  height: number;
  buffer: Buffer;
}

export interface SliceOptions {
  format?: 'png' | 'webp' | 'jpeg';
  quality?: number;
}

/**
 * Slices a composite 3×3 image into 9 individual tiles with exact bounding boxes.
 */
export async function sliceGrid3x3(
  input: Buffer | Uint8Array | string,
  options?: SliceOptions
): Promise<GridTileSlice[]> {
  const inputBuffer =
    typeof input === 'string'
      ? input
      : Buffer.isBuffer(input)
        ? input
        : Buffer.from(input);

  const image = sharp(inputBuffer);
  const metadata = await image.metadata();

  if (!metadata.width || !metadata.height) {
    throw new Error('Unable to determine image dimensions for 3x3 slicing');
  }

  const width = metadata.width;
  const height = metadata.height;

  if (width < 3 || height < 3) {
    throw new Error(`Image dimensions (${width}x${height}) are too small for 3x3 slicing`);
  }

  const tileWidth = Math.floor(width / 3);
  const tileHeight = Math.floor(height / 3);
  const format = options?.format || 'webp';
  const quality = options?.quality ?? 90;

  const slices: GridTileSlice[] = [];

  for (let slot = 1; slot <= 9; slot++) {
    const row = Math.floor((slot - 1) / 3);
    const col = (slot - 1) % 3;
    const left = col * tileWidth;
    const top = row * tileHeight;

    let tileSharp = sharp(inputBuffer).extract({
      left,
      top,
      width: tileWidth,
      height: tileHeight,
    });

    if (format === 'png') {
      tileSharp = tileSharp.png();
    } else if (format === 'jpeg') {
      tileSharp = tileSharp.jpeg({ quality });
    } else {
      tileSharp = tileSharp.webp({ quality });
    }

    const buffer = await tileSharp.toBuffer();

    slices.push({
      slot,
      row,
      col,
      left,
      top,
      width: tileWidth,
      height: tileHeight,
      buffer,
    });
  }

  return slices;
}

export interface ContactSheetHeader {
  studioBrand?: string;
  projectTitle?: string;
  director?: string;
  aspectRatio?: string;
  date?: string;
  gridId?: string;
  studioLogo?: Buffer | Uint8Array;
}

export interface TileAnnotation {
  slot: number;
  label?: string;
  shotType?: string;
  focalLength?: string;
  aperture?: string;
  cameraAngle?: string;
}

export interface ContactSheetOptions {
  columns?: number;
  rows?: number;
  gap?: number;
  padding?: number;
  backgroundColor?: string;
  format?: 'png' | 'webp' | 'jpeg';
  quality?: number;
  tileWidth?: number;
  tileHeight?: number;
  header?: ContactSheetHeader;
  tileAnnotations?: TileAnnotation[];
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Stitches up to 9 tiles into a master contact sheet with optional studio slate header and per-tile annotation badges.
 */
export async function generateContactSheet(
  tiles: (Buffer | Uint8Array)[],
  options?: ContactSheetOptions
): Promise<Buffer> {
  if (!tiles || tiles.length === 0) {
    throw new Error('At least one tile is required to generate a contact sheet');
  }

  const columns = options?.columns ?? 3;
  const rows = options?.rows ?? 3;
  const gap = options?.gap ?? 16;
  const padding = options?.padding ?? 24;
  const backgroundColor = options?.backgroundColor ?? '#0b0d13';
  const format = options?.format ?? 'webp';
  const quality = options?.quality ?? 90;

  // Determine standard tile width & height
  let tileWidth = options?.tileWidth;
  let tileHeight = options?.tileHeight;

  if (!tileWidth || !tileHeight) {
    const firstTileBuf = Buffer.isBuffer(tiles[0]) ? tiles[0] : Buffer.from(tiles[0]);
    const firstMeta = await sharp(firstTileBuf).metadata();
    tileWidth = options?.tileWidth || firstMeta.width || 480;
    tileHeight = options?.tileHeight || firstMeta.height || 270;
  }

  const gridWidth = columns * tileWidth + (columns - 1) * gap;
  const totalWidth = padding * 2 + gridWidth;

  const hasHeader = Boolean(options?.header);
  const headerHeight = hasHeader ? 110 : 0;
  const headerGap = hasHeader ? 20 : 0;

  const gridHeight = rows * tileHeight + (rows - 1) * gap;
  const totalHeight = padding * 2 + headerHeight + headerGap + gridHeight;

  // Prepare tile composites
  const compositeItems: sharp.OverlayOptions[] = [];

  // 1. Generate Studio Slate Header SVG if requested
  if (hasHeader && options?.header) {
    const h = options.header;
    const brand = escapeXml((h.studioBrand || 'GRIDFORGE STUDIO V2').toUpperCase());
    const title = escapeXml((h.projectTitle || 'UNTITLED SEQUENCE').toUpperCase());
    const director = escapeXml(h.director || 'AI DIRECTOR');
    const ar = escapeXml(h.aspectRatio || '16:9');
    const date = escapeXml(h.date || new Date().toISOString().slice(0, 10));
    const gridId = escapeXml(h.gridId || 'GRID-01');
    const hasLogo = Boolean(h.studioLogo && h.studioLogo.byteLength > 0);
    const textX = hasLogo ? 104 : 20;

    const headerSvg = `
      <svg width="${gridWidth}" height="${headerHeight}" viewBox="0 0 ${gridWidth} ${headerHeight}" xmlns="http://www.w3.org/2000/svg">
        <rect width="${gridWidth}" height="${headerHeight}" rx="8" fill="#141824" stroke="#252d43" stroke-width="1.5"/>
        <line x1="0" y1="${headerHeight - 2}" x2="${gridWidth}" y2="${headerHeight - 2}" stroke="#00f0ff" stroke-width="2"/>
        <!-- Studio Brand -->
        <text x="${textX}" y="34" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" font-size="11" font-weight="800" letter-spacing="2" fill="#00f0ff">${brand}</text>
        <!-- Project Title -->
        <text x="${textX}" y="64" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" font-size="20" font-weight="700" fill="#ffffff">${title}</text>
        <text x="${textX}" y="90" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" font-size="12" font-weight="500" fill="#8896b3">DIR: ${director} • GRID: ${gridId}</text>
        <!-- Right side details -->
        <text x="${gridWidth - 20}" y="34" text-anchor="end" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" font-size="12" font-weight="700" fill="#ffb800">ASPECT RATIO ${ar}</text>
        <text x="${gridWidth - 20}" y="64" text-anchor="end" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" font-size="12" font-weight="500" fill="#a0aec0">DATE: ${date}</text>
        <text x="${gridWidth - 20}" y="90" text-anchor="end" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" font-size="11" font-weight="600" fill="#4a5568">3×3 STORYBOARD SLATE</text>
      </svg>
    `;

    compositeItems.push({
      input: Buffer.from(headerSvg),
      left: padding,
      top: padding,
    });

    if (hasLogo && h.studioLogo) {
      const logoBuf = Buffer.isBuffer(h.studioLogo) ? h.studioLogo : Buffer.from(h.studioLogo);
      const normalizedLogo = await sharp(logoBuf)
        .resize({
          width: 72,
          height: 72,
          fit: 'contain',
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        })
        .png()
        .toBuffer();

      compositeItems.push({
        input: normalizedLogo,
        left: padding + 16,
        top: padding + 19,
      });
    }
  }

  // Map annotations by slot
  const annotationMap = new Map<number, TileAnnotation>();
  if (options?.tileAnnotations) {
    for (const ann of options.tileAnnotations) {
      annotationMap.set(ann.slot, ann);
    }
  }

  // 2. Process tiles
  const totalSlots = columns * rows;
  for (let i = 0; i < Math.min(tiles.length, totalSlots); i++) {
    const slot = i + 1;
    const col = i % columns;
    const row = Math.floor(i / columns);

    const left = padding + col * (tileWidth + gap);
    const top = padding + headerHeight + headerGap + row * (tileHeight + gap);

    const tileBuf = Buffer.isBuffer(tiles[i]) ? tiles[i] : Buffer.from(tiles[i]);
    // Resize tile to standard cell dimension
    let normalizedTile = await sharp(tileBuf)
      .resize(tileWidth, tileHeight, { fit: 'cover' })
      .toBuffer();

    // If slot has annotation badge, composite badge onto the tile
    const ann = annotationMap.get(slot);
    const badgeLabel = ann?.label || `FRAME [0${slot}]`;
    const details = [ann?.shotType, ann?.focalLength, ann?.aperture]
      .filter(Boolean)
      .join(' • ');

    const badgeHeight = details ? 42 : 28;
    const badgeSvg = `
      <svg width="${tileWidth}" height="${tileHeight}" viewBox="0 0 ${tileWidth} ${tileHeight}" xmlns="http://www.w3.org/2000/svg">
        <!-- Top-left slot pill -->
        <rect x="8" y="8" width="80" height="22" rx="4" fill="rgba(11, 13, 19, 0.85)" stroke="#252d43" stroke-width="1"/>
        <text x="48" y="23" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="11" font-weight="700" fill="#00f0ff">${escapeXml(badgeLabel)}</text>
        ${
          details
            ? `
        <!-- Bottom spec banner -->
        <rect x="0" y="${tileHeight - badgeHeight}" width="${tileWidth}" height="${badgeHeight}" fill="rgba(11, 13, 19, 0.85)"/>
        <line x1="0" y1="${tileHeight - badgeHeight}" x2="${tileWidth}" y2="${tileHeight - badgeHeight}" stroke="#252d43" stroke-width="1"/>
        <text x="12" y="${tileHeight - 15}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="11" font-weight="600" fill="#e2e8f0">${escapeXml(details)}</text>
        `
            : ''
        }
      </svg>
    `;

    normalizedTile = await sharp(normalizedTile)
      .composite([{ input: Buffer.from(badgeSvg), top: 0, left: 0 }])
      .toBuffer();

    compositeItems.push({
      input: normalizedTile,
      left,
      top,
    });
  }

  // 3. Render base background and composite everything
  let base = sharp({
    create: {
      width: totalWidth,
      height: totalHeight,
      channels: 4,
      background: backgroundColor,
    },
  }).composite(compositeItems);

  if (format === 'png') {
    base = base.png();
  } else if (format === 'jpeg') {
    base = base.jpeg({ quality });
  } else {
    base = base.webp({ quality });
  }

  return await base.toBuffer();
}

export interface ImageMetadataPayload {
  prompt?: string;
  shotType?: string;
  lens?: string;
  focalLength?: string | number;
  aperture?: string;
  cameraAzimuth?: number;
  cameraElevation?: number;
  seed?: number;
  studioBrand?: string;
  copyright?: string;
  customTags?: Record<string, string>;
}

function exifPayloadFor(metadata: ImageMetadataPayload): Record<string, Record<string, string>> {
  const userCommentJson = JSON.stringify({
    'gridforge:prompt': metadata.prompt,
    'gridforge:shotType': metadata.shotType,
    'gridforge:lens': metadata.lens,
    'gridforge:focalLength': metadata.focalLength,
    'gridforge:aperture': metadata.aperture,
    'gridforge:cameraAzimuth': metadata.cameraAzimuth,
    'gridforge:cameraElevation': metadata.cameraElevation,
    'gridforge:seed': metadata.seed,
    'gridforge:studioBrand': metadata.studioBrand || 'GridForge Studio V2',
    'gridforge:customTags': metadata.customTags,
  });

  const promptDesc = metadata.prompt
    ? metadata.prompt.slice(0, 1000)
    : 'GridForge Studio V2 Cinematic Shot';

  return {
    IFD0: {
      ImageDescription: promptDesc,
      Make: metadata.studioBrand || 'GridForge Studio V2',
      Model: metadata.lens ? `Virtual Lens ${metadata.lens}` : 'Virtual 3D Stage Camera',
      Copyright: metadata.copyright || 'GridForge Studio',
    },
    IFD2: {
      UserComment: userCommentJson,
    },
  };
}

function xmlEscape(value: string): string {
  return value
    // Characters XML 1.0 does not allow at all
    .replace(/[^\x09\x0A\x0D\x20-\uD7FF\uE000-\uFFFD]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * The XMP packet written into exported pictures: the prompt as `dc:description`, the tool name and
 * the shot data as `gridforge:` properties (namespace `https://gridforge.studio/ns/1.0/`).
 */
export function buildXmpPacket(metadata: ImageMetadataPayload): string {
  const properties: Array<[string, string | number | undefined]> = [
    ['gridforge:ShotType', metadata.shotType],
    ['gridforge:Lens', metadata.lens],
    ['gridforge:FocalLength', metadata.focalLength],
    ['gridforge:Aperture', metadata.aperture],
    ['gridforge:CameraAzimuth', metadata.cameraAzimuth],
    ['gridforge:CameraElevation', metadata.cameraElevation],
    ['gridforge:Seed', metadata.seed],
  ];
  for (const [key, value] of Object.entries(metadata.customTags ?? {})) {
    const name = key.replace(/[^A-Za-z0-9]/g, '');
    if (/^[A-Za-z]/.test(name)) {
      properties.push([`gridforge:${name[0].toUpperCase()}${name.slice(1)}`, value]);
    }
  }
  const lines = properties
    .filter((entry): entry is [string, string | number] => entry[1] !== undefined && entry[1] !== null && entry[1] !== '')
    .map(([name, value]) => `   <${name}>${xmlEscape(String(value))}</${name}>`);
  const description = xmlEscape(metadata.prompt || 'GridForge Studio V2 Cinematic Shot');
  const rights = xmlEscape(metadata.copyright || 'GridForge Studio');
  return [
    '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>',
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">',
    ' <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    '  <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:gridforge="https://gridforge.studio/ns/1.0/">',
    `   <dc:description><rdf:Alt><rdf:li xml:lang="x-default">${description}</rdf:li></rdf:Alt></dc:description>`,
    `   <dc:rights><rdf:Alt><rdf:li xml:lang="x-default">${rights}</rdf:li></rdf:Alt></dc:rights>`,
    `   <xmp:CreatorTool>${xmlEscape(metadata.studioBrand || 'GridForge Studio V2')}</xmp:CreatorTool>`,
    ...lines,
    '  </rdf:Description>',
    ' </rdf:RDF>',
    '</x:xmpmeta>',
    '<?xpacket end="w"?>',
  ].join('\n');
}

/**
 * Injects production EXIF metadata and tags into an image buffer.
 */
export async function injectMetadata(
  imageBuffer: Buffer | Uint8Array,
  metadata: ImageMetadataPayload
): Promise<Buffer> {
  const buf = Buffer.isBuffer(imageBuffer) ? imageBuffer : Buffer.from(imageBuffer);
  const inputImage = sharp(buf);
  const inputMeta = await inputImage.metadata();

  let pipeline = inputImage.withExif(exifPayloadFor(metadata));

  if (inputMeta.format === 'jpeg') {
    pipeline = pipeline.jpeg({ quality: 95 });
  } else if (inputMeta.format === 'png') {
    pipeline = pipeline.png();
  } else {
    pipeline = pipeline.webp({ quality: 95 });
  }

  return await pipeline.toBuffer();
}

export type ExportImageFormat = 'png' | 'jpg' | 'webp';

/**
 * Encodes a master picture for delivery, in one pass, with EXIF and XMP metadata: PNG at 16 bits
 * per channel, JPEG at quality 95 without chroma subsampling, or WebP at quality 95. The pixel
 * size is the master's.
 */
export async function encodeExportImage(
  masterBuffer: Buffer | Uint8Array,
  format: ExportImageFormat,
  metadata: ImageMetadataPayload
): Promise<Buffer> {
  const buf = Buffer.isBuffer(masterBuffer) ? masterBuffer : Buffer.from(masterBuffer);
  const base = sharp(buf).removeAlpha().withExif(exifPayloadFor(metadata)).withXmp(buildXmpPacket(metadata));
  if (format === 'png') {
    return base.toColourspace('rgb16').png({ compressionLevel: 6 }).toBuffer();
  }
  if (format === 'jpg') {
    return base.jpeg({ quality: 95, mozjpeg: true, chromaSubsampling: '4:4:4' }).toBuffer();
  }
  return base.webp({ quality: 95 }).toBuffer();
}

export interface ConvertImageOptions {
  resolution?: '1k' | '2k' | '4k' | 'original';
  width?: number;
  height?: number;
  format?: 'png' | 'jpeg' | 'jpg' | 'webp';
  quality?: number;
  fit?: 'cover' | 'contain' | 'fill' | 'inside' | 'outside';
}

/**
 * Multi-format and 1K/2K/4K resolution converter with high-quality Lanczos3 resampling.
 */
export async function convertImage(
  imageBuffer: Buffer | Uint8Array,
  options: ConvertImageOptions
): Promise<Buffer> {
  const buf = Buffer.isBuffer(imageBuffer) ? imageBuffer : Buffer.from(imageBuffer);
  let pipeline = sharp(buf);

  // Resolution presets
  let targetWidth = options.width;
  let targetHeight = options.height;

  if (options.resolution && options.resolution !== 'original') {
    switch (options.resolution) {
      case '1k':
        targetWidth = options.width || 1920;
        targetHeight = options.height || 1080;
        break;
      case '2k':
        targetWidth = options.width || 2560;
        targetHeight = options.height || 1440;
        break;
      case '4k':
        targetWidth = options.width || 3840;
        targetHeight = options.height || 2160;
        break;
    }
  }

  if (targetWidth || targetHeight) {
    pipeline = pipeline.resize(targetWidth, targetHeight, {
      fit: options.fit || 'inside',
      kernel: sharp.kernel.lanczos3,
    });
  }

  const format = options.format || 'webp';
  const quality = options.quality ?? 90;

  if (format === 'png') {
    pipeline = pipeline.png();
  } else if (format === 'jpeg' || format === 'jpg') {
    pipeline = pipeline.jpeg({ quality });
  } else {
    pipeline = pipeline.webp({ quality });
  }

  return await pipeline.toBuffer();
}

export { applyLutToImage };
export type { CubeLut };
