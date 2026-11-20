# Talmo dashboard short — motion & design analysis

Reference study of a 15-second YouTube Short, captured 2026-11-20, saved for the Legends
Assistant dashboard. Written before any implementation so a later motion pass has a spec.

| | |
|---|---|
| Source | <https://youtube.com/shorts/AFMXQ80P0m0> |
| Title | “Architecture studio planner dashboard 🗓️ #dashboard #productivity #react #webdesign #frontend” |
| Channel | Code & Chill (`@CodeChill_a`) |
| Published | 2026-11-19 · 235 views at capture |
| Video | 14.8 s · 1080 × 1920 · 60 fps · H.264 · **no audio track** |
| Assets | `docs/design/reference/talmo-short/` (committed) · `.local/reference/talmo-short/` (full video + 4 fps frame dump, not committed) |

The UI is an “architecture studio planner” called **Talmo** (Holden & Moor) — a fictional
product, not a shipping app. What is worth stealing is not the sage palette; it is the way the
clip *directs the eye* across a very dense dashboard.

---

## 1. TL;DR

1. **The “animations” are camera work, not component animation.** The reference is a real,
   interactive dashboard (macOS cursor, ⌘K hint, hover tooltips, toast) recorded and then
   presented as a **product film**: four shots, each ~1–4 s, connected by fast **punch-in /
   pull-out zooms with motion blur** and one **circular wipe**. Nothing inside the UI is
   count-up, chart-draw or stagger-animated.
2. **Shot grammar:** overview → punch into one card cluster → hold → pull out → next screen.
   Punch-ins run ~0.5–0.6 s and land at roughly **1.7–2.2×**; holds run **1–4 s**.
3. **Motion blur is the signature.** During every zoom the frame gets a zoom-blur smear
   (~10–16 px at 1080p) that peaks mid-transition and clears on the settle. This is what makes
   the camera feel heavy instead of teleporting.
4. **The ending is a circular wipe into a dark-theme pass**, origin near the right-middle edge;
   the clip cuts before the reveal completes — a deliberate loop point.
5. **Design language:** sage-tinted canvas, soft “island” cards, pill navigation, mono numerals,
   hairline borders, almost no colour; one ochre accent for measured things. Zero gradients,
   zero glassmorphism, no shadows doing heavy lifting.
6. **Mapping to this project:** borrow the camera grammar, the blur, and the circular
   dark/light reveal for the landing hero and the theme toggle; keep the war-board palette and
   type instead of copying sage/Inter. Detailed integration notes in §9.

Honest limit: the clip shows no in-app entrance choreography, so any stagger/count-up/chart
draw added later is our own extrapolation, not “how the reference did it”. Those are marked as
*extension* recipes in §8.

---

## 2. What the clip actually is

Evidence gathered from the frame dump:

- A standard desktop pointer (arrow cursor) is visible in most shots and moves independently of the camera.
- Real UI affordances show hover feedback: the range pills on Reports, the bar chart (“Hover a
  bar to read it”), chip tooltips (`15:00–16:00`), and a toast at 7.8 s
  (“Library massing review pushed 15 min”).
- Between screens the whole composition moves as one image with blur — cards do not animate in
  from their own positions.
- The cut at 3.9 s shows half-faded blank panels: a **crossfade between two different app
  screens**, not a shared-layout transition.

Conclusion: authored with a screen-recording tool that does automatic zoom/pan and blur
(Screen Studio-class workflow), plus a hand-made circular wipe at the end. Treat it as a
**reference film**, and recreate its grammar in code rather than mimicking UI micro-motion that
does not exist.

---

## 3. Master timeline

`timeline.jpg` in the reference folder is the same sheet with burned-in timestamps.

