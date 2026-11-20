# Talmo dashboard rebuild — saved brief

> **Status:** saved 2026-11-20, queued for the next dashboard pass. Not implemented yet.
>
> This is the full rebuild specification: a monochrome Studio / Planner / Reports dashboard
> modelled on the reference short. Read it together with the motion study
> [`2026-11-20-talmo-short-motion-analysis.md`](../2026-11-20-talmo-short-motion-analysis.md)
> and the reference assets in [`reference/talmo-short/`](reference/talmo-short/).
>
> The prompt below is kept verbatim. The reference video (720 × 1280, 30 fps, with audio) is
> committed at `reference/talmo-short/short-720p.mp4`; the 1080 p 60 fps silent source and the
> full frame dump are in `.local/reference/talmo-short/` (gitignored).

---

# Prompt: Monochrome studio dashboard (Studio / Planner / Reports)

Paste everything below the line into your coding assistant. Items in [square brackets] are for you to fill in or delete.

---

## Role and goal

You are a senior front-end engineer and product designer. Redesign and implement the dashboard of my existing project so it matches the design brief below. Keep my project's current framework, routing, data layer and component library [e.g. React + Tailwind / Next.js / Vue]. Read the codebase first, reuse what exists, and replace only the presentation layer, layout and interactions. Do not invent a new stack.

The product is a **studio / agency operations dashboard** (an architecture-and-design practice in the reference). It has three main screens: **Studio** (overview), **Planner** (day timeline of sessions) and **Reports** (charts and a table). Swap the sample data for my real data models where they exist, and keep the sample data as seed or mock data where they don't. [Describe your own domain here if it differs.]

## 1. Visual language (applies everywhere)

**Overall feel:** calm, editorial, premium. Almost entirely monochrome, with a warm off-white page, soft frosted-grey cards, and a small number of solid black "hero" surfaces for emphasis. There is no bright accent colour. The only colour is a muted amber/ochre warning (an over-capacity bar) and a faint pink for "over" states.

**Design tokens (define as CSS variables / theme tokens, with light and dark sets):**
- Page background: warm light grey-green off-white, about `#E4E6DF`.
- Card surface (default): translucent light grey, about `#EEEFEA` to `#F1F2EE`, with a very soft 1px border and almost no shadow.
- Hero surface: near-black, about `#0A0A0A`, with white text.
- Text: near-black primary, mid-grey secondary (about 55–60%), light-grey tertiary for captions.
- Chart ink: black and graded greys only. Series are distinguished by shade, line style (solid vs dashed) and fill, never by hue.
- Warning accent: muted amber `#B8892B` (used once, for an over-capacity bar).
- Over/negative tint: faint pink `#E9C9CB` (used for "over" availability bars).
- Radii: large and friendly. Cards 20–24px, inner tiles 14–16px, and fully rounded pills for nav, chips, buttons, avatars and task blocks.
- Shadows: minimal and diffuse. Depth comes from tone differences between surfaces.
- Typography: a clean geometric or grotesque sans (Outfit, Manrope, Plus Jakarta Sans or similar). Large light-weight numerals for key figures (for example "169 / 240h", "58.1%", "42h"). Small 11–12px labels in sentence case, and tabular numerals for all figures. Page titles ("Studio", "Planner", "Reports") are about 24–28px with a subtle underline-style highlight on the word.
- Icons: thin 1.5px stroke line icons (Lucide or Phosphor style), about 14–16px.

**Layout:** a single centred column with generous margins and a 12-column grid. Cards use a 12–16px gap. The design is desktop-first, and below about 900px the grid collapses to one column and the top nav collapses to icons only.

## 2. Global shell (on every screen)

**Floating pill top bar**, centred and sticky, frosted, with a fully rounded container:
- Left: round black logo mark plus brand name ("Talmo") and a sub-label ("Hidden & Moor"). Use placeholders and replace them with my brand.
- Centre nav pill: **Studio, Planner, Calendar, Tasks (with a small "5" count badge), Projects, Team, Reports**, each with a leading line icon. The active item is a **solid black pill with white text** and an icon. The black pill **slides** to the newly selected item (shared-layout animation, about 250ms ease-out) rather than jumping.
- Search pill: magnifier icon, "Search…" placeholder and a `⌘K` keycap hint. It opens a command palette.
- Dark-mode toggle (moon icon, round).
- Notifications bell in a round black button with a white numeric badge ("3").
- User avatar with initials ("MH") and a small green presence dot.
- Primary "+ New" button: black pill, white text, plus icon.

**Page header row (below the nav):** big page title, a one-line grey subtitle, and right-aligned secondary actions that differ per screen (see below).

