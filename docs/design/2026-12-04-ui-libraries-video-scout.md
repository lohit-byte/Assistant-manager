# UI libraries scout: six libraries, one ops dashboard

Source: "6 UI Libraries That Make AI Designs Look Custom", Griffin Wooldridge, 6:45,
<https://youtu.be/EDSh-qFHUQA>. Watched from a 720p download, frames pulled at each chapter and
midpoint into `/tmp/ytvid/frames` and read directly; auto-subtitles returned HTTP 429 twice, so
every visual claim is read off a frame at the timestamp given. Sites fetched 2026-12-04. Written
against `dashboard/DESIGN.md`: black ground, charcoal panels, white ink, one safety orange
(`#ea580c`), 3 px radius, hairlines, tabular mono data, no glow/gradient/glass, "tick and settle".

**Thesis.** "Custom" here is never more effects; it is one authored motion verb plus restraint.
Five of the six libraries sell set pieces or tokens and Mobbin sells reference; only affectUI
sells what an operator console needs: UI that narrates machine work. Steal its state grammar, one
or two primitives and the density switch, then stop.

## What each site actually is

### BoardUI (0:34) - design system, light-first SaaS
Observed: a full HR dashboard system, 105 components and 19 chart cards (0:34); the table demo is
48 customer rows with bulk checkboxes, avatars, filter dropdowns and pastel status pills (0:55).
Custom feel: completeness and table volume, not motion. Catch: it is the generic-SaaS school,
soft pastel pills and all; Pro is paid, and every surface needs retokening to black/white/orange.
The TanStack table chrome is the only transferable part.

### Bencho (1:14) - dark micro-interactions for agents
Observed: a black, compressed library ("Interactive UI Library for AI Agents") of press/drag
widgets: waveform scale 0-50, card stack, hold-to-record, thinking orb (1:25); heart counter,
equalizer progress, a checklist whose rows slide in staggered, masked "Hello, you!" text (1:45).
Custom feel: weight. Every control reacts to a press or drag with tuned easing and live sliders
on the site. Catch: 40+ toys (audio trim, stories, vinyl player) and only about four are not
decorative for an ops console; each ships its own motion dependency and the library is gated.

### React Bits (1:58) - animated source you own
Observed: 219 animated components, installed as source you edit (1:58); gradient card stacks
(2:05), a cursor-following purple blob (2:20), scramble-text "HELLO", labelled photo gallery and
a neon gradient card (2:30). Custom feel: choreography on text and pointer. Catch: close to the
generic hero the video opens on (0:05), and ported into a product it reads as slop immediately;
canvas/WebGL cost; free OSS but decorative-first.

### Mobbin MCP (2:45) - reference, not components
Observed: 1,300 real shipped flows as screenshots (iOS onboarding at 3:05), with an MCP server so
an agent can search them from a prompt ("Build our onboarding screen"). Custom feel: none of its
own; the technique is curation from real apps. Catch: paid, the screenshots are other companies'
IP (structure yes, pixels no), and the corpus skews mobile/marketing, thin on dense ops tables.

### Animate UI (3:21) - animated primitives, a11y kept
Observed: one command wraps Radix UI, Base UI and React Aria primitives in Motion (3:21); demos
show a sliding tab indicator, an "Airplane Mode" switch, a dark analytics card and a profile
modal (3:35). Custom feel: the primitive behaves like the real control but settles in ~150 ms,
and the site states every primitive keeps its library's accessibility. Catch: animation by
default and a Motion runtime you inherit; needs our `cubic-bezier(.16,1,.3,1)` scale and a
reduced-motion audit, and some demos are still cursor-blob decoration.

### Skiper UI (4:07) - landing-page set pieces
Observed: 106+ "un-common" shadcn components, one file each; typography masked by video/overlay
(FAFFA at 4:20), an emoji contact sheet, a floating dock with a keycap "Comment C" chip (4:35),
a gradient "UN-COMMON COMPONENTS" banner. Custom feel: confident type plus one theatrical
gesture per section. Catch: built for landing pages, hover-dependent, paid, and the drama is the
whole point; two components at most survive an ops console.

### affectUI (4:46) - UI for agent runs, the real find
Observed: "UI for AI agents: components for agent runs, tool calls, approvals and chat" (5:00).
The research-agent panel lists sources with ticks, report rows switch between Reading, Writing
and Waiting for sources, and a footer counts Sources 7/15, Citations 10, Words 1,000 (5:10). At
5:30: checkpoints ("1 checkpoint - $0.02", "Read the brief 0:09"), an approval board reading
"Waiting on you 0 / Decided 4/4 / Running - nothing waits", an empty state "Nothing waits for
you - new requests show up here as the agents ask", and an agent tree graph. Custom feel: it
tells the truth about machine work - every wait is named, counted and timestamped. Catch: Pro is
a one-time $249 (75 items MIT), styles are inline with no Tailwind (wire them to our tokens),
and parts are AI-product fantasy (agent cursors, a Finder clone) we will never use.

## Ranked: ten techniques worth stealing

1. **Checkpoint rail per war row** - affectUI (5:30). Each war-board row expands to one ruled
   line: submitted, verified, excused, with a mono timestamp per stop and a summary count in the
   drawer header. Where: `war-board.tsx` row drawer, demo page. Caveat: one line, no animated
   branches; label every state in text (never colour alone) and mark the current step
   `aria-current="step"`.