| Time (s) | Segment | Move | Screen |
|---|---|---|---|
| 0.00–0.20 | fade up from sage canvas | — | Studio |
| 0.20–1.30 | **hold** overview | slow push ~1.00 → 1.06 | Studio |
| 1.30–1.90 | **punch-in** right column | scale → ~2.1×, blur peaks ~1.55 s | Studio / right rail |
| 1.90–3.00 | **hold** detail | micro-drift | Studio / right rail |
| 3.00–3.60 | **pull-out** | scale → 1.0, blur peaks ~3.2 s | Studio |
| 3.60–3.90 | hold | — | Studio |
| 3.90–4.40 | **crossfade + blur** | fades through half-built cards (blur ~8 px) | → Planner |
| 4.40–5.60 | **hold** overview | micro-drift | Planner |
| 5.60–6.10 | **punch-in** schedule | scale → ~1.7× | Planner / board |
| 6.10–8.20 | **hold + pan** | cursor explores chips, tooltip, toast | Planner / board |
| 8.20–8.90 | **pull-out** | scale → 1.0 | Planner |
| 8.90–9.30 | **crossfade + blur** | — | → Reports |
| 9.30–13.30 | **hold** (longest shot) | slow push 1.00 → ~1.08; cursor on range pills; bar highlight | Reports |
| 13.30–14.30 | **circular wipe** | dark disc grows from right-middle | Reports → dark theme |
| 14.30–14.80 | dark pass, cut mid-wipe (loop) | — | dark Studio/Reports hybrid |

Shot length ≈ 3.7 s average; the film alternates *pattern* (overview · detail · overview ·
detail · overview) and never holds a static frame for more than ~4 s.

### Camera keyframes (normalised, measured ±10 %)

| Shot | Focus point (x %, y %) | Scale | Drift / duration |
|---|---|---|---|
| 1 Studio overview | 50, 50 | 1.00 → 1.06 | 1.1 s push |
| 2 Studio right rail | ~63, 46 | 1.00 → 2.10 | 0.55 s in · 1.1 s hold |
| 3 Planner overview | 50, 50 | 1.00 | 1.2 s hold |
| 4 Planner board | ~40, 55 | 1.00 → 1.70 | 0.50 s in · 2.1 s hold |
| 5 Reports overview | 50, 55 | 1.00 → 1.08 | 4.0 s hold |
| 6 wipe origin | ~78, 45 | — | ~1.0 s, incomplete |

### Blur

Zoom transitions only. Roughly a **gaussian 10–16 px** at 1080 p (≈1–1.5 % of frame width),
ramping in over the first ~40 % of the move and clearing by the settle. Without it the punch
reads as a jump cut; with it the camera feels weighted.

---

## 4. Visual system

### Palette (sampled from frames)

| Role | Value | Notes |
|---|---|---|
| Canvas | `#E2E8DE` (design `#E4E8E0`) | sage-tinted paper, not neutral grey |
| Card | `#EEF1EE` → `#F4F6F2` | barely lighter than canvas; separation comes from hairline + shadow |
| Dark card | `#0E100D` / raised `#191C17` | “live” panels only (Next up, Latest drawing) |
| Ink | `#1B1D19` | no pure black |
| Secondary ink | `#8B9086` | meta lines, labels |
| Hairline | `rgba(27,29,25,.08)` | 1 px borders everywhere |
| Accent | `#B98A3F` ochre | one progress bar only; status dots, no other warm colour |
| On-dark ink | `#E8EBE4` | dark-card text |
| Selected pill | `#101210` bg + `#F4F5F1` text | the only full-black fills in the nav |

There is no blue link colour, no green success, no gradients. Data emphasis is done with
**weight, not hue**.

### Type

- Neo-grotesque sans (Inter / General Sans class); medium (500) for headings, regular for body.
- Display sizes at 1440 px: page title **44 px**, card title **16–20 px**, rail stat **28–34 px**,
  body **12–13 px**, micro-label **9–11 px** uppercase tracked `0.08–0.12em`.
- Numerals are **monospaced tabular** (`42h`, `£58,948`, `55.5`), which is what makes the metrics
  feel like instrument readings rather than marketing.
- Tracking: headings `-0.03em`, body `-0.01em`. Line-height 1.1 headings / 1.45 body.

### Shape & elevation

- Radii: cards **22–24 px**, inner tiles **14–16 px**, pills **999 px**.
- Shadows are ambient only: `0 22px 44px -34px rgb(0 0 0 / .5)` plus a 1 px white inner
  highlight. No hard drop shadows, no coloured glows.
- Dark cards carry a 1 px inner border `rgba(255,255,255,.10)` and a slightly lighter top edge.
- Icons: 1.25–1.5 px stroke, 16–18 px, usually paired with a label; icon-only controls sit in
  30–36 px circles. Avatars are 24–26 px initial circles (monochrome, one ochre ring).
