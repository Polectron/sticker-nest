<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  CircleAlertIcon,
  CopyIcon,
  DownloadIcon,
  FlipHorizontalIcon,
  FlipVerticalIcon,
  ImageIcon,
  LayersIcon,
  LockKeyholeIcon,
  Maximize2Icon,
  MousePointer2Icon,
  PlusIcon,
  Redo2Icon,
  RulerIcon,
  ScissorsIcon,
  SparklesIcon,
  Trash2Icon,
  Undo2Icon,
  UnlockKeyholeIcon,
  UploadIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "@lucide/vue";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Separator } from "@/components/ui/separator";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { packWithSvgNest } from "./svgnest-packer";
import { addPlanckSticker, packWithPlanck, restartPlanckSequence, setPlanckCollisionDebug, setPlanckFixedSticker, stopPlanckSimulation } from "./planck-packer";
import {
  estimateAdditionalCopies as estimateCopyCount,
  convexHull,
  offsetPolygons,
  polygonBoundsArea,
  rotatedBounds,
  traceAlpha,
  type PackedItem,
  type PackingItem,
  type PackingOptions,
  type Point,
  type Trace,
} from "./geometry";

type Unit = "mm" | "cm" | "in";
type Paper = "A3" | "A4" | "Legal" | "Letter";
type Orientation = "portrait" | "landscape";
type Rotation = number;
type ContextSubmenu = "mirror" | "rotate";
type ResizeHandle = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw";
type StickerAsset = {
  id: string;
  name: string;
  src: string;
  naturalWidth: number;
  naturalHeight: number;
  trace: Trace | null;
  sampleScale: number;
  error?: string;
};
type Placement = {
  id: string;
  assetId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  flipX: boolean;
  flipY: boolean;
  rotation: Rotation;
};
type Gesture =
  | { kind: "move"; id: string; pointerId: number; offsetX: number; offsetY: number }
  | {
      kind: "rotate";
      id: string;
      pointerId: number;
      centerX: number;
      centerY: number;
      startPointerAngle: number;
      startRotation: number;
    }
  | { kind: "pan"; pointerId: number; startX: number; startY: number; panX: number; panY: number }
  | {
      kind: "resize";
      id: string;
      pointerId: number;
      handle: ResizeHandle;
      x: number;
      y: number;
      startX: number;
      startY: number;
      width: number;
      height: number;
      aspect: number;
      aspectLocked: boolean;
      centerX: number;
      centerY: number;
      rotation: number;
    };
const paperSizes: Record<Paper, { width: number; height: number }> = {
  A3: { width: 297, height: 420 },
  A4: { width: 210, height: 297 },
  Legal: { width: 215.9, height: 355.6 },
  Letter: { width: 215.9, height: 279.4 },
};
const unitFactors: Record<Unit, number> = { mm: 1, cm: 10, in: 25.4 };
const unitSteps: Record<Unit, string> = { mm: "1", cm: "0.1", in: "0.01" };
const marginMm = 5;
const handleSize = 4;
const minZoom = 0.25;
const maxZoom = 4;
const maxHistoryEntries = 100;
const pngExportDpi = 300;
const planckSpawnZoneRatio = 0.4;
const planckSpawnDelayMs = 600;

const fileInput = ref<HTMLInputElement | null>(null);
const sheetSvg = ref<SVGSVGElement | null>(null);
const assets = ref<StickerAsset[]>([]);
const traceThreshold = ref(32);
const traceThresholdDirty = ref(false);
const placements = ref<Placement[]>([]);
const undoHistory = ref<Placement[][]>([]);
const redoHistory = ref<Placement[][]>([]);
const gesturePlacementSnapshot = ref<Placement[] | null>(null);
const selectedPlacementId = ref<string | null>(null);
const copyCountDrafts = ref<Record<string, string>>({});
const copiedPlacement = ref<Placement | null>(null);
const contextMenu = ref<{ x: number; y: number } | null>(null);
const contextMenuElement = ref<HTMLDivElement | null>(null);
const activeSubmenu = ref<ContextSubmenu | null>(null);
const duplicateDialog = ref<HTMLDialogElement | null>(null);
const duplicateCount = ref(1);
const packingErrorDialog = ref<HTMLDialogElement | null>(null);
const packingErrorTitle = ref("");
const packingErrorMessage = ref("");
const importErrorDialog = ref<HTMLDialogElement | null>(null);
const importErrorMessage = ref("");
const importErrorHelp = ref("");
const importFailedFiles = ref<string[]>([]);
const exportGuideDialog = ref<HTMLDialogElement | null>(null);
const exportedContentSize = ref<{ widthMm: number; heightMm: number; unit: Unit } | null>(null);
const paper = ref<Paper>("A4");
const orientation = ref<Orientation>("portrait");
const unit = ref<Unit>("mm");
const registrationEnabled = ref(true);
const registrationLength = ref(20);
const registrationInset = ref(15.88);
const offset = ref(2);
const svgnestRotations = ref(72);
const svgnestExploreConcave = ref(true);
const svgnestCurveTolerance = ref(0.3);
const nestingEngine = ref<"svgnest" | "planck">("svgnest");
const canvasMotion = ref({ rotation: 0, x: 0, y: 0 });
const showPlanckCollisions = ref(false);
const physicsCollisionPolygons = ref<Array<{ id: string; points: Point[]; radius: number; kind: "sticker" | "container" | "registration" }>>([]);
const aspectLocked = ref(true);
const gesture = ref<Gesture | null>(null);
const zoom = ref(1);
const panX = ref(0);
const panY = ref(0);
const spaceDown = ref(false);
const message = ref("Import PNG stickers to begin arranging your sheet.");
const busy = ref(false);
const packing = ref(false);
const planckSelectionLocked = computed(() => packing.value && nestingEngine.value === "planck");
const exporting = ref(false);
const nestingCount = ref(0);
let traceTimer: number | null = null;

const baseSize = computed(() => paperSizes[paper.value]);
const sheet = computed(() =>
  orientation.value === "portrait"
    ? baseSize.value
    : { width: baseSize.value.height, height: baseSize.value.width },
);
const reservedExtent = computed(() => registrationInset.value + registrationLength.value + 4);
const registrationFits = computed(
  () => reservedExtent.value * 2 + marginMm * 2 < Math.min(sheet.value.width, sheet.value.height),
);
const registrationZones = computed(() =>
  registrationEnabled.value && registrationFits.value
    ? [
        { x: 0, y: 0 },
        { x: sheet.value.width - reservedExtent.value, y: 0 },
        { x: 0, y: sheet.value.height - reservedExtent.value },
        {
          x: sheet.value.width - reservedExtent.value,
          y: sheet.value.height - reservedExtent.value,
        },
      ]
    : [],
);
const selectedPlacement = computed(
  () => placements.value.find((placement) => placement.id === selectedPlacementId.value) ?? null,
);
const selectedAsset = computed(
  () => assets.value.find((asset) => asset.id === selectedPlacement.value?.assetId) ?? null,
);
const allImagesTraced = computed(
  () =>
    !traceThresholdDirty.value &&
    placements.value.length > 0 &&
    placements.value.every((placement) =>
      assets.value.some((asset) => asset.id === placement.assetId && asset.trace !== null),
    ),
);
const artworkCount = computed(() => placements.value.length);
const copyItems = computed(() =>
  assets.value.flatMap((asset) => {
    const copies = placements.value.filter((placement) => placement.assetId === asset.id);
    return copies.length > 0 ? [{ asset, copies }] : [];
  }),
);

function syncCopyCountDraft(assetId: string) {
  const count = placements.value.filter((placement) => placement.assetId === assetId).length;
  copyCountDrafts.value[assetId] = String(count);
}

const renderedPlacements = computed(() =>
  [...placements.value]
    .sort((a, b) => Number(a.id === selectedPlacementId.value) - Number(b.id === selectedPlacementId.value))
    .map((placement) => {
      const asset = assets.value.find((item) => item.id === placement.assetId);
      return asset
        ? {
            ...placement,
            asset,
            artwork: artworkBounds(placement),
            geometry: traceGeometry(placement, asset),
          }
        : null;
    })
    .filter((placement) => placement !== null),
);
const inputStep = computed(() => unitSteps[unit.value]);
const minStickerSize = computed(() => 1 / unitFactors[unit.value]);
const fieldValue = (mm: number) => toUnit(mm, unit.value);
const zoomPercent = computed(() => `${Math.round(zoom.value * 100)}%`);
const sheetTransform = computed(
  () => `translate(${panX.value}px, ${panY.value}px) scale(${zoom.value})`,
);
const canvasPhysicsTransform = computed(() =>
  `translate(${(canvasMotion.value.x / sheet.value.width) * 100}%, ${(canvasMotion.value.y / sheet.value.height) * 100}%) rotate(${canvasMotion.value.rotation}deg)`,
);

watch(sheet, (size) => {
  placements.value = placements.value.map((placement) => ({
    ...placement,
    ...clampPlacementPosition(placement, placement.x, placement.y, size),
  }));
  refreshPlanckSimulation();
});
watch(selectedPlacementId, (id) => {
  if (id !== null && planckSelectionLocked.value) {
    selectedPlacementId.value = null;
    return;
  }
  const selected = placements.value.find((placement) => placement.id === id);
  setPlanckFixedSticker(
    id,
    selected ? selected.x + selected.width / 2 : undefined,
    selected ? selected.y + selected.height / 2 : undefined,
    selected?.rotation,
  );
});
watch(nestingEngine, (engine) => {
  if (engine !== "planck") {
    stopPlanckSimulation();
    setPlanckCollisionDebug(false);
    physicsCollisionPolygons.value = [];
    canvasMotion.value = { rotation: 0, x: 0, y: 0 };
    return;
  }
  setPlanckCollisionDebug(showPlanckCollisions.value);
  void startPlanckSimulation(placements.value, false);
});
watch(showPlanckCollisions, setPlanckCollisionDebug);

onMounted(() => {
  window.addEventListener("keydown", handleKeyboard);
  window.addEventListener("keyup", handleKeyUp);
  window.addEventListener("blur", clearSpacePan);
  window.addEventListener("pointerdown", handleOutsidePointerDown, true);
});
onBeforeUnmount(() => {
  stopPlanckSimulation();
  setPlanckCollisionDebug(false);
  if (traceTimer !== null) window.clearTimeout(traceTimer);
  window.removeEventListener("keydown", handleKeyboard);
  window.removeEventListener("keyup", handleKeyUp);
  window.removeEventListener("blur", clearSpacePan);
  window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
});

function toUnit(mm: number, currentUnit: Unit) {
  return Number((mm / unitFactors[currentUnit]).toFixed(2));
}

function formatExportSize(mm: number, currentUnit: Unit) {
  const precision = currentUnit === "in" ? 4 : currentUnit === "cm" ? 3 : 2;
  return (mm / unitFactors[currentUnit]).toFixed(precision);
}

function pathFor(points: Point[]) {
  if (points.length === 0) return "";
  return `M ${points.map((point) => `${point.x.toFixed(3)} ${point.y.toFixed(3)}`).join(" L ")} Z`;
}

function svgPoints(points: Point[]) {
  return points.map((point) => `${point.x.toFixed(3)},${point.y.toFixed(3)}`).join(" ");
}

function artworkBounds(placement: Placement) {
  return {
    x: placement.x,
    y: placement.y,
    width: placement.width,
    height: placement.height,
  };
}

function placementBounds(placement: Placement) {
  const bounds = rotatedBounds(placement.width, placement.height, placement.rotation);
  return {
    x: placement.x + (placement.width - bounds.width) / 2,
    y: placement.y + (placement.height - bounds.height) / 2,
    ...bounds,
  };
}

function clampPlacementPosition(
  placement: Placement,
  x: number,
  y: number,
  size = sheet.value,
) {
  const bounds = placementContourOffsets(placement);
  const minX = -bounds.minX;
  const minY = -bounds.minY;
  const maxX = size.width - bounds.maxX;
  const maxY = size.height - bounds.maxY;
  return {
    x: maxX < minX ? (size.width - placement.width) / 2 : Math.max(minX, Math.min(maxX, x)),
    y: maxY < minY ? (size.height - placement.height) / 2 : Math.max(minY, Math.min(maxY, y)),
  };
}

function normalizeRotation(angle: number) {
  const normalized = ((angle % 360) + 360) % 360;
  return (Math.round(normalized * 10) / 10) % 360;
}

function rotatePoint(point: Point, centerX: number, centerY: number, angle: number): Point {
  const radians = (angle * Math.PI) / 180;
  const deltaX = point.x - centerX;
  const deltaY = point.y - centerY;
  return {
    x: centerX + deltaX * Math.cos(radians) - deltaY * Math.sin(radians),
    y: centerY + deltaX * Math.sin(radians) + deltaY * Math.cos(radians),
  };
}

function artworkTransformFor(placement: Placement) {
  if (placement.rotation === 0) return undefined;
  return `rotate(${placement.rotation} ${placement.x + placement.width / 2} ${placement.y + placement.height / 2})`;
}

