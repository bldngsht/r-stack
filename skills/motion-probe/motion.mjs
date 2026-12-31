// Pure parts of the motion tracker: argument parsing, ffprobe parsing, per-frame
// measurement and the easing fit. Nothing here touches the disk or spawns a process,
// so all of it can be tested without a video.

export const USAGE =
  'usage: node track.mjs <video> <start-seconds> <length-seconds> [--crop x:y:w:h] [--mode diff|bright|dark] [--threshold 40]';

export const MODES = ['diff', 'bright', 'dark'];

// A best fit with a larger root-mean-square error than this is reported as no clean fit.
export const CLEAN_FIT_RMS = 0.15;

// Peak progress past 1 that counts as overshoot; below it is rounding noise.
const OVERSHOOT_MIN = 0.02;

// Progress curves for a move from 0 to 1 over t in [0, 1].
export const easings = {
  linear: (t) => t,
  'ease-out': (t) => 1 - (1 - t) ** 3,
  'ease-in-out': (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2),
  'ease-out-quint': (t) => 1 - (1 - t) ** 5,
  'spring-like': (t) => 1 - Math.exp(-6 * t) * Math.cos(8 * t),
};

export function parseArgs(argv) {
  const [video, start = '0', length = '3', ...flags] = argv;
  if (!video || video.startsWith('--')) throw new Error('missing video path');
  const out = { video, start: Number(start), length: Number(length), mode: 'diff', threshold: 40, crop: null };
  if (!Number.isFinite(out.start) || out.start < 0) throw new Error(`start must be a number of seconds >= 0, got "${start}"`);
  if (!Number.isFinite(out.length) || out.length <= 0) throw new Error(`length must be a number of seconds > 0, got "${length}"`);

  for (let i = 0; i < flags.length; i += 2) {
    const flag = flags[i];
    const value = flags[i + 1];
    if (value === undefined) throw new Error(`${flag} needs a value`);
    if (flag === '--crop') out.crop = parseCrop(value);
    else if (flag === '--mode') out.mode = parseMode(value);
    else if (flag === '--threshold') out.threshold = parseThreshold(value);
    else throw new Error(`unknown option "${flag}"`);
  }
  return out;
}

function parseCrop(value) {
  const parts = value.split(':').map(Number);
  const valid = parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0) && parts[2] > 0 && parts[3] > 0;
  if (!valid) throw new Error(`--crop must be x:y:w:h in whole pixels with w and h above 0, got "${value}"`);
  const [x, y, w, h] = parts;
  return { x, y, w, h };
}

function parseMode(value) {
  if (!MODES.includes(value)) throw new Error(`--mode must be one of ${MODES.join(', ')}, got "${value}"`);
  return value;
}

function parseThreshold(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 255) throw new Error(`--threshold must be a number from 0 to 255, got "${value}"`);
  return n;
}

// Reads the output of: ffprobe -show_entries stream=width,height,r_frame_rate -of default=nw=1
export function parseProbe(text) {
  const get = (key) => {
    const match = text.match(new RegExp(`^${key}=(.+)$`, 'm'));
    if (!match) throw new Error(`ffprobe output has no ${key}; is this a video file?`);
    return match[1].trim();
  };
  const [num, den] = get('r_frame_rate').split('/').map(Number);
  const fps = num / (den || 1);
  const width = Number(get('width'));
  const height = Number(get('height'));
  if (!(fps > 0) || !(width > 0) || !(height > 0)) throw new Error('ffprobe reported no usable frame size or frame rate');
  return { width, height, fps };
}

// Centroid and count of the pixels that the mode selects in one grayscale frame.
// diff compares against the reference frame (the window's first frame); bright and dark
// compare against the threshold. Returns x = y = -1 when no pixel is selected.
export function measureFrame(frame, reference, width, mode, threshold) {
  let area = 0;
  let sumX = 0;
  let sumY = 0;
  for (let p = 0; p < frame.length; p++) {
    const v = frame[p];
    const hit = mode === 'bright' ? v > threshold
      : mode === 'dark' ? v < threshold
      : Math.abs(v - reference[p]) > threshold;
    if (!hit) continue;
    area++;
    sumX += p % width;
    sumY += Math.floor(p / width);
  }
  if (area === 0) return { x: -1, y: -1, area };
  return { x: Math.round(sumX / area), y: Math.round(sumY / area), area };
}

