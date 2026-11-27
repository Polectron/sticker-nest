import SvgNest from "svgnest-mjs";
import workerUrl from "svgnest-mjs/nestWorker?url";
import {
  rotatedBounds,
  type PackedItem,
  type PackingItem,
  type PackingOptions,
  type Point,
} from "./geometry";

const maximumSearchTimeMs = 5000;
const improvementWaitMs = 1500;
const maximumDebugTrials = 40;

export type NestDebugTrial = {
  sequence: number;
  efficiency: number;
  placedCount: number;
  totalCount: number;
  placed: PackedItem[];
};

export type NestDebugSnapshot = {
  sheetWidth: number;
  sheetHeight: number;
  bin: Point[];
  items: PackingItem[];
  trialCount: number;
  trials: NestDebugTrial[];
};

function polygonPoints(points: Point[]) {
  return points.map((point) => `${point.x.toFixed(4)},${point.y.toFixed(4)}`).join(" ");
}

function makeBinPolygon(options: PackingOptions) {
  const left = options.margin;
  const top = options.margin;
  const right = options.sheetWidth - options.margin;
  const bottom = options.sheetHeight - options.margin;
  const reservedExtent =
    options.registrationInset + options.registrationLength + options.registrationSafety;

  if (!options.registrationEnabled || reservedExtent <= options.margin) {
    return [
      { x: left, y: top },
      { x: right, y: top },
      { x: right, y: bottom },
      { x: left, y: bottom },
    ];
  }

  const topLeft = Math.min(right, reservedExtent);
  const topRight = Math.max(left, Math.min(right, options.sheetWidth - reservedExtent));
  const upper = Math.min(bottom, reservedExtent);
  const lower = Math.max(top, Math.min(bottom, options.sheetHeight - reservedExtent));

  return [
    { x: topLeft, y: top },
    { x: topRight, y: top },
    { x: topRight, y: upper },
    { x: right, y: upper },
    { x: right, y: lower },
    { x: topRight, y: lower },
    { x: topRight, y: bottom },
    { x: topLeft, y: bottom },
    { x: topLeft, y: lower },
    { x: left, y: lower },
    { x: left, y: upper },
    { x: topLeft, y: upper },
  ];
}

