import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, parseProbe, measureFrame, movingSpan, summarize, easings } from '../motion.mjs';

// Rows for an element that holds at x = 100, moves 400 px along x with the given curve
// over durationMs starting at startMs, then holds again, sampled at fps.
function syntheticRows(curve, { fps = 60, startMs = 200, durationMs = 600, totalMs = 1200 } = {}) {
  const rows = [];
  for (let frame = 0; frame * (1000 / fps) <= totalMs; frame++) {
    const t = frame * (1000 / fps);
    const p = Math.min(1, Math.max(0, (t - startMs) / durationMs));
    rows.push({ frame, t, x: Math.round(100 + 400 * curve(p)), y: 50, area: 400 });
  }
  return rows;
}

test('parseArgs reads positionals and every option', () => {
  const args = parseArgs(['clip.mp4', '1.5', '2', '--crop', '10:20:300:200', '--mode', 'bright', '--threshold', '128']);
  assert.deepEqual(args, { video: 'clip.mp4', start: 1.5, length: 2, mode: 'bright', threshold: 128, crop: { x: 10, y: 20, w: 300, h: 200 } });
});

test('parseArgs rejects a missing video, an unknown mode and a malformed crop', () => {
  assert.throws(() => parseArgs([]), /missing video/);
  assert.throws(() => parseArgs(['clip.mp4', '0', '1', '--mode', 'color']), /--mode must be one of/);
  assert.throws(() => parseArgs(['clip.mp4', '0', '1', '--crop', '10:20:0:5']), /--crop must be/);
});

test('parseProbe turns a fractional frame rate into fps', () => {
  const probe = parseProbe('width=1920\nheight=1080\nr_frame_rate=30000/1001\n');
  assert.equal(probe.width, 1920);
  assert.equal(probe.height, 1080);
  assert.ok(Math.abs(probe.fps - 29.97) < 0.01);
});

test('measureFrame finds the centroid of bright pixels and reports none on an empty frame', () => {
  const width = 10;
  const frame = Buffer.alloc(100);
  for (const [x, y] of [[6, 2], [7, 2], [6, 3], [7, 3]]) frame[y * width + x] = 255;
  assert.deepEqual(measureFrame(frame, frame, width, 'bright', 128), { x: 7, y: 3, area: 4 });
  assert.deepEqual(measureFrame(Buffer.alloc(100), null, width, 'bright', 128), { x: -1, y: -1, area: 0 });
});

test('movingSpan drops the holds before and after the move', () => {
  const rows = [0, 0, 0, 5, 10, 15, 15, 15].map((x, i) => ({ t: i, x, y: 0 }));
  assert.deepEqual(movingSpan(rows).map((r) => r.x), [0, 5, 10, 15]);
});

for (const name of ['linear', 'ease-out', 'ease-in-out']) {
  test(`summarize picks ${name} for a move made with ${name}`, () => {
    const summary = summarize(syntheticRows(easings[name]), 4);
    assert.equal(summary.ok, true);
    assert.equal(summary.fits[0].name, name);
    assert.equal(summary.distance, 400);
  });
}

test('summarize measures start and duration of a move with no slow end', () => {
  const summary = summarize(syntheticRows(easings.linear), 4);
  assert.ok(Math.abs(summary.start - 200) <= 1000 / 60, `start ${summary.start}`);
  assert.ok(Math.abs(summary.duration - 600) <= 1000 / 60, `duration ${summary.duration}`);
});

test('summarize reports overshoot for a spring-like move', () => {
  const summary = summarize(syntheticRows(easings['spring-like']), 4);
  assert.ok(summary.overshoot > 0.02, `overshoot ${summary.overshoot}`);
});

test('summarize refuses when the element never moves or is barely seen', () => {
  const still = syntheticRows(() => 0);
  assert.equal(summarize(still, 4).ok, false);
  assert.equal(summarize(still, 10_000).ok, false);
});