**Toasts:** a black pill appears bottom-centre with a check icon, a message and an **Undo** button. Examples: "Library massing review pushed 15 min" and "Client call · Avonvale → 15:00 · followers moved too". It slides up and fades in, stays about 4s, and Undo reverses the action.

**Dark mode:** toggling swaps every token. The page becomes near-black, cards become dark grey, the hero cards invert to white-on-black or stay black with a lighter border, and the chart ink flips to white and greys. The transition is a **circular reveal** that expands from the toggle button across the whole viewport (View Transitions API with a `clip-path: circle()` animation, about 600ms). Fall back to a simple cross-fade where unsupported. Persist the choice, and default to the system preference.

## 3. Screen: Studio (overview)

Subtitle: the current date, a count of sessions left today and a count of drawings waiting for review (for example "Tuesday 17 November · 3 sessions left for you today · 5 drawings waiting for review"). On the right: a **weather chip** (sun icon, "9°", "Dry · good for site") and a black **"+ Book a session"** button.

**Row 1: four KPI tiles**
1. **Hero tile (black):** "Booked this week", big "181 / 240h", a caption "75% of the studio's hours" and a small white sparkline/area mini-chart at the bottom-right.
2. "Open tasks": big number (17) with two small chips, "8 for review" and "6 late".
3. "Files this week": big number (14), with "145.6 MB uploaded" below.
4. "Fees, last 3 weeks": "£58,948", with "£193,430 left to earn" below.

KPI numbers **count up** from 0 on first load (about 700ms, ease-out). The first tile's sparkline draws in with a stroke-dashoffset animation.

**Row 2: "Today on the floor" (wide card, about 8 columns) and "Next up" (black card, about 4 columns)**
- **Today on the floor:** a mini swim-lane timeline. The caption reads "Drag a session to move it · 10:25 now". The header has an "Everyone / Mine" segmented control and a right-arrow button for the next day. Columns are hours from 08:00 to 19:00. Rows are team members, each with an avatar (initials, or a photo) and a name. Sessions are **rounded pill blocks** sitting on the hour grid. They are black for booked, light grey with dark text for pencilled, and greyed with a check icon for done. Each has a small leading type icon (eye for review, pencil for drawing, pin for site visit, people for meeting). Thin grey **dependency arrows** (elbow connectors) join related sessions ("followers"). A vertical **"now" line** with a small black time tag ("10:25") crosses the grid. Sessions are **draggable horizontally and between rows** and snap to 15-minute steps. Dragging a session also moves its followers, and a toast confirms with Undo.
- **Next up (black card):** a small status dot top-right, the label "Next up", a subtitle "Your day, Maren", then a nested slightly lighter dark card: "In 50 min", the title **"Library massing review"** in large type, a meta line "11:15–12:45 · Larkhill school library", an avatar stack (MH, AM, TB), a ghost button "+15 min" (which pushes the session by 15 minutes and fires the toast) and a white **"Open"** pill button. Below, under "After that", a list of upcoming rows, each with a time, title, subtitle and chevron ("14:00 Client call · Avonvale / Cobbler's Yard housing", "16:00 Fee proposal · loft / Harbourside loft").

**Row 3: three cards**
- **Portfolio progress:** a large "62.0%" figure, three labelled progress rows with a dot and a right-aligned percentage (Architecture 65.2%, Interiors 62.5%, Landscape 31.0%), and a smooth black line chart below with a legend "Billable / Logged" (solid vs dashed).
- **Live projects:** a heading with an "All projects" pill button, and a list of project rows. Each row has a name, a client/phase subtitle ("Dr. A. Fenwick · Handover"), a **5-dot progress indicator** (filled dots, a half dot, outline dots) and a right-aligned percentage with a due date ("95% · In 4 days", "86% · 28 Nov", "72% · 25 Dec", "31% · 8 Jan", "22% · 22 Jan", "48% · 30 Jan"). Sample projects: Mill Lane extension, Wren Street café, Cobbler's Yard housing, Saltmarsh visitor hut, Harbourside loft, Larkhill school library.
- **Latest drawing (dark card):** a "PDF" tag chip, the title "Wren Street café", a **white line-art floor plan** with a north arrow, a filename (Snagging_list_17-11.pdf, 860 KB), the author's avatar with "Lucia Ortega · Changed 24 min ago". Clicking opens the file preview.

