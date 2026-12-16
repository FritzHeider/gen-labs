/* eslint-disable @next/next/no-img-element */
"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import {
  AlertCircle,
  Aperture,
  Box,
  Camera,
  Compass,
  Eye,
  Loader2,
  Lock,
  Orbit,
  RotateCcw,
  X,
} from "lucide-react";
import {
  CAMERA_ADJUSTMENTS,
  type CameraRigRequest,
} from "@/components/canvas/CameraRigPanel";
import type { GridSlotState } from "@/components/canvas/GridCanvas";
import {
  SPATIAL_APERTURES,
  SPATIAL_AZIMUTH_MAX,
  SPATIAL_AZIMUTH_MIN,
  SPATIAL_ELEVATION_MAX,
  SPATIAL_ELEVATION_MIN,
  SPATIAL_FOCAL_MAX,
  SPATIAL_FOCAL_MIN,
  SPATIAL_MAX_SEED,
  apertureToIndex,
  aspectCssToRatio,
  buildSpatialRegeneratePayload,
  clampAzimuthDeg,
  clampElevationDeg,
  clampFocalLengthMm,
  focalLengthToFrustumHalfAngleRad,
  focalLengthToVerticalFovDeg,
  formatSignedDegrees,
  getFrustumColor,
  indexToAperture,
  normalizeAzimuthDeg,
  slotOrbitRadius,
  sphericalToCartesian,
} from "@/lib/grids/spatial-camera";

export interface SpatialCameraModalProps {
  open: boolean;
  gridId: string | null;
  slots: GridSlotState[];
  initialFrameIndex: number;
  aspectCss: string;
  busy: boolean;
  enabled: boolean;
  error: string | null;
  onRender: (slot: GridSlotState, request: CameraRigRequest) => void;
  onClose: () => void;
}

interface FrustumSceneEntry {
  frameIndex: number;
  group: THREE.Group;
  coneMesh: THREE.Mesh;
  coneEdges: THREE.LineSegments;
  coneMaterial: THREE.MeshBasicMaterial;
  edgeMaterial: THREE.LineBasicMaterial;
  bodyMaterial: THREE.MeshStandardMaterial;
  baseConeHalfTan: number;
}

interface DragSession {
  pointerId: number;
  mode: "gimbal" | "orbit";
  startX: number;
  startY: number;
  startAzimuth: number;
  startElevation: number;
  startObsAzimuth: number;
  startObsElevation: number;
  moved: boolean;
  hitFrameIndex: number | null;
}

const QUICK_FOCALS = [18, 24, 35, 50, 85, 135] as const;
const DEFAULT_OBSERVER = { azimuthDeg: 32, elevationDeg: 24, distance: 7.4 };

function buildMeridianPoints(azimuthDeg: number, radius: number): THREE.Vector3[] {
  const points: THREE.Vector3[] = [];
  for (let el = SPATIAL_ELEVATION_MIN; el <= SPATIAL_ELEVATION_MAX; el += 5) {
    const pt = sphericalToCartesian(azimuthDeg, el, radius);
    points.push(new THREE.Vector3(pt.x, pt.y, pt.z));
  }
  return points;
}

function readOptionalSeed(text: string): number | undefined | null {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < 0 || value > SPATIAL_MAX_SEED) return null;
  return value;
}

/**
 * Interactive 3D Spatial Camera Stage Modal (Task 9.3).
 * Renders a Three.js dark studio stage with the active tile as a central subject plane
 * and 9 color-coded camera frustum cones representing the 3×3 grid.
 * Dragging the viewport updates azimuth (-180°..+180°) and elevation (-45°..+85°) live.
 */