function traceGeometry(placement: Placement, asset: StickerAsset) {
  if (!asset.trace) return null;
  const bounds = artworkBounds(placement);
  const scaleX = bounds.width / asset.naturalWidth / asset.sampleScale;
  const scaleY = bounds.height / asset.naturalHeight / asset.sampleScale;
  const tracePaths = asset.trace.paths?.length ? asset.trace.paths : [asset.trace.points];
  const scaled = tracePaths.map((path) => path.map((point) => ({
    x: point.x * scaleX,
    y: point.y * scaleY,
  })));
  return { cutlines: offsetPolygons(scaled, offset.value) };
}

function packingShapes(placement: Placement, asset: StickerAsset) {
  const geometry = traceGeometry(placement, asset);
  if (!geometry) return undefined;
  return geometry.cutlines.map((path) => path.map((point) => ({
    x: placement.flipX ? placement.width - point.x : point.x,
    y: placement.flipY ? placement.height - point.y : point.y,
  })));
}

function placementContourOffsets(placement: Placement) {
  const asset = assets.value.find((item) => item.id === placement.assetId);
  const shapes = asset ? packingShapes(placement, asset) : undefined;
  if (!shapes?.length) {
    const bounds = rotatedBounds(placement.width, placement.height, placement.rotation);
    return {
      minX: (placement.width - bounds.width) / 2,
      minY: (placement.height - bounds.height) / 2,
      maxX: (placement.width + bounds.width) / 2,
      maxY: (placement.height + bounds.height) / 2,
    };
  }

  const centerX = placement.width / 2;
  const centerY = placement.height / 2;
  const points = shapes.flatMap((shape) => shape.map((point) => rotatePoint(point, centerX, centerY, placement.rotation)));
  return {
    minX: Math.min(...points.map((point) => point.x)),
    minY: Math.min(...points.map((point) => point.y)),
    maxX: Math.max(...points.map((point) => point.x)),
    maxY: Math.max(...points.map((point) => point.y)),
  };
}

function rotateSheetPoint(point: Point, angle: number) {
  return rotatePoint(point, sheet.value.width / 2, sheet.value.height / 2, angle);
}

function placementFromDisplayedPosition(placement: Placement, x: number, y: number) {
  const localCenter = rotateSheetPoint(
    { x: x + placement.width / 2, y: y + placement.height / 2 },
    -canvasMotion.value.rotation,
  );
  return {
    ...placement,
    x: localCenter.x - placement.width / 2,
    y: localCenter.y - placement.height / 2,
  };
}

function findPlanckSpawnPlacement(placement: Placement, existing: Placement[]) {
  const contour = placementContourOffsets(placement);
  const existingBounds = existing.map((item) => {
    const itemContour = placementContourOffsets(item);
    return {
      x: item.x + itemContour.minX,
      y: item.y + itemContour.minY,
      width: itemContour.maxX - itemContour.minX,
      height: itemContour.maxY - itemContour.minY,
    };
  });
  const spawnZoneBottom = marginMm + Math.min(
    sheet.value.height - marginMm * 2,
    sheet.value.height * planckSpawnZoneRatio,
  );
  const minX = marginMm - contour.minX;
  const maxX = sheet.value.width - marginMm - contour.maxX;
  const minY = marginMm - contour.minY;
  const maxY = spawnZoneBottom - contour.maxY;
  if (maxX < minX || maxY < minY) return null;

  const reservedZones = getReservedZones();
  const step = 5;
  for (let y = minY; y <= maxY + 0.001; y += step) {
    for (let x = minX; x <= maxX + 0.001; x += step) {
      const candidate = placementFromDisplayedPosition(placement, x, y);
      const bounds = {
        x: candidate.x + contour.minX,
        y: candidate.y + contour.minY,
        width: contour.maxX - contour.minX,
        height: contour.maxY - contour.minY,
      };
      if (reservedZones.some((zone) => intersects(bounds, zone))) continue;
      if (existingBounds.some((item) => intersects(bounds, item))) continue;
      return candidate;
    }
  }
  return null;
}

function packingFootprintArea(placement: Placement) {
  const asset = assets.value.find((item) => item.id === placement.assetId);
  const shapes = asset ? packingShapes(placement, asset) : undefined;
  return shapes?.length
    ? shapes.reduce((total, shape) => total + polygonBoundsArea(shape), 0)
    : placement.width * placement.height;
}

function availablePackingArea() {
  const width = sheet.value.width - marginMm * 2;
  const height = sheet.value.height - marginMm * 2;
  let area = width * height;
  if (registrationEnabled.value) {
    const reservedCornerDepth = Math.max(0, reservedExtent.value - marginMm);
    area -= 4 * reservedCornerDepth ** 2;
  }
  return Math.max(0, area);
}

function estimateAdditionalCopies(source: Placement) {
  return estimateCopyCount(
    availablePackingArea(),
    placements.value.map(packingFootprintArea),
    packingFootprintArea(source),
  );
}

function getReservedZones(size = sheet.value) {
  if (!registrationEnabled.value || !registrationFits.value) return [];
  const extent = reservedExtent.value;
  return [
    { x: 0, y: 0, width: extent, height: extent },
    { x: size.width - extent, y: 0, width: extent, height: extent },
    { x: 0, y: size.height - extent, width: extent, height: extent },
    { x: size.width - extent, y: size.height - extent, width: extent, height: extent },
  ];
}

function intersects(
  first: { x: number; y: number; width: number; height: number },
  second: { x: number; y: number; width: number; height: number },
) {
  return (
    first.x < second.x + second.width &&
    first.x + first.width > second.x &&
    first.y < second.y + second.height &&
    first.y + first.height > second.y
  );
}

function findOpenSpot(
  width: number,
  height: number,
  existing: Placement[],
  rotation = 0,
): Point | null {
  const offsetClearance = offset.value;
  const zones = getReservedZones();
  const bounds = rotatedBounds(width, height, rotation);
  const step = Math.max(5, Math.min(12, Math.floor(Math.min(bounds.width, bounds.height) / 4)));
  for (
    let y = marginMm + offsetClearance;
    y + bounds.height + offsetClearance <= sheet.value.height - marginMm;
    y += step
  ) {
    for (
      let x = marginMm + offsetClearance;
      x + bounds.width + offsetClearance <= sheet.value.width - marginMm;
      x += step
    ) {
      const candidate = {
        x: x - offsetClearance,
        y: y - offsetClearance,
        width: bounds.width + offsetClearance * 2,
        height: bounds.height + offsetClearance * 2,
      };
      const blockedByObject = existing.some((item) => {
        const itemBounds = placementBounds(item);
        return intersects(candidate, {
          x: itemBounds.x - offsetClearance,
          y: itemBounds.y - offsetClearance,
          width: itemBounds.width + offsetClearance * 2,
          height: itemBounds.height + offsetClearance * 2,
        });
      });
      if (!blockedByObject && !zones.some((zone) => intersects(candidate, zone))) {
        return {
          x: x + (bounds.width - width) / 2,
          y: y + (bounds.height - height) / 2,
        };
      }
    }
  }
  return null;
}

function readAsDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === "string"
        ? resolve(reader.result)
        : reject(new Error(`Could not read ${file.name}.`));
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The image could not be decoded."));
    image.src = src;
  });
}

