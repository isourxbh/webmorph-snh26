# WebMorph — interfaces that reconfigure around user intent

**SpectoV National Hackathon (SNH'26) · Track 2: Web Development · Challenge SNH-WD-02**

WebMorph is a payments-operations console with no fixed layout. You type what you are trying to do, for example
*"Investigate today's failed transactions"*. The interface then rebuilds itself around that goal. It changes the
information hierarchy, how components are arranged, how dense the page is, which controls appear and how you
navigate. This is a different structure for each task, not the same page resized.

| Dark | Light |
|---|---|
| ![Investigate workflow, dark](docs/screenshots/investigate-dark.png) | ![Investigate workflow, light](docs/screenshots/investigate-light.png) |
| ![Compare workflow, step 2, dark](docs/screenshots/compare-dark.png) | ![Compare workflow, step 2, light](docs/screenshots/compare-light.png) |
| ![Custom workspace, dark](docs/screenshots/custom-dark.png) | ![Custom workspace, light](docs/screenshots/custom-light.png) |

---

## 1. The problem

Most web apps ship one static layout. The best interface for a user depends on the **task**, the **device**, the
**screen space**, the user's **interaction history**, how **urgent** the situation is, where they are in their
**workflow**, and their **accessibility** needs. An operations analyst who is chasing a live payment outage does not need the
same 20-widget dashboard as someone reviewing last week's revenue. In both cases they waste time hunting through
widgets that are irrelevant to the job at hand.

## 2. Target users

- **Payment / fintech operations teams**: on-call engineers, ops analysts, finance and reconciliation staff, and risk reviewers.
- More generally, anyone who uses a data-heavy SaaS dashboard for several different jobs.

## 3. The solution

| Rubric item (SNH-WD-02) | How WebMorph does it |
|---|---|
| **Intent detection** | An explainable classifier for 10 tasks. It uses typo-tolerant keyword roots, phrases, entity evidence and vocabulary it learns from you, and reports a confidence score. Below 55 % confidence, or when the only evidence is a weak typo-match, it asks you instead of guessing and says why. A request that mixes topics from several areas ("latency, error codes and refunds for Meridian Bank") becomes a **custom workspace** instead of being forced into one of the ten tasks. It also infers intent **implicitly** from what you click. |
| **Dynamic UI generation** | A layout planner turns *intent + entities + context* into a `LayoutPlan`: workflow stages, which widgets go where, how wide each one is, which variant it uses (full, compact or text), density, column count and navigation. For free-form requests it scores all 42 widgets against your words and filters and packs the best 4–8 into a bento grid. |
| **Component prioritisation** | Every widget gets a relevance score made of explicit, visible reasons: task topics, what you mentioned, your 👍/👎 and pins, urgency, device and accessibility. Low scorers go to the **Hidden** drawer, grouped into *Hidden by you* and *Auto-hidden for this task* with the reason for each, so nothing is lost. Merely clicking inside a widget never reshuffles the layout. |
| **Task-specific navigation** | The generic menu is replaced by the task's own workflow, e.g. **Failed Transactions → Root Cause → Related Events → Resolution**. On desktop, a sticky stepper with clickable step pills shows **one step at a time** with **← Previous step / Next step →**; a **Step view / All steps** toggle switches to one scrolling page. On a phone you get one step at a time with bottom navigation. |
| **Real-time interface transformation** | A live intent preview updates as you type, with optional *live morph*, which re-plans when the task **or any filter or time window** changes ("last week" → "last month", "card" → "upi"). Layout changes animate with the View Transitions API (skipped when reduced motion is on). Removing a filter chip re-plans the page instantly. |
| **User feedback & adaptation** | You can pin, hide or 👍/👎 any widget for a given task. Layout feedback ("too cluttered" or "something's missing") changes how many widgets are shown. Correcting a misread intent teaches WebMorph the words you used. Everything persists in `localStorage`. |

### Context signals that change the interface

- **Task:** each intent has its own stages, widgets, default time window and density.
- **Device and screen space:** 4, 3, 2 or 1 columns; side rail or Hidden drawer; compact variants on phones; bottom nav for thumbs. On wide screens, two compact charts in the same step are **paired side by side** (bento layout) instead of stacking into half-empty full-width rows. A context simulator renders the app inside a phone or tablet frame.
- **Urgency:** words like *"URGENT"*, *"down"* or *"!!"* move the action step first ("Act now · Resolution"), strip each other step to its key widget, remove supporting widgets and switch to spacious density with larger controls.
- **Interaction history:** clicks are a passive signal used only for implicit-intent suggestions. Clicking failure-related widgets on the overview prompts *"Looks like you're investigating failures — reorganise?"*. They never move widgets; only explicit controls (👍 👎 📌 ✕, Bring back) change priority, so the layout stays stable while you work.
- **Accessibility:** large text reduces columns; high contrast; reduced motion turns off animation; screen-reader mode renders charts as data tables. The app also has ARIA landmarks, an `aria-live` announcement of each change, a skip link and full keyboard use (Ctrl/Cmd+K).

## 4. Key features (try these)

1. **The challenge example.** Type `Investigate today's failed transactions`. The 20-widget dashboard becomes a 4-step workflow. **Root Cause** runs a real segment analysis and finds *Kestrel · Meridian Bank · Card* failing at roughly 15× its baseline. A change-point detector dates the onset, and **Related Events** marks the Kestrel v4.12 deploy as the *likely cause*. **Resolution** is a working playbook: reroute → roll back → retry → notify → restore. Each step changes the data.
2. `URGENT: card payments failing on Kestrel!`: urgency mode.
3. `reconcle the setlements` (with typos): reconciliation workflow.
4. `Compare UPI vs card success rate last week`: comparison layout.
5. `show me the leaky bucket`: a clarification card appears. Pick *Investigate failures*, then type `leaky bucket` again and it is understood. Out-of-scope requests such as `schedule the tpending taks` also ask rather than morphing into the wrong workflow.
6. `show latency, error codes and refunds for Meridian Bank` or `top merchants and open disputes in South`: a custom workspace with topic chips you can remove. `failed cash payments today` explains that cash isn't tracked instead of silently ignoring it. Time windows are read as written — `last day`, `lastday`, `last month`, `last year`, `previous quarter`, `7d`, `this year` — and a window older than the demo data says so.
7. **Context → Phone**, **Critical**, or **Screen-reader friendly**: watch the plan change.
8. **Why this layout?** explains the detected intent, its evidence, the context signals, every planner decision and each widget's score breakdown.

| Overview (masonry, no holes) | Merchant health · Profile | Merchant health · Performance (fills the screen) | Handle disputes |
|---|---|---|---|
| ![](docs/screenshots/overview-dark.png) ![](docs/screenshots/overview-light.png) ![](docs/screenshots/overview-full-dark.png) | ![](docs/screenshots/merchant-dark.png) ![](docs/screenshots/merchant-light.png) | ![](docs/screenshots/merchant-performance-dark.png) ![](docs/screenshots/merchant-performance-light.png) | ![](docs/screenshots/disputes-dark.png) ![](docs/screenshots/disputes-light.png) |

| Frauds by UPI (filter-aware empty states) | Brought-back widgets land in the main canvas | "Last year" past the demo data | Unsupported filter |
|---|---|---|---|
| ![](docs/screenshots/fraud-upi-dark.png) | ![](docs/screenshots/fraud-pinned-light.png) | ![](docs/screenshots/revenue-last-year-dark.png) | ![](docs/screenshots/unsupported-filter-light.png) |

| Analyse revenue · Breakdown | Urgent mode | Phone | Accent: Emerald (dark) / Indigo (light) |
|---|---|---|---|
| ![](docs/screenshots/revenue-dark.png) ![](docs/screenshots/revenue-light.png) | ![](docs/screenshots/urgent-dark.png) ![](docs/screenshots/urgent-light.png) | ![](docs/screenshots/mobile-dark.png) ![](docs/screenshots/mobile-light.png) | ![](docs/screenshots/accent-emerald-dark.png) ![](docs/screenshots/accent-indigo-light.png) |

| Donut tooltip | Column tooltip | High contrast (dark / light) | Hidden drawer | Clarification | Explainability | Device simulator |
|---|---|---|---|---|---|---|
| ![](docs/screenshots/donut-tooltip-dark.png) ![](docs/screenshots/donut-tooltip-light.png) | ![](docs/screenshots/bar-tooltip-dark.png) ![](docs/screenshots/bar-tooltip-light.png) | ![](docs/screenshots/high-contrast-dark.png) ![](docs/screenshots/high-contrast-light.png) | ![](docs/screenshots/hidden-drawer-light.png) | ![](docs/screenshots/clarify-dark.png) | ![](docs/screenshots/explain-panel-dark.png) | ![](docs/screenshots/device-simulator-dark.png) |

### Design

- **Dark and light themes.** The dark theme uses Zinc/Obsidian tones and the light theme is a crisp off-white. The first visit follows your OS setting. **Context → Theme** switches themes, and your choice is remembered. An inline script applies the theme before first paint, so there is no flash.
- **One accent, many tones.** Charts, highlights and the logo use tonal shades of a single accent: warm **Amber-Orange** by default, or **Emerald** / **Indigo** from **Context → Accent** (remembered, applied before first paint). Neighbouring slices and columns alternate light and deep shades, and every chart has a legend or direct labels, so identity never depends on colour alone. **Status stays in the same family** — no red, green or yellow: healthy reads neutral, warnings take a pale tint of the accent and failures the vivid accent, always with a label (Failed, Degraded, Mismatch…).
- **Cards with depth.** Every card carries a faint glow of the accent in one corner, and the lead card of a dashboard a stronger tint (deep in one corner, fading out), so surfaces feel lit rather than flat.
- **Charts, hand-built in SVG and HTML.** An interactive **donut** (method mix, revenue breakdown): hovering or clicking a slice pops it outward with an accent ring, dims the rest, updates the centre metric and shows exact ₹ volume, count, share and success rate; wide cards add legend columns. Thick, rounded **columns** with value labels (regions; error codes in fading rose, long tail folded into *Other*). **Radial gauges** coloured by health for gateway cards and compare. Area charts have a crosshair tooltip.
- **No dead space.** Half-width cards flow in a two-column **masonry** (balanced by measured heights), so a short card is followed by the next one instead of a hole, and expanding a table only lengthens its own column. Single pairs stretch to equal height. In step view, a short step **fills the screen**: charts grow taller, tables show more rows and timelines more events, and the side rail is trimmed to the height of the main column. Numbers scale with the card's width.
- **KPI cards** have top-right trend pills and, on the key four (success rate, volume, revenue, latency), a diagonal-hatched progress bar against a target, the previous period or the latency SLO.
- **Brand.** A hexagon mark with a morphing cut-out in the active accent and an all-lowercase `webmorph` wordmark. Merchants, payment methods and gateways have their own emblem tiles in calm, tonal colours.
- **Pills.** Primary actions (Morph, Investigate now, Next step) are solid invert pills (white on dark, black on light); secondary actions (Context, Hidden, Why this layout?, Overview, Previous step) are outlined pills that invert on hover.
- **Tactile cards.** KPI cards, gateway cards and the quick-start strip of task cards under the command bar lift slightly on hover, except under reduced motion.
- **High contrast** works on top of either theme, with stronger borders and brighter text.
- **One icon set.** All icons are 16px inline SVGs with a 1.5px stroke in `currentColor`, so they follow the theme. There are no emoji.
- **Data typography.** Every amount, percentage, count and latency uses `tabular-nums`. Tooltips share one style: a heading, swatch rows and right-aligned exact values. They work with a mouse, by touch, or with the keyboard (arrow keys on area charts; Tab through columns and legend rows).

### Live operations

- **Live data stream.** New payments arrive every 4 seconds (pause with **Live** in the header). Their outcome depends on the current gateway state, so after **Reroute** or **Rollback** you can watch the failure rate fall in real time. Windows that end "now" slide forward automatically: *Last 24h* or *last 7 days* roll and keep their length, while *Today* keeps its start of day.
- **Undo.** Hiding a widget shows a toast with an **Undo** button.
- **Recent commands.** Your last five requests appear in the command bar for one-click reuse.

## 5. Technical implementation

```
 text / clicks / environment
          │
          ▼
 ┌──────────────────────┐   tokenise → synonyms → typo-tolerant roots (Levenshtein ≤ 1)
 │ engine/detect.ts     │   + phrases + entity evidence + learned vocabulary
 │ engine/entities.ts   │   → IntentResult { intent, confidence, ranked evidence, entities }
 └──────────┬───────────┘   entities: time window, method, gateway, bank, merchant, region, amount, urgency, compare
            ▼
 ┌──────────────────────┐   inputs: intent, entities, UIContext (device, size, pointer, a11y, overrides),
 │ engine/planner.ts    │           Learned (pins, hides, ratings, layout feedback)    
 └──────────┬───────────┘   → LayoutPlan { stages, widgets(span, half, variant, score, reasons), supporting, tray,
            │                               columns, density, navigation, scope, decisions }
            ▼
 ┌──────────────────────┐   React renders the plan; View Transitions animate between plans
 │ components/, widgets/│   widgets read the scoped data and call the mock API
 └──────────┬───────────┘
            ▼
 ┌──────────────────────┐   data/generate.ts  seeded 14-day dataset with an injected incident story
 │ data/, engine/       │   data/store.ts     in-browser API with immutable snapshots + mutations
 │ analysis.ts          │   analysis.ts       segment root-cause search (lift vs 7-day baseline),
 └──────────────────────┘                     binomial change-point onset, cause/symptom event ranking
            ▲
            └── engine/adaptation.ts  ← pins, hides, 👍/👎, corrections, interaction history, implicit intent
```

- **Intent confidence** = `(1 − e^(−top/3)) × (0.55 + 0.45 × margin)`, where *margin* is how far the top score is ahead of the runner-up. Below 0.55, or when the winning evidence is only a weak typo-match (total < 2.5), WebMorph asks you to clarify. Typo tolerance is deliberately narrow: one edit, only on roots and tokens of 5+ letters, and only when the first two letters agree, so `tpending` is not read as `trend`.
- **Custom workspace**: entity extraction also records which *topic areas* a request names (latency, error codes, refunds, disputes, revenue, merchants…). If two or more areas from different families are listed and no single workflow covers them (or two workflows compete), the detector returns `custom_view`. The planner then scores every widget: +30 for a widget that directly answers a named topic, +6 per word that matches its title, +3 per related tag, plus the usual entity, feedback and context terms. It keeps the 4–8 best and packs them; every reason shows in *Why this layout?*.
- **Fit to screen**: after layout, Canvas measures once per plan and step: it keeps the rail cards that fit beside the main column, then shares the remaining first-screen height between the rows that can use it (charts, long tables, timelines) through a React context. Widgets you bring back from Hidden are packed into a "Pinned for this task" section of the main canvas instead of the rail.
- **Row packing**: a single-number KPI is never stretched across a row. KPI-only rows share the row evenly, a lone KPI lets the next card join its row, and leftover space goes to the last non-KPI card. Steps that used to open with one lonely number now open with a four-metric summary strip. The grid has 12 tracks, so thirds, halves and quarters are all exact.
- **Bento pairing**: after row packing, consecutive full-width charts in a step are paired into half-width cells (in an odd run, the lead chart keeps the full row). The grid uses two tracks per planner column, so halves are exact.
- **Widget score** = baseline + task-topic overlap + entity overlap + explicit feedback weight (👍/👎) + urgency, device and accessibility adjustments + pin. Passive clicks are deliberately excluded. Every term is stored as a reason, which is what the explain panel shows.
- **Root cause**: scans 1-, 2- and 3-dimension segments (gateway, bank, method, region, merchant) and ranks them by `share of failures × log2(1 + lift)`, with a small bonus for specificity. Redundant generalisations are removed.
- **Onset**: a binomial change-point that maximises the log-likelihood gain of a two-rate model, then takes the latest boundary within a 2-nat interval. This makes it robust to low-traffic noise.
- **Pure, tested core**: the engine has no React dependency and is covered by 45 unit tests, including the live stream reacting to operator actions, the out-of-scope typo regression, custom workspaces, unsupported filters, live-morph fingerprints, row packing, step view, chart pairing and the Hidden-drawer grouping.

### Project structure

```
src/
├── data/        types.ts · generate.ts (seeded dataset) · query.ts (scoping/aggregation) · store.ts (mock API)
├── engine/      text.ts · entities.ts · intents.ts · catalog.ts · detect.ts · planner.ts
│                adaptation.ts · analysis.ts · context.ts · engine.test.ts
├── widgets/     primitives.tsx (KPI + trend pill, area chart, donut, columns, radial gauge, row fills, table)
│                palette.ts (accent tones, health colours) · registry.tsx (42 widgets)
├── components/  CommandBar (+ quick-start strip) · Canvas (+WorkflowNav, step view) · WidgetFrame
│                Panels (explain, context, Hidden drawer, clarify) · Icons (icon set + brand marks)
├── hooks/       useEnvironment.ts (viewport, pointer, prefers-* media queries)
├── styles/      global.css (dark/light tokens, density modes, high contrast, view transitions)
└── App.tsx      state, morph orchestration, session persistence
```

## 6. Technologies

- **React 18** + **TypeScript 5** + **Vite 5**
- **Vitest** for unit tests
- Native browser APIs: **View Transitions**, **Web Speech** (optional voice input), `matchMedia`, `localStorage`
- No UI kit, icon, chart or animation library. Charts and icons are hand-built SVG.

## 7. Run it

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # 45 unit tests
npm run build    # type-check + production build to dist/
```

The repository includes a GitHub Pages workflow (`.github/workflows/deploy.yml`). To enable it, go to the repo's
**Settings → Pages** and set **Source = GitHub Actions**.

## 8. Impact and scalability

- **Faster time to resolution.** The incident flow takes an operator from "something's wrong" to a confirmed root cause and a verified fix in a single guided page.
- **Less cognitive load.** On a phone or under pressure, the interface shows only what the task needs, and everything else is still one tap away in the Hidden drawer.
- **Inclusive by design.** Accessibility needs change the structure of the page, not just its colours.
- **Generalises.** Intents, stages and widgets are declarative data (`intents.ts`, `catalog.ts`), so a new product only needs its own definitions. The planner and adaptation code stay the same. The data layer sits behind one `api` object, ready to be swapped for a REST/GraphQL backend. Learned preferences could sync per user on a server.

## 9. Honest scope notes

- All data is **synthetic and generated in the browser** (seeded). Merchants, gateways and banks are fictional. Actions change the in-memory store, and **Reset demo data** restores it.
- Intent detection is **deterministic and rule-based by design**: it is explainable, works offline and responds instantly. **No LLM or external AI API is called at runtime.** An LLM could be added as an extra signal for open-ended phrasing.
- Learning is stored per browser in `localStorage`.

## 10. Disclosure of tools

- Open-source libraries: React, React DOM, Vite, @vitejs/plugin-react, TypeScript, Vitest (all MIT).
- AI-assisted development: Claude Code (Anthropic) was used as a coding assistant during development. The architecture, algorithms and code are documented above and in code comments so the author can explain the implementation.
- No third-party datasets, models or paid APIs are used.

## License

MIT. See [LICENSE](LICENSE).