// From the last frame before the first change of position to the first frame after the
// last change, so a hold before or after the move does not stretch the fitted span.
export function movingSpan(seen) {
  const samePlace = (p, q) => p.x === q.x && p.y === q.y;
  let first = 0;
  while (first < seen.length - 1 && samePlace(seen[first], seen[first + 1])) first++;
  let last = seen.length - 1;
  while (last > 0 && samePlace(seen[last], seen[last - 1])) last--;
  if (last - first < 2) return seen;
  return seen.slice(first, last + 1);
}

// Ranks every easing by the root-mean-square error between its curve and the measured
// progress; samples are { t, progress } with t in ms from the start of the move.
export function fitEasings(samples, spanMs) {
  return Object.entries(easings)
    .map(([name, curve]) => {
      const squared = samples.reduce((sum, s) => sum + (s.progress - curve(s.t / spanMs)) ** 2, 0);
      return { name, rms: Math.sqrt(squared / samples.length) };
    })
    .sort((p, q) => p.rms - q.rms);
}

// rows: [{ frame, t, x, y, area }] with t in ms from the window start.
// Rows with fewer than minArea tracked pixels count as "element not seen".
export function summarize(rows, minArea) {
  const seen = rows.filter((r) => r.area >= minArea);
  if (seen.length < 3) return { ok: false, reason: 'fewer than 3 frames with tracked pixels' };

  const moving = movingSpan(seen);
  const a = moving[0];
  const b = moving[moving.length - 1];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
  const total = axis === 'x' ? dx : dy;
  if (total === 0) return { ok: false, reason: 'the tracked pixels do not change position' };

  const samples = moving.map((r) => ({ t: r.t - a.t, progress: (axis === 'x' ? r.x - a.x : r.y - a.y) / total }));
  const span = b.t - a.t;
  const overshoot = Math.max(...samples.map((s) => s.progress)) - 1;
  return {
    ok: true,
    seenFrom: seen[0].t,
    seenTo: seen[seen.length - 1].t,
    seenFrames: seen.length,
    start: a.t,
    end: b.t,
    duration: span,
    frames: moving.length,
    axis,
    distance: Math.abs(total),
    from: { x: a.x, y: a.y },
    to: { x: b.x, y: b.y },
    areaFrom: a.area,
    areaTo: b.area,
    overshoot: overshoot > OVERSHOOT_MIN ? overshoot : 0,
    fits: fitEasings(samples, span),
  };
}

export function formatSummary(summary, { fps, mode, threshold }) {
  if (!summary.ok) {
    return [`summary: ${summary.reason} (mode ${mode}, threshold ${threshold}); lower the threshold, change the mode or crop to the element`];
  }
  const s = summary;
  const [best, next] = s.fits;
  const verdict = best.rms > CLEAN_FIT_RMS
    ? 'no clean fit: not a single tween, or the tracked pixels are not one element (crop, or change the mode)'
    : `best fit ${best.name}`;
  return [
    `summary: tracked pixels in ${s.seenFrames} frames at ${fps.toFixed(2)} fps, from ${s.seenFrom.toFixed(0)} ms to ${s.seenTo.toFixed(0)} ms`,
    `summary: moves from ${s.start.toFixed(0)} ms to ${s.end.toFixed(0)} ms (${s.duration.toFixed(0)} ms, ${s.frames} frames), ${s.distance} px along ${s.axis} (${s.from.x},${s.from.y} to ${s.to.x},${s.to.y}); area ${s.areaFrom} to ${s.areaTo} px`,
    `summary: overshoot ${s.overshoot > 0 ? (s.overshoot * 100).toFixed(0) + '% (spring-like)' : 'none'}`,
    `summary: ${verdict} (rms ${best.rms.toFixed(3)}), then ${next.name} (${next.rms.toFixed(3)})`,
  ];
}