function extractTrace(image: HTMLImageElement, threshold: number) {
  const sampleScale = Math.min(1, 1200 / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * sampleScale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * sampleScale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Could not create an image canvas.");
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const imageData = context.getImageData(0, 0, canvas.width, canvas.height);
  const trace = traceAlpha(imageData.data, canvas.width, canvas.height, threshold);
  if (!trace) {
    return {
      trace: null,
      sampleScale,
      error: "No visible silhouette found at the global alpha threshold.",
    };
  }
  return {
    trace: { ...trace, sampleScale },
    sampleScale,
    error: undefined,
  };
}

async function addFiles(files: FileList | File[]) {
  if (busy.value || packing.value) return;
  const pngs = Array.from(files).filter((file) => file.type === "image/png");
  if (pngs.length === 0) {
    message.value = "Choose one or more PNG files.";
    return;
  }
  busy.value = true;
  try {
    const additions = await Promise.all(
      pngs.map(async (file): Promise<StickerAsset> => {
        try {
          const src = await readAsDataUrl(file);
          const image = await loadImage(src);
          const trace = extractTrace(image, traceThreshold.value);
          return {
            id: crypto.randomUUID(),
            name: file.name,
            src,
            naturalWidth: image.naturalWidth,
            naturalHeight: image.naturalHeight,
            ...trace,
          };
        } catch (error) {
          const detail = error instanceof Error ? error.message : "The file could not be read.";
          throw new Error(`Could not import "${file.name}": ${detail}`);
        }
      }),
    );
    await placeImportedAssets(additions);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Could not load the selected images.";
    message.value = "Import failed; see the error details.";
    showImportErrorDialog(detail, [], "Check that the file is a valid, readable PNG, then try importing it again.");
  } finally {
    busy.value = false;
  }
}

function defaultAssetSize(asset: StickerAsset) {
  const width = Math.min(50, sheet.value.width / 3);
  return { width, height: width * (asset.naturalHeight / asset.naturalWidth) };
}

function importedSizeLabel(asset: StickerAsset) {
  const size = defaultAssetSize(asset);
  return `${asset.name} — ${fieldValue(size.width)} × ${fieldValue(size.height)} ${unit.value}`;
}

function showImportErrorDialog(message: string, files: StickerAsset[], help: string) {
  importErrorMessage.value = message;
  importFailedFiles.value = files.map(importedSizeLabel);
  importErrorHelp.value = help;
  void nextTick(() => importErrorDialog.value?.showModal());
}

function closeImportErrorDialog() {
  importErrorDialog.value?.close();
}

function createAssetPlacement(
  asset: StickerAsset,
  size: { width: number; height: number },
): Placement {
  return {
    id: crypto.randomUUID(),
    assetId: asset.id,
    x: marginMm + offset.value,
    y: marginMm + offset.value,
    width: size.width,
    height: size.height,
    flipX: false,
    flipY: false,
    rotation: 0,
  };
}

async function placeImportedAssets(additions: StickerAsset[]) {
  const requested = additions.map((asset) => createAssetPlacement(asset, defaultAssetSize(asset)));
  const importedIds = new Set(additions.map((asset) => asset.id));
  assets.value = [...assets.value, ...additions];
  try {
    const result = await arrangeAdditions(requested);
    if (!result.placements || result.added.length === 0) {
      const detail = result.existingFit
        ? result.failureReason ?? "The nesting search could not find a position for any of the imported images."
        : "The nesting search could not place the imported images while preserving all existing stickers.";
      message.value = "Could not place the imported images; see the error details.";
      showImportErrorDialog(
        detail,
        additions,
        "Each import starts at 50 mm wide; its height follows the PNG's aspect ratio. Registration-mark reservations and the packer's heuristic search can rule out a placement even when gaps appear open. Try resizing the image, changing the sheet, or adjusting the reserved areas.",
      );
      return;
    }
    setPlacements(result.placements);
    selectedPlacementId.value = null;
    const placedAssets = new Set(result.added.map((placement) => placement.assetId));
    const failedAssets = additions.filter((asset) => !placedAssets.has(asset.id));
    const untraced = additions.filter((asset) => !asset.trace && placedAssets.has(asset.id)).length;
    message.value = failedAssets.length === 0
      ? `Placed ${result.added.length} imported ${result.added.length === 1 ? "image" : "images"} at 50 mm wide. Select one to resize it or edit its copy count in Copies.`
      : `Placed ${result.added.length} of ${requested.length} imported images; see the error details for those not placed.`;
    if (untraced > 0) {
      message.value += ` ${untraced} image${untraced === 1 ? " was" : "s were"} not traced.`;
    }
    if (failedAssets.length > 0) {
      showImportErrorDialog(
        "The nesting search could not find positions for these images.",
        failedAssets,
        result.failureReason ?? "Each import starts at 50 mm wide; its height follows the PNG's aspect ratio. Registration-mark reservations and the packer's heuristic search can rule out a placement even when gaps appear open. Try resizing the images, changing the sheet, or adjusting the reserved areas.",
      );
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : "The nesting search failed unexpectedly.";
    message.value = "Could not place the imported images; see the error details.";
    showImportErrorDialog(
      detail,
      additions,
      "Each import starts at 50 mm wide; its height follows the PNG's aspect ratio. Try resizing the images or changing the sheet and reserved areas.",
    );
  } finally {
    assets.value = assets.value.filter(
      (asset) => !importedIds.has(asset.id) || placements.value.some((placement) => placement.assetId === asset.id),
    );
  }
}

function handleFileChange(event: Event) {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  if (input.files) void addFiles(input.files);
  input.value = "";
}

function handleDrop(event: DragEvent) {
  if (event.dataTransfer) void addFiles(event.dataTransfer.files);
}

function updateAsset(id: string, patch: Partial<StickerAsset>) {
  assets.value = assets.value.map((asset) => (asset.id === id ? { ...asset, ...patch } : asset));
}

function copyPlacements(source = placements.value) {
  return source.map((placement) => ({ ...placement }));
}

function placementsMatch(first: Placement[], second: Placement[]) {
  return first.length === second.length && first.every((placement, index) => {
    const other = second[index];
    return placement.id === other.id
      && placement.assetId === other.assetId
      && placement.x === other.x
      && placement.y === other.y
      && placement.width === other.width
      && placement.height === other.height
      && placement.flipX === other.flipX
      && placement.flipY === other.flipY
      && placement.rotation === other.rotation;
  });
}

function pushUndoSnapshot(snapshot: Placement[]) {
  undoHistory.value = [...undoHistory.value, copyPlacements(snapshot)].slice(-maxHistoryEntries);
  redoHistory.value = [];
}

function setPlacements(next: Placement[], recordUndo = true) {
  if (placementsMatch(placements.value, next)) return;
  if (recordUndo) pushUndoSnapshot(placements.value);
  placements.value = next;
}

function undo() {
  const previous = undoHistory.value.at(-1);
  if (!previous) return;
  redoHistory.value = [...redoHistory.value, copyPlacements(placements.value)];
  undoHistory.value = undoHistory.value.slice(0, -1);
  placements.value = copyPlacements(previous);
}

function redo() {
  const next = redoHistory.value.at(-1);
  if (!next) return;
  undoHistory.value = [...undoHistory.value, copyPlacements(placements.value)].slice(-maxHistoryEntries);
  redoHistory.value = redoHistory.value.slice(0, -1);
  placements.value = copyPlacements(next);
}

function scheduleTraceAll() {
  if (assets.value.length === 0) return;
  if (traceTimer !== null) window.clearTimeout(traceTimer);
  traceTimer = window.setTimeout(() => {
    traceTimer = null;
    if (busy.value) {
      scheduleTraceAll();
      return;
    }
    void traceAll();
  }, 250);
}

async function traceAll() {
  if (traceTimer !== null) {
    window.clearTimeout(traceTimer);
    traceTimer = null;
  }
  if (busy.value) return;
  if (assets.value.length === 0) {
    traceThresholdDirty.value = false;
    return;
  }
  const assetsToTrace = [...assets.value];
  traceThresholdDirty.value = true;
  busy.value = true;
  message.value = `Tracing ${assetsToTrace.length} images with the global alpha threshold…`;
  let failedCount = 0;
  try {
    for (const asset of assetsToTrace) {
      try {
        const image = await loadImage(asset.src);
        const result = extractTrace(image, traceThreshold.value);
        updateAsset(asset.id, result);
        if (!result.trace) failedCount += 1;
      } catch (error) {
        failedCount += 1;
        updateAsset(asset.id, {
          trace: null,
          error: error instanceof Error ? error.message : `Could not trace ${asset.name}.`,
        });
      }
    }
    message.value = failedCount > 0
      ? `${failedCount} of ${assetsToTrace.length} images could not be traced. Adjust the global alpha threshold and retry.`
      : `Traced all ${assetsToTrace.length} images with the global alpha threshold.`;
  } finally {
    busy.value = false;
    traceThresholdDirty.value = false;
  }
}

function setTraceThreshold(values: number[] | undefined) {
  if (!values?.length) return;
  if (traceThreshold.value === values[0]) return;
  traceThreshold.value = values[0];
  if (assets.value.length > 0) traceThresholdDirty.value = true;
  scheduleTraceAll();
}

function updatePlacement(id: string, patch: Partial<Placement>, recordUndo = true) {
  const source = placements.value.find((placement) => placement.id === id);
  if (!source) return;
  const width = patch.width ?? source.width;
  const height = patch.height ?? source.height;
  const sizeChanged = width !== source.width || height !== source.height;
  const flipXChanged = patch.flipX !== undefined && patch.flipX !== source.flipX;
  const flipYChanged = patch.flipY !== undefined && patch.flipY !== source.flipY;
  const sharedShapeChanged = sizeChanged || flipXChanged || flipYChanged;
  const shapeChanged = sharedShapeChanged;
  const next = placements.value.map((placement) => {
    if (placement.id === id) {
      const updated = { ...placement, ...patch };
      const position = clampPlacementPosition(updated, updated.x, updated.y);
      return { ...updated, ...position };
    }
    if (sharedShapeChanged && placement.assetId === source.assetId) {
      const resized = {
        ...placement,
        ...(sizeChanged ? { width, height } : {}),
        ...(flipXChanged ? { flipX: patch.flipX } : {}),
        ...(flipYChanged ? { flipY: patch.flipY } : {}),
      };
      if (!sizeChanged) return resized;
      const position = clampPlacementPosition(
        resized,
        placement.x + (placement.width - width) / 2,
        placement.y + (placement.height - height) / 2,
      );
      return { ...resized, ...position };
    }
    return placement;
  });
  setPlacements(next, recordUndo);
  if (id === selectedPlacementId.value) {
    const updated = next.find((placement) => placement.id === id);
    if (updated) setPlanckFixedSticker(id, updated.x + updated.width / 2, updated.y + updated.height / 2, updated.rotation);
  }
  if (shapeChanged && gesture.value?.kind !== "resize") refreshPlanckSimulation();
}

function setSelectedDimension(dimension: "width" | "height", value: string | number) {
  if (!selectedPlacement.value) return;
  const size = Number(value) * unitFactors[unit.value];
  if (!Number.isFinite(size) || size <= 0) return;
  const placement = selectedPlacement.value;
  if (dimension === "width") {
    updatePlacement(placement.id, {
      width: size,
      height: aspectLocked.value ? (size / placement.width) * placement.height : placement.height,
    });
  } else {
    updatePlacement(placement.id, {
      height: size,
      width: aspectLocked.value ? (size / placement.height) * placement.width : placement.width,
    });
  }
}

function setSelectedRotation(value: string | number) {
  const placement = selectedPlacement.value;
  const angle = Number(value);
  if (!placement || !Number.isFinite(angle)) return;
  updatePlacement(placement.id, { rotation: normalizeRotation(angle) });
}

function setMeasurement(value: string | number, setter: (next: number) => void) {
  const number = Number(value);
  if (Number.isFinite(number) && number >= 0) {
    setter(number * unitFactors[unit.value]);
  }
}

function setOffset(value: string | number) {
  setMeasurement(value, (next) => (offset.value = next));
}

function setBoundedMeasurement(
  event: Event,
  minMm: number,
  maxMm: number,
  currentMm: number,
  setter: (value: number) => void,
) {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  const entered = input.value.trim();
  const number = Number(entered);
  if (!entered || !Number.isFinite(number)) {
    input.value = String(fieldValue(currentMm));
    return;
  }
  const next = Math.max(minMm, Math.min(maxMm, number * unitFactors[unit.value]));
  setter(next);
  input.value = String(fieldValue(next));
}

function setRegistrationLength(event: Event) {
  setBoundedMeasurement(event, 5, 20, registrationLength.value, (next) => (registrationLength.value = next));
}

function setRegistrationInset(event: Event) {
  setBoundedMeasurement(event, 10, 84, registrationInset.value, (next) => (registrationInset.value = next));
}

function setNestRotations(event: Event) {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  const entered = input.value.trim();
  const number = Number(entered);
  if (!entered || !Number.isFinite(number)) {
    input.value = String(svgnestRotations.value);
    return;
  }
  const next = Math.max(1, Math.min(360, Math.round(number)));
  svgnestRotations.value = next;
  input.value = String(next);
}

function setNestCurveTolerance(event: Event) {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  const entered = input.value.trim();
  const number = Number(entered);
  if (!entered || !Number.isFinite(number)) {
    input.value = String(svgnestCurveTolerance.value);
    return;
  }
  const next = Number(Math.max(0.01, Math.min(10, number)).toFixed(2));
  svgnestCurveTolerance.value = next;
  input.value = String(next);
}

function updateRegistrationEnabled(value: boolean) {
  registrationEnabled.value = value;
}

function updateNestExploreConcave(value: boolean) {
  svgnestExploreConcave.value = value;
}

function resizeHandles(placement: Placement) {
  return [
    { key: "nw" as const, x: placement.x, y: placement.y },
    { key: "n" as const, x: placement.x + placement.width / 2, y: placement.y },
    { key: "ne" as const, x: placement.x + placement.width, y: placement.y },
    { key: "e" as const, x: placement.x + placement.width, y: placement.y + placement.height / 2 },
    { key: "se" as const, x: placement.x + placement.width, y: placement.y + placement.height },
    { key: "s" as const, x: placement.x + placement.width / 2, y: placement.y + placement.height },
    { key: "sw" as const, x: placement.x, y: placement.y + placement.height },
    { key: "w" as const, x: placement.x, y: placement.y + placement.height / 2 },
  ];
}

function rotationHandlePosition(placement: Placement) {
  const below = placement.y < 14;
  return {
    x: placement.x + placement.width / 2,
    y: placement.y + (below ? 12 : -12),
    connectorY: placement.y + (below ? 9 : -9),
  };
}

function registrationMarkPath(zone: { x: number; y: number }, index: number) {
  const right = index === 1 || index === 3;
  const bottom = index >= 2;
  const startX = right
    ? zone.x + reservedExtent.value - registrationInset.value
    : zone.x + registrationInset.value;
  const startY = bottom
    ? zone.y + reservedExtent.value - registrationInset.value
    : zone.y + registrationInset.value;
  const horizontal = right ? -registrationLength.value : registrationLength.value;
  const vertical = bottom ? -registrationLength.value : registrationLength.value;
  return `M ${startX + horizontal} ${startY} H ${startX} V ${startY + vertical}`;
}

function transformFor(placement: Placement) {
  if (!placement.flipX && !placement.flipY) return undefined;
  const x = placement.flipX ? -1 : 1;
  const y = placement.flipY ? -1 : 1;
  const translateX = placement.flipX ? placement.x * 2 + placement.width : 0;
  const translateY = placement.flipY ? placement.y * 2 + placement.height : 0;
  return `translate(${translateX} ${translateY}) scale(${x} ${y})`;
}

function canvasPoint(event: PointerEvent): Point | null {
  const element = sheetSvg.value;
  if (!element) return null;
  const screenMatrix = element.getScreenCTM();
  if (screenMatrix) {
    const point = element.createSVGPoint();
    point.x = event.clientX;
    point.y = event.clientY;
    const localPoint = point.matrixTransform(screenMatrix.inverse());
    return { x: localPoint.x, y: localPoint.y };
  }
  const bounds = element.getBoundingClientRect();
  if (bounds.width === 0 || bounds.height === 0) return null;
  return {
    x: ((event.clientX - bounds.left) / bounds.width) * sheet.value.width,
    y: ((event.clientY - bounds.top) / bounds.height) * sheet.value.height,
  };
}

function capturePointer(event: PointerEvent) {
  sheetSvg.value?.setPointerCapture(event.pointerId);
}

function startPan(event: PointerEvent) {
  event.preventDefault();
  gesture.value = {
    kind: "pan",
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    panX: panX.value,
    panY: panY.value,
  };
  capturePointer(event);
}

function handleCanvasPointerDown(event: PointerEvent) {
  if (planckSelectionLocked.value) return;
  if (spaceDown.value || event.button === 1) {
    startPan(event);
    return;
  }
  if (event.button === 0 && event.target === sheetSvg.value) clearSelection();
}

function setZoomAround(clientX: number, clientY: number, nextZoom: number) {
  const element = sheetSvg.value;
  if (!element) return;
  const boundedZoom = Math.max(minZoom, Math.min(maxZoom, nextZoom));
  const bounds = element.getBoundingClientRect();
  const centerX = bounds.left + bounds.width / 2 - panX.value;
  const centerY = bounds.top + bounds.height / 2 - panY.value;
  const relativeZoom = boundedZoom / zoom.value;
  panX.value = clientX - centerX - (clientX - centerX - panX.value) * relativeZoom;
  panY.value = clientY - centerY - (clientY - centerY - panY.value) * relativeZoom;
  zoom.value = boundedZoom;
}

function zoomAtPointer(event: WheelEvent) {
  if (event.deltaY === 0) return;
  const nextZoom = zoom.value * Math.exp(-event.deltaY * 0.0015);
  setZoomAround(event.clientX, event.clientY, nextZoom);
}

function zoomBy(factor: number) {
  const bounds = sheetSvg.value?.getBoundingClientRect();
  if (!bounds) return;
  setZoomAround(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2, zoom.value * factor);
}

function resetView() {
  zoom.value = 1;
  panX.value = 0;
  panY.value = 0;
}

function startMove(event: PointerEvent, placement: Placement) {
  if (planckSelectionLocked.value) return;
  if (spaceDown.value || event.button === 1) {
    startPan(event);
    return;
  }
  if (event.button !== 0) return;
  const point = canvasPoint(event);
  if (!point) return;
  selectedPlacementId.value = placement.id;
  gesturePlacementSnapshot.value = copyPlacements();
  gesture.value = {
    kind: "move",
    id: placement.id,
    pointerId: event.pointerId,
    offsetX: point.x - placement.x,
    offsetY: point.y - placement.y,
  };
  capturePointer(event);
}

function startResize(event: PointerEvent, placement: Placement, handle: ResizeHandle) {
  if (planckSelectionLocked.value) return;
  if (spaceDown.value) {
    startPan(event);
    return;
  }
  if (event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  const point = canvasPoint(event);
  if (!point) return;
  const centerX = placement.x + placement.width / 2;
  const centerY = placement.y + placement.height / 2;
  const localPoint = rotatePoint(point, centerX, centerY, -placement.rotation);
  selectedPlacementId.value = placement.id;
  gesturePlacementSnapshot.value = copyPlacements();
  gesture.value = {
    kind: "resize",
    id: placement.id,
    pointerId: event.pointerId,
    handle,
    x: placement.x,
    y: placement.y,
    startX: localPoint.x,
    startY: localPoint.y,
    width: placement.width,
    height: placement.height,
    aspect: placement.width / placement.height,
    aspectLocked: aspectLocked.value,
    centerX,
    centerY,
    rotation: placement.rotation,
  };
  capturePointer(event);
}

function startRotate(event: PointerEvent, placement: Placement) {
  if (planckSelectionLocked.value) return;
  if (spaceDown.value || event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  const point = canvasPoint(event);
  if (!point) return;
  const centerX = placement.x + placement.width / 2;
  const centerY = placement.y + placement.height / 2;
  selectedPlacementId.value = placement.id;
  gesturePlacementSnapshot.value = copyPlacements();
  gesture.value = {
    kind: "rotate",
    id: placement.id,
    pointerId: event.pointerId,
    centerX,
    centerY,
    startPointerAngle: Math.atan2(point.y - centerY, point.x - centerX) * (180 / Math.PI),
    startRotation: placement.rotation,
  };
  capturePointer(event);
}

function moveGesture(event: PointerEvent) {
  const active = gesture.value;
  if (!active || active.pointerId !== event.pointerId) return;
  if (active.kind === "pan") {
    panX.value = active.panX + event.clientX - active.startX;
    panY.value = active.panY + event.clientY - active.startY;
    return;
  }
  const point = canvasPoint(event);
  if (!point) return;
  if (active.kind === "move") {
    const placement = placements.value.find((item) => item.id === active.id);
    if (!placement) return;
    const position = clampPlacementPosition(
      placement,
      point.x - active.offsetX,
      point.y - active.offsetY,
    );
    updatePlacement(active.id, {
      ...position,
    }, false);
    return;
  }
  if (active.kind === "rotate") {
    const pointerAngle = Math.atan2(point.y - active.centerY, point.x - active.centerX) * (180 / Math.PI);
    const delta = ((pointerAngle - active.startPointerAngle + 540) % 360) - 180;
    updatePlacement(active.id, {
      rotation: normalizeRotation(active.startRotation + delta),
    }, false);
    return;
  }

  const movingLeft = active.handle.includes("w");
  const movingRight = active.handle.includes("e");
  const movingTop = active.handle.includes("n");
  const movingBottom = active.handle.includes("s");
  const localPoint = rotatePoint(point, active.centerX, active.centerY, -active.rotation);
  const deltaX = localPoint.x - active.startX;
  const deltaY = localPoint.y - active.startY;
  const placement = placements.value.find((item) => item.id === active.id);
  if (!placement) return;
  const right = active.x + active.width;
  const bottom = active.y + active.height;
  let width = active.width;
  let height = active.height;
  let x = active.x;
  let y = active.y;

  if (active.aspectLocked) {
    const horizontalAnchor = movingLeft ? right : movingRight ? active.x : active.x + active.width / 2;
    const verticalAnchor = movingTop ? bottom : movingBottom ? active.y : active.y + active.height / 2;
    const maxWidth = movingLeft
      ? right
      : movingRight
        ? sheet.value.width - active.x
        : Math.min(horizontalAnchor, sheet.value.width - horizontalAnchor) * 2;
    const maxHeight = movingTop
      ? bottom
      : movingBottom
        ? sheet.value.height - active.y
        : Math.min(verticalAnchor, sheet.value.height - verticalAnchor) * 2;
    const maxRatioWidth = Math.min(maxWidth, maxHeight * active.aspect);
    const widthFromX = active.width + (movingLeft ? -deltaX : deltaX);
    const widthFromY = (active.height + (movingTop ? -deltaY : deltaY)) * active.aspect;
    const isCorner = (movingLeft || movingRight) && (movingTop || movingBottom);
    const requestedWidth = isCorner
      ? Math.abs(deltaX) > Math.abs(deltaY * active.aspect) ? widthFromX : widthFromY
      : movingLeft || movingRight
        ? widthFromX
        : widthFromY;
    const minRatioWidth = Math.min(Math.max(8, 8 * active.aspect), maxRatioWidth);
    width = Math.max(minRatioWidth, Math.min(maxRatioWidth, requestedWidth));
    height = width / active.aspect;
    x = movingLeft ? right - width : movingRight ? active.x : horizontalAnchor - width / 2;
    y = movingTop ? bottom - height : movingBottom ? active.y : verticalAnchor - height / 2;
  } else {
    if (movingLeft) {
      x = Math.max(0, Math.min(right - 8, localPoint.x));
      width = right - x;
    } else if (movingRight) {
      width = Math.max(8, Math.min(sheet.value.width - active.x, localPoint.x - active.x));
    }
    if (movingTop) {
      y = Math.max(0, Math.min(bottom - 8, localPoint.y));
      height = bottom - y;
    } else if (movingBottom) {
      height = Math.max(8, Math.min(sheet.value.height - active.y, localPoint.y - active.y));
    }
  }

  const position = clampPlacementPosition({ ...placement, width, height }, x, y);
  updatePlacement(active.id, { ...position, width, height }, false);
}

function finishGesture(event: PointerEvent) {
  if (gesture.value?.pointerId !== event.pointerId) return;
  const finishedKind = gesture.value.kind;
  if (gesturePlacementSnapshot.value) {
    if (!placementsMatch(gesturePlacementSnapshot.value, placements.value)) {
      pushUndoSnapshot(gesturePlacementSnapshot.value);
    }
    gesturePlacementSnapshot.value = null;
  }
  gesture.value = null;
  if (finishedKind === "resize") refreshPlanckSimulation();
}

function clearSelection() {
  selectedPlacementId.value = null;
}

function handleKeyUp(event: KeyboardEvent) {
  if (event.code === "Space") spaceDown.value = false;
}

function clearSpacePan() {
  spaceDown.value = false;
}

function createPlacementCopy(source: Placement) {
  if (!assets.value.some((asset) => asset.id === source.assetId)) return null;
  return {
    ...source,
    id: crypto.randomUUID(),
  };
}

function packingSettingsKey(options: PackingOptions) {
  return JSON.stringify({
    paper: paper.value,
    orientation: orientation.value,
    sheetWidth: sheet.value.width,
    sheetHeight: sheet.value.height,
    offset: offset.value,
    traceThreshold: traceThreshold.value,
    registrationEnabled: registrationEnabled.value,
    registrationInset: registrationInset.value,
    registrationLength: registrationLength.value,
    svgnestRotations: svgnestRotations.value,
    svgnestExploreConcave: svgnestExploreConcave.value,
    svgnestCurveTolerance: svgnestCurveTolerance.value,
    options,
  });
}

function planckItemsFor(items: Placement[]) {
  return items.map((placement) => {
    const asset = assets.value.find((item) => item.id === placement.assetId);
    const tracedShapes = asset ? packingShapes(placement, asset) : undefined;
    // Planck only needs a conservative collision proxy. One convex hull per
    // traced blob avoids decomposing every cutline into many fixtures while
    // keeping disconnected blobs separate.
    const physicsShapes = tracedShapes
      ?.map((shape) => convexHull(shape))
      .filter((shape) => shape.length >= 3);
    return {
      id: placement.id,
      width: placement.width,
      height: placement.height,
      rotation: placement.rotation,
      centerX: placement.x + placement.width / 2,
      centerY: placement.y + placement.height / 2,
      shapes: physicsShapes?.length ? physicsShapes : undefined,
    };
  });
}

function startPlanckSimulation(items: Placement[], runSequence: boolean) {
  if (runSequence) {
    const existingSequence = restartPlanckSequence();
    if (existingSequence) return existingSequence;
  }
  const options: PackingOptions = {
    sheetWidth: sheet.value.width,
    sheetHeight: sheet.value.height,
    margin: marginMm,
    registrationEnabled: registrationEnabled.value,
    registrationInset: registrationInset.value,
    registrationLength: registrationLength.value,
    registrationSafety: 4,
  };
  const initialContainerRotation = canvasMotion.value.rotation;
  canvasMotion.value = { rotation: initialContainerRotation, x: 0, y: 0 };
  let lastPublishedState: Array<{ id: string; centerX: number; centerY: number; rotation: number }> | null = null;
  let lastPlacementUpdateAt = -Infinity;
  return packWithPlanck(planckItemsFor(items), {
    ...options,
    fixedId: packing.value ? null : selectedPlacementId.value,
    runSequence,
    initialContainerRotation,
    onFrame: (state, motion, collisionPolygons, frameTime) => {
      if (motion.rotation !== canvasMotion.value.rotation || motion.x !== canvasMotion.value.x || motion.y !== canvasMotion.value.y) {
        canvasMotion.value = motion;
      }
      if (collisionPolygons !== physicsCollisionPolygons.value) {
        physicsCollisionPolygons.value = collisionPolygons;
      }
      if (state === lastPublishedState) return;
      if (frameTime - lastPlacementUpdateAt < 1000 / 30) return;
      lastPlacementUpdateAt = frameTime;
      lastPublishedState = state;
      const positions = new Map(state.map((item) => [item.id, item]));
      const currentPlacements = placements.value;
      placements.value = currentPlacements.map((placement) => {
        const result = positions.get(placement.id);
        if (!result) return placement;
        return {
          ...placement,
          x: result.centerX - placement.width / 2,
          y: result.centerY - placement.height / 2,
          rotation: result.rotation,
        };
      });
    },
  });
}

function refreshPlanckSimulation() {
  if (nestingEngine.value !== "planck" || packing.value) return;
  void startPlanckSimulation(placements.value, false);
}

async function arrangePlacements(items: Placement[]) {
  if (packing.value) throw new Error("A nesting operation is already in progress.");
  const options: PackingOptions = {
    sheetWidth: sheet.value.width,
    sheetHeight: sheet.value.height,
    margin: marginMm,
    registrationEnabled: registrationEnabled.value,
    registrationInset: registrationInset.value,
    registrationLength: registrationLength.value,
    registrationSafety: 4,
    rotations: svgnestRotations.value,
    exploreConcave: svgnestExploreConcave.value,
    curveTolerance: svgnestCurveTolerance.value,
  };
  const packingItems = items.map((placement) => {
    const asset = assets.value.find((item) => item.id === placement.assetId);
    const shapes = asset ? packingShapes(placement, asset) : undefined;
    return {
      id: placement.id,
      width: placement.width,
      height: placement.height,
      rotation: placement.rotation,
      shape: shapes?.length === 1 ? shapes[0] : shapes?.length ? convexHull(shapes.flat()) : undefined,
      shapes,
    };
  });
  const placementsAtStart = copyPlacements(placements.value);
  const settingsAtStart = packingSettingsKey(options);
  packing.value = true;
  nestingCount.value = items.length;
  message.value = nestingEngine.value === "planck"
    ? "Planck simulation: rotating and shaking the sheet…"
    : `Nesting ${items.length} placements…`;
  try {
    if (nestingEngine.value === "planck") {
      const original = copyPlacements(placements.value);
      pushUndoSnapshot(original);
      const packed = await startPlanckSimulation(items, true);
      const packedById = new Map(packed.placed.map((item) => [item.id, item] as const));
      const arranged = items.map((placement) => {
        const result = packedById.get(placement.id);
        return result ? {
          ...placement,
          x: result.centerX - placement.width / 2,
          y: result.centerY - placement.height / 2,
          rotation: result.rotation,
        } : placement;
      });
      return { placements: arranged, placedIds: new Set(items.map((placement) => placement.id)), failed: packed.failed };
    }
    const packed = await packWithSvgNest(packingItems, options);
    if (
      !placementsMatch(placementsAtStart, placements.value) ||
      settingsAtStart !== packingSettingsKey(options)
    ) {
      throw new Error("The sheet changed while nesting. No packing results were applied; please retry.");
    }
    const packedById = new Map(packed.placed.map((item) => [item.id, item] as const));
    const placedIds = new Set(packedById.keys());
    const arranged = items.map((placement) => {
      const result = packedById.get(placement.id);
      if (!result) return placement;
      return {
        ...placement,
        x: result.centerX - placement.width / 2,
        y: result.centerY - placement.height / 2,
        rotation: result.rotation,
      };
    });
    return { placements: arranged, placedIds, failed: packed.failed };
  } finally {
    packing.value = false;
  }
}

async function arrangeAdditions(additions: Placement[]): Promise<{
  placements: Placement[] | null;
  added: Placement[];
  existingFit: boolean;
  failureReason?: string;
}> {
  const originals = placements.value;
  selectedPlacementId.value = null;
  if (nestingEngine.value === "planck") {
    const wasPacking = packing.value;
    packing.value = true;
    nestingCount.value = additions.length;
    message.value = `Adding ${additions.length} ${additions.length === 1 ? "sticker" : "stickers"} sequentially…`;
    try {
      const additionsAtTop: Placement[] = [];
      let spawnCheckPlacements = [...originals];
      for (const placement of additions) {
        if (additionsAtTop.length > 0) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, planckSpawnDelayMs));
          spawnCheckPlacements = placements.value;
        }
        const spawned = findPlanckSpawnPlacement(placement, spawnCheckPlacements);
        if (!spawned) break;
        additionsAtTop.push(spawned);
        spawnCheckPlacements = [...spawnCheckPlacements, spawned];
        setPlacements(spawnCheckPlacements);
        syncCopyCountDraft(spawned.assetId);
        addPlanckSticker(planckItemsFor([spawned])[0]);
      }
      if (additionsAtTop.length === 0) {
        return {
          placements: null,
          added: [],
          existingFit: true,
          failureReason: "There is no room in the top drop zone for this sticker.",
        };
      }
      const failureReason = additionsAtTop.length < additions.length
        ? `Only ${additionsAtTop.length} of ${additions.length} sticker${additions.length === 1 ? "" : "s"} fit in the top drop zone; ${additions.length - additionsAtTop.length} could not be added because there was no space available.`
        : undefined;
      return { placements: placements.value, added: additionsAtTop, existingFit: true, failureReason };
    } finally {
      packing.value = wasPacking;
    }
  }
  const arrangement = await arrangePlacements([...originals, ...additions]);
  const existingFit = originals.every((placement) => arrangement.placedIds.has(placement.id));
  const placedCopies = additions.filter((copy) => arrangement.placedIds.has(copy.id));
  if (!existingFit || placedCopies.length === 0) {
    return { placements: null, added: [], existingFit };
  }
  return {
    placements: arrangement.placements.filter((placement) => arrangement.placedIds.has(placement.id)),
    added: placedCopies,
    existingFit: true,
  };
}

async function arrangeCopies(source: Placement, count: number) {
  const additions: Placement[] = [];
  for (let index = 0; index < count; index += 1) {
    const copy = createPlacementCopy(source);
    if (!copy) throw new Error("Could not create copies because the source image is no longer available.");
    additions.push(copy);
  }
  return arrangeAdditions(additions);
}

async function pastePlacement(source: Placement | null) {
  if (!source || packing.value) return false;
  if (!allImagesTraced.value) {
    showPackingErrorDialog("Cannot add a copy", "Trace all images before pasting or duplicating.");
    return false;
  }
  let result: Awaited<ReturnType<typeof arrangeCopies>>;
  try {
    result = await arrangeCopies(source, 1);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "The nesting search failed unexpectedly.";
    showPackingErrorDialog("Could not add a copy", detail);
    return false;
  }
  if (!result.placements || result.added.length === 0) {
    showPackingErrorDialog("Could not add a copy", result.failureReason ?? explainPackingFailure(result.existingFit));
    return false;
  }
  setPlacements(result.placements);
  syncCopyCountDraft(source.assetId);
  selectedPlacementId.value = null;
  return true;
}

function duplicateSelected() {
  void pastePlacement(selectedPlacement.value);
}

function openDuplicateDialog() {
  if (!selectedPlacement.value) return;
  duplicateCount.value = 1;
  closeContextMenu();
  duplicateDialog.value?.showModal();
}

function closeDuplicateDialog() {
  duplicateDialog.value?.close();
}

async function confirmDuplicateCopies() {
  const source = selectedPlacement.value;
  if (!source || !Number.isInteger(duplicateCount.value) || duplicateCount.value < 1 || duplicateCount.value > 999) {
    return;
  }
  if (packing.value) return;
  if (!allImagesTraced.value) {
    closeDuplicateDialog();
    showPackingErrorDialog("Cannot duplicate", "Trace all images before duplicating.");
    return;
  }
  let result: Awaited<ReturnType<typeof arrangeCopies>>;
  closeDuplicateDialog();
  try {
    result = await arrangeCopies(source, duplicateCount.value);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "The nesting search failed unexpectedly.";
    showPackingErrorDialog("Could not duplicate", detail);
    return;
  }
  if (result.placements && result.added.length > 0) {
    setPlacements(result.placements);
    syncCopyCountDraft(source.assetId);
    selectedPlacementId.value = null;
  }
  const added = result.added.length;
  if (added === duplicateCount.value) {
    message.value = `Added ${added} ${added === 1 ? "copy" : "copies"}.`;
    return;
  }
  const detail = added > 0
    ? `Added ${added} of ${duplicateCount.value} requested copies. ${result.failureReason ?? explainPackingFailure(result.existingFit)}`
    : result.failureReason ?? explainPackingFailure(result.existingFit);
  showPackingErrorDialog(added > 0 ? "Only some copies fit" : "Could not duplicate", detail);
}

async function fillRemainingSpace() {
  const source = selectedPlacement.value;
  if (!source || packing.value) return;
  if (!allImagesTraced.value) {
    closeContextMenu();
    showPackingErrorDialog("Cannot fill remaining space", "Trace all images before filling remaining space.");
    return;
  }
  const maxCopies = estimateAdditionalCopies(source);
  closeContextMenu();
  const retryLimit = Math.min(5, maxCopies - 1);
  let attemptsMade = 0;
  let result: Awaited<ReturnType<typeof arrangeCopies>> | null = null;
  try {
    for (let retry = 0; retry <= retryLimit; retry += 1) {
      attemptsMade += 1;
      result = await arrangeCopies(source, maxCopies - retry);
      if (result.added.length > 0) break;
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : "The nesting search failed unexpectedly.";
    showPackingErrorDialog("Could not fill remaining space", detail);
    return;
  }
  if (result?.placements && result.added.length > 0) {
    setPlacements(result.placements);
    syncCopyCountDraft(source.assetId);
    selectedPlacementId.value = null;
    const retryMessage = attemptsMade > 1
      ? ` after ${attemptsMade - 1} ${attemptsMade === 2 ? "retry" : "retries"}`
      : "";
    message.value = `Filled the remaining space with ${result.added.length} ${result.added.length === 1 ? "copy" : "copies"}${retryMessage}.`;
    if (result.failureReason) {
      showPackingErrorDialog("Only some stickers fit", result.failureReason);
    }
    return;
  }
  const reduction = attemptsMade - 1;
  const attemptLabel = `${attemptsMade} ${attemptsMade === 1 ? "attempt" : "attempts"}`;
  const errorMessage = result?.existingFit === false
    ? `The packer could not preserve all existing stickers after ${attemptLabel}.`
    : result?.failureReason
      ? `${result.failureReason} Tried ${attemptLabel}.`
      : `The packer could not add any copies after ${attemptLabel}${reduction > 0
      ? `, trying batches up to ${reduction} ${reduction === 1 ? "copy" : "copies"} smaller`
      : ""}.`;
  showPackingErrorDialog("Could not fill remaining space", errorMessage);
}

function explainPackingFailure(existingFit: boolean) {
  const placementIssue = existingFit
    ? "The nesting search could not find a position for the requested copies."
    : "The nesting search could not preserve all existing stickers while placing the requested copies.";
  return `${placementIssue} The packer is heuristic, so visible gaps may not yield a valid fit. Try fewer copies, resizing stickers, choosing a larger sheet, or adjusting registration-mark reservations.`;
}

function showPackingErrorDialog(title: string, detail: string) {
  packingErrorTitle.value = title;
  packingErrorMessage.value = detail;
  message.value = detail;
  void nextTick(() => packingErrorDialog.value?.showModal());
}

function closePackingErrorDialog() {
  packingErrorDialog.value?.close();
}

function openContextMenu(event: MouseEvent, placement: Placement) {
  if (planckSelectionLocked.value) return;
  event.preventDefault();
  selectedPlacementId.value = placement.id;
  activeSubmenu.value = null;
  const menuWidth = 196;
  const menuHeight = 230;
  contextMenu.value = {
    x: Math.max(8, Math.min(event.clientX, window.innerWidth - menuWidth - 8)),
    y: Math.max(8, Math.min(event.clientY, window.innerHeight - menuHeight - 8)),
  };
  void nextTick(() => contextMenuElement.value?.focus());
}

function closeContextMenu() {
  contextMenu.value = null;
  activeSubmenu.value = null;
}

function leaveSubmenu(event: FocusEvent | PointerEvent, submenu: ContextSubmenu) {
  const current = event.currentTarget;
  const next = event.relatedTarget;
  if (current instanceof Element && next instanceof Node && current.contains(next)) return;
  if (activeSubmenu.value === submenu) activeSubmenu.value = null;
}

function handleOutsidePointerDown(event: PointerEvent) {
  if (event.target instanceof Element && event.target.closest(".context-menu")) return;
  closeContextMenu();
}

function mirrorSelected(axis: "horizontal" | "vertical") {
  const placement = selectedPlacement.value;
  if (!placement) return;
  updatePlacement(placement.id, axis === "horizontal"
    ? { flipX: !placement.flipX }
    : { flipY: !placement.flipY });
  closeContextMenu();
}

function rotateSelected(amount: -90 | 90) {
  const placement = selectedPlacement.value;
  if (!placement) return;
  updatePlacement(placement.id, { rotation: normalizeRotation(placement.rotation + amount) });
  closeContextMenu();
}

function copySelected() {
  const current = selectedPlacement.value;
  if (current) copiedPlacement.value = { ...current };
}

function deleteSelected() {
  if (!selectedPlacementId.value) return;
  setPlacements(placements.value.filter((placement) => placement.id !== selectedPlacementId.value));
  selectedPlacementId.value = null;
  refreshPlanckSimulation();
}

function selectCopies(assetId: string) {
  if (planckSelectionLocked.value) return;
  selectedPlacementId.value = placements.value.find((placement) => placement.assetId === assetId)?.id ?? null;
}

function deleteCopies(assetId: string) {
  const removedIds = new Set(
    placements.value.filter((placement) => placement.assetId === assetId).map((placement) => placement.id),
  );
  if (removedIds.size === 0) return;
  setPlacements(placements.value.filter((placement) => placement.assetId !== assetId));
  if (selectedPlacementId.value && removedIds.has(selectedPlacementId.value)) {
    selectedPlacementId.value = null;
  }
  refreshPlanckSimulation();
}

async function updateCopiesCount(assetId: string, count: number) {
  const copies = placements.value.filter((placement) => placement.assetId === assetId);
  if (copies.length === 0 || count === copies.length || packing.value) return;
  if (count < copies.length) {
    const keepIds = new Set(copies.slice(0, count).map((placement) => placement.id));
    const removedIds = new Set(copies.slice(count).map((placement) => placement.id));
    setPlacements(
      placements.value.filter((placement) => placement.assetId !== assetId || keepIds.has(placement.id)),
    );
    if (selectedPlacementId.value && removedIds.has(selectedPlacementId.value)) {
      selectedPlacementId.value = keepIds.values().next().value ?? null;
    }
    refreshPlanckSimulation();
    message.value = `Reduced this image to ${count} ${count === 1 ? "copy" : "copies"}.`;
    return;
  }
  if (!allImagesTraced.value) {
    showPackingErrorDialog("Cannot add copies", "Trace all images before increasing a copy count.");
    return;
  }
  try {
    const result = await arrangeCopies(copies[0], count - copies.length);
    if (!result.placements || result.added.length === 0) {
      showPackingErrorDialog("Could not update copy count", result.failureReason ?? explainPackingFailure(result.existingFit));
      return;
    }
    setPlacements(result.placements);
    selectedPlacementId.value = null;
    const total = copies.length + result.added.length;
    if (total === count) {
      message.value = `Updated this image to ${total} copies.`;
      return;
    }
    showPackingErrorDialog(
      "Only some copies fit",
      `Placed ${total} of ${count} requested copies. ${result.failureReason ?? explainPackingFailure(result.existingFit)}`,
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : "The nesting search failed unexpectedly.";
    showPackingErrorDialog("Could not update copy count", detail);
  }
}

function handleCopyCountChange(assetId: string, event: Event) {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  const count = Number(input.value);
  if (!Number.isInteger(count) || count < 1 || count > 999) {
    const actualCount = placements.value.filter((placement) => placement.assetId === assetId).length;
    input.value = String(actualCount);
    delete copyCountDrafts.value[assetId];
    message.value = "Choose a whole number between 1 and 999 copies.";
    return;
  }
  void updateCopiesCount(assetId, count).finally(() => {
    if (input.isConnected) {
      const actualCount = String(placements.value.filter((placement) => placement.assetId === assetId).length);
      input.value = actualCount;
      copyCountDrafts.value[assetId] = actualCount;
    }
  });
}

function handleCopyCountInput(assetId: string, event: Event) {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  copyCountDrafts.value[assetId] = input.value;
}

function handleKeyboard(event: KeyboardEvent) {
  if (event.key === "Escape" && contextMenu.value) {
    event.preventDefault();
    closeContextMenu();
    return;
  }
  const target = event.target;
  if (target instanceof HTMLElement && ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName)) return;
  if (packing.value) {
    event.preventDefault();
    return;
  }
  const modifier = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  if (modifier && key === "z") {
    event.preventDefault();
    if (event.shiftKey) redo();
    else undo();
    return;
  }
  if (modifier && key === "y") {
    event.preventDefault();
    redo();
    return;
  }
  if (modifier && key === "c" && selectedPlacement.value) {
    event.preventDefault();
    copySelected();
    return;
  }
  if (modifier && key === "v" && copiedPlacement.value) {
    event.preventDefault();
    pastePlacement(copiedPlacement.value);
    return;
  }
  if (event.code === "Space") {
    spaceDown.value = true;
    event.preventDefault();
  } else if (modifier && key === "d") {
    event.preventDefault();
    duplicateSelected();
  } else if (event.key === "Delete" || event.key === "Backspace" || event.code === "Delete") {
    event.preventDefault();
    deleteSelected();
  } else if (selectedPlacement.value && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) {
    event.preventDefault();
    const distance = event.shiftKey ? 5 : 1;
    const { id, x, y } = selectedPlacement.value;
    updatePlacement(id, {
      x: x + (event.key === "ArrowLeft" ? -distance : event.key === "ArrowRight" ? distance : 0),
      y: y + (event.key === "ArrowUp" ? -distance : event.key === "ArrowDown" ? distance : 0),
    });
  }
}

async function runNesting() {
  if (packing.value) return;
  if (placements.value.length === 0) {
    message.value = "Import at least one PNG before nesting.";
    return;
  }
  if (!allImagesTraced.value) {
    showPackingErrorDialog("Cannot arrange the sheet", "Trace all images before arranging the sheet.");
    return;
  }
  if (registrationEnabled.value && !registrationFits.value) {
    showPackingErrorDialog(
      "Cannot arrange the sheet",
      "Registration mark reservations are too large for this paper size. Reduce the mark length or inset before arranging.",
    );
    return;
  }
  try {
    if (nestingEngine.value === "planck") {
      selectedPlacementId.value = null;
      closeContextMenu();
    }
    const itemCount = placements.value.length;
    const arranged = await arrangePlacements(placements.value);
    setPlacements(arranged.placements);
    const placedCount = arranged.placedIds.size;
    if (arranged.failed || placedCount < itemCount) {
      showPackingErrorDialog(
        "Not all stickers could be arranged",
        `Placed ${placedCount} of ${itemCount} stickers. Any unplaced stickers remain at their previous positions. The packer is heuristic; try a larger sheet, resizing stickers, or adjusting registration-mark reservations.`,
      );
      return;
    }
    message.value = `Arranged ${itemCount} images on ${paper.value}.`;
  } catch (error) {
    const detail = error instanceof Error ? error.message : "The nesting search failed unexpectedly.";
    showPackingErrorDialog("Could not arrange the sheet", detail);
  }
}

function pngCrc32(data: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngResolutionChunk(dpi: number) {
  const type = new Uint8Array([0x70, 0x48, 0x59, 0x73]);
  const data = new Uint8Array(9);
  const pixelsPerMeter = Math.round(dpi / 0.0254);
  const dataView = new DataView(data.buffer);
  dataView.setUint32(0, pixelsPerMeter);
  dataView.setUint32(4, pixelsPerMeter);
  data[8] = 1;
  const checksumData = new Uint8Array(type.length + data.length);
  checksumData.set(type);
  checksumData.set(data, type.length);

  const chunk = new Uint8Array(21);
  const chunkView = new DataView(chunk.buffer);
  chunkView.setUint32(0, data.length);
  chunk.set(type, 4);
  chunk.set(data, 8);
  chunkView.setUint32(17, pngCrc32(checksumData));
  return chunk;
}

async function setPngResolution(blob: Blob, dpi: number) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!signature.every((byte, index) => bytes[index] === byte)) {
    throw new Error("The PNG encoder returned an invalid image.");
  }

  const chunks: Uint8Array[] = [bytes.subarray(0, 8)];
  let offset = 8;
  let foundHeader = false;
  while (offset + 12 <= bytes.length) {
    const length = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0);
    const end = offset + length + 12;
    if (end > bytes.length) throw new Error("The PNG encoder returned an incomplete image.");
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    if (type !== "pHYs") chunks.push(bytes.subarray(offset, end));
    if (type === "IHDR") {
      chunks.push(pngResolutionChunk(dpi));
      foundHeader = true;
    }
    offset = end;
    if (type === "IEND") break;
  }
  if (!foundHeader) throw new Error("The PNG encoder returned an image without a header.");
  if (offset < bytes.length) chunks.push(bytes.subarray(offset));

  const result = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let resultOffset = 0;
  for (const chunk of chunks) {
    result.set(chunk, resultOffset);
    resultOffset += chunk.length;
  }
  return new Blob([result.buffer], { type: "image/png" });
}

