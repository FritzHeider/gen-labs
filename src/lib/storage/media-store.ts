import fs from 'node:fs';
import path from 'node:path';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';

export interface StorageUploadResult {
  key: string;
  url: string;
  size: number;
  contentType: string;
}

export interface MediaStore {
  save(
    key: string,
    data: Buffer | Uint8Array,
    contentType?: string,
    metadata?: Record<string, string>
  ): Promise<StorageUploadResult>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<boolean>;
  getUrl(key: string): string;
  exists(key: string): Promise<boolean>;
}

const MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.pdf': 'application/pdf',
  '.cube': 'text/plain',
  '.edl': 'text/plain',
  '.xml': 'application/xml',
  '.fcpxml': 'application/xml',
  '.json': 'application/json',
  '.zip': 'application/zip',
};

export function getContentType(filePathOrKey: string): string {
  const ext = path.extname(filePathOrKey).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

/** Error thrown by a media store's `get` when the key does not exist (or must not be read). */
export class MediaNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MediaNotFoundError';
  }
}

export function isMediaNotFoundError(err: unknown): boolean {
  return err instanceof MediaNotFoundError || (err instanceof Error && err.name === 'MediaNotFoundError');
}

function sanitizeKey(key: string): string {
  if (key.includes('..')) {
    throw new Error(`Directory traversal detected in storage key: "${key}"`);
  }
  const normalized = key.replace(/^(\/|\\)+/, '').replace(/\\/g, '/');
  const segments = normalized.split('/').filter((seg) => seg.length > 0 && seg !== '.');
  if (segments.length === 0) {
    throw new Error(`Invalid storage key: "${key}"`);
  }
  return segments.join('/');
}

export interface LocalMediaStoreOptions {
  rootDir?: string;
  baseUrl?: string;
}

export class LocalMediaStore implements MediaStore {
  private readonly rootDir: string;
  private readonly baseUrl: string;

  constructor(options?: LocalMediaStoreOptions) {
    this.rootDir = path.resolve(options?.rootDir || path.join(process.cwd(), 'public', 'media'));
    this.baseUrl = (options?.baseUrl || '/media').replace(/\/+$/, '');
  }

  private resolvePath(key: string): string {
    const safeKey = sanitizeKey(key);
    const fullPath = path.resolve(this.rootDir, safeKey);
    // Boundary check against directory traversal
    // (rootDir + separator, so a sibling such as "media-old" does not pass as "media")
    if (fullPath !== this.rootDir && !fullPath.startsWith(this.rootDir + path.sep)) {
      throw new Error(`Access denied: key "${key}" resolves outside storage root`);
    }
    return fullPath;
  }

  async save(
    key: string,
    data: Buffer | Uint8Array,
    contentType?: string
  ): Promise<StorageUploadResult> {
    const safeKey = sanitizeKey(key);
    const fullPath = this.resolvePath(safeKey);
    const parentDir = path.dirname(fullPath);

    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
    // A concurrent delete() of the last sibling file removes the (then empty) parent directory.
    // If that lands during mkdir or before writeFile, either fails: ENOENT on most filesystems,
    // EINVAL on APFS when the directory is unlinked while the open is in flight. Both mean the
    // parent went away under us, so create it again.
    const maxAttempts = 5;
    for (let attempt = 1; ; attempt++) {
      try {
        await fs.promises.mkdir(parentDir, { recursive: true });
        await fs.promises.writeFile(fullPath, buffer);
        break;
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException).code;
        if ((code !== 'ENOENT' && code !== 'EINVAL') || attempt >= maxAttempts) throw err;
      }
    }

    const resolvedContentType = contentType || getContentType(safeKey);
    return {
      key: safeKey,
      url: this.getUrl(safeKey),
      size: buffer.byteLength,
      contentType: resolvedContentType,
    };
  }

  /** True when the file's real location (symlinks followed) is still inside the storage root. */
  private async isInsideRoot(fullPath: string): Promise<boolean> {
    const [realRoot, realPath] = await Promise.all([
      fs.promises.realpath(this.rootDir),
      fs.promises.realpath(fullPath),
    ]);
    return realPath.startsWith(realRoot + path.sep);
  }

  async get(key: string): Promise<Buffer> {
    const fullPath = this.resolvePath(key);
    try {
      // A symlink placed inside the media directory must not expose files outside it.
      if (!(await this.isInsideRoot(fullPath))) {
        throw new MediaNotFoundError(`File not found in local media store: ${key}`);
      }
      return await fs.promises.readFile(fullPath);
    } catch (err: unknown) {
      const error = err as NodeJS.ErrnoException;
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'EISDIR') {
        throw new MediaNotFoundError(`File not found in local media store: ${key}`);
      }
      throw err;
    }
  }

  /** Removes directories left empty by a delete, walking up to (never including) the storage root. */
  private async removeEmptyParents(startDir: string): Promise<void> {
    let dir = startDir;
    while (dir !== this.rootDir && dir.startsWith(this.rootDir + path.sep)) {
      try {
        await fs.promises.rmdir(dir);
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOTEMPTY' || code === 'EEXIST' || code === 'ENOENT') return;
        throw err;
      }
      dir = path.dirname(dir);
    }
  }

  async delete(key: string): Promise<boolean> {
    const fullPath = this.resolvePath(key);
    try {
      await fs.promises.unlink(fullPath);
      await this.removeEmptyParents(path.dirname(fullPath));
      return true;
    } catch (err: unknown) {
      const error = err as NodeJS.ErrnoException;
      if (error.code === 'ENOENT') {
        return false;
      }
      throw err;
    }
  }

  getUrl(key: string): string {
    const safeKey = sanitizeKey(key);
    return `${this.baseUrl}/${safeKey}`;
  }

  async exists(key: string): Promise<boolean> {
    const fullPath = this.resolvePath(key);
    try {
      await fs.promises.access(fullPath, fs.constants.F_OK);
      return true;
    } catch {
      return false;
    }
  }
}