- Density: 8 pt grid, card padding 18–22 px, band gap 14–16 px; generous outer margin (~6 % of
  viewport width) so the “islands” float.

### Component inventory

| Component | Where | Behaviour worth keeping |
|---|---|---|
| Floating pill nav | all screens | one continuous white rail; active tab is a black pill; search + ⌘K hint; icon circles; avatar + dark “New” pill |
| KPI cards | Studio, Reports | label + mono value + caveat line; first card is dark when it is the “headline” metric |
| Schedule board | Studio, Planner | team column + hour grid; chips positioned on a time axis; dashed dependency connectors; “now” marker |
| Chip | board | dark = confirmed/booked, light = tentative, dashed outline = soft hold; 22 px tall, 10 px label |
| Dark focus card | rails | “Next up” / “Latest drawing”; inset raised tile with CTA buttons |
| Progress list | Live projects, Who has room | dot-matrix progress (5 dots) + percent + date; one ochre bar for the at-risk row |
| Charts | Reports | plain area with black line and dashed billable line; bar chart with one darkened “current” bar; hover readouts |
| Table | Reports | hairline rows, mono numbers, dual thin bars (progress / fee), stage as plain text |
| Filter row | Planner | segmented date switcher, “Everyone / Mine” toggle, category chips |
| Toast | bottom centre | small black pill, auto-dismiss |

---

## 5. Screen-by-screen

### Studio (0–3.6 s) — overview

Pill nav · title + meta line (“Tuesday 17 November · 3 sessions left for you today · 5 drawings
waiting for review”) · weather pill + “Book a session” · four KPI cards (Booked this week
181/240 h, Open tasks 17, Files this week 14, Fees £58,948) · schedule board with 7 team rows ·
right rail: “Next up” dark card (Library massing review, in 36 min, avatars, +15 min / Open),
after-that list · second band: Portfolio progress 62.0 %, Live projects list, Latest drawing dark
card with floor-plan line art · third band: “Who has room this week” bars, “Recent files”.

### Planner (3.9–8.9 s) — the board, enlarged

Title “Planner” over a week meta line · segmented days (19 Fri 20 + arrow) · Everyone/Mine · category chips
(Architecture, Interiors, Landscape, …) · “Export week”, “Book a session” · **the same schedule
board at ~1.6× size** with 8 rows, more chips, dashed dependencies, “now” marker and footer
legend (Booked · Pencilled · Done · Follow-on) · right rail: “Tue in numbers” (42 h of 48 h,
Sessions 17, Reviews 1, Teams 4), “Still has room” list, a dark “Library massing review” tile.

The punch-in rewards this screen because it is the only one with dense spatial content; at
overview the chips are illegible, at 1.7× they are readable. That is the whole argument for the
detail shot.

### Reports (9.0–13.3 s) — analytics

Tabs Hours logged / Billable share / On time / Fees earned · range pills 6 weeks / 12 weeks ·
Export CSV · four KPI cards (2.84 h total hours logged +10 %, best week 25 h, latest week 235 h,
hours per person 33.8 h) · area chart with dashed billable series (axis labels every 2 weeks) ·
“By week” bar chart with hover hint · “Fee burn by project” table (project, stage, progress
double-bar, fee used, fee).

### Dark pass (13.3–14.8 s) — the hook

The circular wipe reveals the same app in dark theme (near-black canvas, light ink, dark cards
inverted to raised grey). Only ~1 s of it is shown; it exists to signal “there is a night mode”
without spending screen time.

### Copy and data

Fictional but coherent: architecture practice vocabulary (“massing review”, “handover”,
“pencilled”, fee burn, billable hours). The realism sells the design more than any effect. Any
demo built for Legends Assistant should likewise use the real vocabulary of the product (war
phase, missing attack, excused, maze discount) rather than lorem ipsum.

---

## 6. Motion spec (what the clip does)

Tokens read off the recording:

