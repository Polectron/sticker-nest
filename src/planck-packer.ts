import * as planck from "planck";
import ClipperLib from "clipper-lib";
import { isSimple, makeCCW, quickDecomp, removeCollinearPoints, removeDuplicatePoints } from "poly-decomp-es";
import type { PackingItem, PackingOptions, Point } from "./geometry";

type PlanckItem = PackingItem & { shapes?: Point[][]; centerX?: number; centerY?: number };
type PlanckSequenceResult = {
  placed: Array<{ id: string; centerX: number; centerY: number; rotation: number }>;
  failed: number;
};
type SimulationOptions = PackingOptions & {
  onFrame: (
    items: Array<{ id: string; centerX: number; centerY: number; rotation: number }>,
    motion: { rotation: number; x: number; y: number },
    collisionPolygons: Array<{ id: string; points: Point[]; radius: number; kind: "sticker" | "container" | "registration" }>,
    frameTime: number,
  ) => void;
  fixedId?: string | null;
  runSequence?: boolean;
  initialContainerRotation?: number;
};

const scale = 0.02; // 1 mm = 2 cm in the physics world.
const clipScale = 100_000;
const outlineToleranceMm = 0.35;
const gravity = 9.8;
const spawnDownwardVelocity = 2.5;
const velocityIterations = 8;
const positionIterations = 6;
const vec = (x: number, y: number) => planck.Vec2(x * scale, y * scale);
let activeRaf: number | null = null;
let activeRun = 0;
let activeFixedId: string | null = null;
let collisionDebugEnabled = false;
let activeWakeLoop: (() => void) | null = null;
let activeWorld: planck.World | null = null;
let activeContainerBody: planck.Body | null = null;
let activeContainerCenter = { x: 0, y: 0 };
let activeFixedLocalPose: { id: string; centerX: number; centerY: number; rotation: number } | null = null;
let activeSimulationBodies: Array<{ id: string; body: planck.Body }> = [];
let activeSequenceRestart: (() => Promise<PlanckSequenceResult>) | null = null;

export function setPlanckCollisionDebug(enabled: boolean) {
  collisionDebugEnabled = enabled;
  if (enabled) activeWakeLoop?.();
}

export function stopPlanckSimulation() {
  activeRun += 1;
  if (activeRaf !== null) cancelAnimationFrame(activeRaf);
  activeRaf = null;
  activeBodies.clear();
  activeSimulationBodies = [];
  activeFixedId = null;
  activeWakeLoop = null;
  activeWorld = null;
  activeContainerBody = null;
  activeFixedLocalPose = null;
  activeSequenceRestart = null;
}

export function setPlanckFixedSticker(id: string | null, centerX?: number, centerY?: number, rotation?: number) {
  activeFixedId = id;
  activeFixedLocalPose = id && centerX !== undefined && centerY !== undefined
    ? { id, centerX, centerY, rotation: rotation ?? 0 }
    : null;
  const body = activeBodies.get(id ?? "");
  for (const [stickerId, stickerBody] of activeBodies) {
    stickerBody.setType(stickerId === id ? "static" : "dynamic");
    stickerBody.setAwake(true);
  }
  if (body) {
    body.setLinearVelocity(planck.Vec2(0, 0));
    if (centerX !== undefined && centerY !== undefined) {
      const localPosition = planck.Vec2((centerX - activeContainerCenter.x) * scale, (centerY - activeContainerCenter.y) * scale);
      const worldPosition = activeContainerBody?.getWorldPoint(localPosition) ?? vec(centerX, centerY);
      const worldRotation = (activeContainerBody?.getAngle() ?? 0) + ((rotation ?? 0) * Math.PI) / 180;
      body.setTransform(worldPosition, worldRotation);
    }
  }
  activeWakeLoop?.();
}

export function addPlanckSticker(item: PlanckItem) {
  if (!activeWorld || !activeContainerBody) return false;
  const bodyEntry = createStickerBody(
    activeWorld,
    activeContainerBody,
    item,
    activeSimulationBodies.length,
    activeContainerCenter.x,
    activeContainerCenter.y,
    activeFixedId,
    true,
  );
  activeSimulationBodies.push(bodyEntry);
  activeWakeLoop?.();
  return true;
}