export interface S3MediaStoreOptions {
  client?: S3Client;
  endpoint?: string;
  region?: string;
  bucket?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  publicBaseUrl?: string;
}

export class S3MediaStore implements MediaStore {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly region: string;
  private readonly publicBaseUrl?: string;

  constructor(options?: S3MediaStoreOptions) {
    this.bucket = options?.bucket || process.env.S3_BUCKET || 'gridforge-media';
    this.region = options?.region || process.env.S3_REGION || 'us-east-1';
    this.publicBaseUrl = options?.publicBaseUrl || process.env.S3_PUBLIC_BASE_URL;

    if (options?.client) {
      this.client = options.client;
    } else {
      const endpoint = options?.endpoint || process.env.S3_ENDPOINT;
      const accessKeyId = options?.accessKeyId || process.env.S3_ACCESS_KEY_ID || '';
      const secretAccessKey = options?.secretAccessKey || process.env.S3_SECRET_ACCESS_KEY || '';

      const clientConfig: Record<string, unknown> = {
        region: this.region,
        endpoint: endpoint || undefined,
        forcePathStyle: Boolean(endpoint),
      };

      if (accessKeyId && secretAccessKey) {
        clientConfig.credentials = {
          accessKeyId,
          secretAccessKey,
        };
      }

      this.client = new S3Client(clientConfig as unknown as NonNullable<ConstructorParameters<typeof S3Client>[0]>);
    }
  }

  async save(
    key: string,
    data: Buffer | Uint8Array,
    contentType?: string,
    metadata?: Record<string, string>
  ): Promise<StorageUploadResult> {
    const safeKey = sanitizeKey(key);
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const resolvedContentType = contentType || getContentType(safeKey);

    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: safeKey,
      Body: buffer,
      ContentType: resolvedContentType,
      Metadata: metadata,
    });

    await this.client.send(command);

    return {
      key: safeKey,
      url: this.getUrl(safeKey),
      size: buffer.byteLength,
      contentType: resolvedContentType,
    };
  }

  async get(key: string): Promise<Buffer> {
    const safeKey = sanitizeKey(key);
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: safeKey,
    });

    try {
      const response = await this.client.send(command);
      if (!response.Body) {
        throw new Error(`Empty response body for S3 key: ${safeKey}`);
      }
      const byteArray = await response.Body.transformToByteArray();
      return Buffer.from(byteArray);
    } catch (err: unknown) {
      const error = err as { name?: string; message?: string };
      if (error.name === 'NoSuchKey' || error.name === 'NotFound') {
        throw new MediaNotFoundError(`File not found in S3 media store: ${safeKey}`);
      }
      throw err;
    }
  }

  async delete(key: string): Promise<boolean> {
    const safeKey = sanitizeKey(key);
    const command = new DeleteObjectCommand({
      Bucket: this.bucket,
      Key: safeKey,
    });

    try {
      await this.client.send(command);
      return true;
    } catch {
      return false;
    }
  }

  getUrl(key: string): string {
    const safeKey = sanitizeKey(key);
    if (this.publicBaseUrl) {
      return `${this.publicBaseUrl.replace(/\/+$/, '')}/${safeKey}`;
    }
    return `https://${this.bucket}.s3.${this.region}.amazonaws.com/${safeKey}`;
  }

  async exists(key: string): Promise<boolean> {
    const safeKey = sanitizeKey(key);
    const command = new HeadObjectCommand({
      Bucket: this.bucket,
      Key: safeKey,
    });

    try {
      await this.client.send(command);
      return true;
    } catch (err: unknown) {
      const error = err as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (error.name === 'NotFound' || error.$metadata?.httpStatusCode === 404) {
        return false;
      }
      return false;
    }
  }
}

let localSingleton: LocalMediaStore | null = null;
let s3Singleton: S3MediaStore | null = null;

export function getMediaStore(driver?: 'local' | 's3'): MediaStore {
  const chosenDriver = driver || (process.env.STORAGE_DRIVER as 'local' | 's3') || 'local';
  if (chosenDriver === 's3') {
    if (!s3Singleton) {
      s3Singleton = new S3MediaStore();
    }
    return s3Singleton;
  }
  if (!localSingleton) {
    localSingleton = new LocalMediaStore();
  }
  return localSingleton;
}