```css
:root {
  /* camera */
  --cam-in: 560ms;          /* punch-in */
  --cam-out: 560ms;         /* pull-out */
  --cam-hold-drift: 2000ms; /* imperceptible push while holding */
  --cam-scale-detail: 2.1;  /* Studio rail; 1.7 for Planner */
  --cam-blur-max: 14px;     /* at 1440-wide stage */
  --ease-cam: cubic-bezier(.55, .06, .18, 1);   /* accelerate, long settle */
  /* screen change */
  --wipe-duration: 1000ms;
  --ease-wipe: cubic-bezier(.65, .05, .36, 1);
  --crossfade: 420ms;
  /* UI */
  --hover: 160ms;
}
```

Measured intent:

- **Punch-in / pull-out:** 500–620 ms; blur peaks at ~40 % of the move (not at the midpoint);
  scale settles with a long tail, no bounce.
- **Hold drift:** 1.02–1.08× over 1–4 s. This is what stops the holds feeling like freeze-frames.
- **Crossfade between screens:** ~400 ms, both layers blurred 6–10 px during the swap; content
  starts settling before the fade completes.
- **Circular wipe:** ~1 s, origin at the action that triggers it (here: right-middle), disc
  diameter > frame diagonal; the incoming theme/layer is fully composed before the wipe ends.
- **Micro-interactions:** hover 120–180 ms; tooltip fade 150 ms; toast auto-dismiss 2.5 s.
- **Cursor:** real pointer, no synthetic cursor animation. Recreating a fake cursor is optional
  and usually reads as cheap; drive the camera from real user intent instead.

No audio: the clip is designed for silent autoplay in a feed. Any clip built for the landing page
should work muted and pauseable.

---

## 7. What the reference does *not* animate (honesty note)

- No count-up numbers, no chart draw-in, no staggered card entrance, no springy hover physics,
  no parallax on scroll.
- The blur is post-production, not a CSS filter baked into the app.
- No scroll-jacking; the page never actually scrolls in frame — the tool zooms instead.

So “save the dashboard animations” from this clip means **saving the camera grammar and the
wipe**, plus the component styling. Adding entrance choreography later is legitimate but is our
invention; keep it subtle (§8, extension).

---

## 8. Recipes to reuse

### 8.1 Camera rig (punch-in / pull-out with blur)

Use one wrapper around a fixed-size stage, animate `transform` + `filter`, and never animate
layout. Blur peaks mid-move using generated keyframes.

```js
// camera.js — WAAPI, no dependency
export function moveCamera(el, {
  scale = 1, x = 0, y = 0, blur = 0, duration = 560, delay = 0,
  easing = 'cubic-bezier(.55,.06,.18,1)',
} = {}) {
  const from = getComputedStyle(el).transform
  const to = `translate3d(${x}px, ${y}px, 0) scale(${scale})`
  return el.animate(
    [
      { transform: from, filter: 'blur(0px)', offset: 0 },
      { transform: to,   filter: `blur(${blur}px)`, offset: 0.4 },
      { transform: to,   filter: 'blur(0px)', offset: 1 },
    ],
    { duration, delay, easing, fill: 'both', composite: 'replace' }
  )
}

export async function punchIn(el, target) {
  await moveCamera(el, { ...target, blur: 14, duration: 560 }).finished
  // settle without blur, below the motion threshold
  await el.animate(
    [{ transform: `scale(${target.scale})` }, { transform: `scale(${target.scale * 1.02})` }],
    { duration: 2000, easing: 'linear', fill: 'both' }
  ).finished
}
```

```css
.camera {
  transform-origin: var(--focus-x, 50%) var(--focus-y, 50%);
  will-change: transform, filter;
  backface-visibility: hidden;
}
@media (prefers-reduced-motion: reduce) {
  .camera { transition: none !important; animation: none !important; }
}
```

Rules: keep the stage on its own composited layer, cap blur at ~14 px at 1440-wide, and never
stack blur on top of backdrop-filter — both are fill-rate killers on phones.

### 8.2 Shot list runner

```js
const shots = [
  { at: 0,    do: () => moveCamera(cam, { scale: 1, duration: 1200 }) },
  { at: 1300, do: () => moveCamera(cam, { scale: 2.1, x: 260, y: -80, blur: 14, duration: 560 }) },
  { at: 3000, do: () => moveCamera(cam, { scale: 1, blur: 14, duration: 560 }) },
  { at: 3900, do: () => crossfadeTo('planner') },
  { at: 5600, do: () => moveCamera(cam, { scale: 1.7, x: -160, y: 60, blur: 14, duration: 500 }) },
  { at: 8200, do: () => moveCamera(cam, { scale: 1, blur: 14, duration: 560 }) },
  { at: 8900, do: () => crossfadeTo('reports') },
  { at: 13300, do: () => wipeTo('dark') },
]
// pause/resume by storing the WAAPI animations and calling .pause() / .play()
```