2. **Named wait states with a running count** - affectUI (5:10). Replace the spinner with
   "Syncing roster 7/48 - last update 0:09" in the sidebar footer and the war page header. Where:
   sidebar job strip, page header, demo panel. Caveat: `aria-live="polite"` on the summary line
   only, updated at most once a second; no per-item announcement.
3. **Density switch: Default / Comfortable / Compact** - the combine chapter (6:00). Where: war
   board and missing-attacks toolbar; persist the choice, default Comfortable on desktop and
   Compact on phone. Caveat: keep 44 px touch rows at compact on mobile, and change density
   without re-sorting or re-animating the table.
4. **Segmented control with a sliding indicator** - Animate UI (3:35). Where: Defence / Attack /
   Missing / Excused tabs on the war page, settings tabs, top-bar phase switch. Caveat: 160-220
   ms transform-only, instant under reduced motion; the indicator is decoration, so keep the
   focus ring and `aria-selected`.
5. **Staggered row settle after filter or sort** - Bencho (1:45). Rows land 20-40 ms apart,
   max 8, transform and opacity only. Where: `data-table.tsx` after search, filter or sort.
   Caveat: never re-run on polling updates (rows visibly jump); reduced motion shows rows
   instantly.
6. **Hold-to-confirm destructive action** - Bencho (1:25). The bin in `war-row-actions.tsx`
   (remove missing attack) fills from the bottom edge over ~700 ms while held. Where: row actions
   and the danger zone in settings. Caveat: keyboard path (hold Enter/Space, Escape aborts), a
   visible progress fill in accent, and the label changing to "Release to remove" under
   `role="status"`.
7. **Row hover/focus label swap** - Skiper (4:20). The war row's alias cell swaps to the linked
   Discord name and join time on hover and `:focus-within`, fixed width so nothing shifts.
   Where: war board rows, the landing index list. Caveat: also fire on focus, and never make it
   the only way to see a name - phone staff cannot hover.
8. **Empty states that state the accounting** - affectUI (5:30). "Nothing waits for you - new
   requests show up here as they arrive", plus a mono counter of what was checked and when.
   Where: approvals inbox, no-active-war, no-missing-attacks, demo page. Caveat: no illustration,
   no emoji; the hairline frame and counter stay visible so the screen still reads as a board.
9. **Keycap command chips** - Skiper (4:35). Mono `<kbd>` chips in the command palette footer and
   the bulk-action bar ("3 selected - Esc to clear"). Where: `command-palette.tsx`, bulk bar on
   the missing-attacks table. Caveat: chips supplement, never replace, touch targets; use real
   `<kbd>` for semantics.
10. **Inline row status instead of a toast** - Bencho (1:45) + affectUI (5:10). After "excuse",
    the row itself reads "excused 14:02" and settles; the action returns focus to the row.
    Where: war row actions, staff-only writes. Caveat: `role="status"`, persist until the next
    action, and never steal focus or auto-dismiss while the element has focus.

The combine chapter's own advice (5:37, 6:00) is the meta-technique: two effects per screen,
composed. A dashboard with a density switch and one honest state animation reads more custom
than one with all six libraries installed.

## Do not do

- **Cursor-following blob, neon gradient cards, ambient background motion** (React Bits 2:20,
  2:30; Skiper 4:35): the palette forbids glow and gradient, and background motion behind data is
  the opposite of calm.
- **Scramble or decrypt animation on numbers or the clock** (React Bits 2:30): the war clock and
  every count must be readable at a glance; scrambling digits breaks tabular alignment and trust.
- **Four-colour pastel pill sets** (BoardUI 0:55): status colour stays semantic - sage, amber,
  red, steel - one tint per meaning, never decorative differentiation.
- **Card stacks, tilted cards, floating docks as primary nav** (Bencho 1:25; Skiper 4:35):
  DESIGN.md bans floating card stacks and rotation; a dock is at most a secondary command bar.
- **Mystery loaders ("thinking orb")** (Bencho 1:25): an ops console needs named progress and a
  last-updated stamp, not vibes.
- **Hover-only data** (Skiper 4:20): leaders run this on a phone in Discord.
- **Fake browser mockups, "Revolutionize your workflow" copy** (0:05): the video opens on exactly this.
- **Emoji as iconography or empty-state art** (React Bits 4:20): Lucide icons only.
- **Bulk-importing a library** (106 to 285 components each): that is how an interface becomes
  generic; take the two patterns above and rebuild them in `components/ui.tsx` with our tokens.

## Notes before anyone builds

- **No new runtime dependency is justified.** Everything above is CSS transitions on the existing
  ease plus small state machines; Motion (needed for Animate UI's real value) is a package
  decision, not a scouting one.
- **Retoken everything.** Every library ships 8-12 px radii, its own greys and several accents.
  Our contract is 3 px, hairline rules, one accent - restyle before wiring.
- **License check per item.** affectUI mixes MIT and Pro ($249); Skiper and BoardUI gate Pro;
  React Bits is free OSS with a Pro tier; Mobbin is paid reference - never copy its screenshots.
- **Motion budget.** Animate transform/opacity only, cap staggered rows at 8, and honour
  `prefers-reduced-motion` (the clock still updates as text). Test on a mid-range Android phone,
  where most of this audience plays.