export function restartPlanckSequence() {
  return activeSequenceRestart?.() ?? null;
}

const activeBodies = new Map<string, planck.Body>();

function convexDecompose(points: Point[]) {
  const outlinePath = points.map((point) => ({
    X: Math.round(point.x * clipScale),
    Y: Math.round(point.y * clipScale),
  }));
  // Pixel tracing can leave adjacent vertices much closer than Box2D's
  // minimum feature size. Clean those slivers before convex decomposition.
  const cleanedPath = ClipperLib.Clipper.CleanPolygon(outlinePath, outlineToleranceMm * clipScale);
  if (cleanedPath.length < 3) return [];
  const polygon = cleanedPath.map((point) => [point.X / clipScale, point.Y / clipScale] as [number, number]);
  removeDuplicatePoints(polygon, 1e-6);
  removeCollinearPoints(polygon, 1e-4);
  if (polygon.length < 3 || !isSimple(polygon)) return [];
  makeCCW(polygon);
  const maxVertices = planck.Settings.maxPolygonVertices;

  // Clip every decomposition piece against the traced cutline. This makes
  // the red outline authoritative even if a decomposition yields stray area.
  const pieces = quickDecomp(polygon).flatMap((piece) => {
    const clipper = new ClipperLib.Clipper();
    clipper.StrictlySimple = true;
    const toPath = (ring: Array<[number, number]>) => ring.map(([x, y]) => ({
      X: Math.round(x * clipScale),
      Y: Math.round(y * clipScale),
    }));
    const solution: ClipperLib.Paths = [];
    clipper.AddPath(toPath(piece), ClipperLib.PolyType.ptSubject, true);
    clipper.AddPath(outlinePath, ClipperLib.PolyType.ptClip, true);
    clipper.Execute(
      ClipperLib.ClipType.ctIntersection,
      solution,
      ClipperLib.PolyFillType.pftEvenOdd,
      ClipperLib.PolyFillType.pftEvenOdd,
    );
    return solution
      .filter((path) => path.length >= 3 && Math.abs(ClipperLib.Clipper.Area(path)) > 1)
      .map((path) => path.map((point) => [point.X / clipScale, point.Y / clipScale] as [number, number]));
  });

  const convexPieces = pieces.flatMap((clippedPiece) => {
    removeDuplicatePoints(clippedPiece, 1e-6);
    removeCollinearPoints(clippedPiece, 1e-4);
    if (clippedPiece.length < 3 || !isSimple(clippedPiece)) return [];
    makeCCW(clippedPiece);
    return quickDecomp(clippedPiece);
  });

  return convexPieces.flatMap((piece) => {
    if (piece.length <= maxVertices) return [piece.map(([x, y]) => ({ x, y }))];
    // Planck caps each convex fixture's vertex count. Split a convex piece
    // along fan diagonals, grouping triangles into the largest safe fixtures.
    const split: Point[][] = [];
    for (let start = 1; start < piece.length - 1;) {
      const end = Math.min(start + maxVertices - 2, piece.length - 1);
      split.push([piece[0], ...piece.slice(start, end + 1)].map(([x, y]) => ({ x, y })));
      start = end;
    }
    return split;
  });
}

