import ClipperLib from "clipper-lib";

export type Point = { x: number; y: number };

export function polygonBoundsArea(points: Point[]) {
  if (points.length < 3) return 0;
  let minX = points[0].x;
  let maxX = minX;
  let minY = points[0].y;
  let maxY = minY;
  for (let index = 1; index < points.length; index += 1) {
    const point = points[index];
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  }
  return (maxX - minX) * (maxY - minY);
}

function rotationComponents(rotation: number) {
  const radians = (rotation * Math.PI) / 180;
  const rawCosine = Math.cos(radians);
  const rawSine = Math.sin(radians);
  return {
    cosine: Math.abs(rawCosine) < 1e-10 ? 0 : rawCosine,
    sine: Math.abs(rawSine) < 1e-10 ? 0 : rawSine,
  };
}

export function rotatedBounds(width: number, height: number, rotation: number) {
  const { cosine: rawCosine, sine: rawSine } = rotationComponents(rotation);
  const cosine = Math.abs(rawCosine);
  const sine = Math.abs(rawSine);
  return {
    width: width * cosine + height * sine,
    height: width * sine + height * cosine,
  };
}

export type Trace = {
  /** Largest contour retained for compatibility with existing saved traces. */
  points: Point[];
  /** All disconnected outer contours belonging to this image. */
  paths?: Point[][];
  bounds: { x: number; y: number; width: number; height: number };
  sampleScale: number;
};

type Edge = {
  start: Point;
  end: Point;
  direction: number;
  used: boolean;
};

const pointKey = (point: Point) => `${point.x},${point.y}`;
const polygonScale = 1000;

function polygonArea(points: Point[]) {
  let area = 0;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    area += current.x * next.y - next.x * current.y;
  }
  return area / 2;
}

function simplifyRing(points: Point[]) {
  const simplified: Point[] = [];
  for (let index = 0; index < points.length; index += 1) {
    const previous = points[(index + points.length - 1) % points.length];
    const current = points[index];
    const next = points[(index + 1) % points.length];
    const cross =
      (current.x - previous.x) * (next.y - current.y) -
      (current.y - previous.y) * (next.x - current.x);
    if (Math.abs(cross) > 0.0001) simplified.push(current);
  }
  return simplified;
}

function unionPaths(paths: ClipperLib.Paths): ClipperLib.Paths {
  if (paths.length === 0) return [];
  const clipper = new ClipperLib.Clipper();
  clipper.StrictlySimple = true;
  clipper.AddPaths(paths, ClipperLib.PolyType.ptSubject, true);
  const solution: ClipperLib.Paths = [];
  clipper.Execute(
    ClipperLib.ClipType.ctUnion,
    solution,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero,
  );
  return solution;
}