Implementation notes: `at` times are absolute; use a single `requestAnimationFrame` clock or
`setTimeout` chain stored in an array so a pause control can cancel cleanly. Provide a scrub bar
for demonstrations; on the real landing page, play once on first view and never loop.

### 8.3 Blur crossfade (screen change)

```js
function crossfadeTo(next) {
  const cur = document.querySelector('.screen.is-current')
  const incoming = document.querySelector(`.screen[data-screen="${next}"]`)
  incoming.classList.add('is-current')
  return Promise.all([
    cur.animate(
      [{ opacity: 1, filter: 'blur(0px)', transform: 'scale(1)' },
       { opacity: 0, filter: 'blur(8px)', transform: 'scale(1.015)' }],
      { duration: 420, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' }
    ).finished,
    incoming.animate(
      [{ opacity: 0, filter: 'blur(8px)', transform: 'scale(.99)' },
       { opacity: 1, filter: 'blur(0px)', transform: 'scale(1)' }],
      { duration: 420, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'forwards' }
    ).finished,
  ]).then(() => cur.classList.remove('is-current'))
}
```

### 8.4 Circular theme reveal (the end wipe)

Native View Transitions give a genuinely circular clipped reveal; fall back to an instant swap.

```tsx
// lib/theme-reveal.ts — company to whatever `setTheme` helper lib/theme.tsx exposes
export function setThemeFromPoint(next: 'dark' | 'light', x: number, y: number, apply: () => void) {
  const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))
  const doc = document as Document & { startViewTransition?: (cb: () => void) => any }
  if (!doc.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    apply()
    return
  }
  const vt = doc.startViewTransition(apply)
  vt.ready.then(() => {
    document.documentElement.animate(
      { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
      { duration: 900, easing: 'cubic-bezier(.65,.05,.36,1)', pseudoElement: '::view-transition-new(root)' }
    )
  })
}
```

```css
::view-transition-old(root),
::view-transition-new(root) { animation: none; mix-blend-mode: normal; }
```

Pair it with the toggle button’s coordinates (`e.clientX/clientY`) so the light/dark disc grows
out of the thing that was clicked — exactly the reference’s “wipe from the action” rule.

### 8.5 Extension recipes (not in the reference, use sparingly)

If the dashboard adopts entrance motion, keep it to these three and reuse the camera easings:

- **Count-up KPI:** `easeOutExpo`, 700–900 ms, numbers only, run once per page view.
- **Chart draw:** `pathLength=1` + `stroke-dashoffset: 1 → 0`, 800 ms, 60 ms stagger on bars
  (scaleY). Never re-run on hover.
- **List settle:** 8 px rise + opacity, 24–40 ms stagger, 320 ms `ease-out`, capped at 8 items.

Do not add chip cascades, springy hovers or per-card parallax — the reference’s calm comes from
moving one camera, not fifty elements.

---

## 9. Applying this to Legends Assistant

The product already has the two ingredients the reference leans on: **a live board** and **a
dark/light theme system** (`dashboard/lib/theme.tsx`, `[data-theme]` in
`dashboard/app/globals.css`; toggles in `landing.tsx`, `guild-shell.tsx`, `server-picker.tsx`).
The reference’s sage palette and Inter should be discarded — keep the war-board palette, bone
paper and signal orange, and take only the motion grammar.

### 9.1 Landing hero — a 10 s war-board film

`dashboard/components/landing.tsx` already renders a functioning sample board with a real
countdown. Suggested shot list, mapped to the war’s own narrative (defence → attack):