**Row 4: two cards**
- **Who has room this week:** the subtitle "Booked hours against each person's week", a "Capacity" pill, and one row per person (avatar, name, a **horizontal black bar** showing booked share, and "28.3h / 27.5h" on the right). The over-capacity person's bar turns **amber** (Kofi Asante, 34h / 37.5h). Bars animate their width from 0 on load, staggered by about 60ms.
- **Recent files:** the subtitle "Across every project", a round black "+" button, and file rows with a dark file icon, a filename, a project name, a size and a relative time (Snagging_list_17-11.pdf 860 KB; Massing_options_v3.skp 48.2 MB; Courtyard_dusk.jpg 9.2 MB; Handover_pack.pdf 12.9 MB; GA_plans_rev_C.dwg 6.9 MB).

**Page-load choreography:** cards **fade and rise 12–16px with a stagger** (about 40–60ms per card, top to bottom, ease-out). In the reference, the grid assembles from slightly blurred and offset layers into sharp focus.

## 4. Screen: Planner

Header: the title "Planner" and the subtitle "Week of 16 Nov · drag a session to move it. Its followers move with it". On the right: a ghost "Export week" button (download icon) and a black "+ Book a session" button.

**Controls row:** a **day strip pill** (chevron-left, Mon 16, **Tue 17 (selected, black, labelled "Today")**, Wed 18, Thu 19, Fri 20, chevron-right). Each day has a tiny **load bar** under its number showing how booked it is. To the right, filter chips: **Everyone** (active, black), Architecture, Interiors, Landscape. A "Timeline / Agenda" view toggle is at the far right, and Agenda is a list view of the same data.

