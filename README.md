# WebMorph — interfaces that reconfigure around user intent

**SpectoV National Hackathon (SNH'26) · Track 2: Web Development · Challenge SNH-WD-02**

**▶ Live demo: [isourxbh.github.io/webmorph-snh26](https://isourxbh.github.io/webmorph-snh26/)** — runs entirely in the browser; no sign-in.

WebMorph is a payments-operations console with no fixed layout. You type what you are trying to do, for example
*"Investigate today's failed transactions"*. The interface then rebuilds itself around that goal. It changes the
information hierarchy, how components are arranged, how dense the page is, which controls appear and how you
navigate. This is a different structure for each task, not the same page resized.

| Dark | Light |
|---|---|
| ![Overview: the live incident comes first, dark](docs/screenshots/overview-dark.png) | ![Overview: the live incident comes first, light](docs/screenshots/overview-light.png) |
| ![Investigate workflow, dark](docs/screenshots/investigate-dark.png) | ![Investigate workflow, light](docs/screenshots/investigate-light.png) |
| ![Resolution: playbook on the confirmed incident, timeline and verified recovery, dark](docs/screenshots/incident-dark.png) | ![Resolution, light](docs/screenshots/incident-light.png) |
| ![Compare leads with the answer, dark](docs/screenshots/compare-dark.png) | ![Compare leads with the answer, light](docs/screenshots/compare-light.png) |
| ![Two periods side by side, like for like, dark](docs/screenshots/periods-dark.png) | ![Two periods side by side, like for like, light](docs/screenshots/periods-light.png) |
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
| **Intent detection** | An explainable classifier for 10 tasks. It uses typo-tolerant keyword roots, phrases, entity evidence and vocabulary it learns from you, and reports a confidence score. It reads requests as people type them — `yesterdays'`, `todays'`, `yday`; "how is kitchen performing" (a merchant by its distinctive word); "what is the performance of saffron kitchen"; "compare Lumen Books vs Saffron Kitchen" — and says so when a comparison can't run ("card vs card", "cash vs cash"). Slips of the keyboard are repaired before reading, towards known words only, and shown under the command bar ("read “upivs” as “upi vs”"): a missing space (`upivs`, `lumenbooks`, `failedtransactions`), a held key (`upii`, `walllet`), swapped or missing letters (`crad`, `refnds`, `comparision`), and `v/s`. "How is X doing?" depends on what X is: a merchant opens its review, a gateway opens gateway health, and a payment method, bank or region is ranked against the rest of its kind ("UPI leads all 4 methods on success rate"). Below 55 % confidence, or when the only evidence is a weak typo-match, it asks you instead of guessing and says why. A question ("top merchant this month", "which gateway fails most", "how many refunds yesterday") is read as a ranking by a sensible measure or a count, and answered first. When you pick a task after it asks, it learns only the task words of your request, never its period, names or filters. A request that mixes topics from several areas ("latency, error codes and refunds for Meridian Bank") becomes a **custom workspace** instead of being forced into one of the ten tasks. The command bar is a **conversation**: each request is read against the view on screen, so "what about yesterday?" or "only for Meridian Bank" changes just that and keeps the rest, while a request with its own task ("show open chargebacks") starts fresh. Two periods go side by side, like for like ("card success rate today vs yesterday", then "only Meridian Bank"). Two plausible readings get one focused question; a request the data can't answer (a city split, churn, USD, tomorrow, an unknown merchant) says exactly what's missing and offers what can be shown. It also infers intent **implicitly** from what you click. |
| **Dynamic UI generation** | A layout planner turns *intent + entities + context* into a `LayoutPlan`: workflow stages, which widgets go where, how wide each one is, which variant it uses (full, compact or text), density, column count and navigation. For free-form requests it scores all 62 widgets against your words and filters and packs the best 4–8 into a bento grid. Every action a page offers is **scoped to what you asked for**: "process refunds for Saffron Kitchen" previews and processes only Saffron Kitchen's refunds, and "yesterday's settlements" reconciles and exports only yesterday's batches. |
| **Component prioritisation** | Every widget gets a relevance score made of explicit, visible reasons: task topics, what you mentioned, your 👍/👎 and pins, urgency, device and accessibility. Low scorers go to the **Hidden** drawer, grouped into *Hidden by you* and *Auto-hidden for this task* with the reason for each, so nothing is lost. Merely clicking inside a widget never reshuffles the layout. |
| **Task-specific navigation** | The generic menu is replaced by the task's own workflow, e.g. **Failed Transactions → Root Cause → Related Events → Resolution**. On desktop both views use one sticky bar: **← Previous · “2/4 Root Cause” (a picker for any step) · Next: Related Events →**, so the step's name, its hint and the controls share one band. Step view shows only the step you are on: a short step fills the screen with a chart of its own (success over time under a comparison, settled per day under the batches, latency per gateway on Status, a recovery check on Resolution), never the next step's widgets. **All steps** shows every step on one page; the same bar follows the one you are reading and its buttons scroll, so switching back keeps your place. Checkmarks on action steps come from what was actually done (receipts, the incident record), never from a click. Records open in a side panel (payment, refund, dispute, settlement batch) and closing it returns you to the same step, filters and scroll position. On a phone you get one step at a time with bottom navigation. |
| **Real-time interface transformation** | A live intent preview updates as you type (for a follow-up it shows what will change and what is kept), with optional *live morph*, which re-plans when the task **or any filter or time window** changes ("last week" → "last month", "card" → "upi"). Live morph only applies a request that is understood and ends on a finished word, so the last valid dashboard stays put while you type; questions and requests that can't run never touch it. Layout changes animate with the View Transitions API: the header stays put, cards that persist move to their new place, and leaving / arriving content fades out and in without overlapping (skipped when reduced motion is on). Live payments keep arriving, so the incident's recovery is measured as it happens. |
| **User feedback & adaptation** | You can pin, hide or 👍/👎 any widget for a given task; pins live in a collapsible *Pinned for this task* section after the step controls. Layout feedback ("too cluttered" or "something's missing") changes how many widgets are shown. Correcting a misread intent teaches WebMorph the words you used. **Saved workspaces** keep a task with its scope, step, pins, notes and a snapshot of the data, with a plain-text handoff for a colleague. Everything persists in `localStorage`. |

### Context signals that change the interface

- **Task:** each intent has its own stages, widgets, default time window and density.
- **Device and screen space:** 4, 3, 2 or 1 columns; side rail or Hidden drawer; compact variants on phones; bottom nav for thumbs. On wide screens, two compact charts in the same step are **paired side by side** (bento layout) instead of stacking into half-empty full-width rows. A context simulator renders the app inside a phone or tablet frame.
- **Urgency:** words like *"URGENT"*, *"down"* or *"!!"* move the action step first ("Act now · Resolution"), strip each other step to its key widget, remove supporting widgets and switch to spacious density with larger controls.
- **Interaction history:** clicks are a passive signal used only for implicit-intent suggestions. Clicking failure-related widgets on the overview prompts *"Looks like you're investigating failures — reorganise?"*. They never move widgets; only explicit controls (👍 👎 📌 ✕, Bring back) change priority, so the layout stays stable while you work.
- **Accessibility:** large text reduces columns; high contrast; reduced motion turns off animation; screen-reader mode renders charts as data tables. The app also has ARIA landmarks, an `aria-live` announcement of each change, a skip link and full keyboard use (Ctrl/Cmd+K). Checked with axe-core 4.10 (WCAG 2.1 A/AA): no violations on any step of any workflow, in dark and light, on desktop and on a phone. Small text (table headings, step counts, accent chips) is at least 4.5:1; a table that scrolls sideways on a phone becomes a named, focusable region, so the arrow keys reach its hidden columns.

## 4. Key features (try these)

1. **A conversation in the command bar.** `Why are card payments failing on Kestrel today?` → `What about yesterday?` → `Only for Meridian Bank.` Each follow-up changes only the date or the bank, keeps the rest of the investigation (and the step you are on), and the command bar previews it before you press Enter ("Follow-up · Yesterday instead of Today · kept Card, Failed, Kestrel gateway"). It also takes `and yday?`, `just meridian`, `the day before`, `without kestrel`, `upi too`, `any bank` and `what about refunds?` (the filters carried into refunds). `Show open chargebacks` starts fresh. Dates read as written: `from 1 dec to 3 dec`, `1-3 dec`, `between 28 nov and 2 dec`, `since monday`, `on tuesday`, `2 days ago`, `last weekend`. Merchants answer to their trade: `the pharmacy`, `the gym`, `our bookstore`. Comparisons work in either order and with the period on either side. When two readings are plausible it asks one question: `compare all the payment apps` (gateways or payment methods?), `compare kestrel and meridian bank` (which kind?), or a bare `Saffron Kitchen` during an investigation (narrow it, or open the merchant?). When the data can't answer, it says what's missing and offers what works: `revenue by city`, `conversion rate by device`, `payments in usd`, `revenue tomorrow`, `visa vs mastercard`, `refunds for amazon`.
2. **The challenge example, end to end.** The overview opens with the live incident and one action: **Investigate now**. The 20-widget dashboard becomes a 4-step workflow. **Root Cause** runs a real segment analysis and finds *Kestrel · Meridian Bank · Card* failing at many times its baseline; a change-point detector dates the onset. **Confirm root cause** locks that target as incident `INC-…` — later retries change the data, but never which incident the playbook acts on. **Related Events** marks the Kestrel v4.12 deploy as the *likely cause* because it names the failing gateway and came just before the onset; a change that isn't linked to the failing segment stays *context*. **Resolution** is a working playbook beside an **incident timeline**: reroute → roll back the linked change → retry → notify → restore. With no change linked to the failures, step 2 is **Escalate to Kestrel** with the evidence instead: it never recommends rolling back something unrelated. **Context → Simulation → Before the failures** restarts the incident with the Kestrel deploy, an unrelated storefront deploy, or no change at all (same payments, different change log). It only says *Resolved* once every step is recorded against the confirmed target **and** new live payments on the affected path have stayed healthy since the fix. It then shows the outcome: payments recovered, payments still failed, time to mitigate and time to resolve. **Reset scenario** restarts the incident.
3. **Scoped actions.** `Process pending refunds for Saffron Kitchen` → step 3 previews exactly the refunds it will process (scope, count, total and the records), processes those IDs only and leaves a receipt. `Reconcile yesterday's settlements` shows, reconciles and exports only yesterday's batches and notes the older mismatches it leaves alone; `reconcile todays' settlements` (even just after midnight) shows today's three batches as pending — they settle tomorrow. Reload the page: receipts, decisions and checkmarks are still there, because the simulation is saved with the workflow.
4. `URGENT: card payments failing on Kestrel!`: urgency mode.
5. `reconcle the setlements` (with typos): reconciliation workflow.
6. `compare lumen books with all merchants` (or `how is upi doing`, `how is meridian bank doing`, `how are my merchants doing`): one value ranked against every other of its kind — "Lumen Books ranks 8th of 10 merchants on success rate", its volume and speed ranks, whether the gap to its nearest rival is beyond normal variation, and the full ranked table with its own row marked.
7. `Compare UPI vs card success rate last week`: leads with the answer (e.g. "UPI leads Card by 2.8 percentage points"), the two rates with their sample sizes, and whether the gap is beyond normal variation. `Compare UPI vs Card in South` keeps the South filter; `compare Lumen Books vs Saffron Kitchen` compares two merchants in the order typed. `Compare card vs card` asks for a different second method and `compare card vs cash` explains which methods are tracked — each with pairs that work, instead of silently showing all methods. A segment with no settled payments shows "—", never 100 %.
8. **Questions are answered first.** `top merchant of this month` opens with the answer (e.g. “Saffron Kitchen: ₹9.45 L net revenue this month. The highest of 10 merchants. Next: Lumen Books, ₹8.41 L”) over the merchants ranked by the same measure. *Top / biggest* rank by net revenue, *best / worst* by success rate (with whether the gap is beyond normal variation), *most failures* by failed payments, *fastest / slowest* by latency, *busiest* by payments; `by success rate` changes the measure and `this year` the period. `how many refunds yesterday` is counted from the queue's own records; when a figure on the page already answers it (`how many open disputes`), that figure is marked *Answer* instead of being repeated.
9. **Two periods side by side.** `Compare Saffron Kitchen's card success rate today vs yesterday` → `Only Meridian Bank.`: both periods keep the merchant, method and bank. Today so far is set against yesterday **up to the same time** (said under the headline), each side shows its exact date range, *N of M settled payments went through* and its rate, and the headline gives the difference in percentage points with its 95 % margin. **Payments** on either side lists the settled payments behind that figure, failed first; each opens its record. If one side has nothing settled there is no difference to report, and none is printed. **Over time, side by side** puts both periods on one scale (hours of a day, quarter-days of a week, days of a month); **What changed** splits the difference by gateway, bank, method, region and merchant, each split adding up to it (all payments, 4 Dec at 15:30: "Kestrel accounts for −9.5 pts of the −9.8 pts change"). It also takes `week over week`, `this month vs last month`, `is today worse than yesterday?`, and on any view of today `compare with yesterday`; `what about this week?` then compares this week with last, `the week before` moves both, and `only yesterday` ends the comparison.
10. `show me the leaky bucket`: a clarification card appears. Pick *Investigate failures*, then type `leaky bucket` again and it is understood. Words it doesn't know at all are named back ("I don't know “tpending taks” yet — which task is it?") rather than morphed into the wrong workflow, and your answer is learned.
11. `show latency, error codes and refunds for Meridian Bank` or `top merchants and open disputes in South`: a custom workspace with topic chips you can remove. `failed cash payments today` explains that cash isn't tracked instead of silently ignoring it. Time windows are read as written — `last day`, `lastday`, `last month`, `last year`, `previous quarter`, `7d`, `this year` — and a window older than the demo data says so.
12. **Keyboard only.** Ctrl/Cmd+K, then ↑ ↓ and Enter in the command bar; ↓ on the step name opens the step picker; Tab moves through a drawer without leaving it; Escape closes it and returns focus to where you were. Click any table row (or press Enter on its first cell) to open the record.
13. **Context → Phone**, **Critical**, or **Screen-reader friendly**: watch the plan change.
14. **Why this layout?** explains the detected intent, its evidence, the context signals, every planner decision and each widget's score breakdown. Drag a side panel's left edge (or use the arrow keys on it) to widen it; the width is remembered, and the widget column stays pinned while the score table scrolls sideways.

| Step bar: Previous · step picker · Next | Urgent: every step keeps two useful widgets | Short step: filled by its own chart | Report: period, figures, exports together |
|---|---|---|---|
| ![](docs/screenshots/steps-dark.png) | ![](docs/screenshots/urgent-steps-dark.png) | ![](docs/screenshots/step-fill-light.png) | ![](docs/screenshots/report-dark.png) |

| Follow-up: previewed, then applied | One focused question | What the data can't answer, and what it can | An unknown merchant: pick one that exists |
|---|---|---|---|
| ![](docs/screenshots/follow-up-dark.png) | ![](docs/screenshots/ask-apps-light.png) | ![](docs/screenshots/cant-show-dark.png) | ![](docs/screenshots/clarify-merchant-dark.png) |

| What changed between two periods | The payments behind a figure | No change linked: escalate, don't roll back | Follow-up kept both periods |
|---|---|---|---|
| ![](docs/screenshots/periods-drivers-dark.png) | ![](docs/screenshots/periods-payments-light.png) | ![](docs/screenshots/playbook-no-change-dark.png) | ![](docs/screenshots/periods-light.png) |

| Comparison that can't run, with pairs that work | Two merchants compared | Merchant picker when none is named | Two tasks plausible: which one? |
|---|---|---|---|
| ![](docs/screenshots/compare-issue-dark.png) | ![](docs/screenshots/compare-merchants-light.png) | ![](docs/screenshots/merchant-picker-light.png) | ![](docs/screenshots/clarify-dark.png) |

| Gateway tiles with their own trends | Today's batches: pending, said plainly | Saved workspace reopened (live paused) | Restart demo (simulation controls) |
|---|---|---|---|
| ![](docs/screenshots/gateway-tiles-dark.png) | ![](docs/screenshots/closeout-today-light.png) | ![](docs/screenshots/saved-view-light.png) | ![](docs/screenshots/restart-demo-dark.png) |

| Root cause locked as an incident | Scoped refund: preview → receipt | Close-out: only yesterday's batches | Fraud: customer, reason, evidence and decision together |
|---|---|---|---|
| ![](docs/screenshots/root-cause-confirmed-dark.png) | ![](docs/screenshots/refunds-preview-dark.png) ![](docs/screenshots/refunds-receipt-light.png) | ![](docs/screenshots/closeout-light.png) | ![](docs/screenshots/fraud-decide-light.png) |

| Record drill-down | Saved workspaces + handoff | Command bar by keyboard | 200 % zoom |
|---|---|---|---|
| ![](docs/screenshots/record-dark.png) | ![](docs/screenshots/workspaces-light.png) | ![](docs/screenshots/command-keyboard-dark.png) | ![](docs/screenshots/zoom-200-light.png) |

| Overview (masonry, no holes) | Merchant health · Profile | Merchant health · Performance (fills the screen) | Handle disputes |
|---|---|---|---|
| ![](docs/screenshots/overview-full-dark.png) | ![](docs/screenshots/merchant-dark.png) ![](docs/screenshots/merchant-light.png) | ![](docs/screenshots/merchant-performance-dark.png) ![](docs/screenshots/merchant-performance-light.png) | ![](docs/screenshots/disputes-dark.png) ![](docs/screenshots/disputes-light.png) |

| Frauds by UPI (filter-aware empty states) | Pins: after the step controls, collapsible | "Last year" past the demo data | Unsupported filter |
|---|---|---|---|
| ![](docs/screenshots/fraud-upi-dark.png) | ![](docs/screenshots/fraud-pinned-light.png) | ![](docs/screenshots/revenue-last-year-dark.png) | ![](docs/screenshots/unsupported-filter-light.png) |

| Analyse revenue · Breakdown | Urgent mode | Phone | Accent: Emerald (dark) / Indigo (light) |
|---|---|---|---|
| ![](docs/screenshots/revenue-dark.png) ![](docs/screenshots/revenue-light.png) | ![](docs/screenshots/urgent-dark.png) ![](docs/screenshots/urgent-light.png) | ![](docs/screenshots/mobile-dark.png) ![](docs/screenshots/mobile-light.png) | ![](docs/screenshots/accent-emerald-dark.png) ![](docs/screenshots/accent-indigo-light.png) |

| Donut tooltip | Column tooltip | High contrast (dark / light) | Hidden drawer | Explainability | Device simulator |
|---|---|---|---|---|---|
| ![](docs/screenshots/donut-tooltip-dark.png) ![](docs/screenshots/donut-tooltip-light.png) | ![](docs/screenshots/bar-tooltip-dark.png) ![](docs/screenshots/bar-tooltip-light.png) | ![](docs/screenshots/high-contrast-dark.png) ![](docs/screenshots/high-contrast-light.png) | ![](docs/screenshots/hidden-drawer-light.png) | ![](docs/screenshots/explain-panel-dark.png) | ![](docs/screenshots/device-simulator-dark.png) |

### Design

- **Dark and light themes.** The dark theme uses Zinc/Obsidian tones and the light theme is a crisp off-white. The first visit follows your OS setting. **Context → Theme** switches themes, and your choice is remembered. An inline script applies the theme before first paint, so there is no flash.
- **One accent, many tones.** Charts, highlights and the logo use tonal shades of a single accent: warm **Amber-Orange** by default, or **Emerald** / **Indigo** from **Context → Accent** (remembered, applied before first paint). Neighbouring slices and columns alternate light and deep shades, and every chart has a legend or direct labels, so identity never depends on colour alone. **Status stays in the same family** — no red, green or yellow — and its meaning comes from shape, so it reads the same in every accent: *failing* is a solid pill, *warning* a tinted pill with a dot, *healthy* a neutral outline with a check, and a *critical incident* is an inverted ink banner with a CRITICAL tag.
- **Cards with depth.** Every card carries a faint glow of the accent in one corner, and the lead card of a dashboard a stronger tint (deep in one corner, fading out), so surfaces feel lit rather than flat.
- **Charts, hand-built in SVG and HTML.** An interactive **donut** (method mix, revenue breakdown): hovering or clicking a slice pops it outward with an accent ring, dims the rest, updates the centre metric and shows exact ₹ volume, count, share and success rate; wide cards add legend columns. Thick, rounded **columns** with value labels (regions; error codes in fading rose, long tail folded into *Other*). **Radial gauges** coloured by health for gateway health and compare. Every trend shows the exact value under the pointer (or the arrow keys): area charts with a crosshair tooltip, and the small success-over-time rows (comparisons, gateway health) with a cursor, a dot and the reading at that moment. Gateway health is one table — a label per row (Success, Latency, Card share, Payments, Success over time), a column per gateway — so the words appear once and the gauges get the room. A long merchant ranking on a full-width card stands its bars upright, one column per merchant (a short one keeps rows).
- **No dead space, no stretched numbers.** Half-width cards flow in a two-column **masonry** (balanced by measured heights), so a short card is followed by the next one instead of a hole, and expanding a table only lengthens its own column. When cards share a row, the shorter one is evened out once per layout and fills the space with real content: a chart grows, a KPI card grows a trend sparkline, a table shows more rows, each gateway tile shows its own success-rate trend. KPI cells never stretch. In step view, a short step **fills the screen** the same way with its own widgets (never the next step's), and the side rail ends level with it: a card too tall for the space left is skipped for a smaller one (the rest sit under "Show more"), and a task with only a few side cards gives their sparklines the spare height.
- **Hierarchy.** One compact header per task: a 24 px task title with its scope chips on the same line, then the step bar (Previous · current step · Next · hint · Save · layout toggle) — the pill strip, step heading and footer it replaces used three bands. A card title that only repeats its step's name is hidden. Card headings 16 px, supporting text 13–14 px, 36–40 px buttons. The command sits inline in the top bar; its live preview and examples open when you focus it and collapse once a task is applied.
- **Nothing shown twice.** A widget that would only repeat the view is left out (and listed in Hidden with the reason): the "mix" of the one method you filtered to, the breakdown a comparison is already split by, Top merchants beside a merchant ranking, the payment-method donut beside revenue by method, error codes beside the failed-payments table whose filters already count them. The evidence workbench lists every open case itself, soonest deadline first; the one you are on opens in place, and submitting it shows the receipt on top and opens the next.
- **Actions beside what they act on.** A button sits at the right end of the row it belongs to, never alone on a line under it: Submit response ends the row of evidence documents, a preview's button ends its summary (scope, count, total), a settlement mismatch shows its shortfall and fix on the right, Block / Allow and Approve / Reject stand in their card's header, and a record panel's actions share its status line. Labels don't repeat the ID already in that row, and a button that can't run yet names its action while the text beside it says why ("Export: Not yet — reconcile 2 mismatches first"). On a narrow screen the action wraps under the row, still on the right.
- **Copy.** Short, plain labels: "Still failed" vs "Recovered by retry", "Not confirmed yet", "Show all". A line never repeats figures the widget already shows. *Why this layout?* opens with one sentence ("Showing Saffron Kitchen's payments, failures and disputes for the last 7 days, in 3 steps.") and folds the scores and decisions away.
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
- **Persistence.** The simulation (payments, your actions, receipts, decisions, the incident) is saved in the browser together with the workflow, so a reload never keeps a checkmark while losing the work behind it. A saved simulation older than six hours starts fresh, so a returning visitor gets the live incident again. **Restart demo** (Context → Simulation, with a confirm) starts the incident over. Opening a saved workspace pauses live payments so its figures are the ones that were saved.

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
- **Fit to screen**: after layout, Canvas measures once per plan and step: it keeps the rail cards that fit beside the main column (skipping one too tall for the space left), then shares the remaining first-screen height between the rows that can use it (charts, long tables, timelines) through a React context. A second pass drops rail cards that still hang below a step whose content couldn't use its full share. Widgets you bring back from Hidden are packed into a "Pinned for this task" section of the main canvas instead of the rail.
- **Row packing**: a single-number KPI is never stretched across a row. KPI-only rows share the row evenly, a lone KPI lets the next card join its row, and leftover space goes to the last non-KPI card. Steps that used to open with one lonely number now open with a four-metric summary strip. The grid has 12 tracks, so thirds, halves and quarters are all exact.
- **Bento pairing**: after row packing, consecutive full-width charts in a step are paired into half-width cells (in an odd run, the lead chart keeps the full row). The grid uses two tracks per planner column, so halves are exact.
- **Widget score** = baseline + task-topic overlap + entity overlap + explicit feedback weight (👍/👎) + urgency, device and accessibility adjustments + pin. Passive clicks are deliberately excluded. Every term is stored as a reason, which is what the explain panel shows.
- **One definition of a rate**: every rate is over payments with an outcome (went through, refunded later or not, or failed). Pending payments are counted and listed but never in a rate; revenue and the average ticket count only payments kept. Each rate is shown with its counts ("44 of 97 settled payments failed (45 %)"), and the window it covers is named, so two figures for different windows are never mistaken for one. A segment's usual rate needs at least 20 settled payments in the previous 7 days; with fewer it says "no history to compare with (N settled payments, 20 needed)" and reports no lift.
- **Root cause**: scans 1-, 2- and 3-dimension segments (gateway, bank, method, region, merchant) and ranks them by `share of failures × log2(1 + lift)`, with a small bonus for specificity. Redundant generalisations are removed.
- **Onset**: a binomial change-point that maximises the log-likelihood gain of a two-rate model, then takes the latest boundary within a 2-nat interval. The segment's previous 7 days always sit on the "before" side, so a quiet night with a handful of payments before the spike still has a usual rate; and when the segment names no gateway but one gateway carries most of its failures, the onset is timed on that gateway's share. A change counts as the *likely cause* only when it is a deploy or config change between 2 hours before and 15 minutes after the estimated onset (the estimate sits on a 5-minute grid) **and** it is linked to the failure: its text or source names the failing segment's gateway, bank, method or merchant, or the gateway carrying the failures. Only then does the playbook offer a rollback; otherwise step 2 escalates to the gateway with the evidence, and resolution requires the steps that apply. Tests run the same payments with a matching deploy, an unrelated deploy and no deploy. Because the demo data is anchored to the clock, a test replays the investigation at every 20 minutes of a day and checks the onset and the likely cause each time.
- **Shared scoped queries** (`data/scoped.ts`): refunds, disputes, settlements, fraud clusters and comparisons are selected by one set of functions that both the display and the actions use, so a table, its count, its preview, its button and its CSV always agree. Refunds and disputes honour method / gateway / bank / region filters through their payment. A comparison lifts only the compared dimension's filter. CSV exports start with a UTF-8 byte-order mark, so ₹ opens correctly in Excel and Sheets.
- **Two periods** (`data/periods.ts`): calendar days, weeks (from Monday), months, quarters and years. When one period is still running and the other is the same kind, the other is cut at the same point (elapsed time from its start), so "this month vs last month" on 4 Dec, 15:30 is 1–4 Dec 15:30 against 1–4 Nov 15:30. The difference is `a − b` in points with a 95 % margin `1.96·√(p₁(1−p₁)/n₁ + p₂(1−p₂)/n₂)`, and is `null` when either side has no settled payments. Where the change comes from: for a split by one dimension, each value's share is `−(failedₐ/settledₐ − failed_b/settled_b)` over all settled payments of each period, so the values add up exactly to the change.
- **Incident record** (`data/incident.ts`): confirming the root cause stores the target, failover gateway, onset, suspected cause and the routing to restore. Playbook steps are recorded actions against that target; the incident's own payments run from the onset to the first fix, so later background failures never reopen Retry or Notify. *Resolved* additionally needs ≥ 8 new payments on the affected path since the fix, failing at most max(8 %, 2.5 × baseline); the evidence is then frozen, and failures after resolution are listed separately. Retries made before the fix can be repeated after it.
- **Query repair** (`engine/spell.ts`): before reading, each word the console doesn't know is repaired only towards words it does know (domain words, every merchant, gateway and bank name, and everyday words, which protect themselves): run-together words are split into the fewest known parts (`upivs` → `upi vs`), then a held key, a stray plural, two swapped letters or one edit (5+ letters, same first letter) is corrected if exactly one known word is that close. Ordinary words ("rest", "filed", "state") are never turned into filters, and every repair is shown.
- **Requests as typed** (`engine/entities.ts`): day words (`yesterdays'`, `todays'`, `yday`, small typos) and `this weeks` resolve; "today" / "yesterday" also carry the calendar day, which daily data (settlement batches) uses. Live morph never applies a half-typed edit that drops a filter the page shows (Enter does). Clock times read as people mean them: "since 14" and "since 17:30" are 24-hour, "since 6 pm" is 18:00, a time later than now means yesterday at that time, and "this morning" before 6 AM means since midnight. Comparisons accept merchants, keep the typed order, and flag duplicates, untracked methods and single names. A comparison that can't run shows the named value against every other option (rate, gap, one-click Compare) and has no Drivers step until a valid pair is chosen.
- **Conversation** (`engine/converse.ts`): every typed request is read against the view on screen. A request is a *follow-up* when it opens like one ("what about", "and", "only", "just", "without", "for", "also"…) or is a bare fragment (≤ 6 words, no command or question opening: "yesterday?", "Meridian Bank") and names a filter, period, comparison or topic. A follow-up replaces what it names, adds with "too / also / add", removes with "without / except" (removing the only gateway means every other gateway, shown as "Not Kestrel gateway"), drops a filter with "any bank / all time", and moves the window with "the day before"; everything else, including the step you are on, is kept, and the change is listed ("Yesterday instead of Today · kept Card, Failed, Kestrel gateway"). A different task is carried over only after a clear continuation ("what about refunds?"), without the old task's status filter; otherwise a request with its own task words starts fresh. The detector reports those task words separately from names and filters (`IntentResult.task`), which is what tells "what about yesterday?" from "show open chargebacks". A request reads exclusions and amounts as written: "except / excluding / not on / other than Kestrel" leaves Kestrel out (a "Not Kestrel gateway" chip; "in South" after it still applies to the whole request); "₹5,000", "₹1,00,000", "5k" and "2 lakh" are whole amounts; "above / below" leave the amount itself out and "at least / at most / up to" keep it (`>` and `<` chips against `≥` and `≤`); "between ₹500 and ₹5,000" is a range, not a comparison; and bounds that contradict each other are kept as typed, with a note that nothing can match and the range that may have been meant. Refunds and disputes are backlogs: a period the request named applies to when a refund was requested or a dispute opened ("open chargebacks opened yesterday": open now, opened yesterday), the task's own default window never does. Questions are asked only where two readings are both plausible (payment apps: gateways or methods; two kinds in one comparison, e.g. a gateway against a bank, with the overlap as a third answer; a bare name during a task; two tasks within the confidence margin), each with complete answers, which can be typed as well as clicked ("Gateways" applies exactly what clicking it does; a new request still starts fresh). Gaps are checked first and never fall through to unrelated metrics: future dates and forecasts, untracked metrics (churn, conversion, fees), splits the data doesn't have (city, device, product, campaign, card network), other currencies, and names in a name's place ("for X", "how is X doing", "X vs") that aren't a known merchant, gateway or bank (closest names first). Live morph applies only an understood request ending on a finished word; the tests type each follow-up one letter at a time and check the page shows only the view before and after. During a comparison of two periods, a follow-up keeps both periods: one period named on its own is compared with the one before it, "the day / week before" moves both, "only …" or another task ends the comparison (the view keeps the first period), and a comparison of segments ("card vs upi") replaces it.
- **Dates as written** (`engine/entities.ts`): calendar dates (`1 Dec`, `Dec 1st`, `2/12`, `2026-12-01`), ranges sharing a month (`1-3 dec`, `dec 1 to 3`), ranges between two dates (`from 28 nov to 2 dec`, `between … and …`), `since` / `until` a date or weekday, weekdays (`on tuesday`, `last monday`), `N days ago`, `the day before yesterday` and weekends. A date a few weeks ahead is reported as the future rather than read as last year.
- **Payment tries** (`attemptsOf` in `data/query.ts`): a retry is recorded as a try of its own — time, outcome, error and the gateway it went through (after a reroute, the new one). The payment keeps its first time and gateway and its latest outcome, so it counts once, where it began. Its record shows every try in order, and the failed-payments table keeps recovered ones one click away under *Recovered*, with the error they first failed with. Snapshots saved before tries were kept still load: a seeded payment's first try is rebuilt from the seed; a live one shows that it failed, and that the error was not recorded.
- **Derived progress** (`data/progress.ts`): action steps are complete only when receipts or the incident record say so, for the current scope and simulation; navigation steps remember your clicks, but only for the simulation they were made in.
- **Scale**: the live feed keeps a 15-day retention window and at most 60,000 payments. Root-cause analysis indexes the 7-day history by segment once per dimension combination, and keeps that index across live ticks (new payments land in today's window, never in the history; the index is keyed by the history's filters, start, counts and end payments, so any change to it is re-indexed). Measured below.
- **Tested across the boundaries**: 276 tests. 25 question tests check that superlatives rank by a sensible measure, that editing “top merchant of this month” to “this year” in the command bar shows only those two rankings (also after an earlier pick, and never Monday on the way through “this mon”), that a pick learns task words only, that answers come from the same records as the widgets under them, and that no screen lists the same records twice. 31 command-bar tests keep the audit's failures fixed: "only Kestrel" and "except Kestrel" split the day's failures with no overlap, "not failed" keeps the other outcomes, a payment of exactly ₹5,000 is in "at least" and out of "above", contradictory bounds match nothing and say why, refunds after an investigation keep merchant, request date and the payment's method across queue, counts, trend and batch (and say so when none match), open chargebacks opened yesterday leave out today's and closed ones while plain open chargebacks span every date, a gateway against a bank asks which comparison, and a typed answer equals a click. 51 conversation tests type whole sessions into the same function the command bar uses and check the chips the header renders and the payments the page would show: the challenge sequence and paraphrases of it, follow-ups that add, remove, widen and move the window, task switches, fresh requests mid-conversation, merchant aliases, date ranges, comparisons in either order, each focused question and its answers, each kind of gap, unknown words named back, typing letter by letter, and two periods side by side (the acceptance check above: ranges, counts, rates and the difference on screen; like-for-like windows; no difference when a side is empty; splits that add up to the change; follow-ups that keep or end the comparison). 59 engine tests (24-hour clock times in any locale, intent detection, query repair, "how is X doing" by what X is, entities, planner and the widgets it leaves out as repeats, adaptation, root cause at every hour of a day, every rate over settled payments with its counts, no baseline without enough history, a likely cause only when linked, the history index reused across ticks with the same answer, live data), 83 request tests (spelling variants, calendar days after midnight, clock times on a fixed clock, comparisons that can't run, merchant comparisons, merchant phrasings, urgent layouts, the open-dispute queue, phone layouts, each step carrying only its own widgets, Show all widening to every date, CSV byte-order mark) and 27 workflow tests that go from a typed request to the planned scope, render the real widget, run the same action its button runs and check the resulting state — e.g. a merchant-scoped refund changes only the previewed IDs, retries cannot rename the incident, a success rate over zero payments is "—", the simulation reloads from its snapshot, pinned widgets never freeze a one-column layout, each action sits at the end of the row it acts on, the playbook follows the evidence (roll back with a linked deploy; escalate with an unrelated one or none, and still resolve), and a retried payment keeps every try (failed, then retried and authorised through the new gateway, at their real times; the value counts once in revenue; the history survives save and reopen; older snapshots show what is known).

### Performance at scale

`npm run bench` times the engine on deterministic datasets of about 10k, 30k and 60k payments (fixed clock and seed; 60k is the most the live feed keeps). Each run goes from the typed request to rendered widgets: read the request, plan the layout, then compute and render **every widget of every step plus the side rail** (more than one screen shows, so an upper bound). *First*: data no cache has seen (a fresh copy with new payment IDs). *Repeat*: the same request again. *After a live tick*: the same request after two live payments arrive, which makes a new database object as the store does. Rendering is to a string, so browser layout and paint are not included. 25 runs per cell on a 12th Gen Intel Core i5-12450H laptop (12 threads), Node 24, Linux:

| Payments | Request | Widgets | First: median / p95 | Repeat: median / p95 | After a live tick: median / p95 |
|---:|---|---:|---:|---:|---:|
| 9,930 | Investigate today's failed transactions | 15 | 32 / 40 ms | 7.9 / 13 ms | 21 / 34 ms |
| 9,930 | Card success rate today vs yesterday | 8 | 13 / 18 ms | 5.8 / 6.2 ms | 9.1 / 9.8 ms |
| 29,911 | Investigate today's failed transactions | 15 | 63 / 68 ms | 16 / 21 ms | 34 / 42 ms |
| 29,911 | Card success rate today vs yesterday | 8 | 27 / 33 ms | 11 / 14 ms | 18 / 22 ms |
| 59,922 | Investigate today's failed transactions | 15 | 108 / 123 ms | 24 / 30 ms | 52 / 58 ms |
| 59,922 | Card success rate today vs yesterday | 8 | 49 / 54 ms | 15 / 18 ms | 30 / 34 ms |

The first request in a fresh process, before any code is compiled, took about 70 ms on 10k payments. Root cause is most of an investigation's cost; reusing its history index across live ticks halved the 60k after-tick time (99 → 52 ms median).

### Project structure

```
src/
├── data/        types.ts · generate.ts (seeded dataset) · query.ts (scoping/aggregation) · store.ts (mock API,
│                persistence, receipts, retention) · scoped.ts (shared scoped queries) · incident.ts (incident status)
│                progress.ts (derived step completion) · workspaces.ts (saved workspaces) · periods.ts (two periods)
├── engine/      text.ts · entities.ts · intents.ts · catalog.ts · detect.ts · planner.ts
│                converse.ts (conversation: follow-ups, questions, gaps) · spell.ts (query repair)
│                adaptation.ts · analysis.ts · context.ts · engine.test.ts
├── widgets/     primitives.tsx (KPI + sparkline, area chart, donut, columns, radial gauge, row fills, table)
│                shared.tsx (scoped helpers, action preview, receipt) · dashboard.tsx · incident.tsx
│                operations.tsx · analytics.tsx · periods.tsx · trends.tsx · registry.tsx (63 widgets) · palette.ts · space.ts
├── components/  CommandBar (+ quick-start strip) · Canvas (+WorkflowNav, step view, row evening) · WidgetFrame
│                Panels (drawer, task header, incident banner, workspaces, explain, context, Hidden, clarify)
│                RecordPanel (record drill-down) · Icons (icon set + brand marks)
├── workflows.test.tsx  request → scope → rendered widget → action → resulting state
├── requests.test.tsx   requests as typed: day words, settlements by day, comparisons, merchant phrasings
├── conversation.test.tsx  conversations end to end: follow-ups, questions, gaps, typing letter by letter
├── questions.test.tsx  questions with one answer: rankings by a measure, counts, live edits, no list shown twice
├── hooks/       useEnvironment.ts (viewport, pointer, prefers-* media queries)
├── styles/      global.css (dark/light tokens, density modes, high contrast, view transitions)
└── App.tsx      state, morph orchestration, session persistence
scripts/bench.tsx  npm run bench: the engine at 10k / 30k / 60k payments (median and p95)
```

## 6. Technologies

- **React 18** + **TypeScript 5** + **Vite 5**
- **Vitest** for unit tests
- Native browser APIs: **View Transitions**, **Web Speech** (optional voice input), `matchMedia`, `localStorage`
- No UI kit, icon, chart or animation library. Charts and icons are hand-built SVG.
- **Inter** (variable, self-hosted via `@fontsource-variable/inter`) with tabular figures, so type and number alignment look the same on Linux, Windows and macOS.

## 7. Run it

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # 276 tests (engine, requests, workflows, conversations, command bar, questions)
npm run bench    # engine timings at 10k / 30k / 60k payments
npm run build    # type-check + production build to dist/
```

Every push to `main` runs the tests, builds and deploys to GitHub Pages (`.github/workflows/deploy.yml`):
**https://isourxbh.github.io/webmorph-snh26/**.

## 8. Impact and scalability

- **Faster time to resolution.** The incident flow takes an operator from "something's wrong" to a confirmed root cause and a verified fix in a single guided page.
- **Less cognitive load.** On a phone or under pressure, the interface shows only what the task needs, and everything else is still one tap away in the Hidden drawer.
- **Inclusive by design.** Accessibility needs change the structure of the page, not just its colours.
- **Generalises.** Intents, stages and widgets are declarative data (`intents.ts`, `catalog.ts`), so a new product only needs its own definitions. The planner and adaptation code stay the same. The data layer sits behind one `api` object, ready to be swapped for a REST/GraphQL backend. Learned preferences could sync per user on a server.

## 9. Honest scope notes

- All data is **synthetic and generated in the browser** (seeded). Merchants, gateways and banks are fictional. Actions change the in-browser store, which is saved in `localStorage` with the workflow for up to six hours; **Reset scenario** (overview banner, Resolution step, or Context) starts a fresh run.
- Intent detection is **deterministic and rule-based by design**: it is explainable, works offline and responds instantly. **No LLM or external AI API is called at runtime.** An LLM could be added as an extra signal for open-ended phrasing.
- Learning is stored per browser in `localStorage`.

## 10. Disclosure of tools

- Open-source libraries: React, React DOM, Vite, @vitejs/plugin-react, TypeScript, Vitest (all MIT); the Inter typeface via @fontsource-variable/inter (SIL Open Font License 1.1).
- AI-assisted development: Claude Code (Anthropic) was used as a coding assistant during development. The architecture, algorithms and code are documented above and in code comments so the author can explain the implementation.
- No third-party datasets, models or paid APIs are used.

## License

MIT. See [LICENSE](LICENSE).
