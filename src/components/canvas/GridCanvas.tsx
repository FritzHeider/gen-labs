/* eslint-disable @next/next/no-img-element */
"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeftRight,
  Brush,
  Camera,
  CheckCircle2,
  CheckSquare,
  Clapperboard,
  Download,
  FileCode2,
  FileText,
  FileVideo,
  Film,
  GitBranch,
  GripVertical,
  History,
  Info,
  Layers,
  Loader2,
  Maximize2,
  MessageSquare,
  Monitor,
  Orbit,
  PanelRight,
  Redo2,
  RotateCcw,
  Share2,
  Undo2,
} from "lucide-react";
import { useGridHistoryStore } from "@/stores/grid-history-store";
import { type InpaintRequest } from "@/lib/grids/inpaint-mask";
import InpaintModal from "@/components/inpaint/InpaintModal";
import BranchPanel, { BranchRequest } from "./BranchPanel";
import CameraRigPanel, { CameraRigRequest } from "./CameraRigPanel";
import UpscalePanel from "./UpscalePanel";
import TransitionPanel from "@/components/video/TransitionPanel";
import ExportPdfModal from "./ExportPdfModal";
import ExportAnimaticModal from "./ExportAnimaticModal";
import ShareReviewModal from "./ShareReviewModal";
import FrameCommentsPanel from "./FrameCommentsPanel";
import ClientReviewDrawer, { type ClientReviewDrawerSlot } from "@/components/review/ClientReviewDrawer";
import type { ApprovalStatus, FrameCommentDto } from "@/lib/review/types";
import { clampNormalizedCoord, computeGridReviewSummary } from "@/lib/review/review-summary";
import { UpscaleRowLike, pickBestUpscale } from "@/lib/grids/upscale-plan";
import { derivedBadgeLabel } from "@/lib/grids/derived-plan";
import {
  findTileComparison,
  nextTileComparisonKind,
  parseVideoHandoffTags,
  planTileComparisons,
  type TileComparisonKind,
} from "@/lib/grids/tile-inspector";
import { QuickExportKind, requestGridExport } from "@/lib/grids/export-studio";
import BeforeAfterSlider from "./BeforeAfterSlider";
import TileInspectorPanel from "./TileInspectorPanel";
import SpatialCameraModal from "@/components/stage3d/SpatialCameraModal";
import ThumbnailPreviewModal from "@/components/modals/ThumbnailPreviewModal";

export interface GridSlotState {
  /** GridFrame id; known once the grid is completed. Stays with the picture when tiles move. */
  id?: string;
  frameIndex: number;
  gridCoordinate: string;
  isAnchorReference?: boolean;
  shotType?: string;
  lensAndCamera?: string;
  focalLengthMm?: number;
  aperture?: string;
  cameraAzimuthDeg?: number;
  cameraElevationDeg?: number;
  /** Seed of the stored picture, when one is known. */
  seed?: number | null;
  safeZoneNotes?: string;
  animaticMotionCue?: string;
  videoHandoffTags?: string[];
  directorNote?: string;
  generationPrompt?: string;
  width?: number;
  height?: number;
  version?: number;
  imageUrl?: string;
  /** The picture this tile showed before its last regeneration or inpaint. */
  previousImageUrl?: string | null;
  approvalStatus?: ApprovalStatus;
  comments?: FrameCommentDto[];
  status: "idle" | "generating" | "completed" | "failed";
  errorMessage?: string;
  latencyMs?: number;
}

/** A GridFrame as the grid, reorder and restore endpoints return it (only the fields the canvas shows). */
export interface GridFrameDto {
  id: string;
  frameIndex: number;
  gridCoordinate: string;
  isAnchorReference?: boolean;
  approvalStatus?: ApprovalStatus;
  shotType: string;
  lensAndCamera: string;
  focalLengthMm: number;
  aperture: string;
  cameraAzimuthDeg?: number;
  cameraElevationDeg?: number;
  seed?: number | null;
  safeZoneNotes?: string;
  animaticMotionCue?: string;
  videoHandoffTags?: string | string[];
  directorNote: string;
  generationPrompt?: string;
  width?: number;
  height?: number;
  version?: number;
  imageUrl: string;
  previousImageUrl?: string | null;
  comments?: FrameCommentDto[];
}

export function slotsFromFrames(frames: GridFrameDto[]): GridSlotState[] {
  return [...frames]
    .sort((a, b) => a.frameIndex - b.frameIndex)
    .map((frame) => ({
      id: frame.id,
      frameIndex: frame.frameIndex,
      gridCoordinate: frame.gridCoordinate,
      isAnchorReference: frame.isAnchorReference,
      shotType: frame.shotType,
      lensAndCamera: frame.lensAndCamera,
      focalLengthMm: frame.focalLengthMm,
      aperture: frame.aperture,
      cameraAzimuthDeg: frame.cameraAzimuthDeg,
      cameraElevationDeg: frame.cameraElevationDeg,
      seed: frame.seed,
      safeZoneNotes: frame.safeZoneNotes,
      animaticMotionCue: frame.animaticMotionCue,
      videoHandoffTags: parseVideoHandoffTags(frame.videoHandoffTags),
      directorNote: frame.directorNote,
      generationPrompt: frame.generationPrompt,
      width: frame.width,
      height: frame.height,
      version: frame.version,
      imageUrl: frame.imageUrl,
      previousImageUrl: frame.previousImageUrl,
      approvalStatus: frame.approvalStatus ?? "pending",
      comments: Array.isArray(frame.comments) ? frame.comments : [],
      status: "completed" as const,
    }));
}

interface LayoutResponse {
  actionId: string;
  grid: { id: string; compositeGridUrl: string; anchorSlot: number };
  frames: GridFrameDto[];
}

interface HistoryEntry {
  id: string;
  actionType: string;
  createdAt: string;
}

export interface GridCanvasProps {
  gridId: string | null;
  slots: GridSlotState[];
  /** CSS aspect-ratio value of one tile, e.g. "16 / 9". */
  tileAspectCss: string;
  /** True once the grid is completed and nothing is generating: tiles can then be moved. */
  editable: boolean;
  isGenerating?: boolean;
  generationStatus?: string;
  aspectRatio?: string;
  projectTitle?: string;
  studioBrand?: string;
  /** Called with the server's new layout after a reorder, undo, redo or restore. */
  onLayoutChange: (layout: { slots: GridSlotState[]; compositeGridUrl: string; anchorSlot: number }) => void;
  onError: (message: string | null) => void;
  /**
   * Starts a new grid from one tile ("Expand from This Frame"). Resolves once the new grid is on the
   * canvas; rejects with the API's error text, which the branch panel shows. Without it tiles have
   * no branch button.
   */
  onBranch?: (slot: GridSlotState, request: BranchRequest & { expectedFrameId: string }) => Promise<void>;
}

const ACTION_LABELS: Record<string, string> = {
  reorder_tiles: "Before tile reorder",
  restore_history: "Before restore",
  regenerate_tile: "Before tile regeneration",
  inpaint_tile: "Before inpaint",
  update_notes: "Before notes update",
};