**Main card: the day timeline.**
- Left column "Who", with avatar, name and "4.3h booked" under each name.
- Time axis from 08:00 to 19:00 in hourly columns on a faint grid. A vertical "now" marker with a black tag ("10:26") moves in real time.
- One row per person (Maren, Kofi, Lucia, Theo, Aiko, Ravi, Sadie), each with session pills. A pill has a leading round icon, a truncated title and optional time sub-label ("09:30–12:00") when wide enough. Examples: Library massing, Window schedule, Joinery details, Saltmarsh site survey (+1 attendee badge), Roof options model, Courtyard renders, Invoices & timesheets, Wren Street, Planting plan, Mill Lane handover (13:30–16:00), Café night review, Section drawings, Materials, Fee proposal.
- **Dependency connectors:** thin grey elbow arrows between pills (Theo's survey → Planting plan, Wren Street → Mill Lane handover → Café night review, etc.). Hovering a pill highlights its whole dependency chain and dims the rest.
- **Legend** at the bottom-left: Booked (black), Pencilled (outlined light), Done (grey with check), Follows (arrow).
- **Interactions:** drag horizontally to move in time and vertically to reassign. Drag the right edge to resize. Snap to 15 minutes. Moving a pill moves its followers, shows a toast with Undo, and highlights conflicts with a soft red outline. Clicking a pill opens a side sheet with details.

**Right column (stacked cards):**
1. **"Tue in numbers"** (17 Nov): a big tile, "Hours booked **42h** of 48h (88%)", with a 2×2 grid of small tiles: Sessions 17, Site visits 2, Reviews 1, Pencilled 4.
2. **"Still has room"** (free hours on Tue): a list of people (Maren 3.3h free, Lucia 2h free, Sadie 1.5h free, Aiko 0.8h free, Ravi 0.5h free, Theo 0.5h over, Kofi 1.5h over) with a small horizontal bar per person. The bar is black for free space and **faint pink** for over-capacity people.
3. **Black "Next on the floor" card:** "Library massing review", "11:15 · Maren Holt".

**Behaviour:** picking a different day cross-fades the timeline rows (about 200ms). The view eases in when entering from the nav, with the page title and header actions arriving first, then the cards, staggered.

## 5. Screen: Reports

Header: the title "Reports", the subtitle "How the studio's time turns into fees", and a ghost **"Export CSV"** button on the right.

**Controls row:** a metric segmented control on the left (**Hours logged, Billable share, On time, Fees earned**), where the active one is a black pill, and a range toggle on the right (**6 weeks / 12 weeks**).

**KPI strip (four tiles, and the first is black):** the first is "Total · [metric]" with a big value and a green delta chip ("↑ 11% vs the 12 weeks before"). Then "Best week" (with "Week of 2 Nov"), "Latest week" (with "Week of 16 Nov"), and a per-person average ("Hours per person · 32.5h · A week, on average"). **All values change per selected metric.** Examples: Hours logged shows 2,730h total, 241h best week, 226h latest week, 32.5h per person. Fees earned shows £223,344 (£227,573 on the 12-week range), £20,396 best week, £18,539 latest week, and 33.8h per person.

**Chart row (two cards, roughly 2/3 and 1/3):**
- **Left, area/line chart:** the title follows the metric ("Fees earned · Invoiced, by week", "Hours logged · Every hour on a timesheet; dashed: billable hours"). Draw a smooth black line with a pale grey area fill, a light y-axis with ticks (£0, £9,587, £19,587, £20,783), and an x-axis of week-start dates (31 Aug, 14 Sept, 28 Sept, 12 Oct, 26 Oct, 16 Nov). For Hours logged, add a second **dashed line** for billable hours. Hovering shows a vertical guide and a tooltip with the value.
- **Right, "By week" bar chart:** the subtitle "Hover a bar to read it". Twelve vertical bars in mid-grey, and the **latest week bar is black**. Hover darkens a bar and shows its value. The y-axis runs £0 to £20,783 and the x-axis shows dates.

**Table card: "Fee burn by project"** (subtitle: "Fee used against work done; a project spending faster than it progresses shows red"):
Columns are Project, Stage, Progress (bar + %), Fee used (bar + %), Fee, Left.
Rows:
- Wren Street café · On site · 86% · 89% · £42,800 · £4,880
- Mill Lane extension · Handover · 95% · 97% · £31,200 · £1,060
- Saltmarsh visitor hut · Concept · 31% · 27% · £36,500 · £26,630
- Harbourside loft · Concept · 22% · 18% · £24,900 · £20,420
- Cobbler's Yard housing · Technical · 72% · 65% · £186,400 · £65,050
- Larkhill school library · Developed · 48% · 41% · £128,000 · £75,390
Both bars are slim black fills on a light track, and numbers are right-aligned and tabular. If fee used outpaces progress, tint that row's fee bar red. In the reference all rows are within tolerance.

**Metric-switch animation:** switching metric tabs **morphs** the chart. The line path interpolates to the new data (about 400ms), the bars grow or shrink in place, and the KPI numbers tween to the new values. The table fades out and back in. While data loads, show soft skeleton shimmer in the cards.

## 6. Interaction and motion summary

- Nav pill: a sliding black active indicator (shared layout animation).
- Page transition: the outgoing content fades out in about 120ms, and the incoming content staggers in (translateY 12px → 0, opacity 0 → 1).
- Numbers count up. Bars and sparklines draw in. Charts morph between datasets.
- Toasts with Undo for every drag or reschedule.
- Dark mode with a circular reveal from the toggle.
- Hover: cards lift very slightly (1–2px) and chart marks highlight. Buttons get a gentle press scale (0.97).
- Respect `prefers-reduced-motion`: disable stagger, count-up, morph and the circular reveal, and use simple fades.
- Keyboard: `⌘K` opens search, arrow keys move the timeline selection, `Esc` closes sheets and palettes. All controls are focusable with a visible ring. Add ARIA labels on icon-only buttons, and give charts text alternatives (a hidden data table).

## 7. Implementation requirements

1. Start by reading my repo. Summarise (briefly) the framework, styling system, chart library, routing and current dashboard components. Then propose a short plan before editing files.
2. Build reusable components: `AppShell`, `TopNav`, `PillButton`, `Chip`, `SegmentedControl`, `Card` (variants: default / hero-dark), `KpiTile`, `Sparkline`, `AreaChart`, `BarChart`, `ProgressBar`, `DotProgress`, `AvatarStack`, `Toast` (with Undo), `Timeline` (with `SessionPill`, `DependencyArrow`, `NowMarker`), `CapacityList`, `FileList`, `ProjectList`, `DataTable`, `CommandPalette`, `ThemeToggle`.
3. Use my existing chart library if there is one. Otherwise build the charts with plain SVG so they can be styled exactly (monochrome, smooth curves, dashed second series).
4. Drive everything from typed data models (sessions, people, projects, files, weekly metrics). Provide a mock data module with the sample values above, and clearly separate it so I can wire it to my API.
5. Accessibility to WCAG AA contrast in both themes, responsive down to mobile, and no layout shift on load.
6. Do not add new heavy dependencies without telling me. Animation libraries such as Framer Motion or Motion One are acceptable if the project is React-based.
7. When finished, list the files changed, how to run it, and anything in the brief you could not match exactly.

**Out of scope:** the Calendar, Tasks, Projects and Team pages. Link them in the nav but leave them as stubs.

## 8. Acceptance checklist

- [ ] The three screens match the layout, tokens and copy above, in light and dark.
- [ ] The nav indicator slides, and the dark-mode circular reveal works.
- [ ] Planner drag, resize and followers work, with a toast and Undo.
- [ ] Reports metric tabs and the 6/12-week toggle update the KPIs, charts and table, with animated transitions.
- [ ] Reduced-motion and keyboard paths work.
- [ ] No hard-coded sample data left in components, and it all comes from the data layer.