function visiblePixelBounds(imageData: ImageData) {
  let minX = imageData.width;
  let minY = imageData.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < imageData.height; y += 1) {
    for (let x = 0; x < imageData.width; x += 1) {
      if (imageData.data[(y * imageData.width + x) * 4 + 3] === 0) continue;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  return maxX < 0 ? null : { minX, minY, maxX, maxY };
}

async function exportPng() {
  if (placements.value.length === 0) {
    message.value = "Add an image to the sheet before exporting.";
    return;
  }
  if (exporting.value || busy.value || packing.value) return;

  const exportSheet = { ...sheet.value };
  const exportPaper = paper.value;
  const exportUnit = unit.value;
  const exportPlacements = renderedPlacements.value.map((placement) => ({
    src: placement.asset.src,
    x: placement.artwork.x,
    y: placement.artwork.y,
    width: placement.artwork.width,
    height: placement.artwork.height,
    flipX: placement.flipX,
    flipY: placement.flipY,
    rotation: placement.rotation,
  }));
  exporting.value = true;
  message.value = `Exporting PNG at ${pngExportDpi} DPI…`;
  try {
    const images = new Map<string, HTMLImageElement>();
    await Promise.all(
      [...new Set(exportPlacements.map((placement) => placement.src))].map(async (src) => {
        images.set(src, await loadImage(src));
      }),
    );

    const canvas = document.createElement("canvas");
    const pixelsPerMm = pngExportDpi / 25.4;
    canvas.width = Math.round(exportSheet.width * pixelsPerMm);
    canvas.height = Math.round(exportSheet.height * pixelsPerMm);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not create an image canvas for PNG export.");
    context.setTransform(pixelsPerMm, 0, 0, pixelsPerMm, 0, 0);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";

    for (const placement of exportPlacements) {
      const image = images.get(placement.src);
      if (!image) throw new Error("Could not load a sticker image for PNG export.");
      const translateX = placement.flipX ? placement.x * 2 + placement.width : 0;
      const translateY = placement.flipY ? placement.y * 2 + placement.height : 0;
      context.save();
      if (placement.rotation !== 0) {
        const centerX = placement.x + placement.width / 2;
        const centerY = placement.y + placement.height / 2;
        context.translate(centerX, centerY);
        context.rotate((placement.rotation * Math.PI) / 180);
        context.translate(-centerX, -centerY);
      }
      context.translate(translateX, translateY);
      context.scale(placement.flipX ? -1 : 1, placement.flipY ? -1 : 1);
      context.drawImage(image, placement.x, placement.y, placement.width, placement.height);
      context.restore();
    }

    const bounds = visiblePixelBounds(context.getImageData(0, 0, canvas.width, canvas.height));
    if (!bounds) throw new Error("No visible artwork pixels were found to export.");
    const encoded = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("Could not encode the sheet as a PNG."));
      }, "image/png");
    });
    const png = await setPngResolution(encoded, pngExportDpi);
    const url = URL.createObjectURL(png);
    const link = document.createElement("a");
    link.href = url;
    link.download = `sticker-sheet-${exportPaper.toLowerCase()}.png`;
    link.hidden = true;
    document.body.append(link);
    try {
      link.click();
    } finally {
      link.remove();
    }
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    exportedContentSize.value = {
      widthMm: ((bounds.maxX - bounds.minX + 1) / pixelsPerMm),
      heightMm: ((bounds.maxY - bounds.minY + 1) / pixelsPerMm),
      unit: exportUnit,
    };
    message.value = `PNG sheet exported at ${pngExportDpi} DPI with a transparent background.`;
    await nextTick();
    exportGuideDialog.value?.showModal();
  } catch (error) {
    message.value = error instanceof Error ? error.message : "Could not export the sheet as a PNG.";
  } finally {
    exporting.value = false;
  }
}

