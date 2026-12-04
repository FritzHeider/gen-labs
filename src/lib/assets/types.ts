import { z } from "zod";
import { describeUnsafeAssetUrl } from "@/lib/grids/image-source";

export const ASSET_CATEGORIES = ["character", "mascot", "product", "environment", "style_dna"] as const;
export const AssetCategoryEnum = z.enum(ASSET_CATEGORIES);
export type AssetCategory = z.infer<typeof AssetCategoryEnum>;

/** Maximum number of asset locker tokens a single grid can combine. */
export const MAX_ASSET_TOKENS_PER_GRID = 3;

/** Categories whose subject is cut out from its background automatically on creation. */
const AUTO_CUTOUT_CATEGORIES: ReadonlySet<AssetCategory> = new Set(["character", "mascot", "product"]);

export function defaultsToAutoCutout(category: AssetCategory): boolean {
  return AUTO_CUTOUT_CATEGORIES.has(category);
}

export function isAssetCategory(value: string): value is AssetCategory {
  return (ASSET_CATEGORIES as readonly string[]).includes(value);
}

const referenceImageField = z
  .string()
  .trim()
  .min(1, "referenceImageUrl is required")
  .superRefine((value, ctx) => {
    if (value.length === 0) return;
    const reason = describeUnsafeAssetUrl(value);
    if (reason) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `referenceImageUrl: ${reason}` });
    }
  });

const visualDnaField = z.union([
  z.string().trim().min(1, "lockedVisualDna must not be empty").max(8000),
  z
    .record(z.unknown())
    .refine((value) => Object.keys(value).length > 0, "lockedVisualDna must not be an empty object")
    .refine((value) => JSON.stringify(value).length <= 8000, "lockedVisualDna is too large"),
]);

const nameField = z.string().trim().min(1, "name is required").max(80);

export const CreateAssetSchema = z.object({
  name: nameField,
  category: AssetCategoryEnum,
  referenceImageUrl: referenceImageField,
  lockedVisualDna: visualDnaField,
  autoRemoveBackground: z.boolean().optional(),
});
export type CreateAssetInput = z.output<typeof CreateAssetSchema>;

export const UpdateAssetSchema = z
  .object({
    name: nameField.optional(),
    category: AssetCategoryEnum.optional(),
    referenceImageUrl: referenceImageField.optional(),
    lockedVisualDna: visualDnaField.optional(),
  })
  .strict()
  .refine((data) => Object.values(data).some((value) => value !== undefined), {
    message: "Provide at least one of name, category, referenceImageUrl or lockedVisualDna",
  });
export type UpdateAssetInput = z.output<typeof UpdateAssetSchema>;

export interface AssetDto {
  id: string;
  name: string;
  category: string;
  referenceImageUrl: string;
  cutoutImageUrl: string | null;
  lockedVisualDna: string;
  createdAt: string;
}

export interface AssetRecordLike {
  id: string;
  name: string;
  category: string;
  referenceImageUrl: string;
  cutoutImageUrl: string | null;
  lockedVisualDna: string;
  createdAt: Date;
}

export function toAssetDto(record: AssetRecordLike): AssetDto {
  return {
    id: record.id,
    name: record.name,
    category: record.category,
    referenceImageUrl: record.referenceImageUrl,
    cutoutImageUrl: record.cutoutImageUrl,
    lockedVisualDna: record.lockedVisualDna,
    createdAt: record.createdAt.toISOString(),
  };
}

export type CutoutOutcome =
  | { status: "completed"; provider: string; model: string }
  | { status: "skipped" }
  | { status: "failed"; message: string };

/** One asset token of a grid together with the frames (1..9) it appears in. */
export interface AssetPresenceRule {
  assetId: string;
  frames: number[];
}