function extractPlacedItems(svg: SVGElement, items: PackingItem[], options: PackingOptions) {
  const placed: PackedItem[] = [];

  for (const group of Array.from(svg.querySelectorAll(":scope > g"))) {
    const shape = group.querySelector('[id^="sticker-part-"]');
    const matchId = shape?.id.match(/^sticker-part-(\d+)$/);
    const transform = group.getAttribute("transform") ?? "";
    const translate = transform.match(/translate\(\s*([-+\d.eE]+)[,\s]+([-+\d.eE]+)\s*\)/);
    const rotate = transform.match(/rotate\(\s*([-+\d.eE]+)/);
    if (!matchId || !translate || !rotate) continue;

    const item = items[Number(matchId[1])];
    if (!item) continue;
    const rotation = Number(rotate[1]);
    const radians = (rotation * Math.PI) / 180;
    const centerX = item.width / 2;
    const centerY = item.height / 2;
    const rotatedCenterX = centerX * Math.cos(radians) - centerY * Math.sin(radians);
    const rotatedCenterY = centerX * Math.sin(radians) + centerY * Math.cos(radians);
    const x = Number(translate[1]) + options.margin - centerX + rotatedCenterX;
    const y = Number(translate[2]) + options.margin - centerY + rotatedCenterY;
    const bounds = rotatedBounds(item.width, item.height, rotation);

    placed.push({
      id: item.id,
      x,
      y,
      width: bounds.width,
      height: bounds.height,
      centerX: x + centerX,
      centerY: y + centerY,
      rotation,
    });
  }

  return placed;
}

export async function packWithSvgNest(
  items: PackingItem[],
  options: PackingOptions,
  onDebug?: (snapshot: NestDebugSnapshot) => void,
) {
  const reservedExtent =
    options.registrationInset + options.registrationLength + options.registrationSafety;
  if (
    options.registrationEnabled &&
    reservedExtent * 2 + options.margin * 2 >= Math.min(options.sheetWidth, options.sheetHeight)
  ) {
    throw new Error("Registration mark reservations are too large for this paper size.");
  }

  const bin = makeBinPolygon(options);
  const debugBin = bin.map((point) => ({ ...point }));
  const debugItems = items.map((item) => ({
    ...item,
    shape: item.shape?.map((point) => ({ ...point })),
  }));
  const debugTrials: NestDebugTrial[] = [];
  let debugTrialCount = 0;
  const publishDebug = () => {
    onDebug?.({
      sheetWidth: options.sheetWidth,
      sheetHeight: options.sheetHeight,
      bin: debugBin,
      items: debugItems,
      trialCount: debugTrialCount,
      trials: [...debugTrials],
    });
  };
  const parts = items.map((item, index) => {
    const shape = item.shape && item.shape.length >= 3
      ? item.shape
      : [
          { x: 0, y: 0 },
          { x: item.width, y: 0 },
          { x: item.width, y: item.height },
          { x: 0, y: item.height },
        ];
    return `<polygon id="sticker-part-${index}" points="${polygonPoints(shape)}"/>`;
  }).join("");
  const svgString =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${options.sheetWidth}" height="${options.sheetHeight}" viewBox="0 0 ${options.sheetWidth} ${options.sheetHeight}">` +
    `<polygon id="nest-bin" points="${polygonPoints(bin)}"/>${parts}</svg>`;
  const nest = new SvgNest();
  const root = nest.parseSvg(svgString);
  const binElement = root.querySelector("#nest-bin");
  if (!(binElement instanceof SVGElement)) {
    throw new Error("SVGNest could not parse the available sheet area.");
  }

  nest.config({
    rotations: Math.round(360 / (options.rotationStepDegrees ?? 5)),
    populationSize: 8,
    mutationRate: 10,
    spacing: 0,
    exploreConcave: true,
    workerUrl,
  });
  nest.setBin(binElement);

  return new Promise<{ placed: PackedItem[]; failed: PackingItem | null }>((resolve, reject) => {
    let bestPlaced: PackedItem[] | null = null;
    let bestEfficiency = Number.NEGATIVE_INFINITY;
    let settled = false;
    let timeout: number | null = null;
    let improvementTimeout: number | null = null;

    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (timeout !== null) window.clearTimeout(timeout);
      if (improvementTimeout !== null) window.clearTimeout(improvementTimeout);
      nest.stop();

      if (error) {
        reject(error);
        return;
      }

      const placed = bestPlaced ?? [];
      const placedIds = new Set(placed.map((item) => item.id));
      resolve({
        placed,
        failed: items.find((item) => !placedIds.has(item.id)) ?? null,
      });
    };

    timeout = window.setTimeout(() => finish(), maximumSearchTimeMs);

    try {
      const started = nest.start(
        () => {},
        (svgList, efficiency, placedCount, totalCount) => {
          if (!svgList?.[0]) return;
          const candidate = extractPlacedItems(svgList[0], items, options);
          debugTrialCount += 1;
          debugTrials.push({
            sequence: debugTrialCount,
            efficiency,
            placedCount,
            totalCount,
            placed: candidate,
          });
          if (debugTrials.length > maximumDebugTrials) debugTrials.shift();
          publishDebug();
          if (
            bestPlaced === null ||
            candidate.length > bestPlaced.length ||
            (candidate.length === bestPlaced.length && efficiency > bestEfficiency)
          ) {
            bestPlaced = candidate;
            bestEfficiency = efficiency;
            if (improvementTimeout !== null) window.clearTimeout(improvementTimeout);
            improvementTimeout = window.setTimeout(() => finish(), improvementWaitMs);
          }
          if (candidate.length === items.length) finish();
        },
      );
      publishDebug();
      if (!started) finish(new Error("SVGNest could not start the nesting search."));
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
    }
  });
}