function closeExportGuide() {
  exportGuideDialog.value?.close();
}
</script>

<template>
  <div class="app-shell">
    <header class="topbar">
      <a class="brand" href="/" aria-label="Sticker Nest home">
        <span class="brand-mark">S</span>
        <span>sticker<span class="brand-light">nest</span></span>
      </a>
      <details class="topbar-menu">
        <summary class="topbar-menu-trigger" :aria-disabled="packing">
          <LayersIcon :size="14" />
          <span>Nesting</span>
          <span class="topbar-menu-value">{{ nestingEngine === "planck" ? "Planck" : "SVGNest" }}</span>
        </summary>
        <div class="topbar-menu-panel">
          <p class="topbar-menu-title">Nesting engine</p>
          <label class="field">
            <span>Engine</span>
            <NativeSelect v-model="nestingEngine" class="field-select" :disabled="packing">
              <option value="svgnest">Classic · SVGNest</option>
              <option value="planck">Experiment · Planck.js physics</option>
            </NativeSelect>
          </label>
          <p v-if="nestingEngine === 'planck'" class="helper-text">Stickers fall and settle under gravity. Auto arrange applies shake bursts to settle the sheet.</p>
          <div v-if="nestingEngine === 'planck'" class="toggle-row">
            <span class="toggle-copy">
              <strong>Show collision fixtures</strong>
              <small>Overlay the convex shapes Planck collides with.</small>
            </span>
            <Switch
              :model-value="showPlanckCollisions"
              @update:model-value="showPlanckCollisions = $event"
            />
          </div>
          <details v-else class="advanced-settings">
            <summary>Advanced SVGNest settings</summary>
            <label class="field">
              <span>Part rotations</span>
              <Input
                type="number"
                min="1"
                max="360"
                step="1"
                :model-value="svgnestRotations"
                :disabled="packing"
                @change="setNestRotations"
              />
              <small class="helper-text">Number of orientations; 72 gives 5° steps.</small>
            </label>
            <label class="field">
              <span>Curve tolerance <small>mm</small></span>
              <Input
                type="number"
                min="0.01"
                max="10"
                step="0.01"
                :model-value="svgnestCurveTolerance"
                :disabled="packing"
                @change="setNestCurveTolerance"
              />
              <small class="helper-text">Maximum outline simplification error, in mm.</small>
            </label>
            <div class="toggle-row">
              <span class="toggle-copy">
                <strong>Explore concave areas</strong>
                <small>Can improve nesting in concavities, but may take longer.</small>
              </span>
              <Switch
                :model-value="svgnestExploreConcave"
                :disabled="packing"
                @update:model-value="updateNestExploreConcave"
              />
            </div>
          </details>
        </div>
      </details>
      <div class="topbar-actions">
        <Button variant="outline" class="button-muted" :disabled="busy" @click="fileInput?.click()">
          <UploadIcon :size="15" />
          Import PNGs
        </Button>
        <Button class="button-primary" :disabled="busy || packing || exporting || placements.length === 0" @click="exportPng">
          <DownloadIcon :size="15" />
          {{ exporting ? "Exporting…" : "Export PNG" }}
        </Button>
      </div>
      <input
        ref="fileInput"
        class="visually-hidden"
        type="file"
        accept="image/png"
        multiple
        @change="handleFileChange"
      />
    </header>

    <main class="editor">
      <aside class="asset-panel">
        <div class="panel-heading">
          <div>
            <p class="eyebrow">CANVAS TOOLS</p>
            <h1>Editor</h1>
          </div>
          <Badge variant="secondary" class="count-pill">{{ placements.length }}</Badge>
        </div>

        <div class="tool-group">
          <Button variant="secondary" class="tool-button is-active" aria-label="Select and move">
            <MousePointer2Icon :size="15" />
            <span>Select &amp; move</span>
            <kbd>V</kbd>
          </Button>
        </div>

        <Separator class="section-separator" />
        <section class="selected-controls">
          <div class="section-heading">
            <p class="eyebrow">SELECTED IMAGE</p>
            
          </div>
          <template v-if="selectedPlacement && selectedAsset">
            <strong class="selected-name" :title="selectedAsset.name">{{ selectedAsset.name }}</strong>
            <div class="dimension-grid">
              <label class="field">
                <span>Width <small>{{ unit }}</small></span>
                <Input
                  type="number"
                  min="1"
                  :step="inputStep"
                  :model-value="fieldValue(selectedPlacement.width)"
                  @update:model-value="setSelectedDimension('width', $event)"
                />
              </label>
              <label class="field">
                <span>Height <small>{{ unit }}</small></span>
                <Input
                  type="number"
                  min="1"
                  :step="inputStep"
                  :model-value="fieldValue(selectedPlacement.height)"
                  @update:model-value="setSelectedDimension('height', $event)"
                />
              </label>
            </div>
            <div class="aspect-row">
              <span><component :is="aspectLocked ? LockKeyholeIcon : UnlockKeyholeIcon" :size="13" /> Lock aspect ratio</span>
              <input
                type="checkbox"
                role="switch"
                aria-label="Lock aspect ratio"
                class="aspect-toggle"
                v-model="aspectLocked"
              />
            </div>
            <label class="field rotation-field">
              <span>Rotation <small>°</small></span>
              <Input
                type="number"
                min="0"
                max="359.9"
                step="0.1"
                :model-value="selectedPlacement.rotation"
                @update:model-value="setSelectedRotation"
              />
            </label>
            <div class="edit-actions">
              <Button variant="outline" size="icon" title="Flip horizontally" aria-label="Flip horizontally" @click="updatePlacement(selectedPlacement.id, { flipX: !selectedPlacement.flipX })">
                <FlipHorizontalIcon :size="15" />
              </Button>
              <Button variant="outline" size="icon" title="Flip vertically" aria-label="Flip vertically" @click="updatePlacement(selectedPlacement.id, { flipY: !selectedPlacement.flipY })">
                <FlipVerticalIcon :size="15" />
              </Button>
              <Button variant="outline" size="icon" title="Delete (Del)" aria-label="Delete image" class="delete-button" @click="deleteSelected">
                <Trash2Icon :size="14" />
              </Button>
            </div>
            <p v-if="selectedAsset.error" class="error-note"><CircleAlertIcon :size="13" /> {{ selectedAsset.error }}</p>
          </template>
          <div v-else class="selection-empty">
            <MousePointer2Icon :size="17" />
            <p>Select an image on the sheet to edit it.</p>
          </div>
        </section>

        <section class="layer-section">
          <Separator class="section-separator" />
          <div class="section-heading">
            <p class="eyebrow"><CopyIcon :size="12" /> COPIES</p>
            <Button variant="ghost" size="icon-xs" aria-label="Import PNGs" @click="fileInput?.click()">
              <PlusIcon :size="14" />
            </Button>
          </div>
          <div class="copies-list">
            <div
              v-for="(item, index) in copyItems"
              :key="item.asset.id"
              class="copies-row"
              :class="{ 'is-selected': item.copies.some((copy) => copy.id === selectedPlacementId) }"
            >
              <button
                type="button"
                class="copies-select"
                :disabled="planckSelectionLocked"
                @click="selectCopies(item.asset.id)"
              >
                <span class="copy-index">{{ index + 1 }}</span>
                <span class="asset-thumb" :class="{ 'is-untraced': !item.asset.trace }">
                  <img :src="item.asset.src" alt="" />
                </span>
                <span class="asset-info">
                  <strong :title="item.asset.name">{{ item.asset.name }}</strong>
                  <small>{{ item.asset.trace ? "Cutline ready" : "Not traced" }}</small>
                </span>
              </button>
              <input
                class="copies-count"
                :aria-label="`Number of ${item.asset.name} copies`"
                type="number"
                min="1"
                max="999"
                step="1"
                :disabled="planckSelectionLocked"
                :value="copyCountDrafts[item.asset.id] ?? String(item.copies.length)"
                @click.stop
                @keydown.stop
                @focus="copyCountDrafts[item.asset.id] = String(item.copies.length)"
                @input="handleCopyCountInput(item.asset.id, $event)"
                @change="handleCopyCountChange(item.asset.id, $event)"
              />
              <span class="copies-label">copies</span>
              <Button
                variant="ghost"
                size="icon-xs"
                class="copies-delete"
                :aria-label="`Delete all ${item.asset.name} copies`"
                :title="`Delete all ${item.asset.name} copies`"
                @click.stop="deleteCopies(item.asset.id)"
              >
                <Trash2Icon :size="15" />
              </Button>
            </div>
            <p v-if="copyItems.length === 0" class="empty-note">Imported images appear here as copies.</p>
          </div>
        </section>
      </aside>

      <section class="workspace">
        <div class="workspace-toolbar">
          <div>
            <p class="eyebrow">SHEET PREVIEW</p>
            <h2>{{ paper }} <span class="heading-dim">{{ orientation }}</span></h2>
          </div>
          <div v-if="selectedPlacement">
            <span class="item-count">Estimated stickers slots left: </span>
            {{ estimateAdditionalCopies(selectedPlacement) }}
          </div>
          <div class="toolbar-actions">
            <Button
              variant="outline"
              size="icon"
              title="Undo (Ctrl/Cmd+Z)"
              aria-label="Undo"
              :disabled="undoHistory.length === 0"
              @click="undo"
            >
              <Undo2Icon :size="14" />
            </Button>
            <Button
              variant="outline"
              size="icon"
              title="Redo (Ctrl/Cmd+Y)"
              aria-label="Redo"
              :disabled="redoHistory.length === 0"
              @click="redo"
            >
              <Redo2Icon :size="14" />
            </Button>
            <Button variant="outline" class="button-muted" :disabled="busy" @click="fileInput?.click()">
              <UploadIcon :size="14" /> Import
            </Button>
            <Button class="button-primary" :disabled="busy || packing || placements.length === 0 || !allImagesTraced" @click="runNesting">
              <SparklesIcon :size="14" /> {{ packing ? (nestingEngine === "planck" ? "Simulating…" : "Nesting…") : "Auto arrange" }}
            </Button>
          </div>
        </div>
        <div class="canvas-wrap" @dragover.prevent @drop.prevent="handleDrop">
          <div class="canvas-ruler ruler-top">
            <span>0</span><span>{{ fieldValue(sheet.width / 2) }} {{ unit }}</span><span>{{ fieldValue(sheet.width) }} {{ unit }}</span>
          </div>
          <div
            class="sheet-holder"
            :class="{ 'is-panning': spaceDown || gesture?.kind === 'pan', 'is-simulating': packing && nestingEngine === 'planck' }"
            @pointerdown="handleCanvasPointerDown"
            @wheel.prevent="zoomAtPointer"
          >
            <div class="sheet-zoom-layer" :style="{ transform: sheetTransform }">
              <svg
                ref="sheetSvg"
                class="sheet-svg"
                :width="sheet.width"
                :height="sheet.height"
                :viewBox="`0 0 ${sheet.width} ${sheet.height}`"
                :style="{ transform: canvasPhysicsTransform, transformOrigin: 'center center' }"
                role="img"
                :aria-label="`${paper} sticker sheet preview`"
                @pointermove="moveGesture"
                @pointerup="finishGesture"
                @pointercancel="finishGesture"
              >
              <defs>
                <pattern id="hatch" width="2.2" height="2.2" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                  <rect width="2.2" height="2.2" fill="#f3f4f6" />
                  <path d="M 0 0 V 2.2" stroke="#cbd0d8" stroke-width="0.45" />
                </pattern>
                <filter id="sheet-shadow" x="-20%" y="-20%" width="140%" height="140%">
                  <feDropShadow dx="0" dy="2" stdDeviation="3" flood-color="#253047" flood-opacity="0.14" />
                </filter>
              </defs>
              <rect
                x="0"
                y="0"
                :width="sheet.width"
                :height="sheet.height"
                rx="1"
                fill="#fff"
                filter="url(#sheet-shadow)"
                pointer-events="none"
              />
              <rect
                :x="marginMm"
                :y="marginMm"
                :width="sheet.width - marginMm * 2"
                :height="sheet.height - marginMm * 2"
                fill="none"
                stroke="#d8dde5"
                stroke-width="0.35"
                stroke-dasharray="2 1.5"
                pointer-events="none"
              />
              <rect
                v-for="(zone, index) in registrationZones"
                :key="`zone-${index}`"
                :x="zone.x"
                :y="zone.y"
                :width="reservedExtent"
                :height="reservedExtent"
                fill="url(#hatch)"
                stroke="#c9ced7"
                stroke-width="0.25"
                pointer-events="none"
              />
              <g
                v-for="placement in renderedPlacements"
                :key="placement.id"
                :class="{ 'is-dragging': gesture?.kind !== 'pan' && gesture?.id === placement.id }"
                @pointerdown.stop="startMove($event, placement)"
                @contextmenu.stop.prevent="openContextMenu($event, placement)"
              >
                <g :transform="artworkTransformFor(placement)">
                  <g :transform="transformFor(placement)">
                    <image
                      :href="placement.asset.src"
                      :x="placement.artwork.x"
                      :y="placement.artwork.y"
                      :width="placement.artwork.width"
                      :height="placement.artwork.height"
                      preserveAspectRatio="none"
                      pointer-events="all"
                      :class="{ 'artwork-untraced': !placement.asset.trace, 'artwork-selected': selectedPlacementId === placement.id }"
                    />
                    <path
                      v-if="placement.geometry"
                      :d="placement.geometry.cutlines.map((cutline) => pathFor(cutline.map((point) => ({ x: point.x + placement.artwork.x, y: point.y + placement.artwork.y })))).join(' ')"
                      fill="none"
                      stroke="#f04464"
                      stroke-width="0.28"
                      stroke-linejoin="round"
                      pointer-events="none"
                    />
                  </g>
                </g>
                <template v-if="selectedPlacementId === placement.id">
                  <g class="selection-editor" :transform="artworkTransformFor(placement)">
                    <rect
                      :x="placement.x"
                      :y="placement.y"
                      :width="placement.width"
                      :height="placement.height"
                      class="selection-bounds"
                      pointer-events="none"
                    />
                    <g class="rotation-control">
                      <path
                        :d="`M ${rotationHandlePosition(placement).x} ${placement.y} V ${rotationHandlePosition(placement).connectorY}`"
                        class="rotation-connector"
                        pointer-events="none"
                      />
                      <circle
                        :cx="rotationHandlePosition(placement).x"
                        :cy="rotationHandlePosition(placement).y"
                        r="2.2"
                        class="rotation-handle"
                        data-rotation-handle
                        pointer-events="all"
                        @pointerdown.stop.prevent="startRotate($event, placement)"
                      />
                    </g>
                    <g class="selection-measurements" pointer-events="none">
                      <path
                        :d="`M ${placement.x} ${placement.y + placement.height + 5.5} H ${placement.x + placement.width} M ${placement.x} ${placement.y + placement.height + 4} V ${placement.y + placement.height + 7} M ${placement.x + placement.width} ${placement.y + placement.height + 4} V ${placement.y + placement.height + 7} M ${placement.x + 1.5} ${placement.y + placement.height + 4.5} L ${placement.x} ${placement.y + placement.height + 5.5} L ${placement.x + 1.5} ${placement.y + placement.height + 6.5} M ${placement.x + placement.width - 1.5} ${placement.y + placement.height + 4.5} L ${placement.x + placement.width} ${placement.y + placement.height + 5.5} L ${placement.x + placement.width - 1.5} ${placement.y + placement.height + 6.5}`"
                      />
                      <text
                        :x="placement.x + placement.width / 2"
                        :y="placement.y + placement.height + 10"
                        text-anchor="middle"
                      >{{ fieldValue(placement.width) }} {{ unit }}</text>
                      <path
                        :d="`M ${placement.x - 5.5} ${placement.y} V ${placement.y + placement.height} M ${placement.x - 7} ${placement.y} H ${placement.x - 4} M ${placement.x - 7} ${placement.y + placement.height} H ${placement.x - 4} M ${placement.x - 6.5} ${placement.y + 1.5} L ${placement.x - 5.5} ${placement.y} L ${placement.x - 4.5} ${placement.y + 1.5} M ${placement.x - 6.5} ${placement.y + placement.height - 1.5} L ${placement.x - 5.5} ${placement.y + placement.height} L ${placement.x - 4.5} ${placement.y + placement.height - 1.5}`"
                      />
                      <text
                        :x="placement.x - 9"
                        :y="placement.y + placement.height / 2"
                        :transform="`rotate(-90 ${placement.x - 9} ${placement.y + placement.height / 2})`"
                        text-anchor="middle"
                      >{{ fieldValue(placement.height) }} {{ unit }}</text>
                    </g>
                    <rect
                      v-for="handle in resizeHandles(placement)"
                      :key="handle.key"
                      :x="handle.x - handleSize / 2"
                      :y="handle.y - handleSize / 2"
                      :width="handleSize"
                      :height="handleSize"
                      rx="0.35"
                      class="resize-handle"
                      :class="`resize-${handle.key}`"
                      :data-resize-handle="handle.key"
                      @pointerdown.stop.prevent="startResize($event, placement, handle.key)"
                    />
                  </g>
                </template>
              </g>
              <polygon
                v-for="(fixture, index) in physicsCollisionPolygons"
                :key="`physics-fixture-${fixture.id}-${index}`"
                :points="svgPoints(fixture.points)"
                :fill="fixture.kind === 'container' ? '#f59e0b18' : fixture.kind === 'registration' ? '#8b5cf622' : '#13b8d422'"
                :stroke="fixture.kind === 'container' ? '#e38b12' : fixture.kind === 'registration' ? '#7c3aed' : '#058ca5'"
                :stroke-width="fixture.radius * 2"
                stroke-linejoin="round"
                pointer-events="none"
              />
              <path
                v-for="(zone, index) in registrationEnabled ? registrationZones : []"
                :key="`mark-${index}`"
                :d="registrationMarkPath(zone, index)"
                fill="none"
                stroke="#262b34"
                stroke-width="0.45"
                pointer-events="none"
              />
              </svg>
            </div>
          </div>
          <div class="canvas-ruler ruler-bottom">
            <span>{{ fieldValue(sheet.height) }} {{ unit }}</span>
            <span class="canvas-legend"><i /> Cut line <i class="legend-hatch" /> Reserved for marks</span>
          </div>
          <div v-if="placements.length === 0" class="canvas-empty">
            <span class="empty-sparkle"><ImageIcon :size="17" /></span>
            <strong>Your sheet is ready</strong>
            <span>Import PNGs to place them directly on the sheet.</span>
            <Button variant="outline" class="button-muted" @click="fileInput?.click()">
              <UploadIcon :size="14" /> Import images
            </Button>
          </div>
          <div class="canvas-navigation" aria-label="Canvas zoom controls" @wheel.stop.prevent>
            <Button variant="outline" size="icon-sm" aria-label="Zoom out" title="Zoom out" @click="zoomBy(0.8)">
              <ZoomOutIcon :size="14" />
            </Button>
            <span class="zoom-percent">{{ zoomPercent }}</span>
            <Button variant="outline" size="icon-sm" aria-label="Zoom in" title="Zoom in" @click="zoomBy(1.25)">
              <ZoomInIcon :size="14" />
            </Button>
            <Separator orientation="vertical" class="zoom-separator" />
            <Button variant="outline" size="icon-sm" aria-label="Reset canvas view" title="Reset view" @click="resetView">
              <Maximize2Icon :size="13" />
            </Button>
          </div>
          <div v-if="selectedPlacement" class="canvas-hint">Drag to move · Space/middle-drag to pan · Wheel to zoom</div>
        </div>
        <div class="statusbar" role="status" aria-live="polite">
          <span class="status-indicator" />
          <span>{{ message }}</span>
          <span class="status-unit">{{ unit.toUpperCase() }} · {{ fieldValue(sheet.width) }} × {{ fieldValue(sheet.height) }}</span>
        </div>
      </section>

      <aside class="settings-panel">
        <div class="settings-heading">
          <h2>Print &amp; cut settings</h2>
        </div>
        <section class="settings-section">
          <p class="section-title"><RulerIcon :size="13" /> Paper &amp; units</p>
          <label class="field">
            <span>Paper size</span>
            <NativeSelect v-model="paper" class="field-select">
              <option value="A3">A3</option>
              <option value="A4">A4</option>
              <option value="Legal">Legal</option>
              <option value="Letter">Letter</option>
            </NativeSelect>
          </label>
          <div class="field-row">
            <label class="field">
              <span>Orientation</span>
              <NativeSelect v-model="orientation" class="field-select">
                <option value="portrait">Portrait</option>
                <option value="landscape">Landscape</option>
              </NativeSelect>
            </label>
            <label class="field">
              <span>Units</span>
              <NativeSelect v-model="unit" class="field-select">
                <option value="mm">mm</option>
                <option value="cm">cm</option>
                <option value="in">inches</option>
              </NativeSelect>
            </label>
          </div>
          <div class="paper-dimensions">
            <span>Sheet dimensions</span>
            <strong>{{ fieldValue(sheet.width) }} × {{ fieldValue(sheet.height) }} <small>{{ unit }}</small></strong>
          </div>
        </section>

        <section class="settings-section">
          <div class="toggle-row">
            <span class="toggle-copy">
              <strong>Registration marks</strong>
              <small>Reserve sheet corners for print alignment</small>
            </span>
            <Switch :model-value="registrationEnabled" @update:model-value="updateRegistrationEnabled" />
          </div>
          <template v-if="registrationEnabled">
            <div class="field-row mark-fields">
              <label class="field">
                <span>Mark length <small>{{ unit }}</small></span>
                <Input
                  type="number"
                  :min="fieldValue(5)"
                  :max="fieldValue(20)"
                  :step="inputStep"
                  :model-value="fieldValue(registrationLength)"
                  @change="setRegistrationLength"
                />
              </label>
              <label class="field">
                <span>Inset <small>{{ unit }}</small></span>
                <Input
                  type="number"
                  :min="fieldValue(10)"
                  :max="fieldValue(84)"
                  :step="inputStep"
                  :model-value="fieldValue(registrationInset)"
                  @change="setRegistrationInset"
                />
              </label>
            </div>
            <p class="helper-text">Hatched areas are excluded from auto arrange.</p>
            <p v-if="!registrationFits" class="error-note">
              <CircleAlertIcon :size="13" /> These marks and reserved areas are too large for this paper size.
            </p>
          </template>
        </section>

        <section class="settings-section">
          <p class="section-title"><ScissorsIcon :size="13" /> Global tracing</p>
          <label class="field threshold-field">
            <span>Alpha threshold <small>{{ traceThreshold }}</small></span>
            <Slider
              :model-value="[traceThreshold]"
              :min="1"
              :max="255"
              :step="1"
              :disabled="busy"
              @update:model-value="setTraceThreshold"
            />
          </label>
          <label class="field">
            <span>Cutline offset <small>{{ unit }}</small></span>
            <Input
              type="number"
              min="0"
              :step="inputStep"
              :model-value="fieldValue(offset)"
              @update:model-value="setOffset"
            />
          </label>
          <Button
            variant="outline"
            class="full-width"
            :disabled="busy || assets.length === 0"
            @click="traceAll"
          >
            <ScissorsIcon :size="14" />
            {{ busy ? "Tracing…" : "Retrace all images" }}
          </Button>
          <p class="helper-text">New images are traced on import. The cutline offset applies to every image.</p>
        </section>

        <div class="settings-footer">
          <div class="summary-line"><span><ImageIcon :size="13" /> Images on sheet</span><strong>{{ placements.length }}</strong></div>
          <Button variant="outline" class="full-width" :disabled="busy || packing || exporting || placements.length === 0" @click="exportPng">
            <DownloadIcon :size="15" /> {{ exporting ? "Exporting…" : "Export PNG" }}
          </Button>
        </div>
      </aside>
    </main>
    <div
      v-if="contextMenu"
      ref="contextMenuElement"
      class="context-menu"
      role="menu"
      tabindex="-1"
      :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }"
      @pointerdown.stop
      @contextmenu.prevent
    >
      <div
        class="context-menu-submenu"
        :class="{ 'is-open': activeSubmenu === 'mirror' }"
        @pointerenter="activeSubmenu = 'mirror'"
        @pointerleave="leaveSubmenu($event, 'mirror')"
        @focusin="activeSubmenu = 'mirror'"
        @focusout="leaveSubmenu($event, 'mirror')"
      >
        <button
          type="button"
          role="menuitem"
          aria-haspopup="menu"
          class="context-menu-item"
          @pointerdown.prevent
        >
          <span>Mirror</span><span aria-hidden="true">›</span>
        </button>
        <div class="context-menu-submenu-panel" role="menu">
          <button type="button" role="menuitem" class="context-menu-item" @click="mirrorSelected('horizontal')">
            <FlipHorizontalIcon :size="14" /> Horizontal
          </button>
          <button type="button" role="menuitem" class="context-menu-item" @click="mirrorSelected('vertical')">
            <FlipVerticalIcon :size="14" /> Vertical
          </button>
        </div>
      </div>
      <div class="context-menu-separator" />
      <button type="button" role="menuitem" class="context-menu-item" :disabled="packing" @click="fillRemainingSpace">
        <SparklesIcon :size="14" /> Fill remaining space
      </button>
      <button type="button" role="menuitem" class="context-menu-item" :disabled="packing" @click="openDuplicateDialog">
        <CopyIcon :size="14" /> Duplicate…
      </button>
      <div class="context-menu-separator" />
      <div
        class="context-menu-submenu"
        :class="{ 'is-open': activeSubmenu === 'rotate' }"
        @pointerenter="activeSubmenu = 'rotate'"
        @pointerleave="leaveSubmenu($event, 'rotate')"
        @focusin="activeSubmenu = 'rotate'"
        @focusout="leaveSubmenu($event, 'rotate')"
      >
        <button type="button" role="menuitem" aria-haspopup="menu" class="context-menu-item" @pointerdown.prevent>
          <span>Rotate 90°</span><span aria-hidden="true">›</span>
        </button>
        <div class="context-menu-submenu-panel" role="menu">
          <button type="button" role="menuitem" class="context-menu-item" @click="rotateSelected(90)">
            90° clockwise
          </button>
          <button type="button" role="menuitem" class="context-menu-item" @click="rotateSelected(-90)">
            90° counterclockwise
          </button>
        </div>
      </div>
    </div>
    <dialog ref="duplicateDialog" class="duplicate-dialog" @click.self="closeDuplicateDialog">
      <form @submit.prevent="confirmDuplicateCopies">
        <h2>Duplicate image</h2>
        <p>How many copies would you like to add?</p>
        <label class="field">
          <span>Number of copies</span>
          <input v-model.number="duplicateCount" type="number" min="1" max="999" step="1" required autofocus />
        </label>
        <div class="duplicate-dialog-actions">
          <Button type="button" variant="outline" :disabled="packing" @click="closeDuplicateDialog">Cancel</Button>
          <Button type="submit" class="button-primary" :disabled="packing">
            {{ packing ? "Nesting…" : "Duplicate" }}
          </Button>
        </div>
      </form>
    </dialog>
    <dialog
      ref="packingErrorDialog"
      class="duplicate-dialog export-guide-dialog"
      aria-labelledby="packing-error-title"
      @click.self="closePackingErrorDialog"
      @cancel.prevent="closePackingErrorDialog"
    >
      <form @submit.prevent="closePackingErrorDialog">
        <h2 id="packing-error-title">{{ packingErrorTitle }}</h2>
        <p>{{ packingErrorMessage }}</p>
        <div class="duplicate-dialog-actions">
          <Button type="submit" class="button-primary" autofocus>OK</Button>
        </div>
      </form>
    </dialog>
    <dialog
      ref="importErrorDialog"
      class="duplicate-dialog export-guide-dialog"
      aria-labelledby="import-error-title"
      @click.self="closeImportErrorDialog"
      @cancel.prevent="closeImportErrorDialog"
    >
      <form @submit.prevent="closeImportErrorDialog">
        <h2 id="import-error-title">Import could not be completed</h2>
        <p>{{ importErrorMessage }}</p>
        <ul v-if="importFailedFiles.length > 0" class="import-error-files">
          <li v-for="file in importFailedFiles" :key="file">{{ file }}</li>
        </ul>
        <p v-if="importErrorHelp" class="import-error-help">{{ importErrorHelp }}</p>
        <div class="duplicate-dialog-actions">
          <Button type="submit" class="button-primary" autofocus>OK</Button>
        </div>
      </form>
    </dialog>
    <dialog
      ref="exportGuideDialog"
      class="duplicate-dialog export-guide-dialog"
      aria-labelledby="export-guide-title"
      @click.self="closeExportGuide"
      @cancel.prevent="closeExportGuide"
    >
      <form @submit.prevent="closeExportGuide">
        <h2 id="export-guide-title">Set the size in Silhouette</h2>
        <p>Silhouette trims transparent pixels when importing the PNG. Set the imported artwork to this size:</p>
        <div v-if="exportedContentSize" class="export-guide-size">
          <div>
            <span>Width</span>
            <strong>{{ formatExportSize(exportedContentSize.widthMm, exportedContentSize.unit) }} {{ exportedContentSize.unit }}</strong>
          </div>
          <div>
            <span>Height</span>
            <strong>{{ formatExportSize(exportedContentSize.heightMm, exportedContentSize.unit) }} {{ exportedContentSize.unit }}</strong>
          </div>
        </div>
        <p class="export-guide-note">Use these dimensions instead of the paper size (such as A4). They account for the transparent margins trimmed from the exported sheet.</p>
        <div class="duplicate-dialog-actions">
          <Button type="submit" class="button-primary" autofocus>OK</Button>
        </div>
      </form>
    </dialog>
    <div
      v-if="packing && nestingEngine === 'svgnest'"
      class="nesting-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="nesting-overlay-title"
      @contextmenu.prevent
    >
      <div class="nesting-card">
        <span class="nesting-spinner" aria-hidden="true" />
        <strong id="nesting-overlay-title">Finding the best layout</strong>
        <span>Evaluating {{ nestingCount }} sticker{{ nestingCount === 1 ? "" : "s" }}…</span>
      </div>
    </div>
  </div>
</template>