async function readError(res: Response, fallback: string): Promise<string> {
  try {
    const body: unknown = await res.json();
    if (body && typeof body === "object" && "error" in body && typeof body.error === "string") {
      return body.error;
    }
  } catch {
    // The response body is not JSON; report the HTTP status instead
  }
  return `${fallback} (HTTP ${res.status})`;
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** "16 / 9" → { width: 16, height: 9 }; anything unreadable is treated as 16:9. */
function parseAspect(css: string): { width: number; height: number } {
  const [width, height] = css.split("/").map((part) => Number(part.trim()));
  return width > 0 && height > 0 ? { width, height } : { width: 16, height: 9 };
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
}

/**
 * The live 3×3 tile grid. While a grid generates it shows per-slot progress; once the grid is
 * completed its tiles can be swapped by drag-and-drop, by Shift+Arrow on a focused tile or with the
 * "move to slot" control, a single tile can be re-rendered through the camera rig panel or edited
 * in one region through the inpaint brush panel, a tile can be expanded into a new grid through the
 * branch panel, and every change can be undone, redone or restored from the history list.
 */
export default function GridCanvas({
  gridId,
  slots,
  tileAspectCss,
  editable,
  isGenerating = false,
  generationStatus,
  aspectRatio,
  projectTitle,
  studioBrand,
  onLayoutChange,
  onError,
  onBranch,
}: GridCanvasProps) {
  const undoCount = useGridHistoryStore((state) => state.undoStack.length);
  const redoCount = useGridHistoryStore((state) => state.redoStack.length);
  const historyPending = useGridHistoryStore((state) => state.pending);

  const [busy, setBusy] = useState(false);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  /** Frame id of the tile whose inspector panel is open. */
  const [inspectFrameId, setInspectFrameId] = useState<string | null>(null);
  /** Frame id of the tile whose camera rig panel is open (the id follows the picture when tiles move). */
  const [rigFrameId, setRigFrameId] = useState<string | null>(null);
  const [rigBusy, setRigBusy] = useState(false);
  const [rigError, setRigError] = useState<string | null>(null);
  /** Frame id of the tile whose 3D Spatial Camera Stage modal is open. */
  const [spatialFrameId, setSpatialFrameId] = useState<string | null>(null);
  /** Frame id of the tile whose inpaint brush panel is open. Only one of the two panels is open at a time. */
  const [inpaintFrameId, setInpaintFrameId] = useState<string | null>(null);
  const [inpaintBusy, setInpaintBusy] = useState(false);
  const [inpaintError, setInpaintError] = useState<string | null>(null);
  /** Frame id of the tile whose branch panel is open. */
  const [branchFrameId, setBranchFrameId] = useState<string | null>(null);
  const [branchBusy, setBranchBusy] = useState(false);
  const [branchError, setBranchError] = useState<string | null>(null);
  /** Frame id of the tile whose upscale / export panel is open. */
  const [upscaleFrameId, setUpscaleFrameId] = useState<string | null>(null);
  const [previewFrameId, setPreviewFrameId] = useState<string | null>(null);
  const [transitionFrameId, setTransitionFrameId] = useState<string | null>(null);
  const [commentsFrameId, setCommentsFrameId] = useState<string | null>(null);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [animaticModalOpen, setAnimaticModalOpen] = useState(false);
  const [quickExportBusy, setQuickExportBusy] = useState<QuickExportKind | null>(null);
  const [quickExportStatus, setQuickExportStatus] = useState<string | null>(null);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [reviewMode, setReviewMode] = useState(false);
  const [reviewDrawerOpen, setReviewDrawerOpen] = useState(false);
  const [reviewDrawerFrameId, setReviewDrawerFrameId] = useState<string | null>(null);
  const [reviewDraftPin, setReviewDraftPin] = useState<{ posX: number; posY: number } | null>(null);
  const [highlightedCommentId, setHighlightedCommentId] = useState<string | null>(null);
  /** Stored upscale exports per frame id, as the grid endpoint lists them (for the tile badges). */
  const [upscalesByFrame, setUpscalesByFrame] = useState<Record<string, UpscaleRowLike[]>>({});
  /** Depth map / cutout URLs per frame id, as the grid endpoint lists them (for the tile badges). */
  const [derivedByFrame, setDerivedByFrame] = useState<
    Record<string, { depthMapUrl: string | null; cutoutImageUrl: string | null }>
  >({});
  /** Approval status & spatial comments per frame id, kept live with the grid endpoint. */
  const [reviewByFrame, setReviewByFrame] = useState<
    Record<string, { approvalStatus: ApprovalStatus; comments: FrameCommentDto[] }>
  >({});
  /**
   * Tiles currently showing the interactive A/B wipe slider, by frame id: "previous" wipes the
   * render before the last change against the current one, "upscale" the tile against its 2K / 4K export.
   */
  const [comparingFrames, setComparingFrames] = useState<Record<string, TileComparisonKind>>({});
  /** Shows the given wipe on a tile; null closes it. */
  const setComparison = useCallback((frameId: string, kind: TileComparisonKind | null) => {
    setComparingFrames((current) => {
      const next = { ...current };
      if (kind) next[frameId] = kind;
      else delete next[frameId];
      return next;
    });
  }, []);
  const stopComparing = useCallback((frameId: string) => setComparison(frameId, null), [setComparison]);
  const busyRef = useRef(false);
  const dragFromRef = useRef<number | null>(null);

  const locked = busy || historyPending;
  const canEdit = editable && gridId !== null && !locked;

  const completedTileCount = slots.filter((slot) => slot.status === "completed").length;
  const failedTileCount = slots.filter((slot) => slot.status === "failed").length;
  const activeGeneratingCount = slots.filter((slot) => slot.status === "generating").length;
  const hasStreamProgress =
    isGenerating ||
    activeGeneratingCount > 0 ||
    failedTileCount > 0 ||
    slots.some((slot) => slot.latencyMs !== undefined);
  const progressPercent = Math.round(((completedTileCount + failedTileCount) / 9) * 100);

  const loadHistory = useCallback(
    async (forGridId: string) => {
      try {
        const res = await fetch(`/api/grids/${forGridId}/history`);
        if (!res.ok) {
          throw new Error(await readError(res, "Could not load the grid history"));
        }
        const json = await res.json();
        if (useGridHistoryStore.getState().gridId === forGridId && Array.isArray(json.data)) {
          setHistory(json.data as HistoryEntry[]);
        }
      } catch (err: unknown) {
        onError(describeError(err));
      }
    },
    [onError]
  );

  /** Reads which exports each frame has. A failure only leaves the badges out of date, so it is not shown. */
  const loadUpscales = useCallback(async (forGridId: string) => {
    try {
      const res = await fetch(`/api/grids/${forGridId}`);
      if (!res.ok) return;
      const json = await res.json();
      const frames: unknown = json?.data?.frames;
      if (useGridHistoryStore.getState().gridId !== forGridId || !Array.isArray(frames)) return;
      const next: Record<string, UpscaleRowLike[]> = {};
      const nextDerived: Record<string, { depthMapUrl: string | null; cutoutImageUrl: string | null }> = {};
      const nextReview: Record<string, { approvalStatus: ApprovalStatus; comments: FrameCommentDto[] }> = {};
      for (const frame of frames as Array<{
        id?: unknown;
        upscales?: unknown;
        depthMapUrl?: unknown;
        cutoutImageUrl?: unknown;
        approvalStatus?: unknown;
        comments?: unknown;
      }>) {
        if (typeof frame.id !== "string") continue;
        if (Array.isArray(frame.upscales)) {
          next[frame.id] = frame.upscales as UpscaleRowLike[];
        }
        nextDerived[frame.id] = {
          depthMapUrl: typeof frame.depthMapUrl === "string" ? frame.depthMapUrl : null,
          cutoutImageUrl: typeof frame.cutoutImageUrl === "string" ? frame.cutoutImageUrl : null,
        };
        const status =
          frame.approvalStatus === "approved" || frame.approvalStatus === "revision_needed"
            ? frame.approvalStatus
            : "pending";
        nextReview[frame.id] = {
          approvalStatus: status,
          comments: Array.isArray(frame.comments) ? (frame.comments as FrameCommentDto[]) : [],
        };
      }
      setUpscalesByFrame(next);
      setDerivedByFrame(nextDerived);
      setReviewByFrame(nextReview);
    } catch {
      // Network failure: keep the badges as they are
    }
  }, []);

  // A different grid (or none) starts with empty undo/redo stacks
  useEffect(() => {
    useGridHistoryStore.getState().reset(gridId);
    setHistory([]);
    dragFromRef.current = null;
    setDragFrom(null);
    setDragOver(null);
    setInspectFrameId(null);
    setRigFrameId(null);
    setRigError(null);
    setSpatialFrameId(null);
    setInpaintFrameId(null);
    setInpaintError(null);
    setBranchFrameId(null);
    setBranchError(null);
    setUpscaleFrameId(null);
    setPreviewFrameId(null);
    setTransitionFrameId(null);
    setCommentsFrameId(null);
    setExportModalOpen(false);
    setAnimaticModalOpen(false);
    setQuickExportBusy(null);
    setQuickExportStatus(null);
    setShareModalOpen(false);
    setReviewMode(false);
    setReviewDrawerOpen(false);
    setReviewDrawerFrameId(null);
    setReviewDraftPin(null);
    setHighlightedCommentId(null);
    setUpscalesByFrame({});
    setDerivedByFrame({});
    setReviewByFrame({});
    setComparingFrames({});
  }, [gridId]);

  // The history list is only meaningful for a completed grid
  useEffect(() => {
    if (gridId && editable) {
      void loadHistory(gridId);
      void loadUpscales(gridId);
    }
  }, [gridId, editable, loadHistory, loadUpscales]);

  // Refresh review pins, approval badges, and export badges when returning to the Studio tab
  useEffect(() => {
    if (!gridId || !editable) return;
    const onFocus = () => {
      void loadUpscales(gridId);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [gridId, editable, loadUpscales]);

  /** Sends one layout request and applies the layout the server answers with. */
  const requestLayout = useCallback(
    async (url: string, body: unknown, fallback: string): Promise<string> => {
      const forGridId = gridId;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!res.ok) {
        throw new Error(await readError(res, fallback));
      }
      const json = await res.json();
      const layout = json.data as LayoutResponse;
      if (useGridHistoryStore.getState().gridId === forGridId) {
        onLayoutChange({
          slots: slotsFromFrames(layout.frames),
          compositeGridUrl: layout.grid.compositeGridUrl,
          anchorSlot: layout.grid.anchorSlot,
        });
      }
      return layout.actionId;
    },
    [gridId, onLayoutChange]
  );

  /** Runs one change with the grid locked; errors are shown, never thrown. */
  const runLocked = useCallback(
    async (work: () => Promise<void>) => {
      if (busyRef.current || !gridId) return;
      busyRef.current = true;
      setBusy(true);
      onError(null);
      try {
        await work();
      } catch (err: unknown) {
        onError(describeError(err));
      } finally {
        busyRef.current = false;
        setBusy(false);
        void loadHistory(gridId);
        // A restore can bring back a picture whose depth map / cutout are stored
        void loadUpscales(gridId);
      }
    },
    [gridId, loadHistory, loadUpscales, onError]
  );

  const swapSlots = useCallback(
    (fromIndex: number, toIndex: number) => {
      if (!canEdit || !gridId || fromIndex === toIndex) return;
      if (toIndex < 1 || toIndex > 9) return;
      void runLocked(async () => {
        const actionId = await requestLayout(
          `/api/grids/${gridId}/reorder`,
          { fromIndex, toIndex },
          "Could not move the tile"
        );
        useGridHistoryStore.getState().recordAction(actionId);
      });
    },
    [canEdit, gridId, requestLayout, runLocked]
  );

  /** Re-renders one tile through the camera rig; an API error is shown in the panel and the tile stays. */
  const renderRig = useCallback(
    (slot: GridSlotState, request: CameraRigRequest) => {
      if (!canEdit || !gridId || !slot.id) return;
      const frameId = slot.id;
      setRigError(null);
      setRigBusy(true);
      void runLocked(async () => {
        try {
          const actionId = await requestLayout(
            `/api/grids/${gridId}/frames/${slot.frameIndex}/regenerate`,
            { ...request, expectedFrameId: frameId },
            "Could not regenerate the tile"
          );
          useGridHistoryStore.getState().recordAction(actionId);
          stopComparing(frameId);
        } catch (err: unknown) {
          setRigError(describeError(err));
        } finally {
          setRigBusy(false);
        }
      });
    },
    [canEdit, gridId, requestLayout, runLocked, stopComparing]
  );

  /** Repaints the brushed region of one tile; an API error is shown in the panel and the strokes stay. */
  const applyInpaint = useCallback(
    (slot: GridSlotState, request: InpaintRequest) => {
      if (!canEdit || !gridId || !slot.id) return;
      const frameId = slot.id;
      setInpaintError(null);
      setInpaintBusy(true);
      void runLocked(async () => {
        try {
          const actionId = await requestLayout(
            `/api/grids/${gridId}/frames/${slot.frameIndex}/inpaint`,
            { ...request, expectedFrameId: frameId },
            "Could not inpaint the tile"
          );
          useGridHistoryStore.getState().recordAction(actionId);
          stopComparing(frameId);
        } catch (err: unknown) {
          setInpaintError(describeError(err));
        } finally {
          setInpaintBusy(false);
        }
      });
    },
    [canEdit, gridId, requestLayout, runLocked, stopComparing]
  );

  /** Opens one of the tile panels (or closes it when it is open); the others close. */
  const togglePanel = useCallback(
    (
      panel:
        | "inspect"
        | "rig"
        | "spatial"
        | "inpaint"
        | "branch"
        | "upscale"
        | "preview"
        | "transition"
        | "comments",
      frameId: string | null
    ) => {
      setRigError(null);
      setInpaintError(null);
      setBranchError(null);
      setInspectFrameId((current) => (panel === "inspect" && current !== frameId ? frameId : null));
      setRigFrameId((current) => (panel === "rig" && current !== frameId ? frameId : null));
      setSpatialFrameId((current) => (panel === "spatial" && current !== frameId ? frameId : null));
      setInpaintFrameId((current) => (panel === "inpaint" && current !== frameId ? frameId : null));
      setBranchFrameId((current) => (panel === "branch" && current !== frameId ? frameId : null));
      setUpscaleFrameId((current) => (panel === "upscale" && current !== frameId ? frameId : null));
      setPreviewFrameId((current) => (panel === "preview" && current !== frameId ? frameId : null));
      setTransitionFrameId((current) => (panel === "transition" && current !== frameId ? frameId : null));
      setCommentsFrameId((current) => (panel === "comments" && current !== frameId ? frameId : null));
      if (panel === "comments" && frameId && gridId) {
        void loadUpscales(gridId);
      }
    },
    [gridId, loadUpscales]
  );

  /** Starts a new grid from one tile; an API error is shown in the panel and this grid stays. */
  const applyBranch = useCallback(
    (slot: GridSlotState, request: BranchRequest) => {
      if (!canEdit || !gridId || !slot.id || !onBranch) return;
      const frameId = slot.id;
      setBranchError(null);
      setBranchBusy(true);
      void runLocked(async () => {
        try {
          await onBranch(slot, { ...request, expectedFrameId: frameId });
        } catch (err: unknown) {
          setBranchError(describeError(err));
        } finally {
          setBranchBusy(false);
        }
      });
    },
    [canEdit, gridId, onBranch, runLocked]
  );

  const restoreViaServer = useCallback(
    (actionId: string) =>
      requestLayout(
        `/api/grids/${gridId}/history/${encodeURIComponent(actionId)}/restore`,
        undefined,
        "Could not restore the grid"
      ),
    [gridId, requestLayout]
  );

  const undo = useCallback(() => {
    if (!canEdit) return;
    void runLocked(async () => {
      await useGridHistoryStore.getState().undo(restoreViaServer);
    });
  }, [canEdit, restoreViaServer, runLocked]);

  const redo = useCallback(() => {
    if (!canEdit) return;
    void runLocked(async () => {
      await useGridHistoryStore.getState().redo(restoreViaServer);
    });
  }, [canEdit, restoreViaServer, runLocked]);

  const restoreEntry = useCallback(
    (actionId: string) => {
      if (!canEdit) return;
      void runLocked(async () => {
        const recordedId = await restoreViaServer(actionId);
        // A restore picked from the list is a new change: it can be undone, and it ends the redo line
        useGridHistoryStore.getState().recordAction(recordedId);
      });
    },
    [canEdit, restoreViaServer, runLocked]
  );

  // Cmd/Ctrl+Z undoes, Cmd/Ctrl+Shift+Z redoes (not while typing in a form field)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (event.key.toLowerCase() !== "z" || isTypingTarget(event.target)) return;
      event.preventDefault();
      if (event.shiftKey) {
        redo();
      } else {
        undo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [undo, redo]);

  const onTileKeyDown = (event: React.KeyboardEvent<HTMLDivElement>, slotIndex: number) => {
    if (event.target !== event.currentTarget) return;
    // I on a focused tile opens the Seed / Lens / Prompt Inspector
    if (event.key.toLowerCase() === "i" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const slot = slots.find((candidate) => candidate.frameIndex === slotIndex);
      if (editable && slot?.id) {
        event.preventDefault();
        togglePanel("inspect", slot.id);
      }
      return;
    }
    // C on a focused tile opens the 3D Spatial Camera Stage
    if (event.key.toLowerCase() === "c" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const slot = slots.find((candidate) => candidate.frameIndex === slotIndex);
      if (editable && slot?.id) {
        event.preventDefault();
        togglePanel("spatial", slot.id);
      }
      return;
    }
    // M on a focused tile opens the Brush-Mask Inpainting & Cutout/Depth Modal
    if (event.key.toLowerCase() === "m" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const slot = slots.find((candidate) => candidate.frameIndex === slotIndex);
      if (editable && slot?.id && slot.imageUrl) {
        event.preventDefault();
        togglePanel("inpaint", slot.id);
      }
      return;
    }
    // B on a focused tile opens "Expand from This Frame"
    if (event.key.toLowerCase() === "b" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const slot = slots.find((candidate) => candidate.frameIndex === slotIndex);
      if (onBranch && editable && slot?.id && slot.imageUrl && !branchBusy) {
        event.preventDefault();
        togglePanel("branch", slot.id);
      }
      return;
    }
    // U on a focused tile opens "Upscale / Export"
    if (event.key.toLowerCase() === "u" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const slot = slots.find((candidate) => candidate.frameIndex === slotIndex);
      if (editable && slot?.id && slot.imageUrl) {
        event.preventDefault();
        togglePanel("upscale", slot.id);
      }
      return;
    }
    // V on a focused tile opens "Animate to Frame"
    if (event.key.toLowerCase() === "v" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const slot = slots.find((candidate) => candidate.frameIndex === slotIndex);
      if (editable && slot?.id && slot.imageUrl) {
        event.preventDefault();
        togglePanel("transition", slot.id);
      }
      return;
    }
    // Space on a focused tile opens the Multi-Platform Safe-Zone & Colorblind Simulator
    if ((event.code === "Space" || event.key === " ") && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const slot = slots.find((candidate) => candidate.frameIndex === slotIndex);
      if (editable && slot?.id && slot.imageUrl) {
        event.preventDefault();
        togglePanel("preview", slot.id);
      }
      return;
    }
    if (!event.shiftKey) return;
    const column = (slotIndex - 1) % 3;
    let target: number | null = null;
    if (event.key === "ArrowLeft" && column > 0) target = slotIndex - 1;
    if (event.key === "ArrowRight" && column < 2) target = slotIndex + 1;
    if (event.key === "ArrowUp" && slotIndex > 3) target = slotIndex - 3;
    if (event.key === "ArrowDown" && slotIndex < 7) target = slotIndex + 3;
    if (target !== null) {
      event.preventDefault();
      swapSlots(slotIndex, target);
    }
  };

  const inspectSlot = inspectFrameId ? slots.find((slot) => slot.id === inspectFrameId) : undefined;
  const inspectSlotIdx = inspectSlot ? slots.findIndex((slot) => slot.id === inspectSlot.id) : -1;
  const prevInspectSlot = inspectSlotIdx > 0 ? slots[inspectSlotIdx - 1] : undefined;
  const nextInspectSlot =
    inspectSlotIdx >= 0 && inspectSlotIdx < slots.length - 1 ? slots[inspectSlotIdx + 1] : undefined;
  const inspectSlotReview = inspectSlot?.id ? reviewByFrame[inspectSlot.id] : undefined;
  const rigSlot = rigFrameId ? slots.find((slot) => slot.id === rigFrameId) : undefined;
  const spatialSlot = spatialFrameId ? slots.find((slot) => slot.id === spatialFrameId) : undefined;
  const inpaintSlot = inpaintFrameId ? slots.find((slot) => slot.id === inpaintFrameId) : undefined;
  const branchSlot = branchFrameId ? slots.find((slot) => slot.id === branchFrameId) : undefined;
  const upscaleSlot = upscaleFrameId ? slots.find((slot) => slot.id === upscaleFrameId) : undefined;
  const previewSlot = previewFrameId ? slots.find((slot) => slot.id === previewFrameId) : undefined;
  const transitionSlot = transitionFrameId ? slots.find((slot) => slot.id === transitionFrameId) : undefined;
  const commentsSlot = commentsFrameId ? slots.find((slot) => slot.id === commentsFrameId) : undefined;
  const commentsSlotReview = commentsSlot?.id ? reviewByFrame[commentsSlot.id] : undefined;
  const reviewDrawerSlots: ClientReviewDrawerSlot[] = slots.flatMap((slot) => {
    if (!slot.id || !slot.imageUrl) return [];
    const frameReview = reviewByFrame[slot.id];
    return [
      {
        id: slot.id,
        frameIndex: slot.frameIndex,
        shotType: slot.shotType,
        imageUrl: slot.imageUrl,
        approvalStatus: frameReview?.approvalStatus ?? slot.approvalStatus ?? "pending",
        comments: frameReview?.comments ?? slot.comments ?? [],
      },
    ];
  });
  const reviewSummary = computeGridReviewSummary(reviewDrawerSlots);
  const zipClass =
    "px-2.5 py-1.5 rounded-md bg-slate-800 border border-slate-700 text-xs text-slate-200 flex items-center gap-1.5";

  const triggerQuickExport = useCallback(
    async (kind: QuickExportKind, label: string) => {
      if (!editable || !gridId || quickExportBusy) return;
      setQuickExportBusy(kind);
      setQuickExportStatus(null);
      onError(null);
      try {
        const result = await requestGridExport(gridId, kind, {
          title: projectTitle,
          studioBrand,
        });
        setQuickExportStatus(`${label} downloaded (${result.fileName})`);
      } catch (err: unknown) {
        onError(describeError(err));
      } finally {
        setQuickExportBusy(null);
      }
    },
    [editable, gridId, quickExportBusy, projectTitle, studioBrand, onError]
  );

  useEffect(() => {
    if (!quickExportStatus) return;
    const timer = setTimeout(() => setQuickExportStatus(null), 5000);
    return () => clearTimeout(timer);
  }, [quickExportStatus]);

  return (
    <div className="bg-slate-900/80 rounded-xl border border-slate-800 p-5 space-y-4 shadow-xl">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-2">
          <Layers className="w-4 h-4 text-indigo-400" />
          Live 3×3 Ideation Grid
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          {locked && (
            <span className="text-xs text-slate-400 flex items-center gap-1.5" role="status">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
              {rigBusy
                ? "Rendering tile..."
                : inpaintBusy
                  ? "Inpainting tile..."
                  : branchBusy
                    ? "Planning branched grid..."
                    : "Re-stitching..."}
            </span>
          )}
          <button
            type="button"
            onClick={undo}
            disabled={!canEdit || undoCount === 0}
            aria-label="Undo"
            title="Undo (Ctrl/Cmd+Z)"
            data-testid="grid-undo"
            className="px-2.5 py-1.5 rounded-md bg-slate-800 border border-slate-700 text-xs text-slate-200 flex items-center gap-1.5 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <Undo2 className="w-3.5 h-3.5" />
            Undo
          </button>
          <button
            type="button"
            onClick={redo}
            disabled={!canEdit || redoCount === 0}
            aria-label="Redo"
            title="Redo (Ctrl/Cmd+Shift+Z)"
            data-testid="grid-redo"
            className="px-2.5 py-1.5 rounded-md bg-slate-800 border border-slate-700 text-xs text-slate-200 flex items-center gap-1.5 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <Redo2 className="w-3.5 h-3.5" />
            Redo
          </button>
          {editable && gridId ? (
            <a
              href={`/api/grids/${encodeURIComponent(gridId)}/download-zip?include=best`}
              download
              title="Download all 9 pictures as a ZIP: the best upscale of each tile, else the tile"
              data-testid="grid-download-zip"
              className={`${zipClass} hover:bg-slate-700`}
            >
              <Download className="w-3.5 h-3.5" />
              ZIP
            </a>
          ) : (
            <span
              aria-disabled="true"
              title="Available once the grid is completed"
              data-testid="grid-download-zip"
              className={`${zipClass} opacity-40 cursor-not-allowed`}
            >
              <Download className="w-3.5 h-3.5" />
              ZIP
            </span>
          )}
          <button
            type="button"
            onClick={() => setExportModalOpen(true)}
            disabled={!editable || !gridId}
            title={
              editable && gridId
                ? "Export annotated PDF shot-list or custom branded contact sheet"
                : "Available once the grid is completed"
            }
            data-testid="grid-export-pdf-open"
            className={`${zipClass} hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer`}
          >
            <FileText className="w-3.5 h-3.5 text-cyan-400" />
            PDF / Sheet
          </button>
          <button
            type="button"
            onClick={() => setAnimaticModalOpen(true)}
            disabled={!editable || !gridId}
            title={
              editable && gridId
                ? "Render 24fps Ken Burns MP4 animatic or export CMX 3600 .edl / .fcpxml timeline"
                : "Available once the grid is completed"
            }
            data-testid="grid-export-animatic-open"
            className={`${zipClass} hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer`}
          >
            <Clapperboard className="w-3.5 h-3.5 text-amber-400" />
            Animatic / NLE
          </button>
          <div
            data-testid="grid-quick-exports"
            className="flex items-center gap-1 rounded-md border border-slate-700/80 bg-slate-950/80 px-1 py-0.5"
          >
            <span className="px-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              1-Click
            </span>
            <button
              type="button"
              data-testid="quick-export-pdf"
              disabled={!editable || !gridId || quickExportBusy !== null}
              onClick={() => void triggerQuickExport("pdf", "PDF")}
              title="1-click download annotated storyboard PDF shot-list"
              className="px-1.5 py-1 rounded text-[11px] font-medium bg-slate-800 hover:bg-slate-700 text-cyan-200 flex items-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              {quickExportBusy === "pdf" ? (
                <Loader2 className="w-3 h-3 animate-spin text-cyan-400" />
              ) : (
                <FileText className="w-3 h-3 text-cyan-400" />
              )}
              PDF
            </button>
            <button
              type="button"
              data-testid="quick-export-mp4"
              disabled={!editable || !gridId || quickExportBusy !== null}
              onClick={() => void triggerQuickExport("mp4", "MP4 Animatic")}
              title="1-click render and download 24fps Ken Burns MP4 animatic"
              className="px-1.5 py-1 rounded text-[11px] font-medium bg-slate-800 hover:bg-slate-700 text-amber-200 flex items-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              {quickExportBusy === "mp4" ? (
                <Loader2 className="w-3 h-3 animate-spin text-amber-400" />
              ) : (
                <FileVideo className="w-3 h-3 text-amber-400" />
              )}
              MP4
            </button>
            <button
              type="button"
              data-testid="quick-export-edl"
              disabled={!editable || !gridId || quickExportBusy !== null}
              onClick={() => void triggerQuickExport("edl", "CMX 3600 .EDL")}
              title="1-click download CMX 3600 .edl timeline"
              className="px-1.5 py-1 rounded text-[11px] font-mono bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              {quickExportBusy === "edl" ? (
                <Loader2 className="w-3 h-3 animate-spin text-cyan-400" />
              ) : (
                <FileCode2 className="w-3 h-3 text-cyan-400" />
              )}
              .edl
            </button>
            <button
              type="button"
              data-testid="quick-export-fcpxml"
              disabled={!editable || !gridId || quickExportBusy !== null}
              onClick={() => void triggerQuickExport("fcpxml", "FCPXML")}
              title="1-click download Final Cut Pro / DaVinci Resolve .fcpxml timeline"
              className="px-1.5 py-1 rounded text-[11px] font-mono bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              {quickExportBusy === "fcpxml" ? (
                <Loader2 className="w-3 h-3 animate-spin text-cyan-400" />
              ) : (
                <FileCode2 className="w-3 h-3 text-cyan-400" />
              )}
              .fcpxml
            </button>
          </div>
          <button
            type="button"
            onClick={() => setReviewMode((prev) => !prev)}
            disabled={!editable || !gridId}
            aria-pressed={reviewMode}
            title={
              editable && gridId
                ? "Toggle Canvas Pin-Comment Review Mode (click any tile to drop spatial pins)"
                : "Available once the grid is completed"
            }
            data-testid="grid-review-mode-toggle"
            className={`px-2.5 py-1.5 rounded-md border text-xs flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${
              reviewMode
                ? "bg-emerald-600/20 border-emerald-400 text-emerald-200 font-medium"
                : "bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700"
            }`}
          >
            <CheckSquare className="w-3.5 h-3.5 text-emerald-400" />
            Review Mode
          </button>
          <button
            type="button"
            onClick={() => {
              if (!reviewDrawerFrameId && reviewDrawerSlots[0]) {
                setReviewDrawerFrameId(reviewDrawerSlots[0].id);
              }
              setReviewDrawerOpen(true);
            }}
            disabled={!editable || !gridId}
            title="Open slide-over Client Review Drawer with approval summary and all-frame pin feed"
            data-testid="grid-review-drawer-open"
            className={`${zipClass} hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer`}
          >
            <PanelRight className="w-3.5 h-3.5 text-emerald-400" />
            <span>Review</span>
            {editable && gridId && (
              <span className="px-1.5 py-0.2 rounded bg-slate-900 border border-slate-700 font-mono text-[10px] text-emerald-300">
                {reviewSummary.approvedCount}/{reviewSummary.totalFrames}
                {reviewSummary.unresolvedComments > 0 ? ` • ${reviewSummary.unresolvedComments}p` : ""}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setShareModalOpen(true)}
            disabled={!editable || !gridId}
            title={
              editable && gridId
                ? "Create client review share links with optional password and spatial pin-comments"
                : "Available once the grid is completed"
            }
            data-testid="grid-share-open"
            className={`${zipClass} hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer`}
          >
            <Share2 className="w-3.5 h-3.5 text-emerald-400" />
            Share / Review
          </button>
          {gridId && <span className="text-xs text-slate-500 font-mono">Grid #{gridId.slice(-8)}</span>}
        </div>
      </div>

      {quickExportStatus && (
        <div
          role="status"
          data-testid="grid-quick-export-status"
          className="rounded-lg border border-cyan-500/30 bg-cyan-950/30 px-3 py-1.5 text-xs text-cyan-200 flex items-center gap-2"
        >
          <CheckCircle2 className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
          <span>{quickExportStatus}</span>
        </div>
      )}

      {hasStreamProgress && (
        <div
          data-testid="sse-progress-bar"
          className="rounded-lg border border-indigo-500/30 bg-slate-950/90 px-3.5 py-2.5 space-y-2"
        >
          <div className="flex items-center justify-between gap-3 text-xs flex-wrap">
            <div className="flex items-center gap-2 text-slate-200 min-w-0">
              {isGenerating ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400 shrink-0" />
              ) : failedTileCount > 0 ? (
                <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              )}
              <span className="truncate font-medium">
                {generationStatus || (isGenerating ? "Streaming 3×3 tiles via SSE..." : "Stream complete")}
              </span>
            </div>
            <div className="flex items-center gap-2 font-mono text-[11px] shrink-0">
              <span className="text-indigo-300" data-testid="sse-progress-count">
                {completedTileCount} / 9 rendered
              </span>
              {failedTileCount > 0 && (
                <span className="text-rose-400">({failedTileCount} failed)</span>
              )}
            </div>
          </div>
          <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${
                failedTileCount > 0
                  ? "bg-amber-500"
                  : completedTileCount === 9
                    ? "bg-emerald-500"
                    : "bg-indigo-500"
              }`}
              style={{ width: `${Math.max(isGenerating ? 6 : 0, progressPercent)}%` }}
            />
          </div>
        </div>
      )}

      {editable && reviewMode && (
        <div
          data-testid="grid-review-mode-banner"
          className="rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-3.5 py-2 flex items-center justify-between gap-3 flex-wrap text-xs text-emerald-200"
        >
          <span>
            <strong>Review Mode active:</strong> Click anywhere on any tile to drop a spatial pin-comment,
            or click an existing pin badge to inspect it. Tile drag-reorder is paused.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (!reviewDrawerFrameId && reviewDrawerSlots[0]) {
                  setReviewDrawerFrameId(reviewDrawerSlots[0].id);
                }
                setReviewDrawerOpen(true);
              }}
              className="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-medium cursor-pointer"
            >
              Open Review Drawer
            </button>
            <button
              type="button"
              onClick={() => setReviewMode(false)}
              className="px-2 py-1 rounded bg-slate-800 border border-slate-700 text-slate-200 hover:bg-slate-700 text-[11px] cursor-pointer"
            >
              Exit Review Mode
            </button>
          </div>
        </div>
      )}

      {editable && !reviewMode && (
        <p className="text-[11px] text-slate-500">
          Drag a tile onto another to swap them, or focus a tile and press Shift+Arrow. Hover or focus a
          tile for actions: Inspect seed/lens (I), A/B wipe slider, camera rig, 3D stage (C), inpaint
          brush &amp; depth/cutout (M), branch (B), upscale (U), safe-zone preview (Space), animate (V),
          or pin-comments.
        </p>
      )}

      <div
        className="grid grid-cols-3 gap-3 bg-slate-950 p-3 rounded-lg border border-slate-800/80"
        aria-busy={locked}
        data-testid="grid-canvas"
      >
        {slots.map((slot) => {
          const isDropTarget = dragFrom !== null && dragOver === slot.frameIndex && dragFrom !== slot.frameIndex;
          const comparisons = slot.id ? planTileComparisons(slot, upscalesByFrame[slot.id] ?? []) : [];
          // A wipe whose pictures are gone (tile regenerated, export stale) closes by itself
          const comparison = slot.id ? findTileComparison(comparisons, comparingFrames[slot.id]) : null;
          const comparing = comparison !== null;
          const inspectOpen = Boolean(slot.id) && slot.id === inspectFrameId;
          const rigOpen = Boolean(slot.id) && slot.id === rigFrameId;
          const spatialOpen = Boolean(slot.id) && slot.id === spatialFrameId;
          const inpaintOpen = Boolean(slot.id) && slot.id === inpaintFrameId;
          const branchOpen = Boolean(slot.id) && slot.id === branchFrameId;
          const upscaleOpen = Boolean(slot.id) && slot.id === upscaleFrameId;
          const previewOpen = Boolean(slot.id) && slot.id === previewFrameId;
          const transitionOpen = Boolean(slot.id) && slot.id === transitionFrameId;
          const commentsOpen = Boolean(slot.id) && slot.id === commentsFrameId;
          const anyTileControlActive =
            comparing ||
            inspectOpen ||
            rigOpen ||
            spatialOpen ||
            inpaintOpen ||
            branchOpen ||
            upscaleOpen ||
            previewOpen ||
            transitionOpen ||
            commentsOpen;
          const bestUpscale =
            slot.id && slot.imageUrl ? pickBestUpscale(upscalesByFrame[slot.id] ?? [], slot.imageUrl) : null;
          // Only for the picture the tile shows now: a regenerated tile loses the badge at once
          const derivedBadge = slot.id ? derivedBadgeLabel(slot, derivedByFrame[slot.id]) : null;
          const frameReview = slot.id ? reviewByFrame[slot.id] : undefined;
          const approvalStatus: ApprovalStatus = frameReview?.approvalStatus ?? slot.approvalStatus ?? "pending";
          const frameComments = frameReview?.comments ?? slot.comments ?? [];
          const openCommentCount = frameComments.filter((comment) => !comment.resolved).length;
          return (
            <div
              key={slot.id ?? `slot-${slot.frameIndex}`}
              data-testid={`grid-tile-${slot.frameIndex}`}
              data-frame-id={slot.id}
              style={{ aspectRatio: tileAspectCss }}
              tabIndex={editable ? 0 : undefined}
              aria-label={
                editable
                  ? `Slot ${slot.frameIndex}: ${slot.shotType || "frame"}. Press Shift+Arrow to move, I to inspect, Space to preview.`
                  : undefined
              }
              draggable={canEdit && !comparing && !reviewMode}
              onDragStart={(event) => {
                if (
                  !canEdit ||
                  comparing ||
                  reviewMode ||
                  (event.target instanceof HTMLElement && event.target.closest('[data-no-tile-drag="true"]'))
                ) {
                  event.preventDefault();
                  return;
                }
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", String(slot.frameIndex));
                dragFromRef.current = slot.frameIndex;
                setDragFrom(slot.frameIndex);
              }}
              onDragOver={(event) => {
                if ((dragFromRef.current === null && dragFrom === null) || !canEdit) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                if (dragOver !== slot.frameIndex) setDragOver(slot.frameIndex);
              }}
              onDragLeave={() => {
                if (dragOver === slot.frameIndex) setDragOver(null);
              }}
              onDrop={(event) => {
                event.preventDefault();
                const transferred = Number(event.dataTransfer.getData("text/plain"));
                const from =
                  dragFromRef.current ??
                  dragFrom ??
                  (Number.isInteger(transferred) && transferred >= 1 && transferred <= 9 ? transferred : null);
                dragFromRef.current = null;
                setDragFrom(null);
                setDragOver(null);
                if (from !== null) swapSlots(from, slot.frameIndex);
              }}
              onDragEnd={() => {
                dragFromRef.current = null;
                setDragFrom(null);
                setDragOver(null);
              }}
              onKeyDown={(event) => onTileKeyDown(event, slot.frameIndex)}
              className={`relative rounded-md overflow-hidden bg-slate-900 border group transition flex flex-col justify-between p-1.5 shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
                slot.status === "failed"
                  ? "border-rose-500/60"
                  : isDropTarget
                    ? "border-emerald-400 ring-2 ring-emerald-400/50"
                    : inspectOpen
                      ? "border-cyan-400 ring-1 ring-cyan-400/60"
                      : rigOpen
                        ? "border-indigo-400 ring-1 ring-indigo-400/60"
                        : inpaintOpen
                          ? "border-rose-400 ring-1 ring-rose-400/60"
                          : branchOpen
                            ? "border-emerald-400 ring-1 ring-emerald-400/60"
                            : upscaleOpen
                              ? "border-sky-400 ring-1 ring-sky-400/60"
                              : previewOpen
                                ? "border-amber-400 ring-1 ring-amber-400/60"
                                : "border-slate-800 hover:border-indigo-500/50"
              } ${
                reviewMode && editable
                  ? "cursor-crosshair"
                  : canEdit && !comparing
                    ? "cursor-grab active:cursor-grabbing"
                    : ""
              } ${dragFrom === slot.frameIndex ? "opacity-50" : ""}`}
            >
              {comparison ? (
                <BeforeAfterSlider
                  key={comparison.kind}
                  compact
                  testIdPrefix={`grid-ab-${slot.frameIndex}`}
                  beforeUrl={comparison.beforeUrl}
                  afterUrl={comparison.afterUrl}
                  beforeLabel={comparison.beforeLabel}
                  afterLabel={comparison.afterLabel}
                  {...(comparison.kind === "upscale"
                    ? {
                        beforeAlt: `Tile ${slot.frameIndex}`,
                        afterAlt: `Tile ${slot.frameIndex} ${comparison.afterLabel} upscale`,
                        beforeImageTestId: `grid-tile-image-${slot.frameIndex}`,
                        afterImageTestId: `grid-tile-upscale-image-${slot.frameIndex}`,
                      }
                    : {
                        beforeAlt: `Tile ${slot.frameIndex} before its last change`,
                        afterAlt: `Tile ${slot.frameIndex}`,
                        beforeImageTestId: `grid-tile-before-image-${slot.frameIndex}`,
                        afterImageTestId: `grid-tile-image-${slot.frameIndex}`,
                      })}
                />
              ) : slot.imageUrl ? (
                <img
                  src={slot.imageUrl}
                  alt={`Tile ${slot.frameIndex}`}
                  data-testid={`grid-tile-image-${slot.frameIndex}`}
                  draggable={false}
                  className="absolute inset-0 w-full h-full object-cover"
                />
              ) : slot.status === "failed" ? (
                <div
                  role="alert"
                  className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-rose-950/60 text-rose-300 text-xs px-3 text-center"
                >
                  <AlertCircle className="w-5 h-5 text-rose-400 shrink-0" />
                  <span className="font-semibold">Slot {slot.frameIndex} failed</span>
                  <span className="text-[10px] text-rose-200/80 line-clamp-3" title={slot.errorMessage}>
                    {slot.errorMessage}
                  </span>
                </div>
              ) : slot.status === "generating" ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-gradient-to-br from-slate-900 via-slate-800/70 to-slate-900 animate-pulse text-slate-300 text-xs px-3 text-center">
                  <Loader2 className="w-5 h-5 animate-spin text-indigo-400" />
                  <span className="font-mono text-[11px] text-indigo-300">
                    Slot {slot.frameIndex} {slot.gridCoordinate}
                  </span>
                  <span className="text-[11px] text-slate-300 line-clamp-2">
                    {slot.shotType ? `Rendering ${slot.shotType}...` : "Generating tile..."}
                  </span>
                </div>
              ) : (
                <div className="absolute inset-0 flex items-center justify-center text-slate-700 text-xs font-mono">
                  Slot {slot.frameIndex} {slot.gridCoordinate}
                </div>
              )}

              <div className="relative z-20 space-y-0.5 pointer-events-none">
                {/* Uncluttered top bar: slot coordinate + status badges only */}
                <div className="flex items-start justify-between gap-1 text-[10px] leading-none text-white">
                  <span className="shrink-0 px-1.5 py-0.5 rounded bg-black/60 backdrop-blur font-mono flex items-center gap-1">
                    {editable && <GripVertical className="w-2.5 h-2.5 text-slate-400" />}
                    #{slot.frameIndex} {slot.gridCoordinate}
                  </span>
                  <span className="flex flex-wrap items-center justify-end gap-1 min-w-0">
                    {bestUpscale && (
                      <span
                        title={`A ${bestUpscale.resolutionTier} export of this tile exists`}
                        data-testid={`grid-upscale-badge-${slot.frameIndex}`}
                        className="px-1 py-0.5 rounded bg-sky-600/90 border border-sky-300 font-mono font-semibold"
                      >
                        {bestUpscale.resolutionTier}
                      </span>
                    )}
                    {derivedBadge && (
                      <span
                        title={
                          derivedBadge === "D+C"
                            ? "A depth map and a cutout of this tile exist"
                            : derivedBadge === "D"
                              ? "A depth map of this tile exists"
                              : "A cutout of this tile exists"
                        }
                        data-testid={`grid-derived-badge-${slot.frameIndex}`}
                        className="px-1 py-0.5 rounded bg-violet-600/90 border border-violet-300 font-mono font-semibold"
                      >
                        {derivedBadge}
                      </span>
                    )}
                    {approvalStatus !== "pending" && (
                      <span
                        title={
                          approvalStatus === "approved" ? "Tile approved in review" : "Tile marked revision needed"
                        }
                        data-testid={`grid-approval-badge-${slot.frameIndex}`}
                        className={`px-1 py-0.5 rounded border font-semibold ${
                          approvalStatus === "approved"
                            ? "bg-emerald-600/90 border-emerald-300 text-white"
                            : "bg-amber-600/90 border-amber-300 text-white"
                        }`}
                      >
                        {approvalStatus === "approved" ? "Approved" : "Revision"}
                      </span>
                    )}
                    {slot.latencyMs !== undefined && (
                      <span
                        title={`Rendered in ${Math.round(slot.latencyMs)}ms`}
                        data-testid={`grid-tile-latency-${slot.frameIndex}`}
                        className="px-1 py-0.5 rounded bg-black/70 border border-slate-700 font-mono text-[9px] text-emerald-300"
                      >
                        {slot.latencyMs >= 1000
                          ? `${(slot.latencyMs / 1000).toFixed(1)}s`
                          : `${Math.round(slot.latencyMs)}ms`}
                      </span>
                    )}
                    {slot.status === "completed" && (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 drop-shadow" />
                    )}
                  </span>
                </div>

                {/* Compact single-row hover / focus-within action toolbar; stays above tile center.
                    Right-aligned by ml-auto, not justify-end: a row wider than the tile (one with the
                    A/B button) must overflow to the right, where it scrolls, never to the unreachable left. */}
                {editable && !reviewMode && (
                  <div
                    data-testid={`grid-tile-toolbar-${slot.frameIndex}`}
                    data-no-tile-drag="true"
                    className={`w-fit max-w-full ml-auto flex flex-nowrap items-center gap-px overflow-x-auto rounded-md bg-black/80 backdrop-blur-sm border border-slate-800/90 px-0.5 py-0.5 text-[9px] text-white transition-opacity duration-150 pointer-events-none ${
                      anyTileControlActive
                        ? "opacity-100"
                        : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-within:opacity-100"
                    }`}
                  >
                    {slot.id && (
                      <button
                        type="button"
                        aria-label={`Inspect slot ${slot.frameIndex}`}
                        aria-expanded={inspectOpen}
                        title="Seed, lens & prompt inspector (I)"
                        data-testid={`grid-inspect-${slot.frameIndex}`}
                        onClick={() => togglePanel("inspect", slot.id ?? null)}
                        className={`pointer-events-auto shrink-0 rounded border p-[2px] cursor-pointer ${
                          inspectOpen
                            ? "bg-cyan-600 border-cyan-300 text-white"
                            : "bg-black/70 border-slate-700 text-slate-200 hover:border-cyan-400"
                        }`}
                      >
                        <Info className="w-2.5 h-2.5" />
                      </button>
                    )}
                    {slot.id && comparisons.length > 0 && (
                      <button
                        type="button"
                        aria-pressed={comparing}
                        title={(() => {
                          const nextKind = nextTileComparisonKind(comparisons, comparison?.kind);
                          const nextComparison = findTileComparison(comparisons, nextKind);
                          if (!nextComparison) return "Close A/B wipe comparison";
                          return nextComparison.kind === "upscale"
                            ? `Compare the tile with its ${nextComparison.afterLabel} upscale (wipe slider)`
                            : "Compare Before / After wipe slider";
                        })()}
                        data-testid={`grid-before-after-${slot.frameIndex}`}
                        data-comparison-kind={comparison?.kind ?? "none"}
                        onClick={() => {
                          if (slot.id) {
                            setComparison(slot.id, nextTileComparisonKind(comparisons, comparison?.kind));
                          }
                        }}
                        className={`pointer-events-auto shrink-0 rounded border px-0.5 py-[2px] text-[8px] leading-none flex items-center gap-0.5 cursor-pointer ${
                          comparing
                            ? "bg-amber-500/90 border-amber-300 text-black font-semibold"
                            : "bg-black/70 border-slate-700 text-slate-200 hover:border-amber-400"
                        }`}
                      >
                        <ArrowLeftRight className="w-2.5 h-2.5" />
                        {/* One button for every wipe keeps the single-row toolbar inside the tile */}
                        {comparison?.kind === "upscale" ? comparison.afterLabel : "A/B"}
                      </button>
                    )}
                    {slot.id && (
                      <button
                        type="button"
                        aria-label={`Camera rig for slot ${slot.frameIndex}`}
                        aria-expanded={rigOpen}
                        title="Camera rig: re-render this tile"
                        data-testid={`grid-rig-${slot.frameIndex}`}
                        onClick={() => togglePanel("rig", slot.id ?? null)}
                        className={`pointer-events-auto shrink-0 rounded border p-[2px] cursor-pointer ${
                          rigOpen
                            ? "bg-indigo-600 border-indigo-300 text-white"
                            : "bg-black/70 border-slate-700 text-slate-200 hover:border-indigo-400"
                        }`}
                      >
                        <Camera className="w-2.5 h-2.5" />
                      </button>
                    )}
                    {slot.id && (
                      <button
                        type="button"
                        aria-label={`3D Spatial Camera Stage for slot ${slot.frameIndex}`}
                        aria-expanded={spatialOpen}
                        title="3D Spatial Camera Stage (C)"
                        data-testid={`grid-stage3d-${slot.frameIndex}`}
                        onClick={() => togglePanel("spatial", slot.id ?? null)}
                        className={`pointer-events-auto shrink-0 rounded border p-[2px] cursor-pointer ${
                          spatialOpen
                            ? "bg-cyan-600 border-cyan-300 text-white"
                            : "bg-black/70 border-slate-700 text-slate-200 hover:border-cyan-400"
                        }`}
                      >
                        <Orbit className="w-2.5 h-2.5" />
                      </button>
                    )}
                    {slot.id && slot.imageUrl && (
                      <button
                        type="button"
                        aria-label={`Inpaint brush for slot ${slot.frameIndex}`}
                        aria-expanded={inpaintOpen}
                        title="Inpaint brush &amp; depth/cutout (M)"
                        data-testid={`grid-inpaint-${slot.frameIndex}`}
                        onClick={() => togglePanel("inpaint", slot.id ?? null)}
                        className={`pointer-events-auto shrink-0 rounded border p-[2px] cursor-pointer ${
                          inpaintOpen
                            ? "bg-rose-600 border-rose-300 text-white"
                            : "bg-black/70 border-slate-700 text-slate-200 hover:border-rose-400"
                        }`}
                      >
                        <Brush className="w-2.5 h-2.5" />
                      </button>
                    )}
                    {onBranch && slot.id && slot.imageUrl && (
                      <button
                        type="button"
                        aria-label={`Expand from This Frame: slot ${slot.frameIndex}`}
                        aria-expanded={branchOpen}
                        title="Expand from This Frame (B)"
                        data-testid={`grid-branch-${slot.frameIndex}`}
                        onClick={() => togglePanel("branch", slot.id ?? null)}
                        className={`pointer-events-auto shrink-0 rounded border p-[2px] cursor-pointer ${
                          branchOpen
                            ? "bg-emerald-600 border-emerald-300 text-white"
                            : "bg-black/70 border-slate-700 text-slate-200 hover:border-emerald-400"
                        }`}
                      >
                        <GitBranch className="w-2.5 h-2.5" />
                      </button>
                    )}
                    {slot.id && slot.imageUrl && (
                      <button
                        type="button"
                        aria-label={`Upscale / Export: slot ${slot.frameIndex}`}
                        aria-expanded={upscaleOpen}
                        title="Upscale / Export (U)"
                        data-testid={`grid-upscale-${slot.frameIndex}`}
                        onClick={() => togglePanel("upscale", slot.id ?? null)}
                        className={`pointer-events-auto shrink-0 rounded border p-[2px] cursor-pointer ${
                          upscaleOpen
                            ? "bg-sky-600 border-sky-300 text-white"
                            : "bg-black/70 border-slate-700 text-slate-200 hover:border-sky-400"
                        }`}
                      >
                        <Maximize2 className="w-2.5 h-2.5" />
                      </button>
                    )}
                    {slot.id && slot.imageUrl && (
                      <button
                        type="button"
                        aria-label={`Thumbnail Safe-Zone & Colorblind Simulator: slot ${slot.frameIndex}`}
                        aria-expanded={previewOpen}
                        title="Thumbnail Safe-Zone & Colorblind Simulator (Space)"
                        data-testid={`grid-preview-${slot.frameIndex}`}
                        onClick={() => togglePanel("preview", slot.id ?? null)}
                        className={`pointer-events-auto shrink-0 rounded border p-[2px] cursor-pointer ${
                          previewOpen
                            ? "bg-amber-600 border-amber-300 text-white"
                            : "bg-black/70 border-slate-700 text-slate-200 hover:border-amber-400"
                        }`}
                      >
                        <Monitor className="w-2.5 h-2.5" />
                      </button>
                    )}
                    {slot.id && slot.imageUrl && (
                      <button
                        type="button"
                        aria-label={`Animate to Frame: slot ${slot.frameIndex}`}
                        aria-expanded={transitionOpen}
                        title="Animate to Frame (V)"
                        data-testid={`grid-transition-${slot.frameIndex}`}
                        onClick={() => togglePanel("transition", slot.id ?? null)}
                        className={`pointer-events-auto shrink-0 rounded border p-[2px] cursor-pointer ${
                          transitionOpen
                            ? "bg-amber-600 border-amber-300 text-white"
                            : "bg-black/70 border-slate-700 text-slate-200 hover:border-amber-400"
                        }`}
                      >
                        <Film className="w-2.5 h-2.5" />
                      </button>
                    )}
                    {slot.id && slot.imageUrl && (
                      <button
                        type="button"
                        aria-label={`Review & pin-comments: slot ${slot.frameIndex}`}
                        aria-expanded={commentsOpen}
                        title="Client pin-comments & approval"
                        data-testid={`grid-comments-${slot.frameIndex}`}
                        onClick={() => togglePanel("comments", slot.id ?? null)}
                        className={`pointer-events-auto shrink-0 rounded border px-1 py-[2px] leading-none flex items-center gap-0.5 cursor-pointer ${
                          commentsOpen
                            ? "bg-emerald-600 border-emerald-300 text-white"
                            : "bg-black/70 border-slate-700 text-slate-200 hover:border-emerald-400"
                        }`}
                      >
                        <MessageSquare className="w-2.5 h-2.5" />
                        {frameComments.length > 0 && (
                          <span className="font-mono text-[8px] font-semibold">
                            {openCommentCount > 0 ? openCommentCount : frameComments.length}
                          </span>
                        )}
                      </button>
                    )}
                    <select
                      aria-label={`Move tile in slot ${slot.frameIndex} to slot`}
                      data-testid={`grid-move-${slot.frameIndex}`}
                      value=""
                      disabled={!canEdit}
                      onChange={(event) => {
                        const target = Number(event.target.value);
                        if (Number.isInteger(target)) swapSlots(slot.frameIndex, target);
                      }}
                      className="pointer-events-auto shrink-0 w-[42px] rounded bg-black/70 border border-slate-700 text-[9px] leading-none text-slate-200 px-0.5 py-[2px]"
                    >
                      <option value="">Move…</option>
                      {slots
                        .filter((other) => other.frameIndex !== slot.frameIndex)
                        .map((other) => (
                          <option key={other.frameIndex} value={other.frameIndex}>
                            Slot {other.frameIndex}
                          </option>
                        ))}
                    </select>
                  </div>
                )}
              </div>

              {editable && reviewMode && slot.id && slot.imageUrl && (
                <>
                  <div
                    role="button"
                    tabIndex={0}
                    aria-label={`Drop pin-comment on slot ${slot.frameIndex}`}
                    data-testid={`grid-review-overlay-${slot.frameIndex}`}
                    onClick={(event) => {
                      if (!slot.id) return;
                      const rect = event.currentTarget.getBoundingClientRect();
                      if (rect.width <= 0 || rect.height <= 0) return;
                      const posX = clampNormalizedCoord((event.clientX - rect.left) / rect.width);
                      const posY = clampNormalizedCoord((event.clientY - rect.top) / rect.height);
                      setReviewDrawerFrameId(slot.id);
                      setReviewDraftPin({ posX, posY });
                      setHighlightedCommentId(null);
                      setReviewDrawerOpen(true);
                    }}
                    onKeyDown={(event) => {
                      if ((event.key === "Enter" || event.key === " ") && slot.id) {
                        event.preventDefault();
                        setReviewDrawerFrameId(slot.id);
                        setReviewDraftPin({ posX: 0.5, posY: 0.5 });
                        setHighlightedCommentId(null);
                        setReviewDrawerOpen(true);
                      }
                    }}
                    className="absolute inset-0 z-10 cursor-crosshair bg-emerald-500/5 hover:bg-emerald-500/10 transition"
                  />
                  {frameComments.map((comment, idx) => (
                    <button
                      key={comment.id}
                      type="button"
                      data-testid={`canvas-pin-${comment.id}`}
                      title={`${comment.authorName}: ${comment.body}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        if (!slot.id) return;
                        setReviewDrawerFrameId(slot.id);
                        setReviewDraftPin(null);
                        setHighlightedCommentId(comment.id);
                        setReviewDrawerOpen(true);
                      }}
                      style={{
                        left: `${comment.posX * 100}%`,
                        top: `${comment.posY * 100}%`,
                      }}
                      className={`absolute z-20 -translate-x-1/2 -translate-y-1/2 w-5 h-5 rounded-full text-[9px] font-bold flex items-center justify-center border-2 shadow-lg cursor-pointer ${
                        comment.resolved
                          ? "bg-slate-700 border-slate-300 text-slate-200 opacity-80"
                          : "bg-emerald-500 border-white text-slate-950"
                      }`}
                    >
                      {idx + 1}
                    </button>
                  ))}
                </>
              )}

              <div className="relative z-10 pointer-events-none bg-black/70 backdrop-blur p-1 rounded text-[10px] text-slate-300 truncate opacity-90 group-hover:opacity-100 transition">
                <div className="font-semibold text-white truncate">
                  {slot.shotType || `Frame ${slot.frameIndex}`}
                </div>
                {slot.focalLengthMm && (
                  <div className="text-slate-400 font-mono text-[9px]">
                    {slot.focalLengthMm}mm • {slot.aperture || "f/2.8"}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {editable && inspectSlot && (
        <TileInspectorPanel
          key={`${inspectSlot.id ?? inspectSlot.frameIndex}:${inspectSlot.imageUrl ?? ""}:${inspectSlot.previousImageUrl ?? ""}`}
          tile={inspectSlot}
          aspectCss={tileAspectCss}
          upscales={inspectSlot.id ? upscalesByFrame[inspectSlot.id] : undefined}
          approvalStatus={inspectSlotReview?.approvalStatus ?? inspectSlot.approvalStatus ?? "pending"}
          canNavigatePrev={Boolean(prevInspectSlot?.id)}
          canNavigateNext={Boolean(nextInspectSlot?.id)}
          onNavigatePrev={() => {
            if (prevInspectSlot?.id) setInspectFrameId(prevInspectSlot.id);
          }}
          onNavigateNext={() => {
            if (nextInspectSlot?.id) setInspectFrameId(nextInspectSlot.id);
          }}
          onOpenRig={() => togglePanel("rig", inspectSlot.id ?? null)}
          onOpenSpatialStage={() => togglePanel("spatial", inspectSlot.id ?? null)}
          onOpenInpaint={() => togglePanel("inpaint", inspectSlot.id ?? null)}
          onOpenUpscale={() => togglePanel("upscale", inspectSlot.id ?? null)}
          onOpenPreview={() => togglePanel("preview", inspectSlot.id ?? null)}
          onClose={() => setInspectFrameId(null)}
        />
      )}

      {editable && rigSlot && (
        <CameraRigPanel
          key={`${rigSlot.id}:${rigSlot.imageUrl}`}
          tile={rigSlot}
          busy={rigBusy}
          enabled={canEdit || rigBusy}
          error={rigError}
          onRender={(request) => renderRig(rigSlot, request)}
          onOpenSpatialStage={() => togglePanel("spatial", rigSlot.id ?? null)}
          onClose={() => {
            setRigFrameId(null);
            setRigError(null);
          }}
        />
      )}

      {/* InpaintModal is rendered at the modal layer below */}

      {editable && branchSlot && (
        <BranchPanel
          key={`${branchSlot.id}:${branchSlot.imageUrl}`}
          tile={branchSlot}
          busy={branchBusy}
          enabled={canEdit || branchBusy}
          error={branchError}
          onApply={(request) => applyBranch(branchSlot, request)}
          onClose={() => {
            setBranchFrameId(null);
            setBranchError(null);
          }}
        />
      )}

      {editable && upscaleSlot?.id && (
        <UpscalePanel
          key={`${upscaleSlot.id}:${upscaleSlot.imageUrl}`}
          tile={{ id: upscaleSlot.id, frameIndex: upscaleSlot.frameIndex, shotType: upscaleSlot.shotType }}
          aspect={parseAspect(tileAspectCss)}
          onExported={() => {
            if (gridId) void loadUpscales(gridId);
          }}
          onClose={() => setUpscaleFrameId(null)}
        />
      )}

      {editable && transitionSlot?.id && transitionSlot.imageUrl && (
        <TransitionPanel
          key={`${transitionSlot.id}:${transitionSlot.imageUrl}`}
          tile={{
            id: transitionSlot.id,
            frameIndex: transitionSlot.frameIndex,
            shotType: transitionSlot.shotType,
            imageUrl: transitionSlot.imageUrl,
          }}
          candidates={slots.flatMap((slot) =>
            slot.id && slot.imageUrl && slot.id !== transitionSlot.id
              ? [{ id: slot.id, frameIndex: slot.frameIndex, shotType: slot.shotType, imageUrl: slot.imageUrl }]
              : []
          )}
          onClose={() => setTransitionFrameId(null)}
        />
      )}

      {editable && commentsSlot?.id && commentsSlot.imageUrl && (
        <FrameCommentsPanel
          key={`${commentsSlot.id}:${commentsSlot.imageUrl}`}
          tile={{
            id: commentsSlot.id,
            frameIndex: commentsSlot.frameIndex,
            shotType: commentsSlot.shotType,
            imageUrl: commentsSlot.imageUrl,
            approvalStatus: commentsSlotReview?.approvalStatus ?? commentsSlot.approvalStatus ?? "pending",
            comments: commentsSlotReview?.comments ?? commentsSlot.comments ?? [],
          }}
          aspectCss={tileAspectCss}
          onUpdated={() => {
            if (gridId) void loadUpscales(gridId);
          }}
          onClose={() => setCommentsFrameId(null)}
        />
      )}

      {editable && history.length > 0 && (
        <div className="space-y-2" data-testid="grid-history">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
            <History className="w-3.5 h-3.5 text-indigo-400" />
            Version History ({history.length})
          </h3>
          <ul className="space-y-1 max-h-40 overflow-y-auto pr-1">
            {history.map((entry) => (
              <li
                key={entry.id}
                className="flex items-center justify-between gap-2 text-[11px] text-slate-300 bg-slate-950 border border-slate-800 rounded px-2 py-1"
              >
                <span className="truncate">
                  {ACTION_LABELS[entry.actionType] ?? entry.actionType}
                  <span className="text-slate-500 font-mono ml-2">
                    {new Date(entry.createdAt).toLocaleTimeString()}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => restoreEntry(entry.id)}
                  disabled={!canEdit}
                  className="shrink-0 px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-200 flex items-center gap-1 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  Restore
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <ExportPdfModal
        open={exportModalOpen}
        gridId={gridId}
        defaultProjectTitle={projectTitle}
        defaultStudioBrand={studioBrand}
        onSwitchToAnimatic={() => {
          setExportModalOpen(false);
          setAnimaticModalOpen(true);
        }}
        onClose={() => setExportModalOpen(false)}
      />
      <ExportAnimaticModal
        open={animaticModalOpen}
        gridId={gridId}
        aspectRatio={aspectRatio ?? tileAspectCss.replace(/\s*\/\s*/, ":")}
        slots={slots}
        upscalesByFrame={upscalesByFrame}
        defaultProjectTitle={projectTitle}
        defaultStudioBrand={studioBrand}
        onSwitchToPdf={() => {
          setAnimaticModalOpen(false);
          setExportModalOpen(true);
        }}
        onClose={() => setAnimaticModalOpen(false)}
      />
      <ClientReviewDrawer
        open={Boolean(editable && reviewDrawerOpen)}
        gridId={gridId}
        slots={reviewDrawerSlots}
        aspectCss={tileAspectCss}
        activeFrameId={reviewDrawerFrameId}
        initialDraftPin={reviewDraftPin}
        highlightedCommentId={highlightedCommentId}
        onSelectFrame={(frameId) => {
          setReviewDrawerFrameId(frameId);
          setReviewDraftPin(null);
        }}
        onUpdated={() => {
          if (gridId) void loadUpscales(gridId);
        }}
        onOpenShareModal={() => setShareModalOpen(true)}
        onClose={() => setReviewDrawerOpen(false)}
      />
      <ShareReviewModal
        open={shareModalOpen}
        gridId={gridId}
        projectTitle={projectTitle}
        onClose={() => setShareModalOpen(false)}
      />
      <SpatialCameraModal
        open={Boolean(editable && spatialSlot)}
        gridId={gridId}
        slots={slots}
        initialFrameIndex={spatialSlot?.frameIndex ?? 1}
        aspectCss={tileAspectCss}
        busy={rigBusy}
        enabled={canEdit || rigBusy}
        error={rigError}
        onRender={(targetSlot, request) => renderRig(targetSlot, request)}
        onClose={() => {
          setSpatialFrameId(null);
          setRigError(null);
        }}
      />
      <InpaintModal
        open={Boolean(editable && inpaintSlot)}
        gridId={gridId}
        slots={slots}
        initialFrameIndex={inpaintSlot?.frameIndex ?? 1}
        busy={inpaintBusy}
        enabled={canEdit || inpaintBusy}
        error={inpaintError}
        onApply={(targetSlot, request) => applyInpaint(targetSlot, request)}
        onDerivedUpdated={() => {
          if (gridId) void loadUpscales(gridId);
        }}
        onClose={() => {
          setInpaintFrameId(null);
          setInpaintError(null);
        }}
      />
      <ThumbnailPreviewModal
        open={Boolean(editable && previewSlot)}
        slots={slots}
        initialFrameIndex={previewSlot?.frameIndex ?? 1}
        projectTitle={projectTitle}
        onClose={() => setPreviewFrameId(null)}
      />
    </div>
  );
}
