# Studio preview: what the UI-library video changed

Preview of the war-room console at `/studio`, live at <https://drlohithealth.com/studio>.
The same layout now powers the authenticated Overview's **Live** tab with real Supabase data
(`dashboard/components/overview-studio.tsx`); `/studio` stays as the public sample.

- Source video: "6 UI Libraries That Make AI Designs Look Custom", Griffin Wooldridge,
  6:45, <https://youtu.be/EDSh-qFHUQA> (watched 2026-12-04).
- Research brief: [2026-12-04-ui-libraries-video-scout.md](./2026-12-04-ui-libraries-video-scout.md).
- Art direction: still the app's own tokens and the winter skin (`dashboard/app/globals.css`).
  No new palette, no glow, no gradient text, no cursor blob.
- Dependencies: none added. Uses the existing `RollingClock`, `lucide-react`, and one CSS module.

## Look

![Night theme, war room top](reference/studio-preview/dark-top.png)

![Night theme, attack board and rail](reference/studio-preview/dark-board.png)

![Frost theme, board and attendance](reference/studio-preview/light-board.png)

![390 px, night theme](reference/studio-preview/mobile-top.png)

![Command palette](reference/studio-preview/palette.png)

## Techniques taken, and where they landed

| # | Technique | Source | In the preview |
|---|---|---|---|
| 1 | Checkpoint rail per row | affectUI (5:30) | Expanding an attack-board row shows logged -> verified -> counted with mono times and `aria-current="step"`. |
| 2 | Named wait states with a running count | affectUI (5:10) | Sidebar footer: "Syncing roster 6/48 - last update —" then "Roster synced - just now". `aria-live="polite"` only on that line. |
| 3 | Approval-board accounting | affectUI (5:30) | The empty state says "Nothing waits for you" and keeps the counter, instead of an illustration. |
| 4 | Sliding segmented indicator | Animate UI (3:35) | Board tabs (All / Missing / Excused) and the Roomy / Compact density switch share one motion scale. |
| 5 | Tactile press and toggles | Bencho (1:25) | Switches, row expand/collapse, pause/resume and a real WebAudio tick when sound is enabled. |
| 6 | Keycap command chips | Skiper UI (4:35) | Command palette (Cmd/Ctrl+K), board-footer keys, palette footer. |
| 7 | Count-up figures, owned motion | React Bits (1:58, but restrained) | KPI numbers count once on mount; reduced-motion jumps to the final value. |
| 8 | Dense table chrome | BoardUI (0:34) | The attack board: 8 rows, 6 attack slots, status pills, last action, row drawer. |
| 9 | One honest state animation | affectUI (5:10) | Status changes are labelled in text (Verified / Submitted / Excused / Missing), never colour only. |

## Deliberately not used

Cursor-following blobs, neon gradient cards, scramble text, mystery orb loaders, background
motion behind data. The video's own combine chapter is right: two effects per screen is the
limit; the rest is density and truth.

## Files

- `dashboard/app/studio/page.tsx` - route with `robots: noindex`.
- `dashboard/components/studio/studio-demo.tsx` - the shell, board, rail and palette.
- `dashboard/components/studio/studio-demo.module.css` - scoped layout, motion, responsive states.
- `dashboard/components/studio/sample.ts` - the sample guild, players, feed, week and attendance.


## Live integration

`OverviewStudio` receives the same `attendance`, `progress`, war window, warnings and maze
moment the old `LiveBoard` used. The composition is the only change: clock hero, four measured
stats, reported-by-player board with Owing / All / Excused filters, and a warnings rail.
Missing data degrades honestly: no war shows an empty clock card, no maze shows `--:--`.

## Run it

```bash
cd dashboard
npm run dev
# open http://localhost:3000/studio
```

Try: filter the board, switch density, expand a row, **Cmd/Ctrl+K -> "Run a roster sync"**,
toggle sound and theme. Everything is sample data; there are no writes and no auth.

## Limits

- The standalone `/studio` is sample data only; the live Overview is real data.
- The dashboard keeps `GuildShell`'s sidebar, top bar and tabs, so the sample's ticker and
  custom sidebar are not carried over. Plan, roster and race cards stay below the Studio block.
- The mobile view is 390 px wide; the account nav scrolls horizontally rather than collapsing.
- Sound is opt-in and only a click tick; the toggle state is per-page, not persisted.
