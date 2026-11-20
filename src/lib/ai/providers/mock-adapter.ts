import {
  AIProviderAdapter,
  AIProviderName,
  GenerateImageOptions,
  GenerateImageResult,
  UpscaleTileOptions,
  UpscaleTileResult,
  InpaintTileOptions,
  InpaintTileResult,
  EstimateDepthOptions,
  EstimateDepthResult,
  RemoveBackgroundOptions,
  RemoveBackgroundResult,
  GenerateVideoOptions,
  GenerateVideoResult,
  GenerateFoleyOptions,
  GenerateFoleyResult,
} from "./types";

function createSvgDataUrl(svg: string): string {
  const base64 = Buffer.from(svg).toString("base64");
  return `data:image/svg+xml;base64,${base64}`;
}

export class MockProviderAdapter implements AIProviderAdapter {
  public readonly name: AIProviderName = "mock";

  public async generateImage(options: GenerateImageOptions): Promise<GenerateImageResult> {
    const width = options.width ?? (options.aspectRatio === "9:16" ? 720 : 1280);
    const height = options.height ?? (options.aspectRatio === "9:16" ? 1280 : 720);
    const seed = options.seed ?? 424242;
    const cleanPrompt = (options.prompt || "Default Mock Tile").slice(0, 80);

    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
        <defs>
          <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#0f172a" />
            <stop offset="100%" stop-color="#1e1b4b" />
          </linearGradient>
        </defs>
        <rect width="100%" height="100%" fill="url(#bg)" />
        <rect x="20" y="20" width="${width - 40}" height="${height - 40}" fill="none" stroke="#6366f1" stroke-width="2" stroke-dasharray="8 4" rx="8" />
        <text x="50%" y="45%" fill="#38bdf8" font-size="28" font-weight="bold" text-anchor="middle" font-family="sans-serif">Mock Render: ${cleanPrompt.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</text>
        <text x="50%" y="55%" fill="#94a3b8" font-size="18" text-anchor="middle" font-family="sans-serif">Seed: ${seed} | Provider: mock | Model: mock-flux-pro</text>
      </svg>
    `.trim();

    return {
      imageUrl: createSvgDataUrl(svg),
      seed,
      width,
      height,
      provider: "mock",
      model: "mock-flux-pro",
      latencyMs: 2,
      estimatedUsd: 0.0001,
    };
  }

  public async upscaleTile(options: UpscaleTileOptions): Promise<UpscaleTileResult> {
    const scaleFactor = options.scaleFactor ?? 2;
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="2560" height="1440" viewBox="0 0 2560 1440">
        <rect width="100%" height="100%" fill="#090d16" />
        <text x="50%" y="50%" fill="#10b981" font-size="48" font-weight="bold" text-anchor="middle" font-family="sans-serif">Mock Upscaled ${scaleFactor}X (4K Detail-Preserving)</text>
      </svg>
    `.trim();

    return {
      imageUrl: createSvgDataUrl(svg),
      scaleFactor,
      width: 2560,
      height: 1440,
      provider: "mock",
      model: "mock-clarity-upscaler",
      latencyMs: 2,
      estimatedUsd: 0.0001,
    };
  }

  public async inpaintTile(options: InpaintTileOptions): Promise<InpaintTileResult> {
    const cleanPrompt = (options.prompt || "Inpainted Region").slice(0, 60);
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
        <rect width="100%" height="100%" fill="#18181b" />
        <text x="50%" y="50%" fill="#f59e0b" font-size="32" font-weight="bold" text-anchor="middle" font-family="sans-serif">Mock Inpaint: ${cleanPrompt.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</text>
      </svg>
    `.trim();

    return {
      imageUrl: createSvgDataUrl(svg),
      provider: "mock",
      model: "mock-flux-fill",
      latencyMs: 2,
      estimatedUsd: 0.0001,
    };
  }

  public async estimateDepth(options: EstimateDepthOptions): Promise<EstimateDepthResult> {
    void options;
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
        <defs>
          <linearGradient id="depth" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#ffffff" />
            <stop offset="50%" stop-color="#71717a" />
            <stop offset="100%" stop-color="#000000" />
          </linearGradient>
        </defs>
        <rect width="100%" height="100%" fill="url(#depth)" />
        <text x="50%" y="50%" fill="#a1a1aa" font-size="24" font-weight="bold" text-anchor="middle" font-family="sans-serif">16-Bit Grayscale Monocular Depth Map</text>
      </svg>
    `.trim();

    return {
      depthMapUrl: createSvgDataUrl(svg),
      provider: "mock",
      model: "mock-depth-anything-v2",
      latencyMs: 2,
      estimatedUsd: 0.0001,
    };
  }

  public async removeBackground(options: RemoveBackgroundOptions): Promise<RemoveBackgroundResult> {
    void options;
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
        <circle cx="640" cy="360" r="240" fill="#3b82f6" opacity="0.9" />
        <text x="50%" y="50%" fill="#ffffff" font-size="28" font-weight="bold" text-anchor="middle" font-family="sans-serif">Subject Alpha Cutout</text>
      </svg>
    `.trim();

    return {
      cutoutImageUrl: createSvgDataUrl(svg),
      provider: "mock",
      model: "mock-bria-rmbg",
      latencyMs: 2,
      estimatedUsd: 0.0001,
    };
  }

  public async generateVideo(options: GenerateVideoOptions): Promise<GenerateVideoResult> {
    const durationSeconds = options.durationSeconds ?? 5;
    return {
      videoUrl: `https://assets.gridforge.studio/mock/video-transition-${durationSeconds}s.mp4`,
      durationSeconds,
      provider: "mock",
      model: "mock-kling-video",
      latencyMs: 4,
      estimatedUsd: 0.0001,
    };
  }

  public async generateFoley(options: GenerateFoleyOptions): Promise<GenerateFoleyResult> {
    const durationSeconds = options.durationSeconds ?? 5;
    return {
      audioUrl: `https://assets.gridforge.studio/mock/foley-audio-${durationSeconds}s.mp3`,
      durationSeconds,
      provider: "mock",
      model: "mock-mmaudio",
      latencyMs: 3,
      estimatedUsd: 0.0001,
    };
  }
}