function offsetPaths(paths: ClipperLib.Paths, distance: number): ClipperLib.Paths {
  const offsetter = new ClipperLib.ClipperOffset(2, 0.25 * polygonScale);
  offsetter.AddPaths(paths, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
  const solution: ClipperLib.Paths = [];
  offsetter.Execute(solution, distance);
  return solution;
}

function largestPath(paths: ClipperLib.Paths): ClipperLib.Path | null {
  return paths.reduce<ClipperLib.Path | null>(
    (largest, path) =>
      !largest || Math.abs(ClipperLib.Clipper.Area(path)) > Math.abs(ClipperLib.Clipper.Area(largest))
        ? path
        : largest,
    null,
  );
}

function toClipperPath(points: Point[], scale: number): ClipperLib.Path {
  return points.map((point) => ({
    X: Math.round(point.x * scale),
    Y: Math.round(point.y * scale),
  }));
}

function fromClipperPath(path: ClipperLib.Path, scale: number): Point[] {
  return path.map((point) => ({ x: point.X / scale, y: point.Y / scale }));
}

export function traceAlpha(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  threshold: number,
): Trace | null {
  const mask = new Uint8Array(width * height);
  for (let index = 0; index < mask.length; index += 1) {
    mask[index] = pixels[index * 4 + 3] >= threshold ? 1 : 0;
  }

  const edges: Edge[] = [];
  const addEdge = (start: Point, end: Point, direction: number) => {
    edges.push({ start, end, direction, used: false });
  };
  const filled = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < width && y < height && mask[y * width + x] === 1;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!filled(x, y)) continue;
      if (!filled(x, y - 1)) addEdge({ x, y }, { x: x + 1, y }, 0);
      if (!filled(x + 1, y)) addEdge({ x: x + 1, y }, { x: x + 1, y: y + 1 }, 1);
      if (!filled(x, y + 1)) addEdge({ x: x + 1, y: y + 1 }, { x, y: y + 1 }, 2);
      if (!filled(x - 1, y)) addEdge({ x, y: y + 1 }, { x, y }, 3);
    }
  }
  if (edges.length === 0) return null;

  const outgoing = new Map<string, number[]>();
  edges.forEach((edge, index) => {
    const key = pointKey(edge.start);
    const matches = outgoing.get(key) ?? [];
    matches.push(index);
    outgoing.set(key, matches);
  });

  const rings: ClipperLib.Paths = [];
  for (let edgeIndex = 0; edgeIndex < edges.length; edgeIndex += 1) {
    if (edges[edgeIndex].used) continue;
    const ring: Point[] = [];
    const first = edges[edgeIndex].start;
    let currentIndex = edgeIndex;
    let closed = false;
    while (!edges[currentIndex].used) {
      const current = edges[currentIndex];
      current.used = true;
      ring.push(current.start);
      if (pointKey(current.end) === pointKey(first)) {
        closed = true;
        break;
      }

      const candidates = (outgoing.get(pointKey(current.end)) ?? []).filter(
        (candidate) => !edges[candidate].used,
      );
      if (candidates.length === 0) break;
      const turnPriority = [1, 0, 3, 2];
      candidates.sort((left, right) => {
        const leftTurn = (edges[left].direction - current.direction + 4) % 4;
        const rightTurn = (edges[right].direction - current.direction + 4) % 4;
        return turnPriority.indexOf(leftTurn) - turnPriority.indexOf(rightTurn);
      });
      currentIndex = candidates[0];
    }

    const simplified = simplifyRing(ring);
    if (closed && simplified.length >= 3 && Math.abs(polygonArea(simplified)) >= 4) {
      rings.push(toClipperPath(simplified, 1));
    }
  }
  if (rings.length === 0) return null;

  const simplified = ClipperLib.Clipper.SimplifyPolygons(rings, ClipperLib.PolyFillType.pftEvenOdd);
  let closedPaths = unionPaths(simplified);
  if (closedPaths.length === 0) return null;

  const gapRadius = Math.max(1, Math.min(12, Math.round(Math.min(width, height) * 0.012)));
  const expanded = unionPaths(offsetPaths(closedPaths, gapRadius));
  if (expanded.length > 0) {
    const contracted = offsetPaths(expanded, -gapRadius);
    if (contracted.length > 0) closedPaths = unionPaths(contracted);
  }

  const outerPaths = closedPaths
    .filter((path) => ClipperLib.Clipper.Orientation(path))
    .map((path) => fromClipperPath(ClipperLib.Clipper.CleanPolygon(path, 0.75), 1))
    .filter((path) => path.length >= 3);
  if (outerPaths.length === 0) return null;
  const points = outerPaths.reduce((largest, path) =>
    !largest || Math.abs(polygonArea(path)) > Math.abs(polygonArea(largest)) ? path : largest,
  null as Point[] | null);
  if (!points) return null;
  const allPoints = outerPaths.flat();
  const xs = allPoints.map((point) => point.x);
  const ys = allPoints.map((point) => point.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return {
    points,
    paths: outerPaths,
    bounds: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
    sampleScale: 1,
  };
}

export function offsetPolygons(polygons: Point[][], distance: number): Point[][] {
  const scaledPaths = polygons.filter((path) => path.length >= 3).map((path) => toClipperPath(path, polygonScale));
  if (scaledPaths.length === 0) return [];
  const simplePaths = ClipperLib.Clipper.SimplifyPolygons(scaledPaths, ClipperLib.PolyFillType.pftEvenOdd);
  const normalized = unionPaths(simplePaths);
  if (normalized.length === 0) return polygons;
  const offsetPathsResult =
    distance === 0
      ? normalized
      : unionPaths(offsetPaths(normalized, distance * polygonScale));
  return offsetPathsResult
    .filter((path) => ClipperLib.Clipper.Orientation(path))
    .map((path) => fromClipperPath(ClipperLib.Clipper.CleanPolygon(path, 0.5), polygonScale))
    .filter((path) => path.length >= 3);
}

export function offsetPolygon(points: Point[], distance: number): Point[] {
  const paths = offsetPolygons([points], distance);
  return paths.reduce<Point[] | null>(
    (largest, path) => !largest || Math.abs(polygonArea(path)) > Math.abs(polygonArea(largest)) ? path : largest,
    null,
  ) ?? points;
}

