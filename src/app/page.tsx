/* eslint-disable @next/next/no-img-element */
"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  Sparkles,
  Film,
  Camera,
  Play,
  AlertCircle,
  Loader2,
  Download,
  Maximize2,
  GitBranch,
  CornerLeftUp,
  Clapperboard,
  BarChart3,
  Upload,
  Image as ImageIcon,
  X,
} from "lucide-react";
import AssetLockerPanel, { AssetSelection } from "@/components/assets/AssetLockerPanel";
import GridCanvas, {
  GridFrameDto,
  GridSlotState,
  slotsFromFrames,
} from "@/components/canvas/GridCanvas";
import PinboardPanel from "@/components/pinboard/PinboardPanel";
import ScriptImporterModal, { ScriptGridsCreatedPayload } from "@/components/scripts/ScriptImporterModal";
import CubeLutSelector from "@/components/studio/CubeLutSelector";
import CustomPresetBuilderModal from "@/components/studio/CustomPresetBuilderModal";
import PresetCommandBar from "@/components/studio/PresetCommandBar";
import TelemetryDashboardModal from "@/components/telemetry/TelemetryDashboardModal";
import SequencePanel, { SequencePanelTile } from "@/components/video/SequencePanel";
import { parseVideoHandoffTags } from "@/lib/grids/tile-inspector";
import { primeStudioSession } from "@/lib/review/studio-fetch";
import {
  ASPECT_RATIO_OPTIONS,
  BUILT_IN_WORKFLOW_PRESETS,
  CUSTOM_PRESET_PREFIX,
  CustomWorkflowPresetDto,
  PROMPT_STARTERS,
} from "@/lib/grids/preset-catalog";

interface PlannedFrame {
  frame_index: number;
  is_anchor_reference?: boolean;
  shot_type?: string;
  lens_and_camera?: string;
  focal_length_mm?: number;
  aperture?: string;
  camera_azimuth_deg?: number;
  camera_elevation_deg?: number;
  safe_zone_notes?: string;
  animatic_motion_cue?: string;
  video_handoff_tags?: string[] | string;
  director_note?: string;
  generation_prompt?: string;
}

/** A grid as `GET /api/grids/{id}` returns it (only the fields the page reads). */
interface StoredGrid {
  id: string;
  userPrompt: string;
  status: string;
  aspectRatio: string;
  compositeGridUrl: string | null;
  branchedFromSlot: number | null;
  frames: GridFrameDto[];
  parentGrid: { id: string; userPrompt: string } | null;
  childGrids: Array<{ id: string; userPrompt: string; branchedFromSlot: number | null; status: string }>;
}

/** Where the grid on the canvas sits in its branch tree. */
interface GridLineage {
  gridId: string;
  parent: { id: string; userPrompt: string } | null;
  branchedFromSlot: number | null;
  children: Array<{ id: string; userPrompt: string; branchedFromSlot: number | null }>;
}

interface ActiveScriptBreakdown {
  breakdownId: string;
  scriptTitle: string;
  detectedFormat: string;
  grids: Array<{
    gridId: string;
    sceneIndex: number;
    sceneTitle: string;
    sceneSummary: string;
    streamUrl: string;
    status: string;
  }>;
}

function lineageFromGrid(grid: StoredGrid): GridLineage {
  return {
    gridId: grid.id,
    parent: grid.parentGrid ? { id: grid.parentGrid.id, userPrompt: grid.parentGrid.userPrompt } : null,
    branchedFromSlot: grid.branchedFromSlot ?? null,
    children: (Array.isArray(grid.childGrids) ? grid.childGrids : []).map((child) => ({
      id: child.id,
      userPrompt: child.userPrompt,
      branchedFromSlot: child.branchedFromSlot ?? null,
    })),
  };
}

const MAX_REFERENCE_IMAGE_BYTES = 10 * 1024 * 1024;

type SseStage =
  | "idle"
  | "planning"
  | "plan_ready"
  | "streaming"
  | "compositing"
  | "completed"
  | "failed";

const DEFAULT_COORDINATES = [
  "(0,0)", "(0,1)", "(0,2)",
  "(1,0)", "(1,1)", "(1,2)",
  "(2,0)", "(2,1)", "(2,2)",
];

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function readApiError(res: Response, fallback: string): Promise<string> {
  try {
    const body: unknown = await res.json();
    if (body && typeof body === "object" && "error" in body && typeof body.error === "string") {
      const details =
        "details" in body && body.details && typeof body.details === "object"
          ? Object.values(body.details as Record<string, unknown>)
              .flat()
              .filter((item): item is string => typeof item === "string")
          : [];
      return details.length > 0 ? `${body.error}: ${details.join("; ")}` : body.error;
    }
  } catch {
    // The response body is not JSON; report the HTTP status instead
  }
  return `${fallback} (HTTP ${res.status})`;
}

interface ProjectInfo {
  id: string;
  title?: string;
  studioBrand?: string | null;
}

/** Returns the studio's project info, creating the first project when none exists yet. */
async function ensureProject(): Promise<ProjectInfo> {
  const listRes = await fetch("/api/projects");
  if (!listRes.ok) {
    throw new Error(await readApiError(listRes, "Could not load projects"));
  }
  const listJson = await listRes.json();
  if (Array.isArray(listJson.data) && listJson.data.length > 0) {
    const first = listJson.data[0] as ProjectInfo;
    return { id: first.id, title: first.title, studioBrand: first.studioBrand };
  }

  const createRes = await fetch("/api/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: "GridForge Default Studio",
      description: "Primary workspace for 3x3 cinematic storyboard ideation",
    }),
  });
  if (!createRes.ok) {
    throw new Error(await readApiError(createRes, "Could not create a project"));
  }
  const createJson = await createRes.json();
  const created = createJson.data as ProjectInfo;
  return { id: created.id, title: created.title, studioBrand: created.studioBrand };
}