| Time | Shot | Screen |
|---|---|---|
| 0.0–2.4 s | hold overview, countdown ticks, phase marker moves | hero board |
| 2.4–3.0 s | punch-in 1.8× on the defence rail / missing-attack list | board detail |
| 3.0–4.6 s | hold; missing names settle in one by one (8 px rise, 40 ms stagger) | board detail |
| 4.6–5.2 s | pull-out to overview | board |
| 5.6–6.2 s | punch-in 1.7× on the attack panel as its colour flips to signal orange | board detail |
| 6.2–7.4 s | hold | board detail |
| 7.4–8.4 s | circular wipe from the phase marker into the light paper theme | theme reveal |
| 8.4–10 s | settle, CTA visible; stop | landing |

Implementation: one absolutely-positioned stage inside the hero (the existing sample board),
a camera wrapper, and `IntersectionObserver` + a one-shot timeline. Controls: pause button and a
scrub bar (reuse the demo pattern from §8.2). Reduced motion → static board with the countdown
still live.

### 9.2 Theme toggle — circular reveal

Replace the current instant `setTheme(...)` transitions with `setThemeFromPoint` (§8.4) at the
three call sites. Origin = the toggle’s click point; fall back to instant on Safari without View
Transitions support. Keep the 900 ms timing and `--ease-wipe`. Because the app swaps a whole
token set, the “incoming theme is composed before the wipe ends” rule is automatic.

### 9.3 Where not to apply it

- In-app route changes: a 900 ms camera move would fight the dashboard’s utility. Use the
  existing quick fades; reserve camera grammar for the landing/hero and the one-time onboarding.
- Tables and war rows: no entrance staggering; these are read in a hurry.
- No autoplay loops beyond one pass, and no parallax on scroll. The war board must stay a tool.

### 9.4 Fidelity notes for the demo data

Use real vocabulary and real numbers from the bot: war phase, 48 h clock, missing/excused
attacks, maze discount windows. Invented “architecture studio” copy only worked because it was
internally consistent.

---

## 10. Risks & acceptance checks

- **Performance:** animate only `transform` / `opacity` / `filter`; test on a mid-range Android at
  60 fps; blur ≤ 14 px; remove `will-change` after the film finishes.
- **Accessibility:** honour `prefers-reduced-motion`; the film is decorative → pause button and
  `aria-hidden` stage; the theme reveal must not delay interaction (View Transitions block
  clicks for its duration — keep ≤ 900 ms).
- **Autoplay:** the hero clip must be silent (no audio in this reference either) and must not
  shift layout; reserve the stage height.
- **No fake cursor.**
- **Acceptance:** record the finished hero at 30 fps, compare shot list and blur peaks against
  §3; the camera should feel heavy on the punch and calm on the hold; a screenshot at any
  moment should look like a composed poster (this is the reference’s real success metric).

---

## 11. Archive

Committed in `docs/design/reference/talmo-short/`:

| File | Contents |
|---|---|
| `timeline.jpg` | 30 timestamped keyframes (6 × 5), the fastest way to read the film |
| `storyboard.jpg` | all 59 frames at 4 fps (10 × 6 contact sheet) |
| `stills/studio.jpg` | Studio overview |
| `stills/studio-detail.jpg` | Studio right rail, punched-in |
| `stills/planner.jpg` | Planner overview |
| `stills/planner-detail.jpg` | Planner board close-up |
| `stills/reports.jpg` | Reports overview |
| `stills/dark-reveal.jpg` | circular wipe into dark theme |
| `short-720p.mp4` | source video as supplied (720 × 1280, 30 fps, with audio) |

The rebuild specification for applying this study to the dashboard is saved at
[`2026-11-20-talmo-dashboard-rebuild-brief.md`](2026-11-20-talmo-dashboard-rebuild-brief.md).

Local-only (`.local/reference/talmo-short/`, gitignored): `short.mp4` (1080 p, silent) and the
full 1080 px frame dump at 4 fps.

Reproduce the dump:

```bash
# yt-dlp release binary
curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp
chmod +x /usr/local/bin/yt-dlp
yt-dlp -f 299 -o short.mp4 "https://youtube.com/shorts/AFMXQ80P0m0"
ffmpeg -i short.mp4 -vf "fps=4" frames/f_%03d.jpg
ffmpeg -pattern_type glob -i 'frames/*.jpg' -filter_complex "scale=216:-1,tile=10x6" -frames:v 1 storyboard.jpg
```

Analysis written 2026-11-20. The video is a design reference only; no Talmo assets are used.
