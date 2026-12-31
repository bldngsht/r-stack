#!/usr/bin/env node
// Measures where a moving element sits in every frame of a window of a video, then fits
// its progress to an easing curve.
// Usage: node track.mjs <video> <start-seconds> <length-seconds> [--crop x:y:w:h] [--mode diff|bright|dark] [--threshold 40]
// Prints CSV (frame,t_ms,x,y,area) on stdout and a motion summary on stderr.
// FFMPEG_PATH and FFPROBE_PATH override the ffmpeg and ffprobe binaries found on PATH.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { USAGE, parseArgs, parseProbe, measureFrame, summarize, formatSummary } from './motion.mjs';

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';

main();

function main() {
  const args = parseArgsOrExit(process.argv.slice(2));
  if (!existsSync(args.video)) fail(`no such file: ${args.video}`);
  const probe = probeVideo(args.video);
  const region = args.crop ?? { x: 0, y: 0, w: probe.width, h: probe.height };
  if (region.x + region.w > probe.width || region.y + region.h > probe.height) {
    fail(`--crop ${region.x}:${region.y}:${region.w}:${region.h} reaches outside the ${probe.width}x${probe.height} frame`);
  }
  trackWindow(args, probe, region);
}

function parseArgsOrExit(argv) {
  try {
    return parseArgs(argv);
  } catch (error) {
    console.error(error.message);
    console.error(USAGE);
    process.exit(2);
  }
}

function probeVideo(video) {
  let text;
  try {
    text = execFileSync(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate', '-of', 'default=nw=1', video], { encoding: 'utf8' });
  } catch (error) {
    fail(error.code === 'ENOENT' ? `ffprobe not found (looked for "${FFPROBE}"); install ffmpeg or set FFPROBE_PATH` : `ffprobe failed: ${error.message}`);
  }
  try {
    return parseProbe(text);
  } catch (error) {
    fail(error.message);
  }
}

// Streams grayscale frames out of ffmpeg and measures each one as it arrives, so only the
// reference frame is held in memory however long or large the window is.
function trackWindow(args, probe, region) {
  const frameBytes = region.w * region.h;
  const ffmpegArgs = ['-v', 'error', '-ss', String(args.start), '-t', String(args.length), '-i', args.video];
  if (args.crop) ffmpegArgs.push('-vf', `crop=${region.w}:${region.h}:${region.x}:${region.y}`);
  ffmpegArgs.push('-f', 'rawvideo', '-pix_fmt', 'gray', '-');

  const rows = [];
  let reference = null;
  let pending = Buffer.alloc(0);
  const ffmpeg = spawn(FFMPEG, ffmpegArgs, { stdio: ['ignore', 'pipe', 'pipe'] });

  ffmpeg.on('error', (error) => {
    fail(error.code === 'ENOENT' ? `ffmpeg not found (looked for "${FFMPEG}"); install ffmpeg or set FFMPEG_PATH` : `ffmpeg failed to start: ${error.message}`);
  });
  ffmpeg.stderr.on('data', (data) => process.stderr.write(data));
  ffmpeg.stdout.on('data', (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= frameBytes) {
      const frame = Buffer.from(pending.subarray(0, frameBytes));
      pending = pending.subarray(frameBytes);
      reference ??= frame;
      const point = measureFrame(frame, reference, region.w, args.mode, args.threshold);
      rows.push({
        frame: rows.length,
        t: (rows.length / probe.fps) * 1000,
        x: point.area ? point.x + region.x : -1,
        y: point.area ? point.y + region.y : -1,
        area: point.area,
      });
    }
  });
  ffmpeg.on('close', (code) => {
    if (code !== 0) fail(`ffmpeg exited with code ${code}`);
    if (rows.length === 0) fail(`no frames decoded between ${args.start} s and ${args.start + args.length} s; is the start past the end of the video?`);
    report(rows, probe, args, frameBytes);
  });
}

function report(rows, probe, args, frameBytes) {
  console.log('frame,t_ms,x,y,area');
  for (const r of rows) console.log(`${r.frame},${r.t.toFixed(1)},${r.x},${r.y},${r.area}`);
  // Ignore frames where only a speck of pixels is selected: compression noise, not the element.
  const minArea = Math.max(4, Math.round(frameBytes * 0.0005));
  const lines = formatSummary(summarize(rows, minArea), { fps: probe.fps, mode: args.mode, threshold: args.threshold });
  for (const line of lines) console.error(line);
}

function fail(message) {
  console.error(`track: ${message}`);
  process.exit(1);
}
