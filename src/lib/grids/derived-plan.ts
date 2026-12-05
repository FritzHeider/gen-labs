/**
 * Rules of the depth maps and cutouts of a tile (task 5.2) that the server and the canvas share:
 * where the files of a picture live and whether a stored URL belongs to the picture a frame shows.
 * Nothing in this file touches the database, an image library or a Node module, so the client
 * bundle can import it.
 *
 * A depth map or cutout belongs to one picture of one frame. Its storage key is
 * `derived/{frameId}/{sourceKey}/{depth|cutout}.png`, where `sourceKey` is taken from the frame's
 * `imageUrl`. `GridFrame.depthMapUrl` / `cutoutImageUrl` therefore are a function of (frame,
 * picture): the URL of that key when the file exists, else null.
 */

export const DERIVED_OUTPUTS = ["depth", "cutout"] as const;
export type DerivedOutput = (typeof DERIVED_OUTPUTS)[number];

export function isDerivedOutput(value: unknown): value is DerivedOutput {
  return typeof value === "string" && (DERIVED_OUTPUTS as readonly string[]).includes(value);
}

const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
];

function utf8Bytes(text: string): number[] {
  const bytes: number[] = [];
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 63));
    else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    else
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 63),
        0x80 | ((code >> 6) & 63),
        0x80 | (code & 63)
      );
  }
  return bytes;
}

/** SHA-256 of a text (UTF-8) as lower-case hex. Synchronous and free of Node modules, so it also runs in the browser. */
export function sha256Hex(text: string): string {
  const bytes = utf8Bytes(text);
  const bitLength = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const high = Math.floor(bitLength / 0x100000000);
  const low = bitLength >>> 0;
  for (let shift = 24; shift >= 0; shift -= 8) bytes.push((high >>> shift) & 255);
  for (let shift = 24; shift >= 0; shift -= 8) bytes.push((low >>> shift) & 255);

  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const w = new Array<number>(64);
  const rotr = (value: number, bits: number) => (value >>> bits) | (value << (32 - bits));

  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      const at = offset + i * 4;
      w[i] = ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + s1 + ch + K[i] + w[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }
  return h.map((word) => word.toString(16).padStart(8, "0")).join("");
}

/** Names the picture a derived file was made from: the first 12 hex digits of SHA-256 of the tile's `imageUrl`. */
export function derivedSourceKey(imageUrl: string): string {
  return sha256Hex(imageUrl).slice(0, 12);
}

/** Folder (storage key prefix) that holds the derived files of one picture of one frame. */
export function derivedFolder(frameId: string, imageUrl: string): string {
  return `derived/${frameId}/${derivedSourceKey(imageUrl)}`;
}

/** Storage key of the depth map or cutout of the picture `imageUrl` of frame `frameId`. */
export function derivedFileKey(frameId: string, imageUrl: string, output: DerivedOutput): string {
  return `${derivedFolder(frameId, imageUrl)}/${output}.png`;
}

/** Storage key of the small JSON file that records how a derived file was made. */
export function derivedInfoKey(frameId: string, imageUrl: string, output: DerivedOutput): string {
  return `${derivedFolder(frameId, imageUrl)}/${output}.json`;
}

/**
 * True when `url` is the depth map / cutout of the picture the frame shows now. A URL left over
 * from an earlier picture of the frame (or of another frame) is not current.
 */
export function isCurrentDerivedUrl(
  url: string | null | undefined,
  frameId: string | null | undefined,
  imageUrl: string | null | undefined,
  output: DerivedOutput
): url is string {
  if (!url || !frameId || !imageUrl) return false;
  const path = url.split(/[?#]/)[0];
  const key = derivedFileKey(frameId, imageUrl, output);
  return path === key || path.endsWith(`/${key}`);
}

/** The part of a media store the column rule needs. */
export interface DerivedFileLookup {
  exists(key: string): Promise<boolean>;
  getUrl(key: string): string;
}

/**
 * What `depthMapUrl` / `cutoutImageUrl` must hold for a frame that shows `imageUrl`: the URL of
 * each derived file that is stored for that picture, null for one that is not.
 */
export async function resolveDerivedColumns(
  frameId: string,
  imageUrl: string,
  store: DerivedFileLookup
): Promise<{ depthMapUrl: string | null; cutoutImageUrl: string | null }> {
  const urlOf = async (output: DerivedOutput) => {
    const key = derivedFileKey(frameId, imageUrl, output);
    return (await store.exists(key)) ? store.getUrl(key) : null;
  };
  const [depthMapUrl, cutoutImageUrl] = await Promise.all([urlOf("depth"), urlOf("cutout")]);
  return { depthMapUrl, cutoutImageUrl };
}

/** Download name of a derived file: `{slot, 2 digits}_{shot type}_{depth|cutout}.png`. */
export function derivedFileName(slot: number, shotSlug: string, output: DerivedOutput): string {
  return `${String(Math.max(0, Math.trunc(slot))).padStart(2, "0")}_${shotSlug}_${output}.png`;
}

/** Which badge a tile gets: "D", "C", "D+C" or null when it has neither for its current picture. */
export function derivedBadgeLabel(
  frame: { id?: string | null; imageUrl?: string | null },
  columns: { depthMapUrl?: string | null; cutoutImageUrl?: string | null } | undefined
): "D" | "C" | "D+C" | null {
  const depth = isCurrentDerivedUrl(columns?.depthMapUrl, frame.id, frame.imageUrl, "depth");
  const cutout = isCurrentDerivedUrl(columns?.cutoutImageUrl, frame.id, frame.imageUrl, "cutout");
  if (depth && cutout) return "D+C";
  if (depth) return "D";
  return cutout ? "C" : null;
}
