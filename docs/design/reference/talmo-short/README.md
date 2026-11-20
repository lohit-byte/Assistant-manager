# Reference — Talmo dashboard short

Reference film for the motion analysis in
[`../../2026-11-20-talmo-short-motion-analysis.md`](../../2026-11-20-talmo-short-motion-analysis.md).

- **Source:** <https://youtube.com/shorts/AFMXQ80P0m0> · Code & Chill (`@CodeChill_a`)
- **Title:** “Architecture studio planner dashboard 🗓️ #dashboard #productivity #react #webdesign #frontend”
- **Published:** 2026-11-19 · **14.8 s** · 1080 × 1920 · 60 fps · H.264 · silent
- **Collected:** 2026-11-20

## Contents

| File | What it is |
|---|---|
| `timeline.jpg` | 30 keyframes with burned-in timestamps (6 × 5 sheet) — read this first |
| `storyboard.jpg` | Contact sheet of every frame at 4 fps |
| `stills/studio.jpg` | Studio screen, overview |
| `stills/studio-detail.jpg` | Studio right rail at the punched-in camera position (2.5 s) |
| `stills/planner.jpg` | Planner screen, overview |
| `stills/planner-detail.jpg` | Planner schedule board close-up (7.0 s) |
| `stills/reports.jpg` | Reports screen (10.0 s) |
| `stills/dark-reveal.jpg` | Circular wipe into dark theme (14.6 s) |
| `short-720p.mp4` | Source video as supplied (720 × 1280, 30 fps, with audio) |

The 1080 px 60 fps silent source and the full 1080 px frame dump are local-only:
`.local/reference/talmo-short/` (gitignored, per the repo’s `.local/` convention).

## Queued rebuild brief

The dashboard rebuild specification that goes with this reference is saved at
[`../../2026-11-20-talmo-dashboard-rebuild-brief.md`](../../2026-11-20-talmo-dashboard-rebuild-brief.md).
It is a queued task, not implemented yet — read it before starting the Studio / Planner / Reports
pass.

## What this reference is for

The short is a **product film** of an architecture-studio dashboard: four shots connected by
punch-in/pull-out zooms with motion blur, ending in a circular dark-theme wipe. The point of the
study is its camera grammar and surface styling, not literal UI copies — see §9 of the analysis
for how it maps onto the Legends Assistant landing hero and theme toggle.

## Reproduce the capture

```bash
# yt-dlp release binary (avoids PEP 668 on this machine)
curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp
chmod +x /usr/local/bin/yt-dlp

yt-dlp -f 299 -o short.mp4 "https://youtube.com/shorts/AFMXQ80P0m0"
ffmpeg -i short.mp4 -vf "fps=4" frames/f_%03d.jpg
ffmpeg -pattern_type glob -i 'frames/*.jpg' \
  -filter_complex "scale=216:-1,tile=10x6" -frames:v 1 storyboard.jpg
```

Frame index `n` maps to time `(n - 1) / 4` seconds. The study is design reference only; no
Talmo assets are reused.
