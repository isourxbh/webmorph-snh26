# WebMorph

![SNH-WD-02](https://img.shields.io/badge/SNH--WD--02-Web_Development-165744)

**[Open the live demo](https://isourxbh.github.io/webmorph-snh26/)** · **Demo video URL:** _Pending_

A payments operator investigating failed transactions needs different evidence from one reviewing refunds. Type the task in WebMorph and the console rearranges its widgets, controls, and navigation around that job. Follow a failure from its payment record to a suspected cause, then watch new simulated payments show whether the fix worked.

| Operations overview | Incident resolution |
|---|---|
| ![Overview with live payment indicators and the incident alert](docs/screenshots/overview-dark.png) | ![Confirmed incident with its playbook and recovery timeline](docs/screenshots/incident-light.png) |
| **Period comparison** | **Custom workspace** |
| ![Today and yesterday with comparable time windows and settled payment counts](docs/screenshots/periods-light.png) | ![Widgets assembled for a request spanning several payment operations topics](docs/screenshots/custom-dark.png) |

[Full screenshot gallery, implementation details, and demo scenarios](docs/DETAILS.md)

## SNH-WD-02 compliance table

| Track requirement | What judges can observe |
|---|---|
| Intent detection | A request selects the task, entities, and dates. Ambiguous requests offer a choice. |
| Dynamic UI generation | The planner selects the stages, widgets, density, and controls for the task and device. |
| Component prioritization | **Why this layout?** explains widget scores. **Hidden** exposes omitted widgets. |
| Task-specific navigation | An investigation moves through Failed Transactions → Root Cause → Related Events → Resolution. |
| Real-time transformation | Live morph updates the view as a request takes shape. Live payments update the figures. |
| Feedback and adaptation | Pin or hide a widget, then revisit the task to see the preference applied. |

## 60-second judge walkthrough

Enter these five prompts in order in the live demo.

1. **`Investigate today's failed transactions`** — open **Root Cause** to inspect the affected segment and its baseline.
2. **`What about yesterday?`** — the date changes within the investigation.
3. **`Compare Saffron Kitchen's card success rate today vs yesterday`** — inspect the settled counts behind the two rates.
4. **`Only Meridian Bank`** — both sides of the comparison narrow to the same bank.
5. **`Show latency, error codes and refunds for Meridian Bank`** — open **Why this layout?** in the resulting custom workspace.

## Architecture & production path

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

- **Data service.** Replace the in-browser API in `src/data/store.ts` with a service adapter that exposes the same scoped reads, mutation results, and receipts. Persist records and workspaces on the server.
- **Authorization.** A production service would authenticate the operator and enforce role-based access for each mutation, recheck eligible record IDs at execution, and record the actor on the receipt.

## Verified numbers

**491 passing tests** across 10 files. **64 registered widgets** in the catalog and render registry.

Near the 60,000-payment retention cap, `npm run bench` measures the time from request to rendered widget markup over 25 runs (Intel Core i5-12450H, Node 24, Linux). Each cell shows median / p95 in milliseconds. Browser layout and paint fall outside this measurement.

| Payments | Request | Widgets | First: median / p95 | Repeat: median / p95 | After a live tick: median / p95 |
|---:|---|---:|---:|---:|---:|
| 59,922 | Investigate today's failed transactions | 15 | 109 / 122 ms | 25 / 29 ms | 58 / 61 ms |
| 59,922 | Card success rate today vs yesterday | 8 | 50 / 61 ms | 16 / 18 ms | 29 / 35 ms |

Run locally with Node 24 and `npm ci`, then `npm run dev`. Reproduce the checks with `npm test`, `npm run build`, and `npm run bench`.

## Honest scope & disclosure

Payments and incidents are seeded simulations. Actions update browser-local state. Intent detection runs locally with deterministic rules. Optional voice input uses the browser’s Web Speech API when activated.

Built with React, TypeScript, and Vite. Claude Code assisted development and OpenAI Codex assisted submission preparation and verification. [Implementation and tool disclosures](docs/DETAILS.md) · [MIT license](LICENSE)
