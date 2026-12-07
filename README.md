# WebMorph

### An operations console that restructures itself around what you are trying to do

![Track](https://img.shields.io/badge/SNH'26-Web_Development_Track-165744)
![Challenge](https://img.shields.io/badge/Challenge-SNH--WD--02-1f6feb)
![Tests](https://img.shields.io/badge/tests-504_passing-2ea043)
![License](https://img.shields.io/badge/license-MIT-lightgrey)

**[▶ Live demo](https://isourxbh.github.io/webmorph-snh26/)** · **[🎬 Demo video](<VIDEO_LINK>)** · **[📄 Full details](docs/DETAILS.md)**

| Participant | Registration ID | Track | Challenge |
|---|---|---|---|
| Sourabh Sankhala | `YOUR_REG_ID` | Web Development | SNH-WD-02 — Interfaces that restructure around user intent |

---

## Table of contents

1. [Problem statement](#1-problem-statement)
2. [Target users](#2-target-users)
3. [Solution overview](#3-solution-overview)
4. [Key features](#4-key-features)
5. [Demo](#5-demo)
6. [Technical architecture](#6-technical-architecture)
7. [Technology stack](#7-technology-stack)
8. [Getting started](#8-getting-started)
9. [Testing and performance](#9-testing-and-performance)
10. [Project structure](#10-project-structure)
11. [Impact and scalability](#11-impact-and-scalability)
12. [Scope and limitations](#12-scope-and-limitations)
13. [Disclosure of third-party tools and AI assistance](#13-disclosure-of-third-party-tools-and-ai-assistance)
14. [License](#14-license)

---

## 1. Problem statement

Most web applications ship **one static layout**. The best interface for a user, however, depends on:

- the **task** they are doing,
- the **device** and **screen space**,
- their **interaction history**,
- how **urgent** the situation is,
- where they are in their **workflow**, and
- their **accessibility** needs.

An analyst chasing a live payment outage does not need the same 20-widget dashboard as someone reviewing last week's revenue. Both waste time hunting through widgets that are irrelevant to their job.

**Challenge (SNH-WD-02):** build a web platform whose interface restructures itself according to the user's current objective. Changing the layout responsively is not enough: the information hierarchy, component arrangement, navigation, interaction sequence, density and controls must all change.

## 2. Target users

- **Payment and fintech operations teams:** on-call engineers, operations analysts, finance and reconciliation staff, risk and fraud reviewers.
- More broadly, **anyone who uses one data-heavy SaaS dashboard for several different jobs**.

## 3. Solution overview

WebMorph is a payments-operations console **with no fixed layout**.

1. The user types a goal, for example *"Investigate today's failed transactions"*.
2. An explainable intent engine detects the task, entities (dates, merchant, bank, gateway, method, region, amount) and urgency.
3. A layout planner builds a new interface for that goal: workflow steps, which widgets appear, their order, size, density, controls and navigation.
4. The user can then act inside the workflow (confirm a root cause, roll back, retry, refund, reconcile), and the interface adapts to their feedback.

The 20-widget dashboard from the challenge example becomes a guided four-step workflow:

**Failed Transactions → Root Cause → Related Events → Resolution**

| Operations overview | Incident resolution |
|---|---|
| ![Overview with live payment indicators and the incident alert](docs/screenshots/overview-dark.png) | ![Confirmed incident with its playbook and recovery timeline](docs/screenshots/incident-light.png) |
| **Period comparison** | **Custom workspace** |
| ![Two periods compared like for like](docs/screenshots/periods-light.png) | ![Widgets assembled for a multi-topic request](docs/screenshots/custom-dark.png) |

## 4. Key features

### 4.1 Mapping to the SNH-WD-02 requirements

| Requirement | How WebMorph meets it | Where judges can see it |
|---|---|---|
| **Intent detection** | Explainable classifier for 10 tasks with typo repair, entity extraction and a confidence score. Asks a question instead of guessing when confidence is below 55 %. | Live preview under the command bar; unclear requests show a choice card |
| **Dynamic UI generation** | Planner turns *intent + entities + context* into a `LayoutPlan`: steps, widgets, widths, variants, density, columns, navigation. Multi-topic requests become a **custom workspace**. | Any request; try `Show latency, error codes and refunds for Meridian Bank` |
| **Component prioritisation** | Every widget gets a relevance score made of visible reasons. Low scorers move to a **Hidden** drawer with the reason. | **Why this layout?** and **Hidden** buttons |
| **Task-specific navigation** | The generic menu is replaced by the task's own steps, with Previous / step picker / Next and phone bottom navigation. | `Investigate today's failed transactions` |
| **Real-time interface transformation** | *Live morph* re-plans while you type; View Transitions animate between layouts; live payments arrive every 4 seconds. | Turn on **Live morph** and edit a request |
| **User feedback and adaptation** | Pin, hide, 👍 / 👎 per widget and task; "too cluttered" feedback; learned vocabulary; saved workspaces. | Pin or hide a widget, then revisit the task |

### 4.2 Context signals that change the interface

| Signal | Effect on the interface |
|---|---|
| Task | Its own steps, widgets, default time window and density |
| Device / screen space | 4, 3, 2 or 1 columns; compact variants and bottom navigation on phones |
| Urgency (`URGENT`, `down`, `!!`) | Action step moves first, other steps keep only key widgets, larger controls |
| Interaction history | Clicks suggest a task ("Looks like you're investigating failures — reorganise?") without moving widgets |
| Accessibility | Large text, high contrast, reduced motion, screen-reader mode (charts become data tables) |

### 4.3 Other highlights

- **Conversational follow-ups:** `What about yesterday?` or `Only Meridian Bank` changes only that and keeps the rest.
- **Real root-cause analysis:** segment search against a 7-day baseline, change-point onset detection, and a deploy marked as the *likely cause* only when it is linked to the failing segment.
- **Scoped actions:** `Process pending refunds for Saffron Kitchen` previews and processes only those refunds, and leaves a receipt.
- **Questions answered first:** `top merchant this month`, `Is Kestrel healthier than Aurora?`
- **Honest gaps:** requests the data cannot answer (`revenue by city`, `payments in usd`) say what is missing and offer what can be shown.
- **Keyboard-only use:** Ctrl/Cmd + K, arrow keys, Enter, Escape.
- **Dark and light themes**, three accent colours, hand-built SVG charts.

## 5. Demo

- **Live demo:** https://isourxbh.github.io/webmorph-snh26/ (runs fully in the browser, no sign-in)
- **Demo video:** `<VIDEO_LINK>`

### 60-second judge walkthrough

Enter these prompts in order:

| # | Prompt | What to look at |
|---|---|---|
| 1 | `Investigate today's failed transactions` | Open **Root Cause** to see the affected segment and its baseline |
| 2 | `What about yesterday?` | Only the date changes; the investigation stays |
| 3 | `Compare Saffron Kitchen's card success rate today vs yesterday` | The settled counts behind both rates |
| 4 | `Only Meridian Bank` | Both sides narrow to the same bank |
| 5 | `Show latency, error codes and refunds for Meridian Bank` | Open **Why this layout?** in the custom workspace |

More scenarios and the full screenshot gallery: [docs/DETAILS.md](docs/DETAILS.md).

## 6. Technical architecture

```
 text / clicks / environment
          │
          ▼
 ┌──────────────────────┐   tokenise → synonyms → typo-tolerant roots (Levenshtein ≤ 1)
 │ engine/detect.ts     │   + phrases + entity evidence + learned vocabulary
 │ engine/entities.ts   │   → IntentResult { intent, confidence, evidence, entities }
 └──────────┬───────────┘
            ▼
 ┌──────────────────────┐   inputs: intent, entities, UI context (device, size, pointer, a11y),
 │ engine/planner.ts    │           learned preferences (pins, hides, ratings, feedback)
 └──────────┬───────────┘   → LayoutPlan { stages, widgets, columns, density, navigation, scope }
            ▼
 ┌──────────────────────┐   React renders the plan; View Transitions animate between plans
 │ components/, widgets/│
 └──────────┬───────────┘
            ▼
 ┌──────────────────────┐   generate.ts  seeded 14-day dataset with an injected incident
 │ data/, analysis.ts   │   store.ts     in-browser API with snapshots and mutations
 └──────────────────────┘   analysis.ts  root-cause search, change-point onset, event ranking
            ▲
            └── engine/adaptation.ts  ← pins, hides, 👍/👎, corrections, implicit intent
```

### Core algorithms

| Component | Method |
|---|---|
| Intent confidence | `(1 − e^(−top/3)) × (0.55 + 0.45 × margin)`; asks for clarification below 0.55 |
| Widget score | baseline + task-topic overlap + entity overlap + 👍/👎 + urgency, device and accessibility terms + pin. Every term is stored as a visible reason. |
| Root cause | Scans 1-, 2- and 3-dimension segments; ranks by `share of failures × log2(1 + lift)` against a 7-day baseline (minimum 20 settled payments) |
| Onset | Binomial change-point that maximises the log-likelihood gain of a two-rate model |
| Likely cause | A deploy/config change from 2 h before to 15 min after onset **and** linked to the failing gateway, bank, method or merchant |
| Period comparison | Like-for-like windows; difference with 95 % margin `1.96·√(p₁(1−p₁)/n₁ + p₂(1−p₂)/n₂)` |

## 7. Technology stack

| Layer | Technology |
|---|---|
| Language | TypeScript 5 |
| UI | React 18 |
| Build tool | Vite 5 |
| Testing | Vitest 2 |
| Charts and icons | Hand-built SVG (no chart or UI library) |
| Browser APIs | View Transitions, Web Speech (optional voice input), `matchMedia`, `localStorage` |
| Font | Inter (self-hosted via `@fontsource-variable/inter`) |
| CI/CD | GitHub Actions → GitHub Pages |

## 8. Getting started

**Requirements:** Node.js 20 or newer, npm.

```bash
git clone https://github.com/isourxbh/webmorph-snh26.git
cd webmorph-snh26
npm ci
npm run dev        # http://localhost:5173
```

| Command | Purpose |
|---|---|
| `npm run dev` | Start the development server |
| `npm test` | Run all 504 tests |
| `npm run build` | Type-check and build to `dist/` |
| `npm run preview` | Serve the production build |
| `npm run bench` | Engine timings at 10k / 30k / 60k payments |

## 9. Testing and performance

- **504 passing tests** in 10 files: engine, requests, workflows, conversations, command bar, questions, prompts, records, time words, period phrases.
- **64 registered widgets** in the catalog.

`npm run bench`: time from typed request to rendered widget markup at the 60,000-payment retention cap (25 runs, Intel Core i5-12450H, Node 24, Linux; browser layout and paint not included):

| Payments | Request | Widgets | First (median / p95) | Repeat (median / p95) | After live tick (median / p95) |
|---:|---|---:|---:|---:|---:|
| 59,922 | Investigate today's failed transactions | 15 | 109 / 122 ms | 25 / 29 ms | 58 / 61 ms |
| 59,922 | Card success rate today vs yesterday | 8 | 50 / 61 ms | 16 / 18 ms | 29 / 35 ms |

## 10. Project structure

```
src/
├── data/        seeded dataset, queries, mock API, scoped queries, incident, periods, workspaces
├── engine/      text, entities, intents, catalog, detect, planner, converse, spell, adaptation, analysis
├── widgets/     chart primitives and 64 registered widgets
├── components/  CommandBar, Canvas, WidgetFrame, Panels, RecordPanel, Icons
├── hooks/       useEnvironment (viewport, pointer, prefers-* media queries)
├── styles/      global.css (themes, density, high contrast, view transitions)
├── App.tsx      state, morph orchestration, session persistence
└── *.test.ts(x) test suites
scripts/bench.tsx  performance benchmark
docs/            DETAILS.md and screenshots
```

## 11. Impact and scalability

- **Faster resolution:** an operator goes from "something is wrong" to a confirmed root cause and a verified fix in one guided page.
- **Less cognitive load:** on a phone or under pressure, only what the task needs is shown; everything else is one tap away in **Hidden**.
- **Inclusive by design:** accessibility needs change the page structure, not just its colours.
- **Generalises to other products:** intents, steps and widgets are declarative data (`intents.ts`, `catalog.ts`); the planner and adaptation code stay the same.
- **Production path:** replace the in-browser API in `src/data/store.ts` with a REST/GraphQL service exposing the same scoped reads and receipts; add authentication and role-based checks on every action; sync learned preferences per user.

## 12. Scope and limitations

- All payments, merchants, gateways, banks and incidents are **synthetic** and generated in the browser from a fixed seed.
- Actions change browser-local state only (saved in `localStorage` for up to six hours).
- Intent detection is **deterministic and rule-based by design**: explainable, offline, instant and fully testable. No LLM or external AI API is called at runtime.
- Learned preferences are stored per browser.

## 13. Disclosure of third-party tools and AI assistance

| Category | Details |
|---|---|
| Open-source libraries | React, React DOM, Vite, @vitejs/plugin-react, TypeScript, Vitest (MIT); Inter typeface (SIL OFL 1.1) |
| Datasets | None. All data is generated by `src/data/generate.ts`. |
| External APIs / models | None at runtime. Optional voice input uses the browser's built-in Web Speech API. |
| AI-assisted development | Claude Code assisted development. OpenAI Codex assisted submission preparation and verification. The architecture and algorithms are documented here and in code comments, and the author, Sourabh Sankhala, can explain the implementation. |

## 14. License

Released under the [MIT License](LICENSE). © 2026 Sourabh Sankhala.
