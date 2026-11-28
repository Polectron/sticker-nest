import assert from "node:assert/strict";
import test from "node:test";
import {
  estimateAdditionalCopies,
  offsetPolygon,
  packItems,
  polygonBoundsArea,
  rotatedBounds,
  traceAlpha,
  type Point,
} from "../src/geometry.ts";

function segmentsIntersect(a: Point, b: Point, c: Point, d: Point) {
  const orientation = (first: Point, second: Point, third: Point) =>
    Math.sign(
      (second.x - first.x) * (third.y - first.y) -
        (second.y - first.y) * (third.x - first.x),
    );
  const first = orientation(a, b, c);
  const second = orientation(a, b, d);
  const third = orientation(c, d, a);
  const fourth = orientation(c, d, b);
  return first !== second && third !== fourth;
}

function assertSimpleLoop(points: Point[]) {
  assert.ok(points.length >= 3);
  for (let first = 0; first < points.length; first += 1) {
    const firstStart = points[first];
    const firstEnd = points[(first + 1) % points.length];
    for (let second = first + 1; second < points.length; second += 1) {
      if (second === first + 1 || (second + 1) % points.length === first) continue;
      assert.equal(
        segmentsIntersect(firstStart, firstEnd, points[second], points[(second + 1) % points.length]),
        false,
        `segments ${first} and ${second} cross`,
      );
    }
  }
}

test("traceAlpha closes small gaps and returns the shared outer perimeter", () => {
  const width = 60;
  const height = 40;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 5; y < 35; y += 1) {
    for (const [left, right] of [[5, 20], [22, 38]]) {
      for (let x = left; x < right; x += 1) {
        pixels[(y * width + x) * 4 + 3] = 255;
      }
    }
  }

  const trace = traceAlpha(pixels, width, height, 32);

  assert.ok(trace);
  assert.ok(trace.bounds.width > 30);
  assertSimpleLoop(trace.points);
});

test("offsetPolygon cleans concave offsets into one non-crossing outer loop", () => {
  const concave = [
    { x: 0, y: 0 },
    { x: 30, y: 0 },
    { x: 30, y: 30 },
    { x: 18, y: 30 },
    { x: 18, y: 8 },
    { x: 14, y: 8 },
    { x: 14, y: 30 },
    { x: 0, y: 30 },
  ];

  const outline = offsetPolygon(concave, 3);

  assertSimpleLoop(outline);
  assert.ok(Math.min(...outline.map((point) => point.x)) < 0);
  assert.ok(Math.max(...outline.map((point) => point.x)) > 30);
});

test("polygonBoundsArea uses the full packing footprint for concave shapes", () => {
  const concave = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 10 },
    { x: 10, y: 10 },
    { x: 10, y: 100 },
    { x: 0, y: 100 },
  ];

  assert.equal(polygonBoundsArea(concave), 10_000);
});

test("estimateAdditionalCopies subtracts mixed existing footprints and rounds down", () => {
  const existingFootprints = Array.from({ length: 16 }, (_, index) =>
    index < 8 ? 2_000 : 3_200,
  );

  assert.equal(estimateAdditionalCopies(52_000, existingFootprints, 2_500), 4);
});

test("estimateAdditionalCopies returns zero when no additional copy fits", () => {
  assert.equal(estimateAdditionalCopies(10_000, [9_000], 2_000), 0);
});

test("packItems rotates an item by 90 degrees when needed to fit", () => {
  const options = {
    sheetWidth: 100,
    sheetHeight: 180,
    margin: 5,
    registrationEnabled: false,
    registrationInset: 0,
    registrationLength: 0,
    registrationSafety: 0,
  };
  const result = packItems([{ id: "wide", width: 170, height: 70 }], options);

  assert.equal(result.failed, null);
  assert.deepEqual(result.placed, [
    {
      id: "wide",
      width: 70,
      height: 170,
      x: 5,
      y: 5,
      centerX: 40,
      centerY: 90,
      rotation: 90,
    },
  ]);

  const alreadyFits = packItems([{ id: "portrait", width: 70, height: 170 }], options);
  assert.deepEqual(alreadyFits.placed, [
    {
      id: "portrait",
      width: 70,
      height: 170,
      x: 5,
      y: 5,
      centerX: 40,
      centerY: 90,
      rotation: 0,
    },
  ]);
});

test("packItems searches intermediate 5 degree rotations", () => {
  const result = packItems(
    [{ id: "diagonal", width: 100, height: 20 }],
    {
      sheetWidth: 96,
      sheetHeight: 96,
      margin: 5,
      registrationEnabled: false,
      registrationInset: 0,
      registrationLength: 0,
      registrationSafety: 0,
      rotationStepDegrees: 5,
    },
  );

  assert.equal(result.failed, null);
  assert.equal(result.placed[0].rotation, 45);
  assert.ok(result.placed[0].width <= 86);
  assert.ok(result.placed[0].height <= 86);
});

test("packItems continues after an item cannot fit", () => {
  const result = packItems(
    [
      { id: "too-large", width: 150, height: 150 },
      { id: "small", width: 20, height: 20 },
    ],
    {
      sheetWidth: 110,
      sheetHeight: 110,
      margin: 5,
      registrationEnabled: false,
      registrationInset: 0,
      registrationLength: 0,
      registrationSafety: 0,
    },
  );

  assert.equal(result.failed?.id, "too-large");
  assert.deepEqual(result.placed.map((item) => item.id), ["small"]);
});

test("packItems nests into concave space using traced shapes", () => {
  const result = packItems(
    [
      {
        id: "concave",
        width: 50,
        height: 50,
        shape: [
          { x: 0, y: 0 },
          { x: 50, y: 0 },
          { x: 50, y: 50 },
          { x: 40, y: 50 },
          { x: 40, y: 10 },
          { x: 10, y: 10 },
          { x: 10, y: 50 },
          { x: 0, y: 50 },
        ],
      },
      { id: "small", width: 20, height: 20 },
    ],
    {
      sheetWidth: 50,
      sheetHeight: 50,
      margin: 0,
      registrationEnabled: false,
      registrationInset: 0,
      registrationLength: 0,
      registrationSafety: 0,
    },
  );

  assert.equal(result.failed, null);
  const small = result.placed.find((item) => item.id === "small");
  assert.ok(small);
  assert.equal(small.x, 10);
  assert.equal(small.y, 10);
});

test("rotatedBounds returns the axis-aligned bounds for free angles", () => {
  assert.deepEqual(rotatedBounds(80, 40, 90), { width: 40, height: 80 });

  const diagonal = rotatedBounds(100, 50, 45);
  assert.ok(Math.abs(diagonal.width - 106.066) < 0.001);
  assert.ok(Math.abs(diagonal.height - 106.066) < 0.001);
});
