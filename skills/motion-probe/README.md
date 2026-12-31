# motion-probe

motion-probe measures how things move in a reference video: it tracks an element frame by frame and reports when the move starts and ends, how long it takes in milliseconds, how far it travels, and which easing curve fits it best. It ships as a skill for coding agents (a `SKILL.md` that walks the agent through download, transcript, contact sheet, cut list and frame strips) plus a dependency-free Node script that does the measuring.

## What it does that frame grabbers do not

Most "let an agent watch a video" tools stop at frames and a transcript, so the agent still guesses the timing of a transition by looking at stills. motion-probe turns a few seconds of video into numbers you can paste into CSS or an animation library.

A white 40 px box, generated with ffmpeg, holds for 500 ms, moves 520 px with a cubic ease-out over 600 ms, then holds:

```
node skills/motion-probe/track.mjs clip.mp4 0 2 --mode bright --threshold 128
```

stdout, one row per frame (excerpt):

```
frame,t_ms,x,y,area
29,483.3,60,180,1600
30,500.0,60,180,1600
31,516.7,102,180,1600
32,533.3,140,180,1600
33,550.0,178,180,1600
...
65,1083.3,578,180,1600
66,1100.0,580,180,1600
67,1116.7,580,180,1600
```

stderr, the summary:

```
summary: tracked pixels in 120 frames at 60.00 fps, from 0 ms to 1983 ms
summary: moves from 500 ms to 1100 ms (600 ms, 37 frames), 520 px along x (60,180 to 580,180); area 1600 to 1600 px
summary: overshoot none
summary: best fit ease-out (rms 0.002), then ease-out-quint (0.108)
```

The summary gives the start (500 ms), the duration (600 ms), the distance (520 px) and the curve (ease-out). To make the same clip yourself:

```
ffmpeg -f lavfi -i "color=c=black:s=640x360:r=60:d=2" -f lavfi -i "color=c=white:s=40x40:r=60:d=2" -filter_complex "[0][1]overlay=x='st(0,clip((t-0.5)/0.6,0,1));40+520*(1-pow(1-ld(0),3))':y=160:shortest=1" -pix_fmt yuv420p clip.mp4
```

## Needs

- Node.js 18 or later. No npm packages.
- `ffmpeg` and `ffprobe` on PATH, or their paths in the `FFMPEG_PATH` and `FFPROBE_PATH` environment variables.
- `yt-dlp` on PATH, only for the skill's download step.

Works on Windows, macOS and Linux. Every command in the skill runs the same in bash, zsh and PowerShell.

## Install

As a plugin, at the prompt of a Claude Code session in a terminal:

```
/plugin install motion-probe --marketplace bldngsht/r-stack
```

Or by hand. A skill is a folder with a `SKILL.md` that Claude Code reads when a task matches its description. Get the repository with `git clone https://github.com/bldngsht/r-stack.git`, then from its root copy `skills/motion-probe` into your personal skills folder (all projects) or into a project's `.claude/skills` folder (that project only).

macOS and Linux:

```
mkdir -p ~/.claude/skills && cp -r skills/motion-probe ~/.claude/skills/
```

Windows (PowerShell):

```
New-Item -ItemType Directory -Force "$HOME\.claude\skills" | Out-Null
Copy-Item -Recurse skills\motion-probe "$HOME\.claude\skills\"
```

Then give Claude Code a video link or a clip and ask it to match a motion or a transition in it. The skill keeps the image budget small: one contact sheet per video, one strip per zoomed window, at most twelve single frames.

Other agents that read `SKILL.md` files can use the same folder; the steps are plain shell commands.

## Remove

Delete the `motion-probe` folder from the skills folder, or run `/plugin uninstall motion-probe`. Videos, frames and notes made with it stay in the folders where you worked.

## Use as a command-line script

```
node skills/motion-probe/track.mjs <video> <start-seconds> <length-seconds> [--crop x:y:w:h] [--mode diff|bright|dark] [--threshold 40]
```

- `--mode diff` (default) tracks pixels that differ from the window's first frame by more than the threshold: an element entering, moving or fading.
- `--mode bright` and `--mode dark` track pixels above or below the threshold (0 to 255, grayscale): a light element on a dark background, or ink on paper.
- `--crop x:y:w:h` limits tracking to one region, in pixels of the source video, when several things move.
- The CSV goes to stdout and the summary to stderr, so `> rows.csv` keeps the summary on screen.
- Exit code 0 on a measurement (including "no clean fit"), 1 on a runtime error (missing file, ffmpeg not found, no frames in the window), 2 on bad arguments.

Easings fitted: linear, ease-out (cubic), ease-in-out (cubic), ease-out-quint and a damped spring. The fit compares the measured progress against each curve over the detected span and reports the root-mean-square error; above 0.15 it says there is no clean fit.

## Limits

- **Slow ends read short.** Where a curve moves less than a pixel per frame (the start of an ease-in-out, the tail of an ease-out at subpixel rendering), those frames are not counted. For example, an 800 ms cubic ease-in-out over 520 px at 60 fps reads as 733 ms, starting 67 ms late; the curve is still recognized. Treat the duration as a lower bound for curves with a slow end.
- **diff mode halves distance.** Against the first frame, an element that leaves its starting place leaves a hole that also counts as change, so the centroid sits between old and new places. Timing and easing hold; the distance comes out about half. Use `bright` or `dark` when the element contrasts with its background.
- **One element, one axis.** The script tracks the centroid of all selected pixels and fits progress along the axis with the larger travel. Two moving elements, a diagonal move with different curves per axis, a scale or a rotation do not give a clean fit. Crop to the element first.
- **Camera motion** makes every pixel change in `diff` mode. Crop, or use `bright` or `dark`.
- **Fades and color changes** move no centroid; the area column shows them, the summary does not.
- **Fixed easing set.** A custom cubic-bezier is reported as the nearest of the five curves; read the rms and the CSV if precision matters.
- **Compression noise** can be tracked as motion at low thresholds. Frames with fewer selected pixels than 0.05% of the region are ignored.
- **Downloads.** yt-dlp may ask for a sign-in or fail a bot check on some sites; an unattended agent cannot pass it. Respect the terms of the site you download from; the skill treats a video as reference only, never as material to reuse.

## Tests

```
node --test
```

The tests cover argument and ffprobe parsing, the per-frame centroid, the span detection and the easing fit on synthetic curves. They need no video and no ffmpeg.

## License

MIT. The text is in [LICENSE](../../LICENSE); take it along when you copy this folder on its own.
