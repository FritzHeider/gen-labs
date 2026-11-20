import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import type { S3Client } from '@aws-sdk/client-s3';
import {
  LocalMediaStore,
  S3MediaStore,
  getContentType,
  getMediaStore,
} from '@/lib/storage/media-store';
import {
  parseCubeLut,
  serializeCubeLut,
  applyLutToPixel,
  applyLutToImage,
  CubeLut,
} from '@/lib/media/cube-lut';
import {
  getLutPreset,
  getLutPresetCubeString,
  LUT_PRESET_NAMES,
} from '@/lib/media/lut-presets';
import {
  sliceGrid3x3,
  generateContactSheet,
  injectMetadata,
  convertImage,
} from '@/lib/media/image-processor';

describe('Unified Storage Layer (MediaStore)', () => {
  let tempDir: string;
  let localStore: LocalMediaStore;

  beforeEach(async () => {
    tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'gridforge-storage-test-'));
    localStore = new LocalMediaStore({ rootDir: tempDir, baseUrl: '/media' });
  });

  afterEach(async () => {
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  });

  it('detects correct MIME types for media extensions', () => {
    expect(getContentType('render.png')).toBe('image/png');
    expect(getContentType('shot.jpg')).toBe('image/jpeg');
    expect(getContentType('shot.jpeg')).toBe('image/jpeg');
    expect(getContentType('tile.webp')).toBe('image/webp');
    expect(getContentType('clip.mp4')).toBe('video/mp4');
    expect(getContentType('animatic.webm')).toBe('video/webm');
    expect(getContentType('shotlist.pdf')).toBe('application/pdf');
    expect(getContentType('grade.cube')).toBe('text/plain');
    expect(getContentType('timeline.edl')).toBe('text/plain');
    expect(getContentType('timeline.fcpxml')).toBe('application/xml');
    expect(getContentType('meta.json')).toBe('application/json');
    expect(getContentType('bundle.zip')).toBe('application/zip');
    expect(getContentType('unknown.xyz')).toBe('application/octet-stream');
  });

  it('performs local file save, get, exists, getUrl, and delete lifecycle', () => {
    return (async () => {
      const testBuffer = Buffer.from('GridForge Storage Unit Test Payload');
      const key = 'projects/proj-1/grids/grid-1/frame-01.png';

      // 1. Initially does not exist
      expect(await localStore.exists(key)).toBe(false);

      // 2. Save
      const uploadResult = await localStore.save(key, testBuffer, 'image/png');
      expect(uploadResult.key).toBe(key);
      expect(uploadResult.url).toBe('/media/projects/proj-1/grids/grid-1/frame-01.png');
      expect(uploadResult.size).toBe(testBuffer.byteLength);
      expect(uploadResult.contentType).toBe('image/png');

      // 3. Exists
      expect(await localStore.exists(key)).toBe(true);

      // 4. Get
      const retrieved = await localStore.get(key);
      expect(retrieved.toString('utf8')).toBe('GridForge Storage Unit Test Payload');

      // 5. Delete
      const deleted = await localStore.delete(key);
      expect(deleted).toBe(true);
      expect(await localStore.exists(key)).toBe(false);

      // 6. Delete again returns false
      expect(await localStore.delete(key)).toBe(false);

      // 7. Get non-existent throws
      await expect(localStore.get(key)).rejects.toThrow('File not found in local media store');
    })();
  });

  it('prevents directory traversal attacks', async () => {
    const data = Buffer.from('malicious payload');
    await expect(localStore.save('../../../evil.sh', data)).rejects.toThrow();
  });

  it('mocks S3MediaStore operations correctly', async () => {
    const mockSend = vi.fn().mockImplementation((command) => {
      const commandName = command.constructor.name;
      if (commandName === 'PutObjectCommand') {
        return Promise.resolve({ ETag: '"test-etag"' });
      }
      if (commandName === 'GetObjectCommand') {
        return Promise.resolve({
          Body: {
            transformToByteArray: () => Promise.resolve(new Uint8Array(Buffer.from('S3 mock data'))),
          },
        });
      }
      if (commandName === 'DeleteObjectCommand') {
        return Promise.resolve({});
      }
      if (commandName === 'HeadObjectCommand') {
        return Promise.resolve({ ContentLength: 12 });
      }
      return Promise.resolve({});
    });

    const s3Store = new S3MediaStore({
      client: { send: mockSend } as unknown as S3Client,
      bucket: 'test-bucket',
      region: 'us-west-2',
      publicBaseUrl: 'https://cdn.gridforge.studio',
    });

    const testBuf = Buffer.from('S3 test payload');
    const result = await s3Store.save('assets/test.png', testBuf);
    expect(result.url).toBe('https://cdn.gridforge.studio/assets/test.png');
    expect(result.contentType).toBe('image/png');

    const fetched = await s3Store.get('assets/test.png');
    expect(fetched.toString('utf8')).toBe('S3 mock data');

    const exists = await s3Store.exists('assets/test.png');
    expect(exists).toBe(true);

    const deleted = await s3Store.delete('assets/test.png');
    expect(deleted).toBe(true);
  });

  it('returns singleton from getMediaStore based on environment or parameter', () => {
    const defaultStore = getMediaStore('local');
    expect(defaultStore).toBeInstanceOf(LocalMediaStore);

    const s3Store = getMediaStore('s3');
    expect(s3Store).toBeInstanceOf(S3MediaStore);
  });
});