function safePolygonFixture(piece: Point[]) {
  const unique: planck.Vec2[] = [];
  const minVertexDistance = planck.Settings.linearSlop * 0.5;
  for (const point of piece) {
    const candidate = vec(point.x, point.y);
    if (unique.some((existing) => Math.hypot(existing.x - candidate.x, existing.y - candidate.y) < minVertexDistance)) continue;
    unique.push(candidate);
  }
  if (unique.length < 3) return null;
  const inputArea = Math.abs(unique.reduce((area, current, index) => {
    const next = unique[(index + 1) % unique.length];
    return area + current.x * next.y - next.x * current.y;
  }, 0)) / 2;
  if (inputArea < planck.Settings.linearSlop ** 2 * 0.1) return null;

  const inputBounds = {
    minX: Math.min(...unique.map((point) => point.x)),
    maxX: Math.max(...unique.map((point) => point.x)),
    minY: Math.min(...unique.map((point) => point.y)),
    maxY: Math.max(...unique.map((point) => point.y)),
  };
  const shape = planck.Polygon(unique);
  if (shape.m_count < 3) return null;
  const tolerance = planck.Settings.linearSlop;
  // Planck silently substitutes a 2 x 2 unit box for invalid polygons. Reject
  // that fallback instead of letting a sub-pixel sliver become a sheet-sized
  // collision fixture.
  if (shape.m_vertices.slice(0, shape.m_count).some((point) =>
    point.x < inputBounds.minX - tolerance
    || point.x > inputBounds.maxX + tolerance
    || point.y < inputBounds.minY - tolerance
    || point.y > inputBounds.maxY + tolerance
  )) return null;
  const shapeArea = Math.abs(shape.m_vertices.slice(0, shape.m_count).reduce((area, current, index, vertices) => {
    const next = vertices[(index + 1) % vertices.length];
    return area + current.x * next.y - next.x * current.y;
  }, 0)) / 2;
  if (shapeArea > inputArea * 1.05 + tolerance ** 2) return null;
  return shape;
}

function createStickerBody(
  world: planck.World,
  walls: planck.Body,
  item: PlanckItem,
  index: number,
  centerX: number,
  centerY: number,
  fixedId: string | null,
  applySpawnVelocity: boolean,
) {
  const containerAngle = walls.getAngle();
  const body = world.createBody({
    type: item.id === fixedId ? "static" : "dynamic",
    position: walls.getWorldPoint(planck.Vec2(
      ((item.centerX ?? centerX + ((index % 5) - 2) * 2) - centerX) * scale,
      ((item.centerY ?? centerY + ((index % 7) - 3) * 2) - centerY) * scale,
    )),
    angle: containerAngle + ((item.rotation ?? 0) * Math.PI) / 180,
    linearDamping: 0.12,
    angularDamping: 0.12,
    allowSleep: true,
    bullet: true,
  });
  const sources = item.shapes?.length
    ? item.shapes
    : [item.shape && item.shape.length >= 3
      ? item.shape
      : [{ x: 0, y: 0 }, { x: item.width, y: 0 }, { x: item.width, y: item.height }, { x: 0, y: item.height }]];
  for (const source of sources) {
    const local = source.map((p) => ({ x: p.x - item.width / 2, y: p.y - item.height / 2 }));
    const convexPieces = convexDecompose(local);
    for (const piece of convexPieces) {
      const shape = safePolygonFixture(piece);
      if (!shape) continue;
      body.createFixture(shape, {
        density: 0.5,
        friction: 0.08,
        restitution: 0.03,
      });
    }
  }
  activeBodies.set(item.id, body);
  if (item.id === fixedId || !applySpawnVelocity) {
    body.setLinearVelocity(planck.Vec2(0, 0));
    body.setAngularVelocity(0);
  } else {
    body.setLinearVelocity(planck.Vec2(
      (Math.random() - 0.5) * 0.5,
      spawnDownwardVelocity + (Math.random() - 0.5) * 0.1,
    ));
    body.setAngularVelocity((Math.random() - 0.5) * 0.7);
  }
  return { id: item.id, body };
}

