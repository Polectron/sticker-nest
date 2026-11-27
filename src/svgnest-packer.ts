import SvgNest from "svgnest-mjs";
import workerUrl from "svgnest-mjs/nestWorker?url";
import {
  rotatedBounds,
  type PackedItem,
  type PackingItem,
  type PackingOptions,
  type Point,
} from "./geometry";

const maximumSearchTimeMs = 30000;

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

function extractPlacedItems(
  svg: SVGElement,
  items: PackingItem[],
  options: PackingOptions,
  inputOffsets: Point[],
) {
  const placed: PackedItem[] = [];

  for (const group of Array.from(svg.querySelectorAll(":scope > g"))) {
    const shape = group.querySelector('[id^="sticker-part-"]');
    const matchId = shape?.id.match(/^sticker-part-(\d+)$/);
    const transform = group.getAttribute("transform") ?? "";
    const translate = transform.match(/translate\(\s*([-+\d.eE]+)[,\s]+([-+\d.eE]+)\s*\)/);
    const rotate = transform.match(/rotate\(\s*([-+\d.eE]+)/);
    if (!matchId || !translate || !rotate) continue;

    const itemIndex = Number(matchId[1]);
    const item = items[itemIndex];
    if (!item) continue;
    const rotation = Number(rotate[1]);
    const radians = (rotation * Math.PI) / 180;
    const centerX = item.width / 2;
    const centerY = item.height / 2;
    const rotatedCenterX = centerX * Math.cos(radians) - centerY * Math.sin(radians);
    const rotatedCenterY = centerX * Math.sin(radians) + centerY * Math.cos(radians);
    const inputOffset = inputOffsets[itemIndex];
    const rotatedOffsetX = inputOffset.x * Math.cos(radians) - inputOffset.y * Math.sin(radians);
    const rotatedOffsetY = inputOffset.x * Math.sin(radians) + inputOffset.y * Math.cos(radians);
    const x = Number(translate[1]) + rotatedOffsetX + options.margin - centerX + rotatedCenterX;
    const y = Number(translate[2]) + rotatedOffsetY + options.margin - centerY + rotatedCenterY;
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
  const inputOffsets: Point[] = [];
  let nextInputX = 0;
  const parts = items.map((item, index) => {
    const shape = item.shape && item.shape.length >= 3
      ? item.shape
      : [
          { x: 0, y: 0 },
          { x: item.width, y: 0 },
          { x: item.width, y: item.height },
          { x: 0, y: item.height },
        ];
    const minX = Math.min(...shape.map((point) => point.x));
    const maxX = Math.max(...shape.map((point) => point.x));
    const minY = Math.min(...shape.map((point) => point.y));
    // SVGNest treats contained input polygons as holes, so keep independent stickers disjoint.
    const offset = { x: nextInputX - minX, y: -minY };
    inputOffsets.push(offset);
    nextInputX += maxX - minX + 1;
    const separatedShape = shape.map((point) => ({
      x: point.x + offset.x,
      y: point.y + offset.y,
    }));
    return `<polygon id="sticker-part-${index}" points="${polygonPoints(separatedShape)}"/>`;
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
    rotations: options.rotations ?? Math.round(360 / (options.rotationStepDegrees ?? 5)),
    exploreConcave: options.exploreConcave ?? true,
    curveTolerance: options.curveTolerance ?? 0.3,
    populationSize: 16,
    mutationRate: 10,
    spacing: 0,
    workerUrl,
  });
  nest.setBin(binElement);

  return new Promise<{ placed: PackedItem[]; failed: PackingItem | null }>((resolve, reject) => {
    let bestPlaced: PackedItem[] | null = null;
    let bestEfficiency = Number.NEGATIVE_INFINITY;
    let settled = false;
    let timeout: number | null = null;

    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (timeout !== null) window.clearTimeout(timeout);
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
        (svgList, efficiency) => {
          if (!svgList?.[0]) return;
          const candidate = extractPlacedItems(svgList[0], items, options, inputOffsets);
          if (
            bestPlaced === null ||
            candidate.length > bestPlaced.length ||
            (candidate.length === bestPlaced.length && efficiency > bestEfficiency)
          ) {
            bestPlaced = candidate;
            bestEfficiency = efficiency;
          }
          if (candidate.length === items.length) finish();
        },
      );
      if (!started) finish(new Error("SVGNest could not start the nesting search."));
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
    }
  });
}
