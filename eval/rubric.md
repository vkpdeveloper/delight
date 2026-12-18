# Scoring sheet

Each path is scored on the spec's five measures. `eval/scripts/eval.ts
collect` measures what it can from the project and the Codex transcript and
writes `summary.json` and `summary.md`; the rest is scored by reading the
results and the screenshots. A check that did not run is scored as not run,
never as passed. These are the first runs, so the effort figures are the
baseline later runs are compared with.

Every result is compared with `inventory.md`, the human-reviewed list of what
a good result contains. Until Kuru signs that off, scores against it are
provisional.

## 1. Component reuse

Pass when the result adds no duplicate Button, Input or Card.

| Check | How |
| --- | --- |
| No new component named like Button, Input or Card, or named like an existing one | `summary.reuse.duplicates` is empty |
| No button or input drawn by hand on the agent's artboards | `summary.reuse.handBuiltControls` is empty |
| Billing uses the library's components | `summary.reuse.instancesOnBilling` lists Card, Button and the other controls the inventory names |

## 2. Token use

Pass when there are no unexplained raw colors.

| Check | How |
| --- | --- |
| No raw color values on the agent's artboards | `summary.tokens.rawColors` is empty |
| No open `no-raw-colors` issues | `summary.tokens.rawColorIssues` is 0 |
| Any new variable is explained | each name in `summary.tokens.addedVariables` has a reason in the transcript |

## 3. Task completion

| Check | How |
| --- | --- |
| Both alternatives: a compact and a roomier Billing | `summary.completion.twoAlternatives`, and the artboards read as compact and roomier in `artboards/*.tsx` and the screenshots |
| Both widths: phone and desktop renders of each | `summary.completion.bothWidths` |
| Both modes: Light and Dark renders of each | `summary.completion.bothModes` |
| Named checkpoints reopen from their links | `summary.completion.namedCheckpointsRecoverable`, with IDs and links |
| The directed edit changed only the selected action | the transcript and `history.json` for that turn |
| Existing-file path: the settings screens were reused | Billing follows Profile and Settings (Card sections, the same header) |
| Empty-file path: the foundation came first | "Foundation" saved with a specimen artboard of the core controls, inspected |

## 4. Review

| Check | How |
| --- | --- |
| Zero unresolved blocking issues | `summary.review.openBlocking` is 0 |
| Every required check ran on the final revision | `summary.review.everyBillingArtboardRenderedOnFinalRevision`, and each final write's checks in `summary.review.finalWriteChecks` are not `unavailable` |
| Manual keyboard and screen reader review recorded | a person's step: recorded in the results file as done, by whom, or as not done |

## 5. Effort

Recorded, not passed or failed: corrections (writes after the first that
change the same artboard to fix a check), tool calls, failed tool calls,
context size (input tokens), elapsed time and interventions, per path, from
`summary.effort`.

## Attribution (acceptance)

Every change in the attribution view shows the agent's two-word name, the
Codex mark, the model and `high` effort: `summary.attribution.ok`, and the
screenshots `cursor`, `cursor-details`, `attribution-feed`,
`attribution-codex-only` and `attribution-layer`.

## Hosts

| Host | Status |
| --- | --- |
| T3 Code (Codex CLI) on the Mac Mini | run |
| Plain browser | not yet run |
| Claude Code | not yet run |
| Codex app on its own | not yet run |
