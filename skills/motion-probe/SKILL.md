---
name: motion-probe
description: Watch a reference video the way an agent can, and measure its motion. Downloads a video link (YouTube or any site yt-dlp supports) or takes a clip on disk, reads its transcript, surveys it on one contact sheet, lists the cuts, then zooms into a moment frame by frame and measures how an element moves (position per frame, fitted to an easing and a duration in ms). Use when a task gives a video as a reference, asks to copy or match a motion, a transition, a cut or a pacing, or asks what happens in a video.
---

# Motion probe

You cannot play a video. You can read frames and numbers, and from them reconstruct the motion more exactly than an eye would. The output of this skill is a findings note with measured values, not a feeling.

Tools: `yt-dlp`, `ffmpeg` and `ffprobe` must be on PATH (or set `FFMPEG_PATH` and `FFPROBE_PATH` for the measuring script). `node` 18 or later runs the measuring script `track.mjs`, which sits in the same folder as this file and needs no package install. Every command below works the same in bash, zsh and PowerShell.

Pictures stay in context for good, so the budget per video is: one contact sheet, one strip per zoom window, at most twelve single frames. Nothing else is opened as an image.

## 1. Fetch

Work in a folder named after the video, outside any repository or under a gitignored path. The download is never committed; only the findings note and at most one contact sheet are.

```
yt-dlp -f "bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720]" --write-auto-subs --sub-langs en --convert-subs srt -o "ref.%(ext)s" --print-to-file "%(title)s | %(duration)s s | %(upload_date)s | %(chapters)s" meta.txt "<url>"
```

Change `--sub-langs en` to the video's language when it is not English. Done when `ref.mp4`, `meta.txt` and (when the video has speech) `ref.en.srt` exist. A clip already on disk skips this step. When yt-dlp answers with a sign-in or bot check, say so in two lines and go on with what does not need the video; a person has to sign in or pass cookies to yt-dlp (`--cookies`), an unattended run cannot.

## 2. Facts

```
ffprobe -v error -select_streams v:0 -show_entries stream=width,height,r_frame_rate,nb_frames:format=duration -of default=nw=1 ref.mp4
```

Read `meta.txt` and the whole `.srt`. Done when the note holds size, frame rate, duration, chapters and a transcript gist with timestamps of the lines that matter.

## 3. Survey

One contact sheet of the whole video, one frame a second (half a frame a second past three minutes), eight per row; `<rows>` is the frame count divided by eight, rounded up:

```
ffmpeg -v error -y -i ref.mp4 -vf "fps=1,scale=240:-1,tile=8x<rows>" -frames:v 1 sheet.png
```

Cuts, written to `cuts.txt` as `pts_time` lines (an empty file means one continuous shot):

```
ffmpeg -v error -i ref.mp4 -vf "select='gt(scene,0.3)',metadata=print:file=cuts.txt" -f null -
```

Change per frame, a curve whose peaks are action and whose flats are holds:

```
ffmpeg -v error -i ref.mp4 -vf "tblend=all_mode=difference,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=diff.txt" -f null -
```

Read the sheet once. Done when the note lists the shots with their in and out times and what each one shows, and names the moments worth zooming into for what the task asks.

## 4. Zoom

A window is at most three seconds. Every frame of it at native frame rate, as one strip, twelve per row:

```
ffmpeg -v error -y -ss <start> -t <seconds> -i ref.mp4 -vf "scale=480:-1,tile=12x<rows>" -frames:v 1 strip-<start>.png
```

Read the strip. Open a single frame at full size only when a detail (a glyph, an edge, a color) must be seen: `ffmpeg -v error -y -ss <t> -i ref.mp4 -frames:v 1 frame-<t>.png`. Done when, for each window, the note says what moves, in which frame it starts and in which it stops.

## 5. Measure

`<skill-folder>` is the folder this file is in (Claude Code prints it as the skill's base directory when the skill loads).

```
node <skill-folder>/track.mjs ref.mp4 <start> <seconds> [--crop x:y:w:h] [--mode diff|bright|dark] [--threshold 40]
```

Per frame it prints the centroid and area of the tracked pixels as CSV on stdout: `diff` tracks what changed against the window's first frame (an element entering, moving or fading), `bright` and `dark` track pixels above or below the threshold (a light element on dark, ink on paper). A crop keeps the measurement on one element when several move. On stderr it prints the move's start and end in ms, the distance, the overshoot if any, and the easing that fits the progress curve best among linear, ease-out, ease-in-out, ease-out-quint and spring-like, with its error.

Read the numbers with these limits in mind:
- Camera motion makes everything "move": crop to the element or use `bright`/`dark`.
- In `diff` mode an element that leaves its starting place is tracked as its old and new place together, so the distance comes out about half; the timing and the easing still hold. Prefer `bright` or `dark` when the element contrasts with its background.
- A curve that starts or ends slowly moves less than a pixel per frame at that end, and those frames are not counted, so an ease-in-out duration reads short by a few frames. Treat the duration as a lower bound and check it against the strip.
- An rms above 0.15 means no clean fit: the pixels are not one element, or the motion is not one tween.

Done when every motion the task cares about has a row in the note: what, from where to where, over how many ms, with which curve, and the strip that proves it.

## 6. Note

Write `reference.md` beside the work: facts, transcript gist, shot list, the measured table, and three to five lines on what to take from the video and what not to. The video is reference, never material: no frame, clip or sound from it enters the work.