export function convexHull(points: Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (sorted.length <= 2) return sorted;
  const cross = (origin: Point, a: Point, b: Point) =>
    (a.x - origin.x) * (b.y - origin.y) - (a.y - origin.y) * (b.x - origin.x);
  const lower: Point[] = [];
  for (const point of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) lower.pop();
    lower.push(point);
  }
  const upper: Point[] = [];
  for (const point of [...sorted].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) upper.pop();
    upper.push(point);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

export type PackingItem = {
  id: string;
  width: number;
  height: number;
  rotation?: number;
  shape?: Point[];
  shapes?: Point[][];
};

export function estimateAdditionalCopies(
  availableArea: number,
  existingFootprints: number[],
  sourceFootprintArea: number,
) {
  if (!(sourceFootprintArea > 0)) return 1;
  const occupiedArea = existingFootprints.reduce((total, area) => total + area, 0);
  const remainingArea = Math.max(0, availableArea - occupiedArea);
  return Math.max(1, Math.floor(remainingArea / sourceFootprintArea));
}

export type PackedItem = {
  id: string;
  width: number;
  height: number;
  x: number;
  y: number;
  centerX: number;
  centerY: number;
  rotation: number;
};

export type PackingOptions = {
  sheetWidth: number;
  sheetHeight: number;
  margin: number;
  registrationEnabled: boolean;
  registrationInset: number;
  registrationLength: number;
  registrationSafety: number;
  rotationStepDegrees?: number;
  rotations?: number;
  exploreConcave?: boolean;
  curveTolerance?: number;
};

type Rectangle = { x: number; y: number; width: number; height: number };