export async function packWithPlanck(items: PlanckItem[], options: SimulationOptions) {
  stopPlanckSimulation();
  const runId = activeRun;
  activeBodies.clear();
  activeFixedId = options.fixedId ?? null;
  const world = planck.World({ gravity: planck.Vec2(0, gravity), allowSleep: true });
  const minX = options.margin;
  const minY = options.margin;
  const maxX = options.sheetWidth - options.margin;
  const maxY = options.sheetHeight - options.margin;
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const startRotation = (options.initialContainerRotation ?? 0) * Math.PI / 180;
  const walls = world.createBody({ type: "kinematic", position: vec(centerX, centerY), angle: startRotation });
  activeWorld = world;
  activeContainerBody = walls;
  activeContainerCenter = { x: centerX, y: centerY };
  const fixedItem = items.find((item) => item.id === activeFixedId);
  activeFixedLocalPose = fixedItem
    ? {
      id: fixedItem.id,
      centerX: fixedItem.centerX ?? centerX,
      centerY: fixedItem.centerY ?? centerY,
      rotation: fixedItem.rotation ?? 0,
    }
    : null;
  const hw = (maxX - minX) / 2;
  const hh = (maxY - minY) / 2;
  // Use overlapping solid strips instead of zero-thickness edges. Fast or
  // rotating sticker fixtures can tunnel through edge chains during shaking.
  // The inside face of each strip stays exactly on the original margin.
  const wallThickness = 10;
  const halfWallThickness = wallThickness * scale / 2;
  const wallFixture = { friction: 0.08, restitution: 0.03 };
  walls.createFixture(
    planck.Box(hw * scale + halfWallThickness, halfWallThickness, planck.Vec2(0, -hh * scale - halfWallThickness)),
    wallFixture,
  ).setUserData({ kind: "container" });
  walls.createFixture(
    planck.Box(hw * scale + halfWallThickness, halfWallThickness, planck.Vec2(0, hh * scale + halfWallThickness)),
    wallFixture,
  ).setUserData({ kind: "container" });
  walls.createFixture(
    planck.Box(halfWallThickness, hh * scale + halfWallThickness, planck.Vec2(-hw * scale - halfWallThickness, 0)),
    wallFixture,
  ).setUserData({ kind: "container" });
  walls.createFixture(
    planck.Box(halfWallThickness, hh * scale + halfWallThickness, planck.Vec2(hw * scale + halfWallThickness, 0)),
    wallFixture,
  ).setUserData({ kind: "container" });
  if (options.registrationEnabled) {
    const depth = Math.max(0, options.registrationInset + options.registrationLength + options.registrationSafety - options.margin);
    const half = depth * scale / 2;
    if (half > 0) {
      for (const x of [minX + depth / 2, maxX - depth / 2]) {
        for (const y of [minY + depth / 2, maxY - depth / 2]) {
          walls.createFixture(
            planck.Box(half, half, planck.Vec2((x - centerX) * scale, (y - centerY) * scale)),
            { friction: 0.08 },
          ).setUserData({ kind: "registration" });
        }
      }
    }
  }

  activeSimulationBodies = items.map((item, index) =>
    createStickerBody(world, walls, item, index, centerX, centerY, options.fixedId ?? null, false));

  // Give the kinematic container short, ultrasonic-like linear shake bursts,
  // then leave gravity and sticker collisions running with the sheet still.
  const shakeFrequency = 18;
  const shakeAmplitudeMm = 0.6;
  const burstDuration = 0.5; // Nine full cycles per burst, ending at zero displacement.
  const restDuration = 0.18;
  const burstCount = 12; // Continue shaking for ~2.9 s after the half-turn ends.
  const burstPeriod = burstDuration + restDuration;
  const shakeDuration = burstPeriod * burstCount;
  const rotationSpeed = 0.6; // Twice the previous 0.3 rad/s container rotation.
  let sequenceEnabled = options.runSequence !== false;
  let sequenceStartRotation = startRotation;
  let targetRotation = sequenceEnabled ? startRotation + Math.PI : startRotation;
  let rotationDuration = (targetRotation - sequenceStartRotation) / rotationSpeed;
  let initialSequenceDuration = sequenceEnabled ? Math.max(shakeDuration, rotationDuration) : 0;
  let physicsAccumulator = 0;
  let simulationElapsed = 0;
  let simulatedMotion = { rotation: sequenceStartRotation * 180 / Math.PI, x: 0, y: 0 };
  let lastTime = performance.now();
  let resolveInitial: ((value: { placed: Array<{ id: string; centerX: number; centerY: number; rotation: number }>; failed: number }) => void) | null = null;
  let initialSequence = new Promise<PlanckSequenceResult>((resolve) => { resolveInitial = resolve; });
  let initialResolved = false;
  let lastWallX = centerX;
  let lastWallY = centerY;
  let lastWallAngle = startRotation;
  let lastWallVelocityX = 0;
  let lastWallVelocityY = 0;
  let lastWallAngularVelocity = 0;
  let lastStateAt = -Infinity;
  let cachedState: Array<{ id: string; centerX: number; centerY: number; rotation: number }> = [];
  let lastCollisionDebugAt = -Infinity;
  let cachedCollisionPolygons: Array<{ id: string; points: Point[]; radius: number; kind: "sticker" | "container" | "registration" }> = [];
  let framePending = false;
  let hasPublishedFrame = false;
  activeSequenceRestart = () => {
    sequenceEnabled = true;
    sequenceStartRotation = walls.getAngle();
    targetRotation = sequenceStartRotation + Math.PI;
    rotationDuration = Math.PI / rotationSpeed;
    initialSequenceDuration = Math.max(shakeDuration, rotationDuration);
    physicsAccumulator = 0;
    simulationElapsed = 0;
    simulatedMotion = { rotation: sequenceStartRotation * 180 / Math.PI, x: 0, y: 0 };
    lastTime = performance.now();
    initialResolved = false;
    initialSequence = new Promise<PlanckSequenceResult>((resolve) => { resolveInitial = resolve; });
    for (const { body } of activeSimulationBodies) body.setAwake(true);
    activeWakeLoop?.();
    return initialSequence;
  };
  const scheduleFrame = () => {
    if (runId !== activeRun || framePending) return;
    framePending = true;
    activeRaf = requestAnimationFrame(frame);
  };
  const frame = (now: number) => {
      framePending = false;
      activeRaf = null;
      if (runId !== activeRun) return;
      const dt = Math.min((now - lastTime) / 1000, 1 / 30);
      lastTime = now;
      const sequenceRunning = sequenceEnabled && simulationElapsed < initialSequenceDuration;
      const hasAwakeBodies = activeSimulationBodies.some(({ body }) => body.isAwake());
      const shouldStepWorld = sequenceRunning || hasAwakeBodies;
      if (shouldStepWorld) physicsAccumulator += dt;
      else physicsAccumulator = 0;
      let stepped = false;
      while (shouldStepWorld) {
        const highFrequencyMotion = sequenceEnabled && simulationElapsed < initialSequenceDuration;
        const stepDuration = highFrequencyMotion ? 1 / 120 : 1 / 60;
        if (physicsAccumulator + 1e-9 < stepDuration) break;
        physicsAccumulator -= stepDuration;
        simulationElapsed += stepDuration;
        stepped = true;
        const stepElapsed = simulationElapsed;
        let canvasX = 0;
        let canvasY = 0;
        const angle = stepElapsed < rotationDuration
          ? Math.min(sequenceStartRotation + stepElapsed * rotationSpeed, targetRotation)
          : targetRotation;
        const canvasRotation = angle * 180 / Math.PI;
        let velocityX = 0;
        let velocityY = 0;
        const burstIndex = Math.floor(stepElapsed / burstPeriod);
        const burstTime = stepElapsed - burstIndex * burstPeriod;
        if (sequenceEnabled && stepElapsed < initialSequenceDuration && burstIndex < burstCount && burstTime < burstDuration) {
          const phase = burstTime * shakeFrequency * Math.PI * 2;
          const displacement = shakeAmplitudeMm * Math.sin(phase);
          const velocity = shakeAmplitudeMm * shakeFrequency * Math.PI * 2 * Math.cos(phase);
          if (burstIndex % 2 === 0) {
            canvasX = displacement;
            velocityX = velocity;
          } else {
            canvasY = displacement;
            velocityY = velocity;
          }
        }
        const wallX = centerX + canvasX;
        const wallY = centerY + canvasY;
        const wallVelocityX = velocityX * scale;
        const wallVelocityY = velocityY * scale;
        const wallAngularVelocity = angle < targetRotation ? rotationSpeed : 0;
        if (wallX !== lastWallX || wallY !== lastWallY || angle !== lastWallAngle) {
          walls.setTransform(vec(wallX, wallY), angle);
          lastWallX = wallX;
          lastWallY = wallY;
          lastWallAngle = angle;
        }
        if (wallVelocityX !== lastWallVelocityX || wallVelocityY !== lastWallVelocityY) {
          walls.setLinearVelocity(planck.Vec2(wallVelocityX, wallVelocityY));
          lastWallVelocityX = wallVelocityX;
          lastWallVelocityY = wallVelocityY;
        }
        if (wallAngularVelocity !== lastWallAngularVelocity) {
          walls.setAngularVelocity(wallAngularVelocity);
          lastWallAngularVelocity = wallAngularVelocity;
        }
        if (activeFixedLocalPose && activeFixedId === activeFixedLocalPose.id) {
          const fixedBody = activeBodies.get(activeFixedLocalPose.id);
          if (fixedBody) {
            const localPosition = planck.Vec2(
              (activeFixedLocalPose.centerX - centerX) * scale,
              (activeFixedLocalPose.centerY - centerY) * scale,
            );
            fixedBody.setTransform(
              walls.getWorldPoint(localPosition),
              walls.getAngle() + activeFixedLocalPose.rotation * Math.PI / 180,
            );
          }
        }
        world.step(stepDuration, velocityIterations, positionIterations);
        simulatedMotion = { rotation: canvasRotation, x: canvasX, y: canvasY };
      }
      const sequenceFinished = !initialResolved
        && simulationElapsed >= initialSequenceDuration
        && (stepped || activeSimulationBodies.length === 0);
      if (stepped && (now - lastStateAt >= 1000 / 30 || sequenceFinished)) {
        cachedState = activeSimulationBodies.filter(({ id, body }) => id !== activeFixedId && body.getType() === "dynamic").map(({ id, body }) => {
          const localPosition = walls.getLocalPoint(body.getPosition());
          return {
            id,
            centerX: centerX + localPosition.x / scale,
            centerY: centerY + localPosition.y / scale,
            rotation: ((body.getAngle() - walls.getAngle()) * 180 / Math.PI + 3600) % 360,
          };
        });
        lastStateAt = now;
      }
      const state = cachedState;
      if (!collisionDebugEnabled) {
        cachedCollisionPolygons = [];
      } else if (now - lastCollisionDebugAt >= 100) {
        cachedCollisionPolygons = [
          ...[...(() => {
            const fixtures: planck.Fixture[] = [];
            for (let fixture = walls.getFixtureList(); fixture; fixture = fixture.getNext()) fixtures.push(fixture);
            return fixtures;
          })()].flatMap((fixture, index) => {
            const shape = fixture.getShape();
            if (shape.getType() !== "polygon") return [];
            const polygon = shape as planck.PolygonShape;
            const data = fixture.getUserData() as { kind?: "container" | "registration" } | undefined;
            const kind = data?.kind ?? "container";
            return [{
              id: `${kind}-${index}`,
              kind,
              points: polygon.m_vertices.slice(0, polygon.m_count).map((vertex) => ({
                // Render fixture points in sheet-local coordinates. The SVG
                // applies the same visible rotation as the moving container.
                x: centerX + vertex.x / scale,
                y: centerY + vertex.y / scale,
              })),
              radius: polygon.getRadius() / scale,
            }];
          }),
          ...activeSimulationBodies.flatMap(({ id, body }) => {
          const polygons: Array<{ id: string; points: Point[]; radius: number; kind: "sticker" | "registration" }> = [];
          for (let fixture = body.getFixtureList(); fixture; fixture = fixture.getNext()) {
            const shape = fixture.getShape();
            if (shape.getType() !== "polygon") continue;
            const polygon = shape as planck.PolygonShape;
            const points = polygon.m_vertices.slice(0, polygon.m_count).map((vertex) => {
              const localPoint = walls.getLocalPoint(body.getWorldPoint(vertex));
              return { x: centerX + localPoint.x / scale, y: centerY + localPoint.y / scale };
            });
            polygons.push({ id, points, radius: polygon.getRadius() / scale, kind: "sticker" });
          }
          return polygons;
          }),
        ];
        lastCollisionDebugAt = now;
      }
      options.onFrame(state, simulatedMotion, cachedCollisionPolygons, now);
      hasPublishedFrame = true;
      if (sequenceFinished) {
        initialResolved = true;
        resolveInitial?.({ placed: state, failed: 0 });
      }
      // Sleep settled worlds between frames. Selection wakes bodies, and the
      // next frame is requested by setPlanckFixedSticker or collision debug.
      if ((sequenceEnabled && simulationElapsed < initialSequenceDuration)
        || activeSimulationBodies.some(({ body }) => body.isAwake())
        || collisionDebugEnabled
        || !hasPublishedFrame) scheduleFrame();
  };
  activeWakeLoop = scheduleFrame;
  scheduleFrame();
  return initialSequence;
}