describe('Adobe .cube 3D LUT Parser, Serializer & Trilinear Interpolation', () => {
  const sampleCubeText = `
# GridForge Test Cube LUT
TITLE "Test 2x2x2 LUT"
LUT_3D_SIZE 2
DOMAIN_MIN 0.0 0.0 0.0
DOMAIN_MAX 1.0 1.0 1.0

0.000000 0.000000 0.000000
1.000000 0.000000 0.000000
0.000000 1.000000 0.000000
1.000000 1.000000 0.000000
0.000000 0.000000 1.000000
1.000000 0.000000 1.000000
0.000000 1.000000 1.000000
1.000000 1.000000 1.000000
`.trim();

  it('parses valid .cube 3D LUT string', () => {
    const lut = parseCubeLut(sampleCubeText);
    expect(lut.title).toBe('Test 2x2x2 LUT');
    expect(lut.size).toBe(2);
    expect(lut.domainMin).toEqual([0.0, 0.0, 0.0]);
    expect(lut.domainMax).toEqual([1.0, 1.0, 1.0]);
    expect(lut.data.length).toBe(2 * 2 * 2 * 3); // 24 floats
    // Corner 0 (0,0,0) -> (0,0,0)
    expect(lut.data[0]).toBe(0.0);
    // Corner 1 (1,0,0) -> (1,0,0)
    expect(lut.data[3]).toBe(1.0);
  });

  it('serializes and round-trips .cube data', () => {
    const lut = parseCubeLut(sampleCubeText);
    const serialized = serializeCubeLut(lut);
    expect(serialized).toContain('LUT_3D_SIZE 2');
    const reparsed = parseCubeLut(serialized);
    expect(reparsed.size).toBe(lut.size);
    expect(reparsed.data.length).toBe(lut.data.length);
  });

  it('throws descriptive errors on malformed .cube input', () => {
    expect(() => parseCubeLut('TITLE "No Size"')).toThrow('LUT_3D_SIZE not found');
    expect(() => parseCubeLut('LUT_3D_SIZE 3\n0.0 0.0 0.0')).toThrow('Incomplete .cube data');
  });

  it('interpolates corners and midpoints accurately with applyLutToPixel', () => {
    const lut = parseCubeLut(sampleCubeText);
    // Identity at 0,0,0
    const black = applyLutToPixel(lut, 0, 0, 0);
    expect(black).toEqual([0, 0, 0]);

    // Identity at 255,255,255
    const white = applyLutToPixel(lut, 255, 255, 255);
    expect(white).toEqual([255, 255, 255]);

    // Midpoint (128, 128, 128)
    const mid = applyLutToPixel(lut, 128, 128, 128);
    expect(mid[0]).toBeGreaterThanOrEqual(120);
    expect(mid[0]).toBeLessThanOrEqual(135);
  });

  it('generates all 5 built-in standard LUT presets', () => {
    for (const name of LUT_PRESET_NAMES) {
      const preset = getLutPreset(name, 17);
      expect(preset.size).toBe(17);
      expect(preset.data.length).toBe(17 * 17 * 17 * 3);

      const cubeString = getLutPresetCubeString(name, 17);
      expect(cubeString).toContain('LUT_3D_SIZE 17');
    }
  });

  it('applies noir_monochrome preset ensuring equal RGB components', () => {
    const noir = getLutPreset('noir_monochrome', 17);
    const [r, g, b] = applyLutToPixel(noir, 200, 100, 50);
    // In monochrome, R === G === B
    expect(r).toBe(g);
    expect(g).toBe(b);
  });

  it('applies cinematic_teal_orange with expected shadow/highlight color shifts', () => {
    const tealOrange = getLutPreset('cinematic_teal_orange', 17);
    // Deep shadow color (e.g. RGB 40, 40, 40)
    const [sr, , sb] = applyLutToPixel(tealOrange, 40, 40, 40);
    // Blue/teal should exceed red in shadows
    expect(sb).toBeGreaterThanOrEqual(sr);

    // Warm highlight color (e.g. RGB 220, 220, 220)
    const [hr, , hb] = applyLutToPixel(tealOrange, 220, 220, 220);
    // Red/amber should exceed blue in highlights
    expect(hr).toBeGreaterThanOrEqual(hb);
  });

  it('applies LUT directly to an image buffer via applyLutToImage', async () => {
    const testImage = await sharp({
      create: {
        width: 64,
        height: 64,
        channels: 4,
        background: { r: 180, g: 120, b: 60, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const noir = getLutPreset('noir_monochrome', 17);
    const graded = await applyLutToImage(testImage, noir);
    expect(Buffer.isBuffer(graded)).toBe(true);

    const { data } = await sharp(graded).raw().toBuffer({ resolveWithObject: true });
    // First pixel R, G, B should be equal (monochrome)
    expect(data[0]).toBe(data[1]);
    expect(data[1]).toBe(data[2]);
    // Alpha channel preserved
    expect(data[3]).toBe(255);
  });
});

describe('Sharp Media Processor (3x3 Slicing, Contact Sheet, Metadata & Conversion)', () => {
  // Helper to create a composite 3x3 test image with 9 distinct color blocks (100x100 each = 300x300 total)
  async function createTestGridImage(): Promise<Buffer> {
    const colors = [
      { r: 255, g: 0, b: 0 }, // slot 1: Red
      { r: 0, g: 255, b: 0 }, // slot 2: Green
      { r: 0, g: 0, b: 255 }, // slot 3: Blue
      { r: 255, g: 255, b: 0 }, // slot 4: Yellow
      { r: 255, g: 0, b: 255 }, // slot 5: Magenta
      { r: 0, g: 255, b: 255 }, // slot 6: Cyan
      { r: 100, g: 100, b: 100 }, // slot 7: Gray
      { r: 200, g: 100, b: 50 }, // slot 8: Brown/Orange
      { r: 255, g: 255, b: 255 }, // slot 9: White
    ];

    const compositeItems: sharp.OverlayOptions[] = [];
    for (let i = 0; i < 9; i++) {
      const col = i % 3;
      const row = Math.floor(i / 3);
      const tile = await sharp({
        create: {
          width: 100,
          height: 100,
          channels: 3,
          background: colors[i],
        },
      })
        .png()
        .toBuffer();

      compositeItems.push({
        input: tile,
        left: col * 100,
        top: row * 100,
      });
    }

    return await sharp({
      create: {
        width: 300,
        height: 300,
        channels: 3,
        background: { r: 0, g: 0, b: 0 },
      },
    })
      .composite(compositeItems)
      .png()
      .toBuffer();
  }

  it('slices a 3x3 composite grid into 9 individual tiles with exact coordinates', async () => {
    const gridBuffer = await createTestGridImage();
    const slices = await sliceGrid3x3(gridBuffer, { format: 'png' });

    expect(slices.length).toBe(9);

    for (let i = 0; i < 9; i++) {
      const slice = slices[i];
      const slot = i + 1;
      const expectedRow = Math.floor(i / 3);
      const expectedCol = i % 3;

      expect(slice.slot).toBe(slot);
      expect(slice.row).toBe(expectedRow);
      expect(slice.col).toBe(expectedCol);
      expect(slice.left).toBe(expectedCol * 100);
      expect(slice.top).toBe(expectedRow * 100);
      expect(slice.width).toBe(100);
      expect(slice.height).toBe(100);

      const meta = await sharp(slice.buffer).metadata();
      expect(meta.width).toBe(100);
      expect(meta.height).toBe(100);
    }
  });

  it('generates a branded contact sheet with studio slate header and per-tile annotations', async () => {
    // Generate 9 simple test tiles
    const tiles: Buffer[] = [];
    for (let i = 0; i < 9; i++) {
      const tile = await sharp({
        create: {
          width: 160,
          height: 90,
          channels: 3,
          background: { r: 20 + i * 20, g: 50, b: 100 },
        },
      })
        .png()
        .toBuffer();
      tiles.push(tile);
    }

    const contactSheet = await generateContactSheet(tiles, {
      columns: 3,
      rows: 3,
      gap: 12,
      padding: 16,
      tileWidth: 160,
      tileHeight: 90,
      format: 'png',
      header: {
        studioBrand: 'GRIDFORGE PRO STUDIOS',
        projectTitle: 'CYBERPUNK NEON NOIR',
        director: 'RIDLEY SCOTT AI',
        aspectRatio: '16:9',
        date: '2026-11-20',
        gridId: 'GRID-0042',
      },
      tileAnnotations: [
        {
          slot: 1,
          label: 'SLOT 01',
          shotType: 'ESTABLISHING WIDE',
          focalLength: '24mm',
          aperture: 'f/2.8',
        },
        {
          slot: 5,
          label: 'SLOT 05',
          shotType: 'HERO CLOSEUP',
          focalLength: '85mm',
          aperture: 'f/1.4',
        },
      ],
    });

    expect(Buffer.isBuffer(contactSheet)).toBe(true);
    const meta = await sharp(contactSheet).metadata();
    expect(meta.format).toBe('png');
    // Width = padding * 2 (32) + 3 * 160 (480) + 2 * 12 (24) = 536
    expect(meta.width).toBe(536);
    expect(meta.height).toBeGreaterThan(300);
  });

  it('injects production EXIF metadata and custom tags', async () => {
    const rawImage = await sharp({
      create: {
        width: 100,
        height: 100,
        channels: 3,
        background: { r: 40, g: 60, b: 80 },
      },
    })
      .jpeg()
      .toBuffer();

    const tagged = await injectMetadata(rawImage, {
      prompt: 'Cinematic rainy city street at dusk with anamorphic lens flare',
      shotType: 'Low-angle tracking shot',
      lens: 'Anamorphic 35mm T2.0',
      focalLength: '35mm',
      aperture: 'f/2.0',
      cameraAzimuth: 45,
      cameraElevation: 12,
      seed: 8492048,
      studioBrand: 'GridForge Studio V2',
      copyright: 'GridForge Studio 2026',
    });

    const meta = await sharp(tagged).metadata();
    expect(meta.exif).toBeDefined();
    expect(meta.exif!.length).toBeGreaterThan(0);
  });

  it('converts images to 1K, 2K, 4K tiers and different formats', async () => {
    const baseImage = await sharp({
      create: {
        width: 400,
        height: 300,
        channels: 3,
        background: { r: 120, g: 150, b: 180 },
      },
    })
      .png()
      .toBuffer();

    // 1K WebP
    const oneK = await convertImage(baseImage, {
      resolution: '1k',
      format: 'webp',
      quality: 85,
    });
    const oneKMeta = await sharp(oneK).metadata();
    expect(oneKMeta.format).toBe('webp');
    expect(oneKMeta.width).toBeLessThanOrEqual(1920);

    // 2K JPEG
    const twoK = await convertImage(baseImage, {
      resolution: '2k',
      format: 'jpeg',
      quality: 90,
    });
    const twoKMeta = await sharp(twoK).metadata();
    expect(twoKMeta.format).toBe('jpeg');
    expect(twoKMeta.width).toBeLessThanOrEqual(2560);

    // 4K PNG
    const fourK = await convertImage(baseImage, {
      resolution: '4k',
      format: 'png',
    });
    const fourKMeta = await sharp(fourK).metadata();
    expect(fourKMeta.format).toBe('png');
    expect(fourKMeta.width).toBeLessThanOrEqual(3840);
  });
});