function intersects(a: Rectangle, b: Rectangle) {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function rectanglePolygon(rectangle: Rectangle): Point[] {
  return [
    { x: rectangle.x, y: rectangle.y },
    { x: rectangle.x + rectangle.width, y: rectangle.y },
    { x: rectangle.x + rectangle.width, y: rectangle.y + rectangle.height },
    { x: rectangle.x, y: rectangle.y + rectangle.height },
  ];
}

function polygonsOverlap(first: Point[], second: Point[]) {
  const clipper = new ClipperLib.Clipper();
  clipper.AddPath(toClipperPath(first, polygonScale), ClipperLib.PolyType.ptSubject, true);
  clipper.AddPath(toClipperPath(second, polygonScale), ClipperLib.PolyType.ptClip, true);
  const intersection: ClipperLib.Paths = [];
  clipper.Execute(
    ClipperLib.ClipType.ctIntersection,
    intersection,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero,
  );
  return intersection.some((path) => Math.abs(ClipperLib.Clipper.Area(path)) > 0);
}

function positionsWithin(minimum: number, maximum: number, step: number) {
  if (maximum < minimum) return [];
  const positions: number[] = [];
  for (let position = minimum; position <= maximum + 1e-8; position += step) {
    positions.push(Number(position.toFixed(4)));
  }
  if (positions.length === 0 || Math.abs(positions[positions.length - 1] - maximum) > 1e-6) {
    positions.push(maximum);
  }
  return positions;
}

function packingArea(item: PackingItem) {
  if (item.shapes?.length) {
    return item.shapes.reduce((total, shape) => total + Math.abs(polygonArea(shape)), 0);
  }
  const shape = item.shape && item.shape.length >= 3
    ? item.shape
    : rectanglePolygon({ x: 0, y: 0, width: item.width, height: item.height });
  return Math.abs(polygonArea(shape));
}

function packingShape(item: PackingItem) {
  if (item.shape && item.shape.length >= 3) return item.shape;
  if (item.shapes?.length) return convexHull(item.shapes.flat());
  return rectanglePolygon({ x: 0, y: 0, width: item.width, height: item.height });
}

export function packItems(items: PackingItem[], options: PackingOptions) {
  const placed: PackedItem[] = [];
  const { margin, sheetWidth, sheetHeight } = options;
  const rotationStep = Math.max(1, Math.min(180, options.rotationStepDegrees ?? 5));
  const positionStep = 2;
  const reservedExtent =
    options.registrationInset + options.registrationLength + options.registrationSafety;
  const reserved = options.registrationEnabled
    ? [
        { x: 0, y: 0, width: reservedExtent, height: reservedExtent },
        { x: sheetWidth - reservedExtent, y: 0, width: reservedExtent, height: reservedExtent },
        { x: 0, y: sheetHeight - reservedExtent, width: reservedExtent, height: reservedExtent },
        {
          x: sheetWidth - reservedExtent,
          y: sheetHeight - reservedExtent,
          width: reservedExtent,
          height: reservedExtent,
        },
      ]
    : [];
  const reservedPolygons = reserved.map((bounds) => ({
    points: rectanglePolygon(bounds),
    bounds,
  }));

  const sortedItems = [...items].sort(
    (a, b) => packingArea(b) - packingArea(a) || b.height - a.height,
  );

  let failed: PackingItem | null = null;
  const failedShapeSignatures = new Set<string>();
  const placedPolygons: Array<{ points: Point[]; bounds: Rectangle }> = [];
  type Candidate = {
    x: number;
    y: number;
    width: number;
    height: number;
    centerX: number;
    centerY: number;
    rotation: number;
    angleDistance: number;
  };
  for (const item of sortedItems) {
    const shape = packingShape(item);
    const shapeSignature = JSON.stringify([item.width, item.height, item.rotation ?? 0, shape]);
    if (failedShapeSignatures.has(shapeSignature)) {
      failed ??= item;
      continue;
    }
    const angles = new Set<number>([item.rotation ?? 0]);
    for (let angle = 0; angle < 180; angle += rotationStep) {
      angles.add(Number(angle.toFixed(4)));
    }
    let best: Candidate | null = null;

    for (const rotation of angles) {
      const { cosine, sine } = rotationComponents(rotation);
      const rotatedShape = shape.map((point) => {
        const x = point.x - item.width / 2;
        const y = point.y - item.height / 2;
        return { x: x * cosine - y * sine, y: x * sine + y * cosine };
      });
      const minX = Math.min(...rotatedShape.map((point) => point.x));
      const maxX = Math.max(...rotatedShape.map((point) => point.x));
      const minY = Math.min(...rotatedShape.map((point) => point.y));
      const maxY = Math.max(...rotatedShape.map((point) => point.y));
      const shapeWidth = maxX - minX;
      const shapeHeight = maxY - minY;
      const xPositions = positionsWithin(
        margin,
        sheetWidth - margin - shapeWidth,
        positionStep,
      );
      const yPositions = positionsWithin(
        margin,
        sheetHeight - margin - shapeHeight,
        positionStep,
      );
      const angleDifference = ((rotation - (item.rotation ?? 0)) % 180 + 180) % 180;
      const angleDelta = Math.min(angleDifference, 180 - angleDifference);
      let candidateForAngle: Candidate | null = null;
      angleSearch: for (const y of yPositions) {
        for (const x of xPositions) {
          const centerX = x - minX;
          const centerY = y - minY;
          const polygon = rotatedShape.map((point) => ({
            x: point.x + centerX,
            y: point.y + centerY,
          }));
          const bounds = { x, y, width: shapeWidth, height: shapeHeight };
          if (
            reservedPolygons.some(
              (zone) => intersects(bounds, zone.bounds) && polygonsOverlap(polygon, zone.points),
            ) ||
            placedPolygons.some(
              (placedPolygon) =>
                intersects(bounds, placedPolygon.bounds) &&
                polygonsOverlap(polygon, placedPolygon.points),
            )
          ) {
            continue;
          }
          candidateForAngle = {
            x,
            y,
            width: shapeWidth,
            height: shapeHeight,
            centerX,
            centerY,
            rotation,
            angleDistance: angleDelta,
          };
          break angleSearch;
        }
      }
      if (
        candidateForAngle &&
        (!best ||
          candidateForAngle.y < best.y ||
          (candidateForAngle.y === best.y && candidateForAngle.x < best.x) ||
          (candidateForAngle.y === best.y &&
            candidateForAngle.x === best.x &&
            candidateForAngle.angleDistance < best.angleDistance))
      ) {
        best = candidateForAngle;
      }
      if (best?.x === margin && best.y === margin && best.angleDistance === 0) break;
    }

    if (!best) {
      failed ??= item;
      failedShapeSignatures.add(shapeSignature);
      continue;
    }

    const polygon = rotatedShapeFromShape(shape, item.width, item.height, best.rotation, best.centerX, best.centerY);
    const packedItem = {
      id: item.id,
      x: best.x,
      y: best.y,
      width: best.width,
      height: best.height,
      centerX: best.centerX,
      centerY: best.centerY,
      rotation: best.rotation,
    };
    placed.push(packedItem);
    placedPolygons.push({
      points: polygon,
      bounds: { x: best.x, y: best.y, width: best.width, height: best.height },
    });
  }
  return { placed, failed };
}

function rotatedShapeFromShape(
  shape: Point[],
  width: number,
  height: number,
  rotation: number,
  centerX: number,
  centerY: number,
) {
  const { cosine, sine } = rotationComponents(rotation);
  return shape.map((point) => {
    const x = point.x - width / 2;
    const y = point.y - height / 2;
    return {
      x: x * cosine - y * sine + centerX,
      y: x * sine + y * cosine + centerY,
    };
  });
}