export default function SpatialCameraModal({
  open,
  gridId,
  slots,
  initialFrameIndex,
  aspectCss,
  busy,
  enabled,
  error,
  onRender,
  onClose,
}: SpatialCameraModalProps) {
  const [activeFrameIndex, setActiveFrameIndex] = useState<number>(initialFrameIndex);
  const [azimuthDeg, setAzimuthDeg] = useState<number>(0);
  const [elevationDeg, setElevationDeg] = useState<number>(0);
  const [focalLengthMm, setFocalLengthMm] = useState<number>(50);
  const [aperture, setAperture] = useState<string>("f/2.8");
  const [adjustment, setAdjustment] = useState<string>("");
  const [seedText, setSeedText] = useState<string>("");
  const [lockSeed, setLockSeed] = useState<boolean>(false);
  const [customPrompt, setCustomPrompt] = useState<string>("");
  const [interactionMode, setInteractionMode] = useState<"gimbal" | "orbit">("gimbal");
  const [webglFailed, setWebglFailed] = useState<boolean>(false);
  const [renderedNotice, setRenderedNotice] = useState<boolean>(false);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const slotsRef = useRef(slots);
  slotsRef.current = slots;
  const activeFrameIndexRef = useRef(activeFrameIndex);
  activeFrameIndexRef.current = activeFrameIndex;
  const azimuthRef = useRef(azimuthDeg);
  azimuthRef.current = azimuthDeg;
  const elevationRef = useRef(elevationDeg);
  elevationRef.current = elevationDeg;
  const focalRef = useRef(focalLengthMm);
  focalRef.current = focalLengthMm;

  const observerRef = useRef({ ...DEFAULT_OBSERVER });
  const dragRef = useRef<DragSession | null>(null);
  const observerCameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const frustumEntriesRef = useRef<FrustumSceneEntry[]>([]);
  const subjectMaterialRef = useRef<THREE.MeshBasicMaterial | null>(null);
  const subjectTextureRef = useRef<THREE.Texture | null>(null);
  const meridianLineRef = useRef<THREE.Line | null>(null);
  const sightlineRef = useRef<THREE.Line | null>(null);
  const prevBusyRef = useRef<boolean>(false);

  const activeSlot = useMemo(
    () => slots.find((slot) => slot.frameIndex === activeFrameIndex) ?? slots[0],
    [slots, activeFrameIndex]
  );

  const syncControlsFromSlot = useCallback((slot: GridSlotState | undefined) => {
    setAzimuthDeg(clampAzimuthDeg(slot?.cameraAzimuthDeg ?? 0));
    setElevationDeg(clampElevationDeg(slot?.cameraElevationDeg ?? 0));
    setFocalLengthMm(clampFocalLengthMm(slot?.focalLengthMm ?? 50));
    const idx = apertureToIndex(slot?.aperture);
    setAperture(indexToAperture(idx));
    setAdjustment("");
    setSeedText("");
    setLockSeed(false);
    setCustomPrompt("");
    setRenderedNotice(false);
  }, []);

  // Initialize when modal opens
  useEffect(() => {
    if (!open) return;
    const target =
      slotsRef.current.find((slot) => slot.frameIndex === initialFrameIndex) ?? slotsRef.current[0];
    const nextIdx = target?.frameIndex ?? 1;
    setActiveFrameIndex(nextIdx);
    syncControlsFromSlot(target);
    observerRef.current = { ...DEFAULT_OBSERVER };
    setInteractionMode("gimbal");
    setWebglFailed(false);
  }, [open, gridId, initialFrameIndex, syncControlsFromSlot]);

  // Surface brief completion notice when a render finishes without error
  useEffect(() => {
    if (prevBusyRef.current && !busy && !error && open) {
      setRenderedNotice(true);
    }
    prevBusyRef.current = busy;
  }, [busy, error, open]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  const selectSlot = useCallback(
    (frameIndex: number) => {
      const target = slots.find((slot) => slot.frameIndex === frameIndex);
      if (!target) return;
      setActiveFrameIndex(frameIndex);
      syncControlsFromSlot(target);
    },
    [slots, syncControlsFromSlot]
  );

  // Build and run Three.js 3D scene while modal is open
  useEffect(() => {
    if (!open || !gridId || webglFailed) return;
    const container = viewportRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: false,
        powerPreference: "high-performance",
      });
    } catch {
      setWebglFailed(true);
      return;
    }

    const initialWidth = Math.max(320, container.clientWidth || 640);
    const initialHeight = Math.max(240, container.clientHeight || 440);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(initialWidth, initialHeight, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x090d16);
    scene.fog = new THREE.FogExp2(0x090d16, 0.042);

    const observerCamera = new THREE.PerspectiveCamera(45, initialWidth / initialHeight, 0.1, 100);
    observerCameraRef.current = observerCamera;

    const ambientLight = new THREE.AmbientLight(0xffffff, 1.35);
    const keyLight = new THREE.DirectionalLight(0xe0e7ff, 1.4);
    keyLight.position.set(4, 6, 5);
    const rimLight = new THREE.DirectionalLight(0x818cf8, 0.75);
    rimLight.position.set(-5, 3, -4);
    scene.add(ambientLight, keyLight, rimLight);

    // Studio floor grid
    const floorGrid = new THREE.GridHelper(12, 24, 0x334155, 0x1e293b);
    floorGrid.position.y = -1.25;
    scene.add(floorGrid);

    // Horizontal equatorial orbit ring (y = 0)
    const ringPoints: THREE.Vector3[] = [];
    for (let deg = 0; deg < 360; deg += 5) {
      const pt = sphericalToCartesian(deg - 180, 0, 3.2);
      ringPoints.push(new THREE.Vector3(pt.x, pt.y, pt.z));
    }
    const ringGeometry = new THREE.BufferGeometry().setFromPoints(ringPoints);
    const ringMaterial = new THREE.LineBasicMaterial({
      color: 0x334155,
      transparent: true,
      opacity: 0.75,
    });
    const ringLoop = new THREE.LineLoop(ringGeometry, ringMaterial);
    scene.add(ringLoop);

    // Active elevation meridian arc
    const meridianGeometry = new THREE.BufferGeometry().setFromPoints(buildMeridianPoints(0, 3.2));
    const meridianMaterial = new THREE.LineBasicMaterial({
      color: 0x6366f1,
      transparent: true,
      opacity: 0.6,
    });
    const meridianLine = new THREE.Line(meridianGeometry, meridianMaterial);
    meridianLineRef.current = meridianLine;
    scene.add(meridianLine);

    // Active camera-to-origin sightline
    const sightlineGeometry = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 3.2),
      new THREE.Vector3(0, 0, 0),
    ]);
    const sightlineMaterial = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.75,
    });
    const sightline = new THREE.Line(sightlineGeometry, sightlineMaterial);
    sightlineRef.current = sightline;
    scene.add(sightline);

    // Central subject proxy plane scaled to tile aspect ratio
    const ratio = aspectCssToRatio(aspectCss);
    const planeHeight = ratio >= 1 ? 1.5 : Math.min(1.9, 1.5 / Math.max(0.5, ratio));
    const planeWidth = Math.min(2.6, planeHeight * ratio);
    const subjectGeometry = new THREE.PlaneGeometry(planeWidth, planeHeight);
    const subjectMaterial = new THREE.MeshBasicMaterial({
      color: 0x1e293b,
      side: THREE.DoubleSide,
    });
    subjectMaterialRef.current = subjectMaterial;
    const subjectMesh = new THREE.Mesh(subjectGeometry, subjectMaterial);
    scene.add(subjectMesh);

    const subjectBorderGeo = new THREE.EdgesGeometry(subjectGeometry);
    const subjectBorderMat = new THREE.LineBasicMaterial({ color: 0x64748b });
    const subjectBorder = new THREE.LineSegments(subjectBorderGeo, subjectBorderMat);
    subjectMesh.add(subjectBorder);

    // Build 9 color-coded virtual camera frustum cones
    const coneLength = 0.85;
    const baseHalfAngle = focalLengthToFrustumHalfAngleRad(50);
    const baseConeHalfTan = Math.tan(baseHalfAngle);
    const baseConeRadius = coneLength * baseConeHalfTan;

    const sharedConeGeometry = new THREE.ConeGeometry(baseConeRadius, coneLength, 4, 1, true);
    sharedConeGeometry.rotateY(Math.PI / 4);
    sharedConeGeometry.rotateX(-Math.PI / 2);
    sharedConeGeometry.translate(0, 0, coneLength / 2);

    const sharedConeEdgesGeo = new THREE.EdgesGeometry(sharedConeGeometry);
    const sharedBodyGeo = new THREE.BoxGeometry(0.18, 0.13, 0.22);
    const sharedLensGeo = new THREE.CylinderGeometry(0.055, 0.065, 0.1, 12);
    sharedLensGeo.rotateX(Math.PI / 2);
    sharedLensGeo.translate(0, 0, 0.14);

    const entries: FrustumSceneEntry[] = [];
    for (let frameIndex = 1; frameIndex <= 9; frameIndex++) {
      const colorHex = getFrustumColor(frameIndex);
      const group = new THREE.Group();
      group.userData = { frameIndex };

      const bodyMaterial = new THREE.MeshStandardMaterial({
        color: colorHex,
        roughness: 0.4,
        metalness: 0.25,
      });
      const bodyMesh = new THREE.Mesh(sharedBodyGeo, bodyMaterial);
      bodyMesh.userData = { frameIndex };
      const lensMesh = new THREE.Mesh(sharedLensGeo, bodyMaterial);
      lensMesh.userData = { frameIndex };

      const coneMaterial = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.14,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const coneMesh = new THREE.Mesh(sharedConeGeometry, coneMaterial);
      coneMesh.userData = { frameIndex };

      const edgeMaterial = new THREE.LineBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.5,
      });
      const coneEdges = new THREE.LineSegments(sharedConeEdgesGeo, edgeMaterial);
      coneEdges.userData = { frameIndex };

      group.add(bodyMesh, lensMesh, coneMesh, coneEdges);
      scene.add(group);
      entries.push({
        frameIndex,
        group,
        coneMesh,
        coneEdges,
        coneMaterial,
        edgeMaterial,
        bodyMaterial,
        baseConeHalfTan,
      });
    }
    frustumEntriesRef.current = entries;

    const resizeObserver = new ResizeObserver((observerEntries) => {
      const rect = observerEntries[0]?.contentRect;
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      renderer.setSize(rect.width, rect.height, false);
      observerCamera.aspect = rect.width / rect.height;
      observerCamera.updateProjectionMatrix();
    });
    resizeObserver.observe(container);

    let rafId = 0;
    const renderLoop = () => {
      rafId = window.requestAnimationFrame(renderLoop);

      const obs = observerRef.current;
      const obsPos = sphericalToCartesian(obs.azimuthDeg, obs.elevationDeg, obs.distance);
      observerCamera.position.set(obsPos.x, obsPos.y, obsPos.z);
      observerCamera.lookAt(0, 0, 0);

      const currentActiveIdx = activeFrameIndexRef.current;
      const liveAz = azimuthRef.current;
      const liveEl = elevationRef.current;
      const liveFocal = focalRef.current;
      const currentSlots = slotsRef.current;

      for (const entry of entries) {
        const slot = currentSlots.find((candidate) => candidate.frameIndex === entry.frameIndex);
        const isActive = entry.frameIndex === currentActiveIdx;
        const az = isActive ? liveAz : clampAzimuthDeg(slot?.cameraAzimuthDeg ?? 0);
        const el = isActive ? liveEl : clampElevationDeg(slot?.cameraElevationDeg ?? 0);
        const focal = isActive ? liveFocal : clampFocalLengthMm(slot?.focalLengthMm ?? 50);
        const radius = slotOrbitRadius(entry.frameIndex, 3.2);
        const pos = sphericalToCartesian(az, el, radius);

        entry.group.position.set(pos.x, pos.y, pos.z);
        entry.group.lookAt(0, 0, 0);

        const halfAngle = focalLengthToFrustumHalfAngleRad(focal);
        const scaleXY = Math.tan(halfAngle) / entry.baseConeHalfTan;
        const coneScaleZ = isActive ? 1.25 : 0.9;
        entry.coneMesh.scale.set(scaleXY, scaleXY, coneScaleZ);
        entry.coneEdges.scale.set(scaleXY, scaleXY, coneScaleZ);

        entry.coneMaterial.opacity = isActive ? 0.34 : 0.1;
        entry.edgeMaterial.opacity = isActive ? 1.0 : 0.42;
        entry.group.scale.setScalar(isActive ? 1.15 : 0.92);
      }

      if (meridianLineRef.current) {
        const activeRadius = slotOrbitRadius(currentActiveIdx, 3.2);
        meridianLineRef.current.geometry.dispose();
        meridianLineRef.current.geometry = new THREE.BufferGeometry().setFromPoints(
          buildMeridianPoints(liveAz, activeRadius)
        );
      }

      if (sightlineRef.current) {
        const activeRadius = slotOrbitRadius(currentActiveIdx, 3.2);
        const activePos = sphericalToCartesian(liveAz, liveEl, activeRadius);
        const positions = sightlineRef.current.geometry.attributes.position as THREE.BufferAttribute;
        positions.setXYZ(0, activePos.x, activePos.y, activePos.z);
        positions.setXYZ(1, 0, 0, 0);
        positions.needsUpdate = true;
      }

      renderer.render(scene, observerCamera);
    };
    renderLoop();

    return () => {
      window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      frustumEntriesRef.current = [];
      observerCameraRef.current = null;
      meridianLineRef.current = null;
      sightlineRef.current = null;
      subjectMaterialRef.current = null;

      if (subjectTextureRef.current) {
        subjectTextureRef.current.dispose();
        subjectTextureRef.current = null;
      }

      ringGeometry.dispose();
      ringMaterial.dispose();
      meridianLine.geometry.dispose();
      meridianMaterial.dispose();
      sightlineGeometry.dispose();
      sightlineMaterial.dispose();
      subjectGeometry.dispose();
      subjectMaterial.dispose();
      subjectBorderGeo.dispose();
      subjectBorderMat.dispose();
      sharedConeGeometry.dispose();
      sharedConeEdgesGeo.dispose();
      sharedBodyGeo.dispose();
      sharedLensGeo.dispose();
      floorGrid.dispose();

      for (const entry of entries) {
        entry.coneMaterial.dispose();
        entry.edgeMaterial.dispose();
        entry.bodyMaterial.dispose();
      }
      renderer.dispose();
    };
  }, [open, gridId, aspectCss, webglFailed]);

  // Wheel zooms the stage view. React registers wheel listeners as passive, where preventDefault is
  // refused (and logged as an error), so the page would scroll behind the modal: listen natively.
  useEffect(() => {
    if (!open || !gridId) return;
    const container = viewportRef.current;
    if (!container) return;
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      const nextDist = observerRef.current.distance + event.deltaY * 0.006;
      observerRef.current.distance = Math.min(13, Math.max(4.2, nextDist));
    };
    container.addEventListener("wheel", handleWheel, { passive: false });
    return () => container.removeEventListener("wheel", handleWheel);
  }, [open, gridId]);

  // Load or swap central subject proxy plane texture when active tile image changes
  useEffect(() => {
    if (!open || webglFailed) return;
    const mat = subjectMaterialRef.current;
    if (!mat) return;

    const imageUrl = activeSlot?.imageUrl;
    if (!imageUrl) {
      if (subjectTextureRef.current) {
        subjectTextureRef.current.dispose();
        subjectTextureRef.current = null;
      }
      mat.map = null;
      mat.color.setHex(0x1e293b);
      mat.needsUpdate = true;
      return;
    }

    let cancelled = false;
    const loader = new THREE.TextureLoader();
    loader.load(
      imageUrl,
      (texture) => {
        if (cancelled || subjectMaterialRef.current !== mat) {
          texture.dispose();
          return;
        }
        texture.colorSpace = THREE.SRGBColorSpace;
        if (subjectTextureRef.current) {
          subjectTextureRef.current.dispose();
        }
        subjectTextureRef.current = texture;
        mat.map = texture;
        mat.color.setHex(0xffffff);
        mat.needsUpdate = true;
      },
      undefined,
      () => {
        // Keep slate fallback color if texture load fails
      }
    );

    return () => {
      cancelled = true;
    };
  }, [open, activeSlot?.imageUrl, webglFailed]);

  // Pointer & wheel interaction handlers (shared across WebGL canvas & SVG fallback)
  const handleViewportPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.button !== 2) return;
    const targetElement = event.target instanceof Element ? event.target : null;
    if (targetElement?.closest("button, input, select, a, [data-no-viewport-drag]")) {
      return;
    }
    const container = viewportRef.current;
    if (!container) return;

    let hitFrameIndex: number | null = null;
    if (!webglFailed && observerCameraRef.current && frustumEntriesRef.current.length > 0) {
      const rect = container.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const ndcX = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        const ndcY = -((event.clientY - rect.top) / rect.height) * 2 + 1;
        const raycaster = new THREE.Raycaster();
        raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), observerCameraRef.current);
        const targets = frustumEntriesRef.current.map((entry) => entry.group);
        const hits = raycaster.intersectObjects(targets, true);
        const candidate = hits[0]?.object?.userData?.frameIndex;
        if (typeof candidate === "number" && candidate >= 1 && candidate <= 9) {
          hitFrameIndex = candidate;
        }
      }
    }

    const useOrbit =
      interactionMode === "orbit" || event.button === 2 || event.shiftKey || event.altKey;

    dragRef.current = {
      pointerId: event.pointerId,
      mode: useOrbit ? "orbit" : "gimbal",
      startX: event.clientX,
      startY: event.clientY,
      startAzimuth: azimuthRef.current,
      startElevation: elevationRef.current,
      startObsAzimuth: observerRef.current.azimuthDeg,
      startObsElevation: observerRef.current.elevationDeg,
      moved: false,
      hitFrameIndex,
    };

    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic events or restricted environments may skip pointer capture
    }
  };

  const handleViewportPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;

    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) >= 4) {
      drag.moved = true;
    }

    if (drag.mode === "gimbal") {
      const nextAz = normalizeAzimuthDeg(drag.startAzimuth + dx * 0.65);
      const nextEl = clampElevationDeg(drag.startElevation - dy * 0.5);
      azimuthRef.current = nextAz;
      elevationRef.current = nextEl;
      setAzimuthDeg(nextAz);
      setElevationDeg(nextEl);
      setRenderedNotice(false);
    } else {
      observerRef.current.azimuthDeg = normalizeAzimuthDeg(drag.startObsAzimuth - dx * 0.55);
      observerRef.current.elevationDeg = clampElevationDeg(drag.startObsElevation + dy * 0.45);
    }
  };

  const handleViewportPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore release errors for synthetic pointer events
    }

    if (!drag.moved && drag.hitFrameIndex !== null && drag.hitFrameIndex !== activeFrameIndex) {
      selectSlot(drag.hitFrameIndex);
    }
  };

  const handleCanvasKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      setAzimuthDeg((curr) => normalizeAzimuthDeg(curr - 5));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      setAzimuthDeg((curr) => normalizeAzimuthDeg(curr + 5));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setElevationDeg((curr) => clampElevationDeg(curr + 5));
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setElevationDeg((curr) => clampElevationDeg(curr - 5));
    }
  };

  if (!open || !gridId) return null;

  const seedValue = readOptionalSeed(seedText);
  const hasExistingSeed = typeof activeSlot?.seed === "number" && Number.isFinite(activeSlot.seed);
  const validationError =
    seedValue === null
      ? `Seed must be a whole number from 0 to ${SPATIAL_MAX_SEED}.`
      : customPrompt.trim().length > 2000
        ? "Instruction can be at most 2000 characters."
        : null;

  const verticalFov = focalLengthToVerticalFovDeg(focalLengthMm);
  const apertureIdx = apertureToIndex(aperture);

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeSlot?.id || busy || !enabled || validationError) return;
    setRenderedNotice(false);
    const payload = buildSpatialRegeneratePayload({
      azimuthDeg,
      elevationDeg,
      focalLengthMm,
      aperture,
      cameraAdjustment: adjustment || undefined,
      seed: typeof seedValue === "number" ? seedValue : undefined,
      lockSeed,
      hasExistingSeed,
      customPromptOverride: customPrompt || undefined,
    });
    onRender(activeSlot, payload);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Interactive 3D Spatial Camera Stage"
      data-testid="spatial-camera-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-3 md:p-5"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-6xl max-h-[94vh] rounded-xl border border-slate-700/80 bg-slate-950 text-slate-100 shadow-2xl flex flex-col overflow-hidden">
        {/* Modal Header + 9-Slot Camera Switcher */}
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-800 bg-slate-900/70 flex-wrap">
          <div className="flex items-center gap-2.5 flex-wrap">
            <span className="inline-flex items-center gap-2 text-sm font-semibold text-white">
              <Orbit className="w-4 h-4 text-cyan-400" />
              3D Spatial Camera Stage
            </span>
            {activeSlot && (
              <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 font-mono text-xs text-cyan-200">
                Slot #{activeSlot.frameIndex} {activeSlot.gridCoordinate}
              </span>
            )}
            {activeSlot?.shotType && (
              <span className="text-xs text-slate-400 truncate max-w-[220px]">
                {activeSlot.shotType}
              </span>
            )}
            {activeSlot?.isAnchorReference && (
              <span className="px-2 py-0.5 rounded bg-indigo-500/20 border border-indigo-400/40 text-[11px] text-indigo-200">
                Anchor Reference
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center gap-1" role="group" aria-label="Select grid camera slot">
              {slots.map((slot) => {
                const isSelected = slot.frameIndex === activeFrameIndex;
                const color = getFrustumColor(slot.frameIndex);
                return (
                  <button
                    key={slot.id ?? slot.frameIndex}
                    type="button"
                    data-testid={`spatial-slot-${slot.frameIndex}`}
                    onClick={() => selectSlot(slot.frameIndex)}
                    disabled={busy}
                    title={`Slot #${slot.frameIndex}: ${slot.shotType || "frame"}`}
                    className={`px-2 py-1 rounded text-[11px] font-mono border flex items-center gap-1 cursor-pointer disabled:opacity-50 ${
                      isSelected
                        ? "bg-slate-800 border-cyan-400 text-white font-semibold"
                        : "bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-600"
                    }`}
                  >
                    <span
                      className="inline-block w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: color }}
                    />
                    {slot.frameIndex}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close 3D Spatial Camera Stage"
              data-testid="spatial-close"
              className="p-1.5 rounded-md bg-slate-800 border border-slate-700 text-slate-300 hover:text-white hover:bg-slate-700 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Main Split Layout: 3D Stage Viewport + Controls Panel */}
        <div className="grid grid-cols-1 lg:grid-cols-12 flex-1 min-h-0 overflow-y-auto">
          {/* Left: Three.js 3D Viewport */}
          <div className="lg:col-span-7 flex flex-col border-b lg:border-b-0 lg:border-r border-slate-800 bg-[#090d16]">
            <div
              ref={viewportRef}
              data-testid="spatial-stage-viewport"
              tabIndex={0}
              aria-label="Interactive 3D camera gimbal viewport. Drag to change azimuth and elevation, or use arrow keys."
              onPointerDown={handleViewportPointerDown}
              onPointerMove={handleViewportPointerMove}
              onPointerUp={handleViewportPointerUp}
              onPointerCancel={handleViewportPointerUp}
              onKeyDown={handleCanvasKeyDown}
              onContextMenu={(event) => event.preventDefault()}
              className="relative w-full h-[340px] sm:h-[420px] lg:h-[500px] select-none touch-none cursor-grab active:cursor-grabbing focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
            >
              {!webglFailed ? (
                <canvas
                  ref={canvasRef}
                  data-testid="spatial-stage-canvas"
                  className="block w-full h-full"
                />
              ) : (
                <div
                  data-testid="spatial-stage-fallback"
                  className="w-full h-full flex flex-col items-center justify-center relative overflow-hidden bg-[#090d16]"
                >
                  <svg
                    viewBox="-160 -160 320 320"
                    className="w-full h-full max-h-[380px]"
                    aria-label="2D orbital camera gimbal stage"
                  >
                    <circle cx="0" cy="0" r="120" fill="none" stroke="#1e293b" strokeWidth="1.5" />
                    <circle cx="0" cy="0" r="76" fill="none" stroke="#1e293b" strokeDasharray="4 4" />
                    <line x1="-130" y1="0" x2="130" y2="0" stroke="#1e293b" strokeWidth="1" />
                    <line x1="0" y1="-130" x2="0" y2="130" stroke="#1e293b" strokeWidth="1" />
                    {slots.map((slot) => {
                      const isSelected = slot.frameIndex === activeFrameIndex;
                      const az = isSelected ? azimuthDeg : clampAzimuthDeg(slot.cameraAzimuthDeg ?? 0);
                      const el = isSelected ? elevationDeg : clampElevationDeg(slot.cameraElevationDeg ?? 0);
                      const pt = sphericalToCartesian(az, el, 108);
                      const px = pt.x;
                      const py = -pt.y * 0.45 + pt.z * 0.72;
                      return (
                        <g key={slot.frameIndex} transform={`translate(${px}, ${py})`}>
                          {isSelected && (
                            <line
                              x1={-px}
                              y1={-py}
                              x2="0"
                              y2="0"
                              stroke="#38bdf8"
                              strokeWidth="1.5"
                              strokeDasharray="3 3"
                            />
                          )}
                          <circle
                            r={isSelected ? 9 : 5.5}
                            fill={getFrustumColor(slot.frameIndex)}
                            stroke={isSelected ? "#ffffff" : "#0f172a"}
                            strokeWidth={isSelected ? 2 : 1}
                          />
                        </g>
                      );
                    })}
                  </svg>
                  {activeSlot?.imageUrl && (
                    <img
                      src={activeSlot.imageUrl}
                      alt={`Slot ${activeSlot.frameIndex} subject`}
                      className="pointer-events-none absolute w-24 rounded border border-slate-600 shadow-lg opacity-90"
                    />
                  )}
                </div>
              )}

              {/* Top HUD Controls */}
              <div className="pointer-events-none absolute top-3 left-3 right-3 flex items-center justify-between gap-2 flex-wrap">
                <div
                  data-no-viewport-drag="true"
                  onPointerDown={(event) => event.stopPropagation()}
                  className="pointer-events-auto inline-flex items-center rounded-md bg-slate-950/85 border border-slate-800 p-0.5 text-[11px]"
                >
                  <button
                    type="button"
                    data-testid="spatial-mode-gimbal"
                    onClick={() => setInteractionMode("gimbal")}
                    className={`px-2 py-1 rounded flex items-center gap-1 cursor-pointer ${
                      interactionMode === "gimbal"
                        ? "bg-indigo-600 text-white font-medium"
                        : "text-slate-300 hover:text-white"
                    }`}
                  >
                    <Compass className="w-3 h-3" />
                    Drag Gimbal
                  </button>
                  <button
                    type="button"
                    data-testid="spatial-mode-orbit"
                    onClick={() => setInteractionMode("orbit")}
                    className={`px-2 py-1 rounded flex items-center gap-1 cursor-pointer ${
                      interactionMode === "orbit"
                        ? "bg-cyan-600 text-white font-medium"
                        : "text-slate-300 hover:text-white"
                    }`}
                  >
                    <Eye className="w-3 h-3" />
                    Orbit Stage
                  </button>
                </div>

                <button
                  type="button"
                  data-testid="spatial-reset-view"
                  data-no-viewport-drag="true"
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={() => {
                    observerRef.current = { ...DEFAULT_OBSERVER };
                  }}
                  className="pointer-events-auto px-2 py-1 rounded-md bg-slate-950/85 border border-slate-800 text-[11px] text-slate-300 hover:text-white hover:border-slate-600 flex items-center gap-1 cursor-pointer"
                >
                  <Box className="w-3 h-3 text-slate-400" />
                  Reset Stage View
                </button>
              </div>

              {/* Bottom HUD Readout */}
              <div className="pointer-events-none absolute bottom-3 left-3 right-3 flex items-end justify-between gap-2 flex-wrap">
                <div
                  data-testid="spatial-hud-readout"
                  className="px-2.5 py-1.5 rounded-md bg-slate-950/85 border border-slate-800 font-mono text-[11px] text-cyan-200 shadow"
                >
                  Az {formatSignedDegrees(azimuthDeg)} • El {formatSignedDegrees(elevationDeg)} •{" "}
                  {focalLengthMm}mm ({verticalFov}° FOV) • {aperture}
                </div>
                <span className="px-2 py-1 rounded bg-slate-950/80 border border-slate-800/80 text-[10px] text-slate-400">
                  Drag to position camera • Shift/Right-drag orbits stage • Click frustum to switch slot
                </span>
              </div>
            </div>
          </div>

          {/* Right: Spherical Gimbal & Optical Controls */}
          <form onSubmit={handleSubmit} className="lg:col-span-5 p-4 space-y-4 bg-slate-950 flex flex-col justify-between">
            <div className="space-y-4">
              {/* Spherical Angles */}
              <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-3 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                    <Compass className="w-3.5 h-3.5 text-cyan-400" />
                    3D Spherical Gimbal
                  </span>
                  <button
                    type="button"
                    data-testid="spatial-reset-slot"
                    disabled={busy}
                    onClick={() => syncControlsFromSlot(activeSlot)}
                    className="text-[11px] text-slate-400 hover:text-white flex items-center gap-1 cursor-pointer disabled:opacity-40"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reset to Slot
                  </button>
                </div>

                {/* Azimuth */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <label htmlFor="spatial-azimuth-input" className="text-slate-300">
                      Azimuth (°)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        id="spatial-azimuth-input"
                        type="number"
                        min={SPATIAL_AZIMUTH_MIN}
                        max={SPATIAL_AZIMUTH_MAX}
                        step={0.5}
                        disabled={busy}
                        data-testid="spatial-azimuth-input"
                        value={azimuthDeg}
                        onChange={(event) => setAzimuthDeg(clampAzimuthDeg(Number(event.target.value)))}
                        className="w-20 rounded bg-slate-950 border border-slate-700 px-1.5 py-0.5 text-right font-mono text-xs text-cyan-200 focus:outline-none focus:border-cyan-400"
                      />
                    </div>
                  </div>
                  <input
                    type="range"
                    aria-label="Camera azimuth degrees"
                    min={SPATIAL_AZIMUTH_MIN}
                    max={SPATIAL_AZIMUTH_MAX}
                    step={0.5}
                    disabled={busy}
                    data-testid="spatial-azimuth-slider"
                    value={azimuthDeg}
                    onChange={(event) => {
                      setAzimuthDeg(clampAzimuthDeg(Number(event.target.value)));
                      setRenderedNotice(false);
                    }}
                    className="w-full accent-cyan-400"
                  />
                  <div className="flex justify-between text-[10px] font-mono text-slate-500">
                    <span>-180° Back</span>
                    <span>-90° Left</span>
                    <span>0° Front</span>
                    <span>+90° Right</span>
                    <span>+180°</span>
                  </div>
                </div>

                {/* Elevation */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <label htmlFor="spatial-elevation-input" className="text-slate-300">
                      Elevation (°)
                    </label>
                    <input
                      id="spatial-elevation-input"
                      type="number"
                      min={SPATIAL_ELEVATION_MIN}
                      max={SPATIAL_ELEVATION_MAX}
                      step={0.5}
                      disabled={busy}
                      data-testid="spatial-elevation-input"
                      value={elevationDeg}
                      onChange={(event) => setElevationDeg(clampElevationDeg(Number(event.target.value)))}
                      className="w-20 rounded bg-slate-950 border border-slate-700 px-1.5 py-0.5 text-right font-mono text-xs text-indigo-200 focus:outline-none focus:border-indigo-400"
                    />
                  </div>
                  <input
                    type="range"
                    aria-label="Camera elevation degrees"
                    min={SPATIAL_ELEVATION_MIN}
                    max={SPATIAL_ELEVATION_MAX}
                    step={0.5}
                    disabled={busy}
                    data-testid="spatial-elevation-slider"
                    value={elevationDeg}
                    onChange={(event) => {
                      setElevationDeg(clampElevationDeg(Number(event.target.value)));
                      setRenderedNotice(false);
                    }}
                    className="w-full accent-indigo-400"
                  />
                  <div className="flex justify-between text-[10px] font-mono text-slate-500">
                    <span>-45° Low</span>
                    <span>0° Eye Level</span>
                    <span>+45° High</span>
                    <span>+85° Top</span>
                  </div>
                </div>
              </div>

              {/* Optics: Focal Length + Aperture */}
              <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-3 space-y-3">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                  <Aperture className="w-3.5 h-3.5 text-amber-400" />
                  Lens &amp; Exposure Optics
                </span>

                {/* Focal Length */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-300">Focal Length</span>
                    <span className="font-mono text-amber-200" data-testid="spatial-focal-value">
                      {focalLengthMm}mm ({verticalFov}° FOV)
                    </span>
                  </div>
                  <input
                    type="range"
                    aria-label="Focal length millimetres"
                    min={SPATIAL_FOCAL_MIN}
                    max={SPATIAL_FOCAL_MAX}
                    step={1}
                    disabled={busy}
                    data-testid="spatial-focal-slider"
                    value={focalLengthMm}
                    onChange={(event) => {
                      setFocalLengthMm(clampFocalLengthMm(Number(event.target.value)));
                      setRenderedNotice(false);
                    }}
                    className="w-full accent-amber-400"
                  />
                  <div className="flex flex-wrap gap-1">
                    {QUICK_FOCALS.map((mm) => (
                      <button
                        key={mm}
                        type="button"
                        disabled={busy}
                        onClick={() => setFocalLengthMm(mm)}
                        className={`px-1.5 py-0.5 rounded border text-[10px] font-mono cursor-pointer ${
                          focalLengthMm === mm
                            ? "bg-amber-500/20 border-amber-400 text-amber-200"
                            : "bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {mm}mm
                      </button>
                    ))}
                  </div>
                </div>

                {/* Aperture */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-300">Aperture</span>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-emerald-200" data-testid="spatial-aperture-value">
                        {aperture}
                      </span>
                      <select
                        aria-label="Aperture stop"
                        data-testid="spatial-aperture-select"
                        disabled={busy}
                        value={aperture}
                        onChange={(event) => setAperture(event.target.value)}
                        className="rounded bg-slate-950 border border-slate-700 text-[11px] font-mono text-slate-200 px-1.5 py-0.5"
                      >
                        {SPATIAL_APERTURES.map((stop) => (
                          <option key={stop} value={stop}>
                            {stop}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <input
                    type="range"
                    aria-label="Aperture f-stop"
                    min={0}
                    max={SPATIAL_APERTURES.length - 1}
                    step={1}
                    disabled={busy}
                    data-testid="spatial-aperture-slider"
                    value={apertureIdx}
                    onChange={(event) => {
                      setAperture(indexToAperture(Number(event.target.value)));
                      setRenderedNotice(false);
                    }}
                    className="w-full accent-emerald-400"
                  />
                </div>
              </div>

              {/* Optional Director & Seed Overrides */}
              <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-3 space-y-2.5">
                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1 text-[11px] text-slate-400">
                    <span>Lighting / Rig Mood</span>
                    <select
                      value={adjustment}
                      disabled={busy}
                      data-testid="spatial-adjustment"
                      onChange={(event) => setAdjustment(event.target.value)}
                      className="w-full rounded bg-slate-950 border border-slate-700 text-xs text-slate-200 px-2 py-1"
                    >
                      <option value="">None (use 3D angles)</option>
                      {CAMERA_ADJUSTMENTS.map((preset) => (
                        <option key={preset.id} value={preset.id}>
                          {preset.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1 text-[11px] text-slate-400">
                    <span>Seed (optional)</span>
                    <input
                      type="number"
                      min={0}
                      max={SPATIAL_MAX_SEED}
                      step={1}
                      disabled={busy}
                      data-testid="spatial-seed"
                      value={seedText}
                      placeholder={lockSeed && hasExistingSeed ? String(activeSlot?.seed) : "random"}
                      onChange={(event) => setSeedText(event.target.value)}
                      className="w-full rounded bg-slate-950 border border-slate-700 text-xs text-slate-200 px-2 py-1"
                    />
                  </label>
                </div>

                <label className="flex items-center gap-2 text-[11px] text-slate-300">
                  <input
                    type="checkbox"
                    checked={lockSeed}
                    disabled={busy || !hasExistingSeed}
                    data-testid="spatial-lock-seed"
                    onChange={(event) => setLockSeed(event.target.checked)}
                    className="accent-indigo-500"
                  />
                  <Lock className="w-3 h-3 text-slate-400" />
                  {hasExistingSeed
                    ? `Lock current seed (${activeSlot?.seed})`
                    : "Lock seed (no stored seed on this slot)"}
                </label>

                <label className="block space-y-1 text-[11px] text-slate-400">
                  <span>Director Note Override (optional)</span>
                  <input
                    type="text"
                    maxLength={2000}
                    disabled={busy}
                    data-testid="spatial-override"
                    value={customPrompt}
                    placeholder="e.g. dramatic rim backlight, subject turns toward lens"
                    onChange={(event) => setCustomPrompt(event.target.value)}
                    className="w-full rounded bg-slate-950 border border-slate-700 text-xs text-slate-200 px-2 py-1"
                  />
                </label>
              </div>
            </div>

            {/* Footer Status + Render Action */}
            <div className="space-y-2.5 pt-2 border-t border-slate-800">
              {(validationError || error) && (
                <div
                  role="alert"
                  data-testid="spatial-stage-error"
                  className="rounded-md bg-rose-950/60 border border-rose-500/40 px-2.5 py-2 text-xs text-rose-200 flex items-start gap-2"
                >
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <span>{validationError ?? error}</span>
                </div>
              )}

              {renderedNotice && !error && (
                <div
                  role="status"
                  data-testid="spatial-stage-success"
                  className="rounded-md bg-emerald-950/60 border border-emerald-500/40 px-2.5 py-1.5 text-xs text-emerald-200"
                >
                  Slot #{activeSlot?.frameIndex} updated (v{activeSlot?.version ?? 1}). You can continue adjusting or close the stage.
                </div>
              )}

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3 py-1.5 rounded-md bg-slate-800 border border-slate-700 text-xs text-slate-200 hover:bg-slate-700 cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={busy || !enabled || !activeSlot?.id || Boolean(validationError)}
                  data-testid="spatial-render-btn"
                  className="px-3.5 py-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  {busy ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Rendering Angle...
                    </>
                  ) : (
                    <>
                      <Camera className="w-3.5 h-3.5" />
                      Render Camera Angle
                    </>
                  )}
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