export default function StudioHomePage() {
  const [projectId, setProjectId] = useState<string>("");
  const [projectMeta, setProjectMeta] = useState<{ title?: string; studioBrand?: string }>({});
  const [userPrompt, setUserPrompt] = useState(
    "Cinematic sci-fi explorer in textured hazard gear standing before an ancient humming monolith in a desolate obsidian canyon, anamorphic lens flares, volumetric fog, dramatic rim lighting"
  );
  const [workflowPreset, setWorkflowPreset] = useState("cinematic_default");
  const [customPresets, setCustomPresets] = useState<CustomWorkflowPresetDto[]>([]);
  const [aspectRatio, setAspectRatio] = useState("16:9");
  const [gridAspectRatio, setGridAspectRatio] = useState("16:9");
  const [colorLut, setColorLut] = useState("Natural");
  const [customLutUrl, setCustomLutUrl] = useState("");
  const [referenceImageUrl, setReferenceImageUrl] = useState("");
  const [referenceImageError, setReferenceImageError] = useState<string | null>(null);
  const [anchorSlot, setAnchorSlot] = useState(5);
  const [assetSelection, setAssetSelection] = useState<AssetSelection[]>([]);

  const [isGenerating, setIsGenerating] = useState(false);
  const [sseStage, setSseStage] = useState<SseStage>("idle");
  const [activeGridId, setActiveGridId] = useState<string | null>(null);
  const [generationStatus, setGenerationStatus] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [compositeUrl, setCompositeUrl] = useState<string | null>(null);

  const [presetModalOpen, setPresetModalOpen] = useState(false);
  const [editingCustomPreset, setEditingCustomPreset] = useState<CustomWorkflowPresetDto | null>(null);
  const [presetSeedId, setPresetSeedId] = useState<string | undefined>(undefined);

  // Initialize 9 slots
  const [slots, setSlots] = useState<GridSlotState[]>(() =>
    Array.from({ length: 9 }, (_, i) => ({
      frameIndex: i + 1,
      gridCoordinate: DEFAULT_COORDINATES[i],
      status: "idle",
    }))
  );

  const [lineage, setLineage] = useState<GridLineage | null>(null);
  const [scriptModalOpen, setScriptModalOpen] = useState(false);
  const [telemetryModalOpen, setTelemetryModalOpen] = useState(false);
  const [activeScriptBreakdown, setActiveScriptBreakdown] = useState<ActiveScriptBreakdown | null>(null);
  /** Counts finished generations; the pinboard reloads the project's grids when it changes. */
  const [gridListVersion, setGridListVersion] = useState(0);

  const eventSourceRef = useRef<EventSource | null>(null);
  const referenceFileInputRef = useRef<HTMLInputElement | null>(null);
  /** The grid on the canvas, readable from callbacks that outlive a render. */
  const activeGridRef = useRef<string | null>(null);

  // Obtain the Studio session up front so share-link, comment and approval actions are not refused first
  useEffect(() => {
    void primeStudioSession();
  }, []);

  // Load the studio project and the saved custom workflow presets
  useEffect(() => {
    let cancelled = false;

    ensureProject()
      .then((info) => {
        if (!cancelled) {
          setProjectId(info.id);
          setProjectMeta({
            title: info.title,
            studioBrand: info.studioBrand ?? undefined,
          });
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setErrorMessage(`Studio project unavailable: ${describeError(err)}`);
      });

    (async () => {
      const res = await fetch("/api/presets");
      if (!res.ok) {
        throw new Error(await readApiError(res, "Could not load custom presets"));
      }
      const json = await res.json();
      if (!cancelled && Array.isArray(json.data)) {
        setCustomPresets(json.data as CustomWorkflowPresetDto[]);
      }
    })().catch((err: unknown) => {
      if (!cancelled) setErrorMessage(`Custom presets unavailable: ${describeError(err)}`);
    });

    return () => {
      cancelled = true;
    };
  }, []);

  // Close the SSE connection when the page unmounts
  useEffect(() => {
    return () => {
      eventSourceRef.current?.close();
      eventSourceRef.current = null;
    };
  }, []);

  const markUnfinishedSlotsIdle = useCallback(() => {
    setSlots((prev) => prev.map((s) => (s.status === "generating" ? { ...s, status: "idle" } : s)));
  }, []);

  /** Loads a grid's parent and branch children for the lineage bar. */
  const loadLineage = useCallback(async (gridId: string) => {
    const res = await fetch(`/api/grids/${gridId}`);
    if (!res.ok) {
      throw new Error(await readApiError(res, "Could not load the grid"));
    }
    const json = await res.json();
    if (activeGridRef.current === gridId) {
      setLineage(lineageFromGrid(json.data));
    }
    return json.data as StoredGrid;
  }, []);

  /**
   * Follows a generating grid over its SSE stream until its terminal event. Used by generate,
   * branch, pinboard and by opening a grid that is still generating; the stream replays what
   * already happened, so joining late shows the same picture.
   */
  const followGridStream = useCallback(
    (gridId: string, streamUrl: string) => {
      eventSourceRef.current?.close();
      const sse = new EventSource(streamUrl);
      eventSourceRef.current = sse;
      setIsGenerating(true);
      let finished = false;

      const finish = () => {
        finished = true;
        sse.close();
        if (eventSourceRef.current === sse) {
          eventSourceRef.current = null;
        }
        setIsGenerating(false);
        setGridListVersion((version) => version + 1);
      };

      // Parses one SSE payload; a malformed payload is a real fault and ends the stream visibly.
      const handle = (eventName: string, apply: (event: Record<string, unknown>) => void) => {
        sse.addEventListener(eventName, (e) => {
          let event: Record<string, unknown>;
          try {
            event = JSON.parse((e as MessageEvent<string>).data);
          } catch (err: unknown) {
            setErrorMessage(`Received a malformed "${eventName}" event: ${describeError(err)}`);
            setGenerationStatus("Stream error");
            markUnfinishedSlotsIdle();
            finish();
            return;
          }
          apply(event);
        });
      };

      handle("plan_ready", (event) => {
        setSseStage("plan_ready");
        const totalFrames = typeof event.totalFrames === "number" ? event.totalFrames : 9;
        setGenerationStatus(`Director plan ready (${totalFrames} frames). Streaming tiles...`);
      });

      handle("tile_started", (event) => {
        setSseStage("streaming");
        setSlots((prev) =>
          prev.map((s) =>
            s.frameIndex === event.frameIndex && s.status !== "completed"
              ? { ...s, status: "generating", errorMessage: undefined }
              : s
          )
        );
      });

      handle("tile_completed", (event) => {
        setSseStage("streaming");
        setSlots((prev) =>
          prev.map((s) =>
            s.frameIndex === event.frameIndex
              ? {
                  ...s,
                  status: "completed",
                  errorMessage: undefined,
                  imageUrl: event.imageUrl as string,
                  latencyMs: event.latencyMs as number | undefined,
                }
              : s
          )
        );
      });

      handle("tile_failed", (event) => {
        setSlots((prev) =>
          prev.map((s) =>
            s.frameIndex === event.frameIndex
              ? { ...s, status: "failed", errorMessage: String(event.message ?? "Tile failed") }
              : s
          )
        );
      });

      handle("composite_ready", (event) => {
        setSseStage("compositing");
        setCompositeUrl(event.compositeGridUrl as string);
        setGenerationStatus("Master 3×3 Contact Sheet Stitched!");
      });

      handle("grid_completed", () => {
        setSseStage("completed");
        setGenerationStatus("Grid Generation Complete (9/9 Tiles + Contact Sheet Ready)");
        setActiveScriptBreakdown((prev) =>
          prev
            ? {
                ...prev,
                grids: prev.grids.map((g) => (g.gridId === gridId ? { ...g, status: "completed" } : g)),
              }
            : null
        );
        finish();
        // Load the stored frames: their ids are what reorder, undo/redo and restore work with
        loadLineage(gridId)
          .then((grid) => {
            const frames: GridFrameDto[] = Array.isArray(grid?.frames) ? grid.frames : [];
            if (frames.length === 9 && eventSourceRef.current === null && activeGridRef.current === gridId) {
              setSlots((prev) =>
                slotsFromFrames(frames).map((nextSlot) => {
                  const existing = prev.find((p) => p.frameIndex === nextSlot.frameIndex);
                  return existing?.latencyMs !== undefined
                    ? { ...nextSlot, latencyMs: existing.latencyMs }
                    : nextSlot;
                })
              );
              if (typeof grid.compositeGridUrl === "string") {
                setCompositeUrl(grid.compositeGridUrl);
              }
            }
          })
          .catch((err: unknown) => {
            setErrorMessage(`Tile reordering is unavailable: ${describeError(err)}`);
          });
      });

      handle("grid_failed", (event) => {
        setSseStage("failed");
        const failed = Array.isArray(event.failedFrameIndexes)
          ? (event.failedFrameIndexes as number[])
          : [];
        setErrorMessage(String(event.message ?? "Grid generation failed"));
        setGenerationStatus(
          failed.length > 0
            ? `Grid generation failed (${failed.length} of 9 tiles failed)`
            : "Grid generation failed"
        );
        setActiveScriptBreakdown((prev) =>
          prev
            ? {
                ...prev,
                grids: prev.grids.map((g) => (g.gridId === gridId ? { ...g, status: "failed" } : g)),
              }
            : null
        );
        markUnfinishedSlotsIdle();
        finish();
      });

      // Transport-level failure only (server-sent failures arrive as tile_failed / grid_failed).
      // EventSource reconnects on its own while readyState is CONNECTING; the stream replays state.
      sse.onerror = () => {
        if (finished) return;
        if (sse.readyState === EventSource.CLOSED) {
          setErrorMessage("Lost connection to the grid stream before generation finished");
          setGenerationStatus("Stream disconnected");
          markUnfinishedSlotsIdle();
          finish();
        } else {
          setGenerationStatus("Stream interrupted, reconnecting...");
        }
      };
    },
    [loadLineage, markUnfinishedSlotsIdle]
  );

  /** Puts a grid that was just started (generate, branch or pinboard) on the canvas and follows it. */
  const showStartedGrid = useCallback(
    (started: {
      gridId: string;
      streamUrl?: string;
      aspectRatio: string;
      plannedFrames?: PlannedFrame[];
      status: string;
    }) => {
      activeGridRef.current = started.gridId;
      setActiveGridId(started.gridId);
      setLineage(null);
      setErrorMessage(null);
      setCompositeUrl(null);
      setGridAspectRatio(started.aspectRatio);
      setGenerationStatus(started.status);
      setSlots(
        Array.from({ length: 9 }, (_, i) => {
          const planned = started.plannedFrames?.find((f) => f.frame_index === i + 1);
          return {
            frameIndex: i + 1,
            gridCoordinate: DEFAULT_COORDINATES[i],
            status: "generating" as const,
            isAnchorReference: planned?.is_anchor_reference,
            shotType: planned?.shot_type,
            lensAndCamera: planned?.lens_and_camera,
            focalLengthMm: planned?.focal_length_mm,
            aperture: planned?.aperture,
            cameraAzimuthDeg: planned?.camera_azimuth_deg,
            cameraElevationDeg: planned?.camera_elevation_deg,
            safeZoneNotes: planned?.safe_zone_notes,
            animaticMotionCue: planned?.animatic_motion_cue,
            videoHandoffTags: parseVideoHandoffTags(planned?.video_handoff_tags),
            directorNote: planned?.director_note,
            generationPrompt: planned?.generation_prompt,
          };
        })
      );
      followGridStream(started.gridId, started.streamUrl || `/api/grids/${started.gridId}/stream`);
      loadLineage(started.gridId).catch(() => {
        // The lineage bar is loaded again when the grid completes
      });
    },
    [followGridStream, loadLineage]
  );

  /** Opens a stored grid on the canvas; a grid that is still generating is followed over its stream. */
  const openGrid = useCallback(
    async (gridId: string) => {
      setErrorMessage(null);
      try {
        const res = await fetch(`/api/grids/${gridId}`);
        if (!res.ok) {
          throw new Error(await readApiError(res, "Could not open the grid"));
        }
        const grid = (await res.json()).data as StoredGrid;
        eventSourceRef.current?.close();
        eventSourceRef.current = null;
        setIsGenerating(false);
        activeGridRef.current = grid.id;
        setActiveGridId(grid.id);
        setLineage(lineageFromGrid(grid));
        setGridAspectRatio(grid.aspectRatio);
        setCompositeUrl(grid.compositeGridUrl ?? null);
        setActiveScriptBreakdown((prev) =>
          prev
            ? {
                ...prev,
                grids: prev.grids.map((g) => (g.gridId === grid.id ? { ...g, status: grid.status } : g)),
              }
            : null
        );
        const frames = Array.isArray(grid.frames) ? grid.frames : [];
        const stored = slotsFromFrames(frames);
        setSlots(
          Array.from({ length: 9 }, (_, i) => {
            const slot = stored.find((candidate) => candidate.frameIndex === i + 1);
            if (!slot) {
              return { frameIndex: i + 1, gridCoordinate: DEFAULT_COORDINATES[i], status: "idle" as const };
            }
            if (slot.imageUrl) return slot;
            return { ...slot, imageUrl: undefined, status: grid.status === "generating" ? ("generating" as const) : ("idle" as const) };
          })
        );
        if (grid.status === "generating") {
          setSseStage("streaming");
          setGenerationStatus("Grid is generating...");
          followGridStream(grid.id, `/api/grids/${grid.id}/stream`);
        } else if (grid.status === "completed") {
          setSseStage("completed");
          setGenerationStatus(`Opened grid #${grid.id.slice(-8)}`);
        } else {
          setSseStage("failed");
          setGenerationStatus(`Opened grid #${grid.id.slice(-8)} (${grid.status})`);
        }
      } catch (err: unknown) {
        setErrorMessage(describeError(err));
      }
    },
    [followGridStream]
  );

  const handleReferenceFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setReferenceImageError(null);
    if (!file.type.startsWith("image/")) {
      setReferenceImageError("Please select an image file (PNG, JPEG, or WebP).");
      return;
    }
    if (file.size > MAX_REFERENCE_IMAGE_BYTES) {
      setReferenceImageError(
        `Reference image is ${(file.size / (1024 * 1024)).toFixed(2)} MB (max 10 MB).`
      );
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setReferenceImageUrl(reader.result);
      }
    };
    reader.onerror = () => {
      setReferenceImageError("Could not read the selected reference image file.");
    };
    reader.readAsDataURL(file);
  };

  const handleStartGeneration = async () => {
    if (!userPrompt.trim() && !referenceImageUrl.trim()) {
      setErrorMessage("Please enter a prompt or reference image URL");
      return;
    }

    eventSourceRef.current?.close();
    eventSourceRef.current = null;

    setIsGenerating(true);
    setSseStage("planning");
    setErrorMessage(null);
    setCompositeUrl(null);
    activeGridRef.current = null;
    setActiveGridId(null);
    setLineage(null);
    setGridAspectRatio(aspectRatio);
    setGenerationStatus("Consulting AI Director & Planning 3×3 Grid...");

    // Reset slots to generating state
    setSlots((prev) =>
      prev.map((s) => ({
        frameIndex: s.frameIndex,
        gridCoordinate: s.gridCoordinate,
        status: "generating",
      }))
    );

    try {
      let activeProjectId = projectId;
      if (!activeProjectId) {
        const info = await ensureProject();
        activeProjectId = info.id;
        setProjectId(info.id);
        setProjectMeta({
          title: info.title,
          studioBrand: info.studioBrand ?? undefined,
        });
      }

      const isCustomPreset = workflowPreset.startsWith(CUSTOM_PRESET_PREFIX);
      const trimmedCustomLutUrl = customLutUrl.trim();
      const payload = {
        projectId: activeProjectId,
        userPrompt: userPrompt.trim(),
        referenceImageUrl: referenceImageUrl.trim() || undefined,
        anchorSlot,
        workflowPreset: isCustomPreset ? "custom" : workflowPreset,
        customPresetId: isCustomPreset
          ? workflowPreset.slice(CUSTOM_PRESET_PREFIX.length)
          : undefined,
        aspectRatio,
        colorLut,
        customLutUrl: trimmedCustomLutUrl || undefined,
        assetLockerTokens: assetSelection.length > 0 ? assetSelection : undefined,
      };

      const res = await fetch("/api/grids/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        throw new Error(await readApiError(res, "Failed to start grid generation"));
      }

      const data = await res.json();
      setSseStage("plan_ready");
      showStartedGrid({
        gridId: data.gridId,
        streamUrl: data.streamUrl,
        aspectRatio,
        plannedFrames: Array.isArray(data.plan?.frames) ? data.plan.frames : undefined,
        status: "Director plan locked. Generating 9 tiles concurrently...",
      });
    } catch (err: unknown) {
      setSseStage("failed");
      setErrorMessage(describeError(err));
      setIsGenerating(false);
      setGenerationStatus("Error during generation");
      markUnfinishedSlotsIdle();
    }
  };

  /**
   * "Expand from This Frame": asks the API for a child grid and, once it is planned, shows it. A
   * refusal rejects with the API's text (shown in the branch panel) and the current grid stays.
   */
  const handleBranch = useCallback(
    async (
      slot: GridSlotState,
      request: { userPrompt?: string; anchorSlot: number; expectedFrameId: string }
    ) => {
      const parentGridId = activeGridRef.current;
      if (!parentGridId) {
        throw new Error("No grid is open");
      }
      const res = await fetch(`/api/grids/${parentGridId}/frames/${slot.frameIndex}/branch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
      if (!res.ok) {
        throw new Error(await readApiError(res, "Could not branch from this frame"));
      }
      const data = await res.json();
      showStartedGrid({
        gridId: data.gridId,
        streamUrl: data.streamUrl,
        aspectRatio: data.aspectRatio,
        plannedFrames: Array.isArray(data.plan?.frames) ? data.plan.frames : undefined,
        status: `Branched from slot ${slot.frameIndex}. Generating 8 new angles...`,
      });
    },
    [showStartedGrid]
  );

  /** Builds a Best-Of grid from pinned frames and shows it. Rejects with the API's error text. */
  const handleCreatePinboard = useCallback(
    async (request: { sourceFrameIds: string[]; title?: string; aspectRatio?: string }) => {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/pinboard-grid`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
      if (!res.ok) {
        throw new Error(await readApiError(res, "Could not create the Best-Of grid"));
      }
      const data = await res.json();
      const filled: number[] = Array.isArray(data.filledSlots) ? data.filledSlots : [];
      showStartedGrid({
        gridId: data.gridId,
        streamUrl: data.streamUrl,
        aspectRatio: data.aspectRatio,
        status:
          filled.length > 0
            ? `Best-Of grid started. Generating ${filled.length} new tile${filled.length === 1 ? "" : "s"}...`
            : "Best-Of grid started. Stitching the contact sheet...",
      });
    },
    [projectId, showStartedGrid]
  );

  const handleLayoutChange = useCallback(
    (layout: { slots: GridSlotState[]; compositeGridUrl: string }) => {
      setSlots(layout.slots);
      setCompositeUrl(layout.compositeGridUrl);
      setGridListVersion((version) => version + 1);
    },
    []
  );

  const handleScriptGridsCreated = useCallback(
    (payload: ScriptGridsCreatedPayload) => {
      setActiveScriptBreakdown({
        breakdownId: payload.breakdownId,
        scriptTitle: payload.scriptTitle,
        detectedFormat: payload.detectedFormat,
        grids: payload.grids.map((g) => ({
          gridId: g.gridId,
          sceneIndex: g.sceneIndex,
          sceneTitle: g.sceneTitle,
          sceneSummary: g.sceneSummary,
          streamUrl: g.streamUrl,
          status: g.status,
        })),
      });
      setGridListVersion((version) => version + 1);

      const first = payload.grids[0];
      if (first) {
        showStartedGrid({
          gridId: first.gridId,
          streamUrl: first.streamUrl,
          aspectRatio: first.aspectRatio,
          plannedFrames: Array.isArray(first.plan?.frames) ? first.plan?.frames : undefined,
          status: `Script "${payload.scriptTitle}": Scene ${first.sceneIndex} (${first.sceneTitle}) streaming...`,
        });
      }
    },
    [showStartedGrid]
  );

  const gridEditable =
    !isGenerating &&
    activeGridId !== null &&
    slots.length === 9 &&
    slots.every((slot) => Boolean(slot.id) && Boolean(slot.imageUrl));

  const shownLineage = lineage && lineage.gridId === activeGridId ? lineage : null;

  const tileAspectCss =
    ASPECT_RATIO_OPTIONS.find((a) => a.id === gridAspectRatio)?.css ?? "16 / 9";

  return (
    <div className="min-h-screen bg-[#090a0f] text-slate-100 flex flex-col">
      {/* Top Studio Navbar */}
      <header className="border-b border-slate-800 bg-slate-900/70 backdrop-blur-md px-6 py-4 flex items-center justify-between gap-4 flex-wrap sticky top-0 z-50">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-indigo-600 flex items-center justify-center shadow-lg shadow-indigo-500/20">
            <Sparkles className="w-5 h-5 text-white" />
          </div>
          <div>
            <h1 className="text-lg font-bold tracking-tight text-white flex items-center gap-2">
              GridForge Studio <span className="text-xs px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-400 font-semibold border border-indigo-500/30">V2</span>
            </h1>
            <p className="text-xs text-slate-400">3×3 Visual Ideation &amp; AI Storyboard Engine</p>
          </div>
        </div>

        <div className="flex items-center gap-3 flex-wrap text-xs text-slate-400">
          <button
            type="button"
            data-testid="open-telemetry-dashboard"
            onClick={() => setTelemetryModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/30 text-indigo-300 font-medium cursor-pointer transition"
          >
            <BarChart3 className="w-3.5 h-3.5 text-indigo-400" />
            <span>Telemetry &amp; Credits</span>
          </button>
          <div
            data-testid="sse-status-pill"
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-800/80 border border-slate-700/60"
          >
            <span
              className={`w-2 h-2 rounded-full ${
                isGenerating
                  ? "bg-indigo-400 animate-ping"
                  : sseStage === "failed"
                    ? "bg-rose-400"
                    : "bg-emerald-400 animate-pulse"
              }`}
            />
            <span>
              {isGenerating ? `SSE: ${sseStage.replace("_", " ")}` : "Real-time SSE Active"}
            </span>
          </div>
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-800/80 border border-slate-700/60">
            <Film className="w-3.5 h-3.5 text-indigo-400" />
            <span>7 Director Presets{customPresets.length > 0 ? ` + ${customPresets.length} Custom` : ""}</span>
          </div>
        </div>
      </header>

      {/* Main Studio Workspace */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-6 space-y-6">
        <PresetCommandBar
          workflowPreset={workflowPreset}
          customPresets={customPresets}
          disabled={isGenerating}
          onSelectPreset={setWorkflowPreset}
          onOpenNewBuilder={() => {
            setEditingCustomPreset(null);
            setPresetSeedId(undefined);
            setPresetModalOpen(true);
          }}
          onOpenCloneActive={() => {
            setEditingCustomPreset(null);
            setPresetSeedId(workflowPreset);
            setPresetModalOpen(true);
          }}
          onOpenEditCustom={(preset) => {
            setEditingCustomPreset(preset);
            setPresetSeedId(undefined);
            setPresetModalOpen(true);
          }}
        />

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column: Director Controls */}
        <div className="lg:col-span-4 space-y-6">
          <div className="bg-slate-900/80 rounded-xl border border-slate-800 p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-2">
                <Camera className="w-4 h-4 text-indigo-400" />
                Director Prompt Engine
              </h2>
              <button
                type="button"
                onClick={() => setScriptModalOpen(true)}
                data-testid="open-script-importer"
                className="px-2.5 py-1.5 rounded-lg bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 hover:bg-indigo-500/25 text-xs font-medium flex items-center gap-1.5 cursor-pointer transition"
              >
                <Clapperboard className="w-3.5 h-3.5" />
                <span>Script to Grids</span>
              </button>
            </div>

            {/* Prompt Textarea + Quick Starters */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="director-prompt-input" className="text-xs font-medium text-slate-400">
                  Plain-Language Scene Concept
                </label>
                <span className="text-[10px] text-slate-500">Zero prompt syntax needed</span>
              </div>
              <textarea
                id="director-prompt-input"
                data-testid="director-prompt-input"
                value={userPrompt}
                onChange={(e) => setUserPrompt(e.target.value)}
                rows={4}
                disabled={isGenerating}
                placeholder="Describe your scene, subject, lighting, and environment..."
                className="w-full rounded-lg bg-slate-950 border border-slate-800 px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-indigo-500 transition resize-none disabled:opacity-50"
              />
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[10px] text-slate-500 mr-0.5">Starters:</span>
                {PROMPT_STARTERS.map((starter) => (
                  <button
                    key={starter.id}
                    type="button"
                    disabled={isGenerating}
                    data-testid={`prompt-starter-${starter.id}`}
                    onClick={() => {
                      setUserPrompt(starter.prompt);
                      setWorkflowPreset(starter.preset);
                      setAspectRatio(starter.aspectRatio);
                    }}
                    className="px-2 py-0.5 rounded-full bg-slate-950 border border-slate-800 hover:border-indigo-500/50 text-[10px] text-slate-300 hover:text-white cursor-pointer disabled:opacity-50 transition"
                  >
                    {starter.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Synchronized Workflow Preset & Aspect Ratio */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label htmlFor="director-preset-select" className="text-xs font-medium text-slate-400">
                  Workflow Preset
                </label>
                <select
                  id="director-preset-select"
                  data-testid="director-preset-select"
                  value={workflowPreset}
                  disabled={isGenerating}
                  onChange={(e) => setWorkflowPreset(e.target.value)}
                  className="w-full rounded-lg bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50"
                >
                  <optgroup label="Built-in presets">
                    {BUILT_IN_WORKFLOW_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </optgroup>
                  {customPresets.length > 0 && (
                    <optgroup label="Custom presets">
                      {customPresets.map((p) => (
                        <option
                          key={p.id}
                          value={`${CUSTOM_PRESET_PREFIX}${p.id}`}
                          title={p.description}
                        >
                          {p.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="director-aspect-select" className="text-xs font-medium text-slate-400">
                  Aspect Ratio
                </label>
                <select
                  id="director-aspect-select"
                  data-testid="director-aspect-select"
                  value={aspectRatio}
                  disabled={isGenerating}
                  onChange={(e) => setAspectRatio(e.target.value)}
                  className="w-full rounded-lg bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50"
                >
                  {ASPECT_RATIO_OPTIONS.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Built-in & Custom .cube 3D LUT Selector */}
            <CubeLutSelector
              colorLut={colorLut}
              customLutUrl={customLutUrl}
              onColorLutChange={setColorLut}
              onCustomLutUrlChange={setCustomLutUrl}
              disabled={isGenerating}
            />

            {/* Optional Reference Image (URL or File Upload) & Anchor Slot */}
            <div className="space-y-2 rounded-lg border border-slate-800/90 bg-slate-950/70 p-3">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="reference-image-url-input"
                  className="text-xs font-medium text-slate-300 flex items-center gap-1.5"
                >
                  <ImageIcon className="w-3.5 h-3.5 text-indigo-400" />
                  <span>Reference Anchor (Optional)</span>
                </label>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={isGenerating}
                    onClick={() => referenceFileInputRef.current?.click()}
                    data-testid="reference-image-upload-btn"
                    className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-200 flex items-center gap-1 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <Upload className="w-3 h-3 text-indigo-400" />
                    <span>Upload Image</span>
                  </button>
                  <input
                    ref={referenceFileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/*"
                    disabled={isGenerating}
                    onChange={handleReferenceFileChange}
                    data-testid="reference-image-file-input"
                    className="sr-only"
                    aria-label="Upload reference anchor image"
                  />
                </div>
              </div>

              <input
                id="reference-image-url-input"
                type="text"
                value={referenceImageUrl}
                disabled={isGenerating}
                onChange={(e) => {
                  setReferenceImageError(null);
                  setReferenceImageUrl(e.target.value);
                }}
                placeholder="https://..., /media/..., or upload image"
                data-testid="reference-image-url-input"
                className="w-full rounded-lg bg-slate-900 border border-slate-800 px-3 py-1.5 text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50"
              />

              {referenceImageError && (
                <p role="alert" className="text-[11px] text-rose-400">
                  {referenceImageError}
                </p>
              )}

              {referenceImageUrl.trim() && (
                <div className="flex items-center justify-between gap-3 pt-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <img
                      src={referenceImageUrl}
                      alt="Reference anchor preview"
                      className="w-10 h-10 rounded object-cover border border-slate-700 bg-black shrink-0"
                    />
                    <div className="space-y-1">
                      <label htmlFor="anchor-slot-select" className="block text-[10px] text-slate-400">
                        Anchor Slot (1–9)
                      </label>
                      <select
                        id="anchor-slot-select"
                        data-testid="anchor-slot-select"
                        value={anchorSlot}
                        disabled={isGenerating}
                        onChange={(e) => setAnchorSlot(Number(e.target.value))}
                        className="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      >
                        {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((slotNum) => (
                          <option key={slotNum} value={slotNum}>
                            Slot #{slotNum} {slotNum === 5 ? "(Center)" : slotNum === 1 ? "(Top-Left)" : ""}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={isGenerating}
                    onClick={() => {
                      setReferenceImageUrl("");
                      setReferenceImageError(null);
                    }}
                    data-testid="reference-image-clear"
                    className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-300 flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    <X className="w-3 h-3" />
                    <span>Clear</span>
                  </button>
                </div>
              )}
            </div>

            {/* Error Message Alert */}
            {errorMessage && (
              <div role="alert" className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/20 text-rose-400 text-xs flex items-center gap-2 break-words">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            {/* Generate Button */}
            <button
              type="button"
              data-testid="generate-grid-btn"
              onClick={handleStartGeneration}
              disabled={isGenerating}
              className="w-full py-3 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-medium text-sm flex items-center justify-center gap-2 shadow-lg shadow-indigo-600/30 transition cursor-pointer disabled:cursor-not-allowed"
            >
              {isGenerating ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Streaming 3×3 Grid...</span>
                </>
              ) : (
                <>
                  <Play className="w-4 h-4 fill-white" />
                  <span>Generate 3×3 Visual Grid</span>
                </>
              )}
            </button>

            {/* Status Indicator */}
            {generationStatus && (
              <p className="text-xs text-center text-slate-400 flex items-center justify-center gap-1.5">
                {isGenerating && (
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-ping"></span>
                )}
                {generationStatus}
              </p>
            )}
          </div>

          <AssetLockerPanel
            selection={assetSelection}
            onSelectionChange={setAssetSelection}
            disabled={isGenerating}
            anchorSlotWithReference={referenceImageUrl.trim() ? anchorSlot : null}
          />
        </div>

        {/* Right Column: Progressive 3×3 Canvas & Contact Sheet */}
        <div className="lg:col-span-8 space-y-6">
          {/* Sequential Script Storyboard Strip */}
          {activeScriptBreakdown && (
            <nav
              aria-label="Sequential script storyboard scenes"
              data-testid="script-sequence-strip"
              className="bg-slate-900/80 rounded-xl border border-indigo-500/30 px-4 py-3 space-y-2.5 shadow-lg"
            >
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2 text-xs text-slate-200 min-w-0">
                  <Clapperboard className="w-4 h-4 text-indigo-400 shrink-0" />
                  <span className="font-semibold truncate">{activeScriptBreakdown.scriptTitle}</span>
                  <span className="px-2 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/25 text-[10px] uppercase tracking-wider text-indigo-300">
                    {activeScriptBreakdown.detectedFormat}
                  </span>
                  <span className="text-[11px] text-slate-400">
                    ({activeScriptBreakdown.grids.length} sequential scene
                    {activeScriptBreakdown.grids.length === 1 ? "" : "s"})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveScriptBreakdown(null)}
                  aria-label="Dismiss script sequence strip"
                  className="p-1 rounded text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                {activeScriptBreakdown.grids.map((scene) => {
                  const isActive = scene.gridId === activeGridId;
                  return (
                    <button
                      key={scene.gridId}
                      type="button"
                      data-testid={`script-scene-tab-${scene.sceneIndex}`}
                      onClick={() => void openGrid(scene.gridId)}
                      title={scene.sceneSummary}
                      className={`px-3 py-1.5 rounded-lg border text-xs flex items-center gap-2 cursor-pointer transition ${
                        isActive
                          ? "bg-indigo-600/25 border-indigo-400 text-white font-medium"
                          : "bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-700 hover:text-white"
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          scene.status === "completed"
                            ? "bg-emerald-400"
                            : scene.status === "failed"
                              ? "bg-rose-400"
                              : "bg-amber-400 animate-pulse"
                        }`}
                      />
                      <span>
                        Scene {scene.sceneIndex}: {scene.sceneTitle}
                      </span>
                    </button>
                  );
                })}
              </div>
            </nav>
          )}

          {/* Branch lineage of the grid on the canvas */}
          {shownLineage && (shownLineage.parent || shownLineage.children.length > 0) && (
            <nav
              aria-label="Grid lineage"
              data-testid="grid-lineage"
              className="bg-slate-900/80 rounded-xl border border-emerald-500/20 px-4 py-3 flex items-center gap-x-4 gap-y-2 flex-wrap text-xs text-slate-300"
            >
              <GitBranch className="w-4 h-4 text-emerald-400 shrink-0" />
              {shownLineage.parent && (
                <span className="flex items-center gap-2 min-w-0">
                  <span className="truncate max-w-xs" title={shownLineage.parent.userPrompt}>
                    Branched from slot {shownLineage.branchedFromSlot ?? "?"} of “{shownLineage.parent.userPrompt}”
                  </span>
                  <button
                    type="button"
                    onClick={() => void openGrid(shownLineage.parent!.id)}
                    disabled={isGenerating}
                    data-testid="grid-open-parent"
                    className="shrink-0 px-2 py-1 rounded bg-slate-800 border border-slate-700 text-slate-200 flex items-center gap-1 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <CornerLeftUp className="w-3 h-3" />
                    Open parent
                  </button>
                </span>
              )}
              {shownLineage.children.length > 0 && (
                <span className="flex items-center gap-2 flex-wrap">
                  <span className="text-slate-400">
                    {shownLineage.children.length} branch{shownLineage.children.length === 1 ? "" : "es"}:
                  </span>
                  {shownLineage.children.map((child) => (
                    <button
                      key={child.id}
                      type="button"
                      onClick={() => void openGrid(child.id)}
                      disabled={isGenerating}
                      title={child.userPrompt}
                      data-testid={`grid-open-child-${child.id}`}
                      className="px-2 py-1 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 font-mono hover:bg-emerald-500/20 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    >
                      slot {child.branchedFromSlot ?? "?"} → #{child.id.slice(-8)}
                    </button>
                  ))}
                </span>
              )}
            </nav>
          )}

          {/* 3×3 Grid Tiles Canvas */}
          <GridCanvas
            gridId={activeGridId}
            slots={slots}
            tileAspectCss={tileAspectCss}
            editable={gridEditable}
            isGenerating={isGenerating}
            generationStatus={generationStatus}
            aspectRatio={gridAspectRatio}
            projectTitle={projectMeta.title}
            studioBrand={projectMeta.studioBrand}
            onLayoutChange={handleLayoutChange}
            onError={setErrorMessage}
            onBranch={handleBranch}
          />

          {/* Stitched Master Contact Sheet */}
          {compositeUrl && (
            <div className="bg-slate-900/80 rounded-xl border border-slate-800 p-5 space-y-4 shadow-xl">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-2">
                  <Maximize2 className="w-4 h-4 text-emerald-400" />
                  Stitched 3×3 Contact Sheet Slate
                </h3>
                <a
                  href={compositeUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs text-indigo-400 hover:text-indigo-300 flex items-center gap-1.5 px-3 py-1 rounded bg-indigo-500/10 border border-indigo-500/20"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Full Resolution</span>
                </a>
              </div>

              <div className="rounded-lg overflow-hidden border border-slate-800 bg-black">
                <img
                  src={compositeUrl}
                  alt="Stitched 3x3 Master Contact Sheet"
                  className="w-full h-auto object-contain max-h-[600px]"
                />
              </div>
            </div>
          )}

          {/* Project grids & Best-Of pinboard */}
          {projectId && (
            <PinboardPanel
              projectId={projectId}
              activeGridId={activeGridId}
              refreshKey={gridListVersion}
              disabled={isGenerating}
              onOpenGrid={(gridId) => void openGrid(gridId)}
              onCreate={handleCreatePinboard}
            />
          )}

          {/* Multi-clip video sequence stitcher & AI ambient Foley */}
          {projectId && (
            <SequencePanel
              projectId={projectId}
              tiles={slots
                .filter(
                  (slot): slot is GridSlotState & { id: string; imageUrl: string } =>
                    slot.status === "completed" && Boolean(slot.id) && Boolean(slot.imageUrl)
                )
                .map((slot): SequencePanelTile => ({
                  id: slot.id,
                  frameIndex: slot.frameIndex,
                  shotType: slot.shotType,
                  imageUrl: slot.imageUrl,
                }))}
              refreshKey={gridListVersion}
              disabled={isGenerating}
            />
          )}
        </div>
        </div>
      </main>

      <CustomPresetBuilderModal
        open={presetModalOpen}
        editingPreset={editingCustomPreset}
        initialSeedPresetId={presetSeedId}
        customPresets={customPresets}
        onClose={() => {
          setPresetModalOpen(false);
          setEditingCustomPreset(null);
          setPresetSeedId(undefined);
        }}
        onSaved={(saved) => {
          setCustomPresets((prev) => {
            const exists = prev.some((p) => p.id === saved.id);
            return exists
              ? prev.map((p) => (p.id === saved.id ? saved : p))
              : [saved, ...prev];
          });
          setWorkflowPreset(`${CUSTOM_PRESET_PREFIX}${saved.id}`);
        }}
        onDeleted={(deletedId) => {
          setCustomPresets((prev) => prev.filter((p) => p.id !== deletedId));
          setWorkflowPreset((current) =>
            current === `${CUSTOM_PRESET_PREFIX}${deletedId}` ? "cinematic_default" : current
          );
        }}
      />

      <ScriptImporterModal
        open={scriptModalOpen}
        projectId={projectId}
        ensureProject={async () => {
          if (projectId) return projectId;
          const info = await ensureProject();
          setProjectId(info.id);
          setProjectMeta({
            title: info.title,
            studioBrand: info.studioBrand ?? undefined,
          });
          return info.id;
        }}
        customPresets={customPresets}
        assetSelection={assetSelection}
        disabled={isGenerating}
        onOpenCustomPresetBuilder={() => {
          setEditingCustomPreset(null);
          setPresetSeedId(undefined);
          setPresetModalOpen(true);
        }}
        onClose={() => setScriptModalOpen(false)}
        onGridsCreated={handleScriptGridsCreated}
      />

      <TelemetryDashboardModal
        open={telemetryModalOpen}
        projectId={projectId}
        activeGridId={activeGridId}
        refreshKey={gridListVersion}
        onClose={() => setTelemetryModalOpen(false)}
      />
    </div>
  );
}
