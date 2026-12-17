# Delight build plan

As of 17 December 2026. Source of truth for scope: the Delight product specification (first release, 18 December 2026). Contracts: `docs/contracts.md`, `crates/protocol` and `packages/protocol`.

Delight is built in four waves of pull requests: Wave 0 lays the contracts, Wave 1 runs 20 PRs at once against those contracts, Wave 2 joins the pieces in 12 PRs, and Wave 3 proves the spec in 6 PRs. Every PR is tested on Kuru's Mac Mini before it merges, and every wave ends with everything working and the spec's acceptance tests for its features passing. The long performance runs (8 hours on a 1 GB server, 24 hours on the Mac mini) are not part of any wave; they come after Wave 3 is merged, when Kuru chooses (section 6).

Each PR entry below is a complete brief. An agent assigned a PR should read section 1, its own entry, `docs/contracts.md` and the spec sections its entry names, and nothing else is required.

## 1. How the build runs

The build is 40 PRs in four waves; a PR starts as soon as the PRs it depends on have merged, not when its whole wave is done.

### Waves

| Wave  | PRs | Starts when                                 | Purpose                                                                                                                                            |
| ----- | --- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0     | 2   | Now                                         | Monorepo setup, Mac Mini scripts, shared contracts, this plan                                                                                      |
| 1     | 20  | W0-1 merged                                 | Independent parts built against the contracts, with stand-ins for their neighbours                                                                 |
| 2     | 12  | Each PR's listed Wave 1 dependencies merged | Wiring parts together: the vertical slice, live editor data, issues, rendering, history UI, auth, packaging, motion of agents at work, attribution |
| 3     | 6   | W2-01 and W2-02 merged                      | End-to-end acceptance, load harness with short load checks, browser scale, accessibility, failure drills, agent evaluation                         |
| Later | 0   | Wave 3 merged, when Kuru chooses            | The two long performance runs (section 6); not a PR and not part of any wave                                                                       |

### Ownership

- Each PR lists the directories it owns. Within one wave no two PRs own the same files, so PRs in a wave do not touch each other's code.
- A PR may read anything, but edits only what it owns plus the shared files below.
- Shared files are edited additively only: root `package.json` (workspaces), `Cargo.toml` (workspace members already use `crates/*`, so a new crate needs no root edit), `turbo.json`, `Cargo.lock`, `bun.lock`, and `apps/editor/package.json` dependencies. When two PRs collide there, the PR that merges second rebases onto `main`, keeps both sides, reruns `bun install` (and `cargo update -w` only if the lock conflicts), and is retested.
- New Rust crates go in `crates/<name>` with package name `delight-<name>`. New TypeScript packages go in `packages/<name>` with package name `@delight/<name>`.
- Editor features live in `apps/editor/src/features/<name>/`. Each feature exports its public pieces from `index.ts`, takes its data through typed props or a small store interface declared in its own `types.ts`, and uses fixture data in tests. The shell (W1-09) mounts them; live data arrives in Wave 2 (W2-02). A Wave 1 feature never edits `App.tsx`, `main.tsx` or another feature's folder.

### Contracts

- `crates/protocol` (Rust package `delight-protocol`) is the source of truth for every shape that crosses a boundary: IDs, actors and agent identity, the document model, properties, library (variables, modes, components, assets), edit operations, write requests and results, issues and policy, history and checkpoints, the WebSocket sync protocol, the 15 MCP tools' inputs and outputs, error codes and design links.
- `packages/protocol` (`@delight/protocol`) mirrors it in TypeScript as zod v4 schemas with inferred types, one file per Rust module. Editor code imports types and schemas from `@delight/protocol` and never redeclares them.
- Golden JSON fixtures in `crates/protocol/fixtures/*.json` are checked by both `cargo test -p delight-protocol` and the TypeScript test suite, so the two languages cannot drift.
- A PR that needs a contract change does not edit `crates/protocol` or `packages/protocol` itself. It describes the change in its PR text and opens a small separate PR titled `contracts: ...` that changes Rust, TypeScript and fixtures together; that PR is tested and merged first.

#### Contract names at a glance

Use these names exactly; `docs/contracts.md` and the Rust doc comments have the details.

- **JSON:** camelCase fields and enum values; tagged unions carry the tag in `kind`, `op`, `type`, `action` or `status`; optional fields are omitted, never `null`; lists, maps and booleans are always present in output; revisions are integers; timestamps are RFC 3339 UTC strings. Error codes alone are snake_case.
- **IDs** (`ids`): prefix, underscore, 8 to 64 letters or digits. `prj` project, `pg` page, `ab` artboard, `n` node, `cmp` component, `col` collection, `mode` mode, `var` variable, `ast` asset, `cp` checkpoint, `iss` issue, `exc` exception, `act` actor, `ses` agent session, `sub` subscription. `OperationId` is 1 to 128 characters of `[A-Za-z0-9._:-]`, generated as `op_<hex>`. Every type has `generate()` (UUID v7) and `parse()`.
- **Actors** (`actor`): `Actor {id, kind: person | agent | system, displayName, color, agent?}`; `AgentInfo {sessionId, client: ClientInfo {name, version}, clientKind, model, reasoningEffort}`; `ClientKind`: `codex`, `claudeCode`, `claude`, `cursor`, `vscode`, `gemini`, `other` (labels Codex, Claude Code, Claude, Cursor, VS Code, Gemini, Agent); `AgentDeclaration {model, reasoningEffort, displayName?, clientKind?}`; helpers `ClientKind::from_client_name`, `agent_display_name`, `agent_color`, `AGENT_COLORS`, `is_two_word_name`.
- **Document** (`model`, `props`): `Project`, `Page`, `Artboard` (its own `revision`, `modes`, `lastEditedBy`), `Node {kind: frame | group | text | shape | image | instance, parentId?, order, props, instance?, slot?, lastEditedBy?, lastEditedRevision}`; `PropKey` (`gap`, `md:gap`), `PropValue` tagged `kind`: `number`, `string`, `bool`, `color`, `shadows`, `token`; the registry `PROPERTIES` (50 keys), `BREAKPOINTS`, `ALLOWED_TAGS`.
- **Library** (`library`): `VariableCollection`, `Mode`, `Variable {type, tier, values per mode, cssName}`, `VariableValue` tagged `kind` (including `alias`), `ComponentDefinition`, `Asset`, `Library`.
- **Ops** (`ops`): `Op` tagged `op`. Nodes: `insertNodes`, `insertTsx`, `patchNode`, `moveNodes`, `wrapNodes`, `unwrapNode`, `replaceTsx`, `deleteNodes`, `duplicateNodes`, `setInstance`, `unbindProps`. Artboards: `createArtboard`, `updateArtboard`, `moveArtboard`, `duplicateArtboard`, `deleteArtboard`. Pages and project: `createPage`, `renamePage`, `movePage`, `duplicatePage`, `deletePage`, `renameProject`. Library: `createCollection`, `updateCollection`, `deleteCollection`, `addMode`, `renameMode`, `removeMode`, `createVariable`, `updateVariable`, `duplicateVariable`, `deleteVariable`, `replaceVariable`, `createComponent`, `updateComponent`, `deleteComponent`, `addAsset`, `renameAsset`, `deleteAsset`, `setPolicy`, `recordException`, `removeException`. `Position` (`end`, `start`, `index`, `before`, `after`); `Op::scope()` says which revision an op needs.
- **Writes** (`write`): `WriteRequest {projectId, operationId, expect: Expectations {generation, artboards, library?, document?}, ops, dryRun, label?}` (at most 500 ops, 256 KiB of TSX per op, an 80-character label); `WriteResult {projectId, operationId, actorId, generation, documentRevision, libraryRevision, artboards, created, checks, replayed, link, dryRun?}`; `CheckSummary {structure, shadcn, visual}`, each a `CheckStatus` tagged `status`: `passed`, `failed`, `pending`, `unavailable`, `skipped`; `DryRunReport`.
- **Issues** (`issues`): `Issue {source, rule, severity, status, ..., changeAuthor?, reportedBy, conditions?, suggestions, rootCause?}`; `Severity` (`blocking`, `warning`, `suggestion`); `IssueStatus` (`open`, `resolved`, `excepted`, `stale`); `Enforcement` (`explore`, `guided`, `strict`); `Policy`, `RuleConfig`, `PolicyException`, `RULES`.
- **History** (`history`): `HistoryEntry {sequence, operationId, actor, label?, ...}`, `Checkpoint {author, automatic, bytes, ...}`, `VersionRef` (`current`, `checkpoint`), `Comparison`, `RestorePlan {expectedGeneration, activeEditors, ...}`, `RecoverMode` (`useCurrentLibrary`, `preserveAppearance`).
- **Sync** (`sync`): `ClientMessage` tagged `type`: `hello`, `subscribe`, `unsubscribe`, `write`, `presence`, `resync`, `ping`. `ServerMessage`: `welcome`, `subscribed`, `patch`, `writeAccepted`, `error`, `presenceUpserted`, `presenceRemoved`, `resyncRequired` (reasons `behind`, `unpatchable`, `reopened`), `generationChanged`, `pong`. `Subscription` and `Snapshot` kinds: `outline`, `library`, `artboard`, `presence`, `issues`. `Patch {subscriptionId, seq, generation, revision, operationId?, actorId?, cursor?, changes}`; `Change` tagged `type`: `projectUpdated`, `pageUpserted`, `pageRemoved`, `artboardUpserted`, `artboardRemoved`, `nodeUpserted`, `nodeRemoved`, `collectionUpserted`, `collectionRemoved`, `variableUpserted`, `variableRemoved`, `componentUpserted`, `componentRemoved`, `assetUpserted`, `assetRemoved`, `issueUpserted`, `issueRemoved`, `policyUpdated`, `exceptionUpserted`, `exceptionRemoved` (exceptions are library-scoped and the `library` snapshot carries `exceptions`). `PresenceState {actor, pageId?, artboardId?, cursor?, selection, activity, label?, following?, updatedAt}`, `CursorTarget` (`point` or `node`), `Activity` (`idle`, `reading`, `writing`, `inspecting`, `reviewing`), `PresenceUpdate`, `SyncLimits`, `PROTOCOL_VERSION`.
- **MCP** (`mcp`): `TOOL_NAMES` in order `project`, `context`, `selection`, `find`, `read`, `canvas`, `write`, `tokens`, `components`, `assets`, `inspect`, `lint`, `history`, `checkpoint`, `export`; each has `<Tool>Input` and `<Tool>Output` (`write` uses `WriteRequest` and `WriteResult`); `tools()` returns descriptors with JSON Schemas; `SERVER_INSTRUCTIONS` goes in the `initialize` result.
- **Errors** (`error`): `ProtocolError {code, message, opIndex?, path?, line?, column?, snippet?, nextAction?, current?, retryAfterMs?}`. Codes: `invalid_request`, `invalid_op`, `payload_too_large`, `unauthorized`, `permission_denied`, `agent_identity_required`, `not_found`, `project_not_open`, `locked`, `stale_revision`, `stale_generation`, `operation_id_reused`, `conflict`, `invalid_tsx`, `unknown_component`, `unknown_class`, `unknown_property`, `type_mismatch`, `unit_mismatch`, `token_cycle`, `unresolved_alias`, `referenced_by_others`, `migration_required`, `policy_blocked`, `rate_limited`, `queue_full`, `render_unavailable`, `lint_unavailable`, `unsupported_format`, `newer_format`, `integrity_failed`, `disk_full`, `io`, `internal`.
- **Links** (`link`): `DesignLink {projectId, pageId?, artboardId?, nodeIds, checkpointId?}` as `/p/<projectId>?page=&artboard=&node=<id>,<id>&checkpoint=`.

### Testing on the Mac Mini

- Code is written in cloud sessions and pushed to GitHub. Nothing is built or tested in the cloud, and there is no GitHub CI.
- One T3 Code session on Kuru's Mac Mini tests every PR, one after another, so it remembers earlier failures and fixes. It runs Codex with GPT-6.3 Astra at low reasoning effort on the fast (priority) tier.
- For each PR it checks out the branch merged with the current `main` on a local test branch that is never pushed, builds, runs the PR's commands, and reports pass or the exact failures.
- Failures go back to the PR's author agent, which pushes fixes to the same PR. The PR is then retested. Agents do not wait on each other: while one PR is being fixed, the others keep going.
- A PR merges into `main` only after it passes on the Mac Mini. Merges are squash merges done by the coordinator, never by the author.
- If a PR conflicts with `main`, its author resolves the conflict on the branch, keeps both sides' intent, pushes, and the PR is retested.
- **Normal testing in every wave.** Every PR runs the whole workspace (block **S**) plus its own targeted tests and the spec's acceptance tests for the features it builds, so `main` always builds and works. When a wave's last PR merges, the tester runs **S** on `main` plus every Playwright suite merged so far, and the wave is done only when that passes. No PR's acceptance needs a run longer than about 15 minutes; the long performance runs are section 6, after Wave 3.
- **Agent testing.** Once W2-01 merges, Delight's MCP is installed into Codex on the Mac Mini (setup in W3-06), and the same T3 Code session tests design work done through MCP with GPT-6.3 Astra at high reasoning effort. Mechanical PR testing stays at low effort on the fast tier.

The standard command block, referred to as **S** in every entry (replace `<branch>`):

```sh
git fetch origin
git checkout -B test/<branch> origin/<branch>
git merge --no-edit origin/main   # report a conflict instead of resolving it
bun install
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
bunx turbo run lint typecheck test build
```

Each entry adds its own targeted commands after **S**. Commands that write measurements (short load checks, browser scale, drills) put their output under `perf-results/` and print a summary when done.

### Commits and PRs

- Every commit is authored and committed as `vkpdeveloper <vaibhavpathak9984@gmail.com>`. No `Co-Authored-By` or other co-author lines, and commits are not signed with an environment key.
- Branch per PR, PR into `main`, title `W1-03: write engine` style, description with Before, After and How paragraphs plus the Mac Mini commands from the entry.
- Never mention other design tools by name in code, comments, docs, commits or PR text.

### Cross-cutting requirements

These apply to every PR they touch and appear again in the acceptance tests of the PRs that own them.

1. **Smooth motion everywhere.** The editor animates the sidebar and panels opening, closing and resizing; elements arriving on, moving across and leaving the canvas; selection, hover and handles; drawers and sheets. An agent at work is visible: its cursor travels to where it is writing, the element it places animates into position, moved elements glide to their new place, deleted ones fade, and its name label rides under the cursor. This follows the sync rule in `sync`: when an agent's write commits, the runtime first sends `presenceUpserted` with the agent's `cursor` (a `node` target on the first created or changed node), `activity: "writing"` and the write's `label`, and only then the `patch`, which carries the same `cursor`. The editor starts the cursor gliding on the presence update and starts the change animating in when the cursor lands or 80 ms after the patch arrives, whichever comes first, so the cursor visibly leads and commit-to-paint (the first frame showing the change) stays inside its budget. Motion runs at 60 fps on the reference desktop (the Mac Mini), uses transform and opacity only on the hot path, never blocks input, and honours `prefers-reduced-motion` with instant or cross-fade equivalents. Motion tokens come from W1-11.
2. **Agent identity and attribution.** MCP `initialize` gives the client's `clientInfo` name and version (`ClientInfo`). Every agent's first `context` call must carry `agent: AgentDeclaration {model, reasoningEffort, displayName?, clientKind?}`; `reasoningEffort` may be `unknown` when the host does not say. Until then every mutating tool fails with `agent_identity_required`. The runtime sets `clientKind` from the declaration or, when it is absent, guesses it with `ClientKind::from_client_name(clientInfo.name)`; it keeps a declared two-word `displayName` when it is valid and unused in the project, otherwise assigns one with `agent_display_name`, and picks a `color` from `AGENT_COLORS` distinct from other active agents. The result is an `Actor` with `agent: AgentInfo {sessionId, client, clientKind, model, reasoningEffort}`, returned in `ContextOutput.actor`. Declaring a different model or effort later creates a new actor for the same session with the same name and color, so every actor ID maps to exactly one client, model and effort. The actor is stamped on every write (`WriteResult.actorId`, `Patch.actorId`), history entry (`HistoryEntry.actor`), checkpoint (`Checkpoint.author`), issue (`Issue.changeAuthor`, `Issue.reportedBy`), node and artboard (`lastEditedBy`) and presence (`PresenceState.actor`), and the editor can always answer which agent, client, model and reasoning effort made a change (W2-12).
3. **Telling agents apart on screen.** When several agents work in one file, a person can tell at a glance which is Codex and which is Claude. Every agent cursor shows, in the agent's color, its two-word display name and a small client mark for its `clientKind` (Codex, Claude Code, Claude, Cursor, VS Code, Gemini, or a generic Agent mark), and the write's `label` under the name while it works. Hovering or focusing the cursor or its presence entry, and the attribution view, show the client name and version, the model and the reasoning effort. The same badge (name, client mark, color, details on hover) appears wherever an actor is shown: history and version lists, checkpoint authors, issue authors, the inspector's and the layers panel's "last edited by", and the attribution feed. Marks are drawn in-house as simple glyphs with the client's label text; no third-party logo files are bundled. W1-16 owns the shared `ActorBadge` and client marks; other features take a render function until W2-02 wires the real one in.
4. **Never lose an acknowledged write.** An acknowledgement is sent only after the durable commit. Retrying with the same operation ID returns the original result once (`replayed: true`); reuse with different content is rejected (`operation_id_reused`).
5. **Never report an unperformed check as passed.** Unavailable checks report `CheckStatus` `unavailable` with a reason. A successful save and a verified design are separate results.
6. **Accessibility.** The editor and starter flows target WCAG 2.2 AA: keyboard routes for every action, visible focus, names and labels, usable target sizes, reduced motion.
7. **Budgets.** Ordinary write acknowledgement p95 under 100 ms on the small server and under 50 ms on the Mac mini; commit-to-paint p95 under 100 ms locally; server resident memory under 512 MiB at steady state; 60 fps pan and zoom on a 100,000-node page. Short checks in the waves report these; the long runs in section 6 are the full gate.
8. **Two editor themes only.** Light and Dark editor themes; switching never changes a project token, a rendered artboard or an export.

## 2. Wave 0: foundation and contracts

Wave 0 is two PRs, and W0-1 blocks every Wave 1 PR because it defines the shapes they all build against.

| PR   | Title                                                                               | Owns                                                                                                                             | Depends on |
| ---- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| W0-1 | Shared contracts and this plan (in progress, branch `claude/project-thread-l74kk6`) | `crates/protocol/**`, `packages/protocol/**`, `docs/contracts.md`, `docs/plan.md`, root `package.json` workspaces (`packages/*`) | Nothing    |
| W0-2 | Repo setup and Mac Mini scripts (in progress elsewhere)                             | `scripts/**`, `README.md` development section                                                                                    | Nothing    |

### W0-1 Shared contracts and this plan

In progress in thread `cmsg_013yVNtNYPFa658rhTtinXWhNeUF1yE8A8jgbDNTcYuedF`, on branch `claude/project-thread-l74kk6`, as one PR into `main`.

- **Goal:** one set of types every part of Delight builds against, in Rust and TypeScript, with fixtures proving they agree, plus this plan.
- **Owns:** `crates/protocol/**`, `packages/protocol/**`, `docs/contracts.md`, `docs/plan.md`, the `workspaces` entry in root `package.json`.
- **Do not edit:** `apps/**`, `crates/store/**`.
- **Representation:** Rust is the source of truth (`delight-protocol`: serde, schemars 1 for JSON Schemas, UUID v7 for IDs). TypeScript mirrors it file by file as zod v4 schemas with inferred types (`@delight/protocol`); `packages/protocol/src/properties.ts` is generated from the Rust property registry. Golden JSON fixtures in `crates/protocol/fixtures/` (one value per file, named by its contract type, plus `properties.json` for the registry) are read by both test suites.
- **Delivers (Rust modules, mirrored file by file in TypeScript; names as in "Contract names at a glance"):**
  - `ids`: the 15 prefixed ID types and `OperationId`, with validation and generation.
  - `actor`: `Actor`, `ActorKind`, `ClientInfo`, `ClientKind` (with `from_client_name` and `label`), `AgentDeclaration`, `AgentInfo`, two-word names and agent colors.
  - `model`: `Project`, `Page`, `Artboard`, `Node`, `NodeKind`, `InstanceData`. Nodes are stored flat with `parentId`, a fractional `order` key and `lastEditedBy`.
  - `props`: `PropKey`, `PropValue`, units, `VariableType`, and the registry `PROPERTIES` (accepted value kind, allowed values, token types and responsiveness per key), `BREAKPOINTS`, `ALLOWED_TAGS`.
  - `library`: collections and modes, variables with tier (`primitive`, `semantic`, `component`) and per-mode literal or alias values, component definitions (source, properties, variants, slots, states, override rules), assets, `Library`.
  - `ops`: the `Op` enum tagged by `op` (42 ops for nodes, artboards, pages, the project, variables, components, assets and policy) and `Op::scope()`.
  - `write`: `WriteRequest`, `Expectations`, `WriteResult`, `CheckSummary`, `CheckStatus`, `DryRunReport`, batch limits.
  - `issues`: `Issue`, `Policy`, `Enforcement`, `RuleConfig`, `PolicyException`, rule IDs.
  - `history`: `HistoryEntry`, `Checkpoint`, `VersionRef`, `Comparison`, `RestorePlan`, `RecoverMode`.
  - `sync`: client and server messages, subscriptions and snapshots, `Patch` with a per-subscription `seq`, `Change` upserts and removals, presence with an agent cursor (`CursorTarget`), `Activity` and `label`, resync and generation notices, and the rule that an agent's `presenceUpserted` is sent before the `patch` of its write.
  - `mcp`: inputs and outputs for the 15 tools, `TOOL_NAMES`, `tools()` with schemars JSON Schemas, `SERVER_INSTRUCTIONS`. `context` requires `agent`; mutations are refused with `agent_identity_required` until it is given.
  - `error`: `ErrorCode` (snake_case), `ProtocolError`, `CurrentRevisions`, `is_retryable`.
  - `link`: `DesignLink` with `to_path` and `parse`.
  - `docs/contracts.md`: the conventions, the agent identity flow, the sync flow and the TSX subset in prose.
- **Acceptance tests:**
  - Every golden fixture in `crates/protocol/fixtures/*.json` deserializes in Rust and re-serializes to the same JSON, and parses with the matching zod schema to the same value.
  - The Rust and TypeScript property registries both equal `fixtures/properties.json`.
  - `tools()` lists exactly the 15 tools in `TOOL_NAMES` order, every input and output schema is a JSON object schema, and the `context` input schema requires `projectId` and `agent`.
  - `ClientKind::from_client_name` maps `codex-mcp-client` to `codex`, `claude-code` to `claudeCode` and `Claude Desktop` to `claude`; generated display names are always two words.
  - ID validation rejects a wrong prefix; design links round-trip through format and parse in both languages.
- **Mac Mini commands:** **S**, then:

```sh
cargo test -p delight-protocol
bunx turbo run lint typecheck test --filter=@delight/protocol
```

- **Done when:** both suites pass on the Mac Mini and the PR is merged into `main`.

### W0-2 Repo setup and Mac Mini scripts

Already in progress in another task; included as it stands. `main` is already the default branch.

- **Goal:** a clean `bun run check` on `main`, and scripts the Mac Mini session runs.
- **Owns:** `scripts/**`, the development section of `README.md`.
- **Contracts:** none (tooling only).
- **Scope:** add `scripts/test-pr.sh <branch>` that runs block **S**; add `scripts/doctor.sh` that prints tool versions (Rust, Bun, Node, Chromium for Playwright, Codex) and free disk; document both in `README.md`.
- **Acceptance tests:** `scripts/doctor.sh` prints every version and the free disk and exits non-zero when a required tool is missing; `scripts/test-pr.sh <branch>` fetches the branch, runs **S** and exits non-zero on any failure.
- **Mac Mini commands:** `scripts/doctor.sh`, then `scripts/test-pr.sh <branch>`.
- **Done when:** `bun run check` passes on a fresh clone of `main` on the Mac Mini.

## 3. Wave 1: parts built in parallel

Wave 1 is 20 PRs that start together once W0-1 merges; each builds one part against the contracts and stubs its neighbours, so none waits on another.

| PR    | Title                                                    | Owns                                                                              | Depends on |
| ----- | -------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------- |
| W1-01 | Runtime: HTTP, `/mcp` transport, WebSocket (in progress) | `apps/server/**`                                                                  | W0-1       |
| W1-02 | Storage: the `.delight` file                             | `crates/store/**`                                                                 | W0-1       |
| W1-03 | Write engine                                             | `crates/engine/**`                                                                | W0-1       |
| W1-04 | TSX subset parser and printer                            | `crates/tsx/**`                                                                   | W0-1       |
| W1-05 | Tailwind mapping                                         | `crates/tailwind/**`, `packages/tailwind/**`                                      | W0-1       |
| W1-06 | MCP tools                                                | `crates/mcp/**`                                                                   | W0-1       |
| W1-07 | Sync hub and presence                                    | `crates/sync/**`                                                                  | W0-1       |
| W1-08 | Sync client                                              | `packages/sync-client/**`                                                         | W0-1       |
| W1-09 | Editor shell and Light/Dark themes (in progress)         | editor entry files, `apps/editor/src/shell/**`, theme files                       | W0-1       |
| W1-10 | Canvas engine (in progress)                              | `packages/canvas/**` (`@delight/canvas`)                                          | W0-1       |
| W1-11 | Motion foundation                                        | `apps/editor/src/motion/**`                                                       | W0-1       |
| W1-12 | Library, tokens and assets UI                            | `apps/editor/src/features/library/**`, `features/tokens/**`, `features/assets/**` | W0-1       |
| W1-13 | Inspector                                                | `apps/editor/src/features/inspector/**`                                           | W0-1       |
| W1-14 | Pages, layers and search                                 | `apps/editor/src/features/pages/**`, `features/layers/**`, `features/search/**`   | W0-1       |
| W1-15 | Preview mode and artboard renderer                       | `apps/editor/src/features/preview/**`                                             | W0-1       |
| W1-16 | Presence UI, agent cursors and actor badges              | `apps/editor/src/features/presence/**`                                            | W0-1       |
| W1-17 | Lint rules and shadcn lint adapter                       | `crates/lint/**`                                                                  | W0-1       |
| W1-18 | Checkpoints and history logic                            | `crates/history/**`                                                               | W0-1       |
| W1-19 | React export                                             | `crates/export/**`, `fixtures/export-app/**`                                      | W0-1       |
| W1-20 | Starter library (shadcn/ui on Base UI)                   | `crates/starter/**`                                                               | W0-1       |

Rules for every Wave 1 PR:

- Do not edit `crates/protocol/**`, `packages/protocol/**` or any directory another Wave 1 PR owns. Contract changes go in a separate `contracts:` PR.
- Where a neighbour is not merged yet, define a small trait or interface in your own directory and test against an in-memory stand-in. Wave 2 replaces stand-ins with the real parts.
- Editor PRs: if `@testing-library/react` and `happy-dom` are not yet in `apps/editor/package.json`, add them as dev dependencies (shared-file rule). Use the `motion` package (`motion/react`) for animation and the tokens from W1-11 once merged; until then define local constants in your folder named exactly as W1-11's tokens.
- Every editor control has a keyboard route and a visible focus state.
- Showing who did something: W1-16 owns the shared `ActorBadge` (two-word name, client mark from `clientKind`, color, and client, model and reasoning effort on hover or focus). Any other Wave 1 feature that shows an actor declares `renderActor: (actor: Actor) => ReactNode` in its own `types.ts`, tests with a fixture renderer, and never imports from another feature's folder; W2-02 passes the real `ActorBadge`.
- Agent fixtures for tests: use at least two agent actors from different clients, for example `Amber Falcon` with `clientKind: "codex"`, model `gpt-6.3-astra`, effort `high`, and `Cobalt Heron` with `clientKind: "claudeCode"`, model `claude-sonnet-4-5`, effort `medium`.

### W1-01 Runtime: HTTP, `/mcp` transport and WebSocket

Already in progress in thread `cmsg_013yVNtNYPFa658rhTtinXWhB2qYfHrovcqSfs8HrjFKzS`; included as it stands.

- **Goal:** the Rust process that serves the editor, the MCP endpoint and live updates.
- **Owns:** `apps/server/**`.
- **Contracts:** `sync` (`ClientMessage`, `ServerMessage`), `mcp` (`tools()`, `SERVER_INSTRUCTIONS`), `error` (`ProtocolError` as JSON-RPC error data), `actor` (`ClientInfo` from MCP `initialize`), `ids` (`AgentSessionId`).
- **Scope:** axum server; `/health`; one authenticated Streamable HTTP endpoint at `/mcp` (JSON-RPC over POST, server-sent events for streamed responses, `Mcp-Session-Id` sessions, `initialize` capturing `clientInfo` name and version as `ClientInfo` and returning `SERVER_INSTRUCTIONS`, `tools/list` and `tools/call` dispatched to a handler trait that receives the session's `AgentSessionId` and `ClientInfo` with every call, so W1-06 can stamp the agent); `/ws` WebSocket endpoint speaking the `sync` messages to a hub trait; the embedded editor build; configuration (`DELIGHT_ADDR`, project directory); loopback by default; the viewer address and MCP address printed separately with a copyable example that contains no secret.
- **Acceptance tests:** `/health` answers; an MCP client can `initialize`, list tools and call a stand-in tool, and the handler sees the `clientInfo` name and version it sent; a WebSocket client receives `welcome` after `hello`; binding defaults to `127.0.0.1`.
- **Mac Mini commands:** **S**, then `cargo test -p delight-server`, then start `cargo run -p delight-server` and run `curl -s http://127.0.0.1:7410/health`.
- **Done when:** the above pass and the handler and hub traits are documented for W1-06, W1-07 and W2-01.

### W1-02 Storage: the `.delight` file

- **Goal:** the versioned SQLite file that holds a whole project, with the runtime as its only writer.
- **Owns:** `crates/store/**`.
- **Contracts:** `ids`, `model`, `props`, `library`, `history` (checkpoint manifests), `sync` (`Change` records), `error`.
- **Scope:**
  - Schema and migrations for pages, artboards, nodes (indexed by ID, parent, artboard and order), variables, collections, modes, component definitions, assets and fonts (deduplicated by content hash; redistributable fonts embedded, restricted or missing fonts flagged with their fallback), rules, exceptions, issues, history entries, checkpoints, content-addressed snapshots, operation receipts, revision counters and migration history.
  - A commit API: apply a list of `Change` records with new revisions and the operation receipt in one short transaction; acknowledge only after the durable commit.
  - Reads: project map, page outline, bounded subtree by depth, reference lookups (usages of a variable or component), receipt lookup by operation ID.
  - Checkpoints: store a manifest of immutable artboard, library and asset references; reuse unchanged content; report bytes per checkpoint and reclaimable space on delete.
  - Export a copy with the SQLite online backup API, run `integrity_check` on the copy, publish it under its name by rename; never copy only the main file while live.
  - Upgrades: back up before migrating; refuse newer formats before any write (exists); if integrity fails keep the original and recover into a new file; disk full or permission errors are reported as `ProtocolError`s and pending input is kept.
  - Bounded SQLite caches, no long read transactions, track file size, WAL growth and free space. Credentials, host paths, browser sessions and cursors are never stored.
  - Measure `synchronous=FULL` against `NORMAL` for commit latency and record the choice and the reason in the PR.
- **Acceptance tests (spec):** a 100,000-node project reads a 3-level subtree without scanning the whole table (assert via `EXPLAIN QUERY PLAN` and timing); a commit and its receipt land together or not at all; with 500 artboards, a checkpoint after editing three adds three artboard snapshots, the changed dependencies and one manifest (assert row counts and bytes); an export copy taken while another connection writes passes `integrity_check`; a newer-format file is refused without modification.
- **Mac Mini commands:** **S**, then `cargo test -p delight-store -- --nocapture` (prints the subtree read time and checkpoint bytes).
- **Done when:** tests pass and the PR text lists the measured subtree read time, commit p95 under both synchronous settings, and checkpoint bytes.

### W1-03 Write engine

- **Goal:** turn a `WriteRequest` into either one atomic set of changes with new revisions or a precise refusal, with the same rules for people and agents.
- **Owns:** `crates/engine/**` (new crate `delight-engine`).
- **Contracts:** `ops`, `write`, `model`, `props`, `library`, `error`, `actor`, `sync` (`Change`).
- **Stand-ins:** reads go through a `DocumentRead` trait implemented in memory for tests; W2-01 implements it on the store.
- **Scope:**
  - Apply every `Op` to a document view and produce `Change` records, `CreatedEntity` entries and new revisions, checking `expect` against `Op::scope()` (artboard ops need `expect.artboards`, page and placement ops `expect.document`, library ops `expect.library`). Node ops: `insertNodes`, `insertTsx` and `replaceTsx` (drafts from W1-04 through a trait), `patchNode`, `moveNodes`, `wrapNodes`, `unwrapNode`, `deleteNodes`, `duplicateNodes`, `setInstance` (variants, declared props, swap, `reset`, `resetAll`), `unbindProps`. Artboard and page ops: `createArtboard`, `updateArtboard` (rename, resize, modes, lock), `moveArtboard` across pages (keeps links, nested IDs and history), `duplicateArtboard` (new IDs, shared definitions, new instances), `deleteArtboard`, and the page and project ops. Library ops: collections, modes, variables, components, assets, policy and exceptions.
  - Validation before commit: types, units, references, slots, revisions, the property registry (`unknown_property`, `type_mismatch`, `unit_mismatch`), batch limits (`payload_too_large`). Tokens: validate every affected mode; reject cycles (`token_cycle`), incompatible units or types, unresolved aliases (`unresolved_alias`), and deleting a referenced token without a replacement (`referenced_by_others`); return the offending `path` and keep the last valid definition. Rename keeps the internal ID and flags changed public CSS names. Unbind captures the current resolved value. Changing a required component property or removing a variant needs a `ComponentMigration` (`migration_required` without one).
  - Concurrency: document and library revisions are separate from each artboard's revision; a batch whose expected artboard revision is stale changes nothing and fails with `stale_revision`, carrying `current` (`CurrentRevisions`) and the current markup of the touched nodes in `snippet`; a component changing during a page edit is rechecked and reports a precise conflict; restore advances the generation and invalidates outstanding writes (`stale_generation`).
  - Idempotency: a retry with the same operation ID and the same content returns the original result once (`replayed: true`); the same ID with different content is rejected (`operation_id_reused`).
  - Per-project serialized write queue: short critical section, heavy validation outside it, preconditions rechecked at commit; batch size limits, a queue per caller with fairness, and retry guidance (`rate_limited` with `retryAfterMs`) when an agent floods.
  - Enforcement: Explore, Guided and Strict as the spec defines them; Strict stages, validates required rules and commits against the original revision, leaving the shared design unchanged on a blocking issue (`policy_blocked`).
  - Dry run (`dryRun: true`): a `DryRunReport` of affected definitions, variables, artboards, instance counts and likely conflicts, computed without materializing every instance; nothing commits.
  - Every change records the actor: `WriteResult.actorId`, and `lastEditedBy` with `lastEditedRevision` on every changed node and artboard.
- **Acceptance tests (spec):** two agents writing different artboards both commit; two batches against the same Billing revision: one commits, the other changes nothing and gets the new revision and markup; a retried insert with the same operation ID after a dropped connection yields exactly one inserted node; inserting a Button manually and via an agent's batch yields one definition, a new shared radius reaches both instances, and a text change on one leaves its sibling; changing the Dark value of `action.primary` changes dark resolution only and keeps overrides; an alias cycle is rejected with `token_cycle` and its path; every node a write changes carries that write's actor in `lastEditedBy`; a flood of 1,000 batches from one caller does not starve a second caller.
- **Mac Mini commands:** **S**, then `cargo test -p delight-engine`.
- **Done when:** all tests pass and the queue's p95 for a 20-op batch on the in-memory stand-in is printed in the PR.

### W1-04 TSX subset parser and printer

- **Goal:** agents read and write designs as declarative TSX, and an unchanged round trip keeps identity and bindings.
- **Owns:** `crates/tsx/**` (new crate `delight-tsx`, using `oxc_parser`; pin the current release).
- **Contracts:** `ops` (`insertTsx`, `replaceTsx`), `model`, `props`, `library` (component catalog), `write` (`MAX_TSX_BYTES`), `error`.
- **Scope:**
  - Parse the accepted subset: layout elements (`div`, `section`, `header`, `main`, `footer`, `nav`, `aside`, `ul`, `ol`, `li`, `p`, `span`, `h1` to `h6`, `img`), declared components and their sub-parts (for example `Card`, `CardHeader`, `CardTitle`, `CardContent`, `Button variant="primary" size="lg"`), static props (string, number, boolean literals), text, slots, and `className` string literals.
  - Reject scripts, event handlers, dynamic imports, arbitrary expressions, spread props, unknown components and unknown elements, each with line and column, the failing snippet and a correction (`invalid_tsx`, `unknown_component`).
  - Output node drafts: kind, name, element tag, raw class string, static props, text and children. Class strings stay raw here; W2-01 maps them to properties through W1-05.
  - `data-id` attributes carry node identity; reading a subtree and writing it back unchanged produces no changes.
  - Print a node subtree to TSX at a given depth, with `data-id` on every element and instance, for the `read` tool.
- **Acceptance tests (spec):** the Billing snippet from the spec (`Card`, `CardHeader`, `CardTitle`, `CardContent`, `Button variant="primary" size="lg"`) parses into the expected drafts; a `<script>`, an `onClick={...}`, an `import()` and `<Foo />` are each rejected with a location; print then parse of a 3-level subtree is identity-preserving.
- **Mac Mini commands:** **S**, then `cargo test -p delight-tsx`.
- **Done when:** tests pass, including golden files under `crates/tsx/tests/golden/`.

### W1-05 Tailwind mapping

- **Goal:** map Tailwind classes to Delight properties and back, against the project's own theme, with the same answers in Rust and TypeScript.
- **Owns:** `crates/tailwind/**` (new crate `delight-tailwind`), `packages/tailwind/**` (`@delight/tailwind`).
- **Contracts:** `props` (`PropKey`, `PropValue`, `PROPERTIES`, `BREAKPOINTS`), `library` (variables as theme), `error` (`unknown_class`).
- **Scope:**
  - A theme built from project variables: spacing scale, radius, type scale, colors as semantic tokens (`bg-primary` for `--primary`, `bg-button-primary-fill` for `--button-primary-fill`), breakpoints `sm`, `md`, `lg`, `xl`, `2xl`.
  - Classes to properties: layout (flex, grid, gap, padding, alignment, wrap, overflow), sizing (`w-full` and friends), appearance (bg, border, rounded, opacity, shadow), text (font, size, leading, tracking, align), breakpoint prefixes to `md:`-style keys.
  - Properties to classes: `16 px gap` becomes `gap-4` only when the active scale resolves to 16 px; several matches keep the original binding or return the candidates; an unsupported value is never rounded silently and returns the nearest options; output class strings are complete and statically detectable.
  - Classify classes for lint: known, arbitrary (`p-[18px]`), raw color (`bg-blue-600`), unknown.
  - Shared golden cases in `crates/tailwind/fixtures/cases.json` run in both languages.
- **Acceptance tests (spec):** `gap-4` round-trips to 16 px on the default scale and to nothing silently on a 5 px scale; `bg-primary` binds to the `action.primary`-backed `--primary`; `p-[18px]` is reported as arbitrary; a class change at `md` sets the `md:` key only.
- **Mac Mini commands:** **S**, then `cargo test -p delight-tailwind` and `bunx turbo run test --filter=@delight/tailwind`.
- **Done when:** both suites pass on the same golden file.

### W1-06 MCP tools

- **Goal:** the 15 tools an agent uses, behind a backend trait, with compact first answers and the agent identity captured before any mutation.
- **Owns:** `crates/mcp/**` (new crate `delight-mcp`).
- **Contracts:** `mcp` (every `<Tool>Input` and `<Tool>Output`, `TOOL_NAMES`, `tools()`), `actor` (`AgentDeclaration`, `AgentInfo`, `ClientInfo`, `ClientKind`, name and color helpers), `write`, `error`, `link`.
- **Stand-ins:** a `Backend` trait for every data need, with an in-memory implementation seeded with a small Atom project (Profile artboard, Button, Card, tokens); W2-01 implements it for real. Transport (JSON-RPC, sessions) belongs to W1-01; this crate exposes `list_tools()` (from `tools()`) and `call_tool(name, args, session)`, where `session` carries the `AgentSessionId` and the `ClientInfo` from `initialize`.
- **Scope:**
  - `tools/list` with typed schemas from `delight-protocol` and an example per tool in its description.
  - `context`: `ContextInput {projectId, agent, pageId?, cursor?}` returns `ContextOutput`: the compact project map (pages with artboard summaries and revisions), enforcement and rules, collections and modes, the most useful components, a design link, and the caller's `actor`. The `agent` field (`AgentDeclaration {model, reasoningEffort, displayName?, clientKind?}`) is required; the session's actor becomes `AgentInfo {sessionId, client, clientKind, model, reasoningEffort}`. `clientKind` is the declared one, or `ClientKind::from_client_name(clientInfo.name)` when absent. A declared `displayName` is kept when `is_two_word_name` and unused in the project; otherwise `agent_display_name` assigns one; the color comes from `agent_color`, distinct from other active agents. A later `context` with a different model or effort makes a new actor with the same name and color. Every mutating tool refuses with `agent_identity_required` until `context` has succeeded on the session.
  - `project`, `find`, `read` (bounded subtree as `tsx`, `nodes` or `outline`, depth default 3, returns `artboardRevision`), `selection` (shared selections and design-link resolution), `canvas` (outline, or page and artboard ops as one batch), `write` (`WriteRequest`, with `dryRun`), `tokens`, `components`, `assets`, `inspect`, `lint`, `history`, `checkpoint` (`list`, `create`, `get`, `compare`, `planRestore`, `restore`, `recover`, `delete`), `export` (`tsx`, `react`, `designSystem`, `png`, `delight`).
  - Page large results with cursors, offer search, expand definitions only on request, cap payloads. Never assume the focused tab is the target: every mutation names project, scope and revision.
  - `inspect` and `lint` return `CheckStatus` `unavailable` with a reason when the backend cannot run them, never `passed`.
  - Each write tool passes the write's `label` through, so presence and history can show it under the agent's name.
- **Acceptance tests (spec walkthrough on the stand-in):** `context` returns the map; `find` locates Profile; `read` returns 3 levels; `canvas` duplicates it into Billing; `write` with artboard revision, library revision and a unique operation ID returns created IDs, checks and a link with `?node=`; `inspect` at 390 and 1440 px in Light and Dark returns `unavailable` on the stand-in; `selection` returns the selected instance; a targeted write changes only that instance; `checkpoint` "Billing approved" returns an immutable ID and a viewer link. A `write` before `context` fails with `agent_identity_required`. A session whose `clientInfo.name` is `codex-mcp-client` and that declares no `clientKind` gets `codex`; one that declares `claudeCode` keeps it; both get different two-word names and colors; the committed write's actor carries the declared model and reasoning effort; redeclaring a different model yields a new actor ID with the same name and color.
- **Mac Mini commands:** **S**, then `cargo test -p delight-mcp`.
- **Done when:** the walkthrough test passes and every tool's schema and example is printed by `cargo test -p delight-mcp -- --nocapture tool_catalog`.

### W1-07 Sync hub and presence

- **Goal:** fan committed changes out to viewers cheaply, and keep presence (including agent cursors) live and ephemeral.
- **Owns:** `crates/sync/**` (new crate `delight-sync`).
- **Contracts:** `sync` (`Subscription`, `Snapshot`, `Patch`, `Change`, `PresenceState`, `CursorTarget`, `Activity`, `ServerMessage`), `actor`, `model`.
- **Stand-ins:** a `SnapshotSource` trait for initial snapshots; the WebSocket itself is W1-01's.
- **Scope:**
  - Subscriptions `outline`, `library`, `artboard`, `presence`, `issues`: `subscribed` with a snapshot, then `patch` messages whose `seq` increases by one per subscription.
  - Bounded outbound queue per connection (`SyncLimits.maxQueuedPatches`); on overflow drop the queue and send `resyncRequired` with reason `behind` so the client sends `resync` and gets current state. Publishing never blocks an acknowledged save.
  - Coalesce patches for the same record at frame boundaries (16 ms).
  - Generation changes (restore) broadcast `generationChanged` and invalidate subscriptions.
  - Presence registry of `PresenceState` (the full `Actor`, so agent presence carries `clientKind`, model and reasoning effort; page, artboard, cursor, selection, `activity`, `label`); expires after `SyncLimits.presenceTtlMs` without updates or on disconnect; never saved. For agents, derive the cursor from each committed write: a `node` target on the first created or changed node, `activity: "writing"`, and the write's `label`. Ordering rule: publish the agent's `presenceUpserted` before the write's `patch` messages, and put the same `cursor` on each patch, so the editor moves the cursor first and then animates the change. A cursor is only sent when a real position exists. Presence updates are throttled per actor.
- **Acceptance tests (spec):** a viewer that stops reading for 10 s gets `resyncRequired` and a fresh snapshot equals a fresh read; a slow viewer does not delay a write acknowledgement; an agent write moves that agent's presence target to the written node, its `presenceUpserted` reaches every presence subscriber before the write's `patch`, and the patch carries the same `cursor`; presence for a Codex agent and a Claude Code agent carries their different `clientKind`, names and colors; presence vanishes within the timeout after disconnect; 6 writers and 20 viewers on one project keep per-subscription sequence numbers gap-free.
- **Mac Mini commands:** **S**, then `cargo test -p delight-sync`.
- **Done when:** tests pass and fan-out cost per commit with 20 subscribers is printed.

### W1-08 Sync client

- **Goal:** the editor's connection to the runtime, which never loses the person's input.
- **Owns:** `packages/sync-client/**` (`@delight/sync-client`).
- **Contracts:** `sync`, `write`, `error`.
- **Scope:**
  - Connect, `hello` and `welcome`, `subscribe` and `subscribed`, apply snapshots, `patch` changes and presence into a framework-agnostic store, delivering events in the order received (a `presenceUpserted` before the `patch` it precedes) with `subscribe` and `getSnapshot` for React's `useSyncExternalStore`.
  - Detect `seq` gaps and send `resync`; handle `resyncRequired`; on `generationChanged` drop pending writes made against the old generation and resubscribe; reconnect with backoff.
  - Unacknowledged writes are kept and marked unsaved; while disconnected, new shared mutations pause and local drafts are kept until reconciled; on reconnect writes are resent with the same operation IDs, and a `writeAccepted` with `replayed: true` settles them.
  - Own-edit rebase: on `stale_revision` for the person's own edit, retry against the new revision when no other actor changed the same property; otherwise surface a conflict holding both values so the editor can offer reapply or accept.
  - When the tab is hidden, release artboard detail subscriptions and refetch on return.
  - Closing with unsaved input reports it so the shell can warn.
- **Acceptance tests (spec):** against an in-process mock server: drop the socket after a write is committed but before the ack, reconnect, and end with exactly one node; a sequence gap triggers resync; a remote edit to the property being typed keeps the local draft and exposes both values.
- **Mac Mini commands:** **S**, then `bunx turbo run lint typecheck test --filter=@delight/sync-client`.
- **Done when:** tests pass.

### W1-09 Editor shell and Light/Dark themes

Already in progress in thread `cmsg_013yVNtNYPFa658rhTtinXWh8tfCWjhW6snZTTkHPDfACK`; included as it stands. The design system doc (Claude Doc `22krmRYzsrPCZeAQDKEPdu`) is final.

- **Goal:** the quiet, canvas-first editor frame every feature mounts into.
- **Owns:** `apps/editor/src/App.tsx`, `main.tsx`, `index.css`, `apps/editor/src/shell/**`, theme files, as that PR defines them.
- **Contracts:** none directly; the shell holds no document data, and features bring their own through the slot registry.
- **Scope:** top bar (project and page, save state, version history, preview, zoom), compact tool strip (select, pan, artboard, frame, text, basic shapes), left panel slots (pages and layers, library, assets), right inspector slot, Issues on demand, exactly Light and Dark editor themes, collapsible panels with smooth open, close and resize motion, keyboard shortcuts, slot registry so features mount without editing the shell.
- **Acceptance tests (spec):** switching theme changes no project token or artboard rendering; panels collapse and expand at 60 fps; every top-bar action has a keyboard route.
- **Mac Mini commands:** **S**, then `bunx turbo run lint typecheck test build --filter=@delight/editor`.

### W1-10 Canvas engine

Already in progress in thread `cmsg_013yVNtNYPFa658rhTtinXWhWW5apAEasPhMVa24dZS74R`; included as it stands.

- **Goal:** the infinite canvas that shows artboards and lets people select and edit them.
- **Owns:** `packages/canvas/**`, the `@delight/canvas` package. The editor imports it; W2-02 mounts it in the shell. It adds `packages/*` to the root `workspaces`, the same line W0-1 adds, so the two merge without a conflict.
- **Contracts:** `model` (`Page`, `Artboard`, `Node`, `Point`, `Rect`), `ids`; edits leave the canvas as callbacks that W2-02 turns into `write` ops.
- **Scope:** zoom at pointer, space-drag pan, fit page, fit selection, actual size; artboard names just outside bounds; click, deep select, marquee, multi-select, keyboard traversal, align, distribute, snap, duplicate, nudge; selection outlines, handles and guides; virtualization (detailed artboards near the viewport, cached previews at distance, simple bounds when extremely zoomed out, selected content first, release offscreen DOM and decoded images); one huge artboard must not make the canvas unusable.
- **Acceptance tests (spec):** 60 fps pan and zoom on the reference desktop; selection stays visible at narrow pane width.
- **Mac Mini commands:** **S**, then `bunx turbo run lint typecheck test build --filter=@delight/canvas` and `bun run --cwd packages/canvas bench`.

### W1-11 Motion foundation

- **Goal:** one set of motion tokens and helpers so every animation in Delight is smooth, consistent and respects reduced motion.
- **Owns:** `apps/editor/src/motion/**`.
- **Contracts:** `sync` (`CursorTarget`, for the cursor spring's input type).
- **Scope:**
  - Tokens in `motion/tokens.ts`: durations (`instant` 0, `fast` 120 ms, `base` 180 ms, `slow` 280 ms), easings (`standard`, `emphasized`, `exit`), springs (`panel`, `layout`, `cursor`) and a CSS file of the same values as custom properties.
  - `useReducedMotion` and a rule that every helper falls back to an instant change or a short cross-fade.
  - Helpers on `motion/react`: `Presence` enter and exit for panels, drawers, sheets and popovers; `animateLayout` (FLIP, transform only) for elements that change position or size on the canvas; `arrive` (opacity and a small scale) for nodes that appear; `glide` for nodes moved by someone else; `useCursorSpring` that interpolates an agent cursor between presence updates with a critically damped spring, never overshoots off the artboard, and reports when the cursor lands; `sequenceAgentWrite` that implements the cross-cutting timing rule: start the cursor on the agent's `presenceUpserted`, then start the change's arrival when the cursor lands or 80 ms after the `patch` arrives, whichever is first.
  - A dev page `motion/dev/MotionLab.tsx` showing each helper, plus a frame-time probe (`motion/probe.ts`) that records dropped frames with `requestAnimationFrame` for use in Wave 2 and 3 tests.
  - Only transform and opacity animate on the hot path; no layout thrash; animations never block input.
- **Acceptance tests:** unit tests that every helper returns the reduced-motion variant when the media query is set; `useCursorSpring` reaches its target within 300 ms without overshoot in a simulated clock test; `sequenceAgentWrite` starts the change's arrival no later than 80 ms after the patch and never before the presence update in a simulated clock test; the probe reports zero dropped frames for an idle page in a test.
- **Mac Mini commands:** **S**, then `cd apps/editor && bunx vitest run src/motion`.
- **Done when:** tests pass and the shell (W1-09) or W2-02 imports `motion/motion.css` once both are merged.

### W1-12 Library, tokens and assets UI

- **Goal:** people browse, insert and author components, and manage variables, tokens, modes and assets from the left panel and a library editor.
- **Owns:** `apps/editor/src/features/library/**`, `features/tokens/**`, `features/assets/**`.
- **Contracts:** `library`, `ops` (variable, collection, mode, component and asset ops), `write` (`dryRun` and `DryRunReport`), `props`.
- **Scope:**
  - Library panel: search, component list with variants, drag onto an artboard (emits an `insertNodes` op for a linked instance through a callback), locate definition.
  - Component authoring: definition editor in isolation with a specimen grid (sizes, states, content extremes, modes); preview affected instances before publishing; warn that changing a required property or removing a variant needs a migration.
  - Tokens: collections and groups, modes as columns, typed editors (color, dimension with unit, number, string, boolean, type styles and shadows with fields that can reference tokens), alias picker filtered by type, the binding chain (primitive `indigo.600` to semantic `action.primary` to component `button.primary.fill` to instance), operations (create, rename, duplicate, alias, bind, unbind, search usages, replace, delete), validation errors showing the offending path, and an impact preview from the dry-run report (dependents, instance counts, affected artboards by mode) before applying once.
  - Assets: list, upload, fonts with restricted or missing flags and their fallback.
  - Smooth motion on section expand and collapse, list reorder and drawer open.
- **Acceptance tests (spec):** with fixture data, editing the Dark value of `action.primary` shows the impact preview with dependents and instance counts before apply; renaming a token keeps its ID and flags the changed CSS name; deleting a referenced token without a replacement is blocked with the path shown.
- **Mac Mini commands:** **S**, then `cd apps/editor && bunx vitest run src/features/library src/features/tokens src/features/assets`.
- **Done when:** tests pass and every action has a keyboard route.

### W1-13 Inspector

- **Goal:** the right panel that follows the selection and edits exactly what is selected.
- **Owns:** `apps/editor/src/features/inspector/**`.
- **Contracts:** `props` (`PropKey`, `PropValue`, `PROPERTIES`), `model`, `library`, `ops` (`patchNode`, `setInstance`, `unbindProps`), `actor` (`Actor`).
- **Stand-ins:** Tailwind classes view uses `@delight/tailwind` once W1-05 merges; until then a local interface with fixture answers.
- **Scope:**
  - Frames: position, dimension, min and max, fixed, fit content, fill, flex, grid, gap, padding, alignment, wrapping, clipping, responsive breakpoint selector.
  - Appearance: fill, border, radius, opacity, shadow, image crop and fit; token pickers filtered by accepted type show the binding and its resolved value in the current mode.
  - Text: family, weight, size, line height, tracking, alignment, wrapping, named type styles.
  - Instances: variant, size, declared properties and slots, swap compatible, local change marked with Reset, reset all overrides, locate definition.
  - Tailwind view: class string for the node at the active breakpoint, edits both ways.
  - Attribution line: "Last edited by" from `Node.lastEditedBy`, drawn with the `renderActor` prop (the shared badge: two-word name, client mark and color; client, model and reasoning effort on hover or focus).
  - Edits are emitted as `patchNode` ops (instance changes as `setInstance`); a drag or typing session is one edit.
- **Acceptance tests (spec):** at narrow pane width (360 px panel) inspect an instance, change its variant and see only that instance's variant change, with no horizontal scroll; a token-bound fill shows `action.primary` and its Light and Dark resolved values; a local override shows Reset; a node last edited by the fixture Codex agent shows that agent through `renderActor`, and the fixture renderer's hover text includes its model and reasoning effort.
- **Mac Mini commands:** **S**, then `cd apps/editor && bunx vitest run src/features/inspector`.
- **Done when:** tests pass.

### W1-14 Pages, layers and search

- **Goal:** find and organize everything in a project quickly, even with 100,000 nodes.
- **Owns:** `apps/editor/src/features/pages/**`, `features/layers/**`, `features/search/**`.
- **Contracts:** `model`, `ops` (`createPage`, `renamePage`, `movePage`, `duplicatePage`, `deletePage`, `moveNodes`, `wrapNodes`, `patchNode`, `deleteNodes`, `duplicateNodes`), `link` (`DesignLink`), `actor`.
- **Scope:**
  - Pages: add, search, reorder, rename, duplicate, delete; deleting a populated page first lists the affected artboards and active editors.
  - Layers: virtualized tree; select, nest, reorder by drag, group, wrap, hide, lock, rename, copy, delete; expand only relevant branches; keyboard traversal (parent, child, siblings). On hover or focus, a row shows who last edited the layer (`Node.lastEditedBy`) through the `renderActor` prop, and a row changed by an agent in the last few seconds carries a brief tint in that agent's color.
  - Search across page names, artboards, layer names, text and components, each result showing page and artboard; results open a design link.
  - Smooth expand, collapse and reorder motion.
- **Acceptance tests (spec):** a fixture with 100,000 nodes scrolls the layer tree with fewer than 200 mounted rows; renaming a layer keeps the selection; deleting a page with artboards shows the list first; a layer last edited by the fixture Claude Code agent shows that agent through `renderActor` on focus.
- **Mac Mini commands:** **S**, then `cd apps/editor && bunx vitest run src/features/pages src/features/layers src/features/search`.
- **Done when:** tests pass.

### W1-15 Preview mode and artboard renderer

- **Goal:** test designs as working UI without leaving the canvas.
- **Owns:** `apps/editor/src/features/preview/**`.
- **Contracts:** `model`, `props`, `library`.
- **Scope:**
  - Render an artboard's nodes as real React with Tailwind classes and approved component sources, in an isolated surface (sandboxed iframe) that never moves the person's camera. If the canvas (W1-10) already exposes an artboard renderer, reuse it.
  - Edit mode intercepts the pointer to select; Preview lets people tab into forms, open dialogs, test focus return and disabled states. Preview state resets on exit; a deliberate control saves a preview state as an example.
  - Preview width (390 px, 1440 px or custom) never changes the saved width; per-artboard mode toggles (Light or Dark, Comfortable or Compact).
  - Smooth transition between Edit and Preview.
- **Acceptance tests (spec):** entering Preview and returning keeps the selection visible; a dialog opened in Preview returns focus to its trigger on close; previewing at 390 px leaves the artboard's saved width unchanged.
- **Mac Mini commands:** **S**, then `cd apps/editor && bunx vitest run src/features/preview`.
- **Done when:** tests pass.

### W1-16 Presence UI, agent cursors and actor badges

- **Goal:** people watch agents work and can tell them apart: a smooth cursor in the agent's color with its two-word name and a client mark (Codex, Claude Code, Claude and so on) under it, what it is doing, and the same badge everywhere an actor is shown.
- **Owns:** `apps/editor/src/features/presence/**` (including `features/presence/marks/**` and `ActorBadge`).
- **Contracts:** `sync` (`PresenceState`, `CursorTarget`, `Activity`, `presenceUpserted`, `presenceRemoved`, `Patch.cursor`), `actor` (`Actor`, `AgentInfo`, `ClientKind` and its labels).
- **Stand-ins:** the cursor layer takes a `resolveNodeBox(artboardId, nodeId)` function and a canvas-to-screen transform declared in its own `types.ts`, tested with fixture boxes; W2-02 wires them to the canvas (W1-10).
- **Scope:**
  - `ActorBadge`, exported from `features/presence/index.ts`: the actor's color, two-word display name and, for agents, a small client mark for `clientKind` (in-house glyphs with the label text from `ClientKind::label`: Codex, Claude Code, Claude, Cursor, VS Code, Gemini, Agent); on hover or focus a tooltip with client name and version, model and reasoning effort. Persons show their name and color with no client mark. Compact and full sizes, so history, issues, the inspector, layers and attribution can all use it.
  - Agent and person cursors drawn in canvas space, each an arrow in the actor's color with a label under it: the two-word name and client mark, and for a working agent the write's `label` in a second, smaller line. The cursor shows only when a real position exists; a `node` target resolves to the node's rendered box.
  - Smooth interpolation between presence updates (W1-11's `useCursorSpring` and `sequenceAgentWrite`, or local equivalents named the same until merged): the cursor starts travelling on the agent's `presenceUpserted`, which arrives before the write's `patch`, and lands on the node it is writing.
  - Two or more agents in one artboard: labels never overlap illegibly (they stack or offset), each keeps its own color and mark, and keyboard focus can move between them.
  - Activity indicator on the artboard being edited (name, mark and activity, for example "Amber Falcon · Codex · writing").
  - Presence list in the top-bar slot: every actor's badge, with client, model and reasoning effort on hover or focus.
  - Follow agent: keeps its work in view; any manual pan, zoom or selection ends following at once. The person's viewport is never moved otherwise.
- **Acceptance tests (spec and Kuru's asks):** with a scripted presence feed, the cursor reaches each new target without jumps; for a scripted write, the cursor starts moving on the presence update before the patch is applied; two agents on one artboard, `Amber Falcon` (`codex`, `gpt-6.3-astra`, `high`) and `Cobalt Heron` (`claudeCode`, `claude-sonnet-4-5`, `medium`), show different colors, their own names and the Codex and Claude Code marks, and hovering each shows its model and reasoning effort; a person's cursor has no client mark; follow ends on manual pan; presence disappears on `presenceRemoved`; reduced motion swaps travel for a fade.
- **Mac Mini commands:** **S**, then `cd apps/editor && bunx vitest run src/features/presence`.
- **Done when:** tests pass.

### W1-17 Lint rules and shadcn lint adapter

- **Goal:** one issue list for people and agents, from Delight's own rules and the official shadcn lint, with honest status when a checker cannot run.
- **Owns:** `crates/lint/**` (new crate `delight-lint`).
- **Contracts:** `issues` (`Issue`, `IssueSource`, `Severity`, `IssueStatus`, `SuggestedFix`, `Policy`, `RULES`), `write` (`CheckStatus`), `model`, `props`, `library`, `ops` (safe fixes), `actor`, `error`.
- **Scope:**
  - Delight rules on changed nodes: `no-restyle`, `no-raw-colors`, `no-arbitrary-values`, `no-inline-styles`, `no-unknown-classes`, `require-static-classes`, duplicate controls, detached values, reuse rules; layout utilities such as `w-full` allowed; definition authors and page authors judged by different permissions.
  - Findings are `Issue` records: source, rule, severity, status, project, page, artboard, node, revision, `changeAuthor` (the actor whose change produced it, so the editor can show that agent's badge), `reportedBy`, preview `conditions` and `suggestions` (`SuggestedFix` with ops); safe fixes as ops; several matching fixes offered as alternatives; never guess primary against informational blue.
  - Group a shared root cause once with its affected instances; discard stale results; reopen exceptions invalidated by edits.
  - shadcn lint adapter: run the official `@shadcn/lint` on generated TSX through a configured Node or Bun runner with a pinned toolchain, map source spans to node IDs, bind findings to the source hash and revision; with no trusted runner, report the `shadcn` check as `CheckStatus` `unavailable` with reason `lint_runner_missing` (`lint_unavailable` where an error is needed).
- **Acceptance tests (spec):** `<Button className="bg-blue-600 rounded-full p-[18px]">` yields findings with the fix `<Button variant="primary" size="lg">` when that variant exists, and alternatives when several fit; with the runner disabled, the shadcn check reports `unavailable`, never `passed`.
- **Mac Mini commands:** **S**, then `cargo test -p delight-lint`.
- **Done when:** tests pass, including one with the real runner if Bun is present.

### W1-18 Checkpoints and history logic

- **Goal:** named versions that stay true forever, plus compare, restore and recover.
- **Owns:** `crates/history/**` (new crate `delight-history`).
- **Contracts:** `history` (`HistoryEntry`, `Checkpoint`, `VersionRef`, `Comparison`, `RestorePlan`, `RecoverMode`), `model`, `library`, `actor`, `write`.
- **Stand-ins:** a `SnapshotStore` trait (W1-02 implements it later) with an in-memory version.
- **Scope:**
  - Create checkpoints (`Checkpoint`: name, time, `author` as the full `Actor` at the time, note, changed artboards, `automatic`, `bytes`) as immutable manifests of page order, geometry, nodes, definitions, variables, modes, assets, rules and exceptions; list; read-only preview; delete with reclaimable bytes.
  - Compare two states: changed artboards and changed definitions.
  - Restore plan (`RestorePlan`): affected artboards, `activeEditors`, `expectedGeneration`; restoring saves an automatic checkpoint of the outgoing state and advances the generation; history stays linear.
  - Recover one idea: copy one historical artboard into the current page; list differing bindings; `useCurrentLibrary`, or `preserveAppearance` by importing missing or changed dependencies under distinct IDs (listed first); never overwrite the live library.
  - Activity log and attribution queries: `HistoryEntry` records (each with the `Actor` as it was when it wrote, so the client kind, model and reasoning effort stay true after the agent redeclares) by actor, client kind, artboard and operation; who last changed a node or property.
- **Acceptance tests (spec integrity test):** save a light and dark billing flow; change the shared font, the primary token and the Button shape, and remove an image; the checkpoint still resolves the original font, both modes, the original Button and the image (after a simulated restart of the in-memory store). A checkpoint saved by an agent keeps that agent's name, client kind, model and reasoning effort as its author after the agent redeclares a different model.
- **Mac Mini commands:** **S**, then `cargo test -p delight-history`.
- **Done when:** tests pass.

### W1-19 React export

- **Goal:** hand a developer static, accessible React and Tailwind that builds in a clean app.
- **Owns:** `crates/export/**` (new crate `delight-export`), `fixtures/export-app/**`.
- **Contracts:** `mcp` (`ExportInput`, `ExportKind`, `ExportOutput`, `ExportFile`, `ExportManifest`), `model`, `props`, `library`, `issues`.
- **Scope:**
  - Layer or component to typed TSX with props, slots, imports and tokens; artboard to responsive React and Tailwind with linked definitions, assets, a dependency list and source-to-node references.
  - Semantic elements, native keyboard behaviour, accessible names, responsive classes; omit canvas coordinates, editor metadata and unused components.
  - Name the checkpoint, component sources, bindings and unresolved checks; return open issues and states that need real app logic.
  - Existing codebase: match components by source identity and contract, reuse the import path, show variant mismatches first. New codebase: each definition once, dependencies, theme, assets, and a setup manifest (versions, aliases, missing fonts, unverified behaviours).
  - `fixtures/export-app`: a clean Vite, React and Tailwind v4 app the export is copied into and built.
- **Acceptance tests (spec):** export the fixture Billing artboard, copy it into `fixtures/export-app`, and `bun run build` succeeds; the output contains no canvas coordinates; every exported node carries a source-to-node reference in the manifest.
- **Mac Mini commands:** **S**, then `cargo test -p delight-export` and `cd fixtures/export-app && bun install && bun run build`.
- **Done when:** the fixture build passes.

### W1-20 Starter library

- **Goal:** a blank project works offline with a versioned shadcn/ui starter set on Base UI and a default token set.
- **Owns:** `crates/starter/**` (new crate `delight-starter`; data under `crates/starter/data/`).
- **Contracts:** `library`, `props`.
- **Scope:**
  - Component definitions for Button, Input, Label, Textarea, Select, Checkbox, Radio Group, Switch, Card, Dialog, Dropdown Menu, Tabs, Tooltip, Badge, Avatar, Separator and Table: pinned source version, Base UI foundation, typed properties with defaults, CVA variants with complete static class strings, slots and states.
  - Tokens: primitives, shadcn semantic tokens (background, foreground, primary, primary-foreground, secondary, muted, accent, destructive, border, input, ring, radius) with Light and Dark modes, and a density collection (Comfortable, Compact).
  - Embedded in the binary; opening a project never fetches a replacement; metadata for later registry review against the pinned version.
- **Acceptance tests:** every definition validates against the contracts; every class string is static; paired foregrounds reach 4.5:1 contrast in both modes.
- **Mac Mini commands:** **S**, then `cargo test -p delight-starter`.
- **Done when:** tests pass.

## 4. Wave 2: wiring the parts together

Wave 2 is 12 PRs; each starts when the Wave 1 PRs it lists have merged, and W2-01 (the vertical slice) goes first because most others plug into it.

| PR    | Title                                     | Owns                                                                                                                                               | Depends on                        |
| ----- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| W2-01 | Vertical slice: runtime wiring            | `crates/runtime/**`, `crates/agent-sim/**`, `apps/server/src/app/**` and `apps/server/src/main.rs` until it merges                                 | W1-01 to W1-07, W1-18, W1-20      |
| W2-02 | Editor live data and links                | `apps/editor/src/data/**`, `apps/editor/src/routes/**`, `e2e/playwright.config.ts`, `e2e/support/**`, `e2e/live-data/**`                           | W1-08 to W1-16, W2-01             |
| W2-03 | Issues panel and lifecycle                | `crates/issues/**`, `apps/editor/src/features/issues/**`, `e2e/issues/**`, `apps/server/src/app/issues.rs`                                         | W1-17, W2-01, W2-02               |
| W2-04 | Rendered checks and screenshots           | `crates/render/**`, `apps/editor/src/features/render-worker/**`, `e2e/render/**`, `apps/server/src/app/render.rs`                                  | W1-15, W2-01, W2-02               |
| W2-05 | Compare, restore and recover UI           | `apps/editor/src/features/history/**`, `e2e/history/**`, `apps/server/src/app/history.rs`                                                          | W1-18, W2-01, W2-02               |
| W2-06 | Undo and redo per actor                   | `crates/undo/**`, `apps/editor/src/features/undo/**`, `apps/server/src/app/undo.rs`                                                                | W1-03, W2-01, W2-02               |
| W2-07 | Remote access, sign-in and permissions    | `crates/auth/**`, `apps/server/src/app/auth.rs`                                                                                                    | W2-01                             |
| W2-08 | Single binary, container and start screen | `apps/server/src/cli/**`, `apps/server/build.rs`, `packaging/**`, `apps/editor/src/features/start/**`, additive lines in `apps/server/src/main.rs` | W2-01, W2-02                      |
| W2-09 | Design system and token export            | `crates/export/src/design_system/**`, one additive line in `crates/export/src/lib.rs`                                                              | W1-19, W1-20                      |
| W2-10 | Agent browser pane and phone layouts      | `apps/editor/src/shell/**`, `e2e/layouts/**`                                                                                                       | W1-09, W2-02                      |
| W2-11 | Agents at work: motion on the canvas      | `packages/canvas/**`, `apps/editor/src/features/presence/**`, `apps/editor/src/features/agent-activity/**`, `e2e/agents-at-work/**`                | W1-10, W1-11, W1-16, W2-01, W2-02 |
| W2-12 | Attribution view                          | `apps/editor/src/features/attribution/**`, `e2e/attribution/**`, `apps/server/src/app/attribution.rs`                                              | W1-18, W2-01, W2-02               |

Rules for every Wave 2 PR:

- Server wiring: W2-01 owns `apps/server/src/app/**` and `apps/server/src/main.rs` until it merges, and every other Wave 2 PR that touches the server starts after it. From then on `apps/server/src/app/mod.rs` and `apps/server/src/main.rs` are shared files (additive one-line registrations only), and each later Wave 2 PR owns only its own `apps/server/src/app/<name>.rs` as listed above.
- Showing actors: every Wave 2 surface that shows who did something (history, checkpoints, issues, inspector, layers, attribution, presence) uses W1-16's `ActorBadge`, so a Codex agent and a Claude agent are told apart the same way everywhere.
- Browser tests use Playwright with the config from W2-02 (`bunx playwright install chromium` once on the Mac Mini). Each PR keeps its specs in its own `e2e/<name>/` folder.
- A seeded Atom project and a scriptable MCP agent come from W2-01: `cargo run -p delight-runtime --example seed_atom -- <dir>` and `cargo run -p delight-agent-sim -- <script>`.
- Motion uses W1-11's tokens and helpers, and every PR that adds motion records frame times with W1-11's probe.

Shared server start used by Wave 2 and 3 entries, referred to as **RUN**:

```sh
export DELIGHT_DIR=$(mktemp -d)
cargo run -p delight-runtime --example seed_atom -- "$DELIGHT_DIR"
cargo build --release -p delight-server
./target/release/delight --project-dir "$DELIGHT_DIR" &   # option name as W1-01 defines it
sleep 2 && curl -sf http://127.0.0.1:7410/health
```

### W2-01 Vertical slice: runtime wiring

- **Goal:** the spec's vertical slice works end to end: one external agent adds a linked Button to a real artboard, a person changes its token while watching, both see the same revision, the browser closes, the agent keeps editing, the server restarts, and the full earlier version is recovered.
- **Owns:** `crates/runtime/**` (new crate `delight-runtime`: implements the store-backed `DocumentRead`, `Backend`, `SnapshotSource` and `SnapshotStore` traits; maps TSX drafts to properties through W1-05), `crates/agent-sim/**` (a scriptable MCP client and load generator), `apps/server/src/app/**` and `apps/server/src/main.rs` (shared after it merges).
- **Contracts:** all.
- **Scope:** per-project write queue from W1-03 committing through W1-02 and publishing through W1-07; `/mcp` handlers from W1-06 behind W1-01's transport; `/ws` from W1-07; agent identity: `context` requires the `agent` declaration, `clientKind` comes from the declaration or `ClientKind::from_client_name(clientInfo.name)`, and the resulting `Actor` is stamped on writes (`WriteResult.actorId`, `Patch.actorId`, node and artboard `lastEditedBy`), history entries, checkpoints, issues and presence; on every commit the runtime publishes the agent's `presenceUpserted` (cursor on the first created or changed node, `activity: "writing"`, the write's `label`) before the write's `patch`, which carries the same `cursor`; `seed_atom` example (Atom project with Profile and settings artboards, the W1-20 starter library and tokens); `agent-sim` running scripted tool calls, each scripted agent with its own `clientInfo` name and version and a declared model and reasoning effort.
- **Acceptance tests (spec):**
  - Vertical slice as above, asserted by a Rust integration test using `agent-sim` and a WebSocket test client.
  - Disconnect after committing an insert, retry, race two edits on that node, reopen: one inserted node, exactly one accepted change, a recoverable explanation for the other actor.
  - Move Billing to a new page during another agent's edit to Profile: the Billing link still opens Billing; a duplicate keeps the Button reference while labels change independently.
  - A write before `context` is refused with `agent_identity_required`; the committed write and the presence event both carry the agent's model and reasoning effort.
  - Two `agent-sim` agents write to Billing at the same time, one connecting as `codex-mcp-client` and declaring no `clientKind`, the other as `claude-code`: their presence states and history entries carry `clientKind` `codex` and `claudeCode`, different two-word names and colors, and the declared models and efforts; a WebSocket test client receives each agent's `presenceUpserted` before that write's `patch`.
  - Stage 1 exit: a 5-minute profile with six writers on one project, reporting write ack p50, p95 and p99 (labelled as a short check, not the performance gate).
- **Mac Mini commands:** **S**, then `cargo test -p delight-runtime -- --nocapture`, then **RUN** and `cargo run -p delight-agent-sim -- crates/agent-sim/scripts/six-writers-5min.toml`.
- **Done when:** all pass and the profile numbers are in the PR.

### W2-02 Editor live data and links

- **Goal:** the editor shows and edits the live project.
- **Owns:** `apps/editor/src/data/**`, `apps/editor/src/routes/**`, `e2e/playwright.config.ts`, `e2e/support/**`, `e2e/live-data/**`.
- **Contracts:** `sync`, `write`, `link`, `model`, `actor`.
- **Scope:** connect `@delight/sync-client` to canvas, pages, layers, inspector, library, preview and presence; mount the features in the shell's slots; keep an actor directory from presence, history and `welcome`, and pass W1-16's `ActorBadge` as `renderActor` to the inspector, layers and other features; give presence the canvas's node boxes and transform; send canvas and inspector edits as writes; subscribe to page outlines, the library and only the artboards that need detail; design links for project, page, artboard and selection (open, locate and fit in view; a deleted item opens the nearest surviving parent with an explanation); disconnected state (unsaved marker, pause shared mutations, warn on close); import `motion/motion.css`.
- **Acceptance tests (spec):** commit-to-paint p95 under 100 ms locally (agent write to painted change, measured with the frame probe over 200 writes); a link to a deleted node opens its parent with an explanation; killing the server while typing keeps the input marked unsaved and reconciles after restart.
- **Mac Mini commands:** **S**, then **RUN**, then `bunx playwright test e2e/live-data`.
- **Done when:** tests pass and the measured p95 is in the PR.

### W2-03 Issues panel and lifecycle

- **Goal:** one issue list for people and agents, traced to elements and the conditions that produced them.
- **Owns:** `crates/issues/**`, `apps/editor/src/features/issues/**`, `e2e/issues/**`, plus `apps/server/src/app/issues.rs`.
- **Contracts:** `issues`, `write` (`CheckStatus`), `mcp` (`LintInput`, `LintOutput`, `IssueFilter`), `sync` (`issues` subscription, `issueUpserted`, `issueRemoved`), `actor`.
- **Scope:** lifecycle (`open`, `resolved`, `excepted` with scope, reason and actor, `stale`); revalidate after edits, reopen invalidated exceptions, discard stale results, group a shared root cause once; filters by page, artboard, component, rule, severity, status and agent (`IssueFilter.actorId`); each finding shows its `changeAuthor` with the `ActorBadge` (name, client mark, color; client, model and effort on hover); actions: preview and apply a safe fix, send a reference to an agent, record an exception; only maintainers change policy; clicking a finding reveals the element and its preview conditions (width, mode, state); Guided mode saves valid edits at once and attaches slower results to that revision, with pending, unavailable and superseded checks visible; an agent can fetch only unresolved issues for its own work.
- **Acceptance tests (spec, stage 3 exit):** fix a real violation in the canvas and another through MCP; both disappear after revalidation; an exception reopens when an edit invalidates it; a finding on a change by a Codex agent shows that agent's name and Codex mark, and filtering by that agent shows only its findings.
- **Mac Mini commands:** **S**, then `cargo test -p delight-issues`, **RUN**, `bunx playwright test e2e/issues`.

### W2-04 Rendered checks and screenshots

- **Goal:** honest visual checks: bounds, overflow, contrast and accessible semantics at chosen widths, modes and states.
- **Owns:** `crates/render/**`, `apps/editor/src/features/render-worker/**`, `e2e/render/**`, plus `apps/server/src/app/render.rs`.
- **Contracts:** `mcp` (`InspectInput`, `InspectCheck`, `InspectOutput`, `RenderResult`, `LayoutBox`), `write` (`CheckSummary.visual`, `CheckStatus`, `CheckNotRun`), `issues`, `error` (`render_unavailable`).
- **Scope:** a render queue that uses a connected viewer's trusted preview first, else a bounded headless Chromium job over CDP (path from `DELIGHT_CHROMIUM`; off by default on the small host), else a `RenderResult` and `CheckSummary.visual` with `status: "unavailable"` and reason `render_unavailable` (never a pass); each render records revision, viewport, font set, mode and state; runs in an isolated surface that never moves the person's camera; dedupe, cancel superseded jobs, shut an idle renderer; axe-core, overflow and contrast checks; PNG screenshots for `inspect` and visual review export.
- **Acceptance tests (spec):** at 390 px a long invoice number overflows and is reported against its node; after fixing wrapping and rerunning, the finding clears; with no viewer and Chromium disabled, `inspect` returns renders with `status: "unavailable"` and reason `render_unavailable`, and the write's `checks.visual` is `unavailable`, not `passed`; renders at 390 and 1440 px in Light and Dark each record their conditions.
- **Mac Mini commands:** **S**, then `cargo test -p delight-render`, **RUN** with `DELIGHT_CHROMIUM` set to Playwright's Chromium, `bunx playwright test e2e/render`.

### W2-05 Compare, restore and recover UI

- **Goal:** people save, compare and restore versions while agents keep working.
- **Owns:** `apps/editor/src/features/history/**`, `e2e/history/**`, plus `apps/server/src/app/history.rs`.
- **Contracts:** `history` (`Checkpoint`, `VersionRef`, `Comparison`, `ArtboardChange`, `RestorePlan`, `RecoverMode`), `mcp` (`CheckpointInput`, `CheckpointAction`, `CheckpointOutput`), `sync` (`generationChanged`, `resyncRequired`), `error` (`stale_generation`), `actor`.
- **Scope:** autosave state (Saved, saving or a clear failure); version list (name, time, author shown with the `ActorBadge`: two-word name, client mark and color, with client, model and reasoning effort on hover; note, preview, changed artboards); read-only historical preview with a way back while others keep editing; side-by-side compare at matched width and mode with changed definitions listed; restore with scope and impact confirmation from `planRestore` (`RestorePlan.activeEditors` shown as badges, `affectedArtboards`), confirmed by passing `expectedGeneration`; recover one idea with Use current library (`useCurrentLibrary`) or Preserve appearance (`preserveAppearance`); smooth transitions between current and historical views.
- **Acceptance tests (spec, stage 3 exit):** "Save this as Billing approved. Then try a compact layout, keep the old version and let me compare them" works through MCP and in the UI; restoring an old design while newer agents are connected refreshes connected views (`generationChanged`) and gives the old agents `stale_generation`; a checkpoint made by a Codex agent shows its two-word name, Codex mark, model and reasoning effort in the version list, and the restore confirmation lists both connected agents by name and client mark.
- **Mac Mini commands:** **S**, then **RUN**, `bunx playwright test e2e/history`.

### W2-06 Undo and redo per actor

- **Goal:** undo and redo that only ever touch the actor's own edits.
- **Owns:** `crates/undo/**`, `apps/editor/src/features/undo/**`, plus `apps/server/src/app/undo.rs`.
- **Contracts:** `mcp` (`HistoryInput` with `action` `undo` or `redo`, `HistoryOutput.nextUndo` and `nextRedo`), `history` (`HistoryEntry.undoable`), `write` (`WriteResult`), `error` (`conflict`), `actor`.
- **Scope:** a drag or typing session is one undo step; bounded per session; shows the next eligible action and its author (with the `ActorBadge`); stops with an explanation at a conflicting newer change by someone else; undo after a page delete is possible when no conflicting edits exist.
- **Acceptance tests (spec):** an agent edits a node after the person; the person's undo skips the agent's change and stops with an explanation when the same property was changed later.
- **Mac Mini commands:** **S**, then `cargo test -p delight-undo`, `cd apps/editor && bunx vitest run src/features/undo`.

### W2-07 Remote access, sign-in and permissions

- **Goal:** host Delight on a server safely.
- **Owns:** `crates/auth/**`, plus `apps/server/src/app/auth.rs`.
- **Contracts:** `error` (`unauthorized`, `permission_denied`, `payload_too_large`, `invalid_request`), `link`, `sync` (`hello`), `actor`.
- **Scope:** loopback by default; a local pairing credential for agents on a Mac; remote access only when explicitly enabled, behind HTTPS; authenticated browser sessions; scoped, revocable agent credentials (a credential never sets the agent's identity: model, effort and `clientKind` still come from `context`); permissions on reads, writes, subscriptions, exports, inspection and restore; origin, credential, ownership, input size, archive, asset and path validation; access links carry stable IDs and never grant access by themselves.
- **Acceptance tests (spec, stage 4 exit, access boundaries):** an agent credential without restore permission gets `permission_denied` on restore; a revoked credential gets `unauthorized` on its next call; a cross-origin WebSocket is refused; a link opened without a session asks for sign-in.
- **Mac Mini commands:** **S**, then `cargo test -p delight-auth`.

### W2-08 Single binary, container and start screen

- **Goal:** one executable (and one container image) that runs Delight with no Node, Bun, external database or cloud account.
- **Owns:** `apps/server/src/cli/**`, `apps/server/build.rs`, `packaging/**` (Dockerfile and image scripts), `apps/editor/src/features/start/**`, plus additive lines in `apps/server/src/main.rs` (shared after W2-01 merges).
- **Contracts:** `mcp` (`ProjectInput`, `ProjectAction`, `ProjectOutput`, `ProjectSummary`), `error` (`newer_format`, `not_found`, `integrity_failed`, `disk_full`).
- **Scope:** the compiled editor embedded; CLI to choose the project directory and print the viewer and MCP addresses; container with a persistent project directory; start screen with recent authorized files, New, Open, Locate for a missing file, and a compatibility message for a newer format (`newer_format`) before any write; project create, open, rename, duplicate, export copy and close; resource controls (cache caps across projects, idle project eviction, headless rendering off by default on the small host).
- **Acceptance tests (spec, stage 4 exit):** copy a project file to a fresh directory, start the binary with networking off and `PATH` stripped of Node and Bun, reopen and edit it; the container image starts with `--memory=1g --cpus=1`.
- **Mac Mini commands:** **S**, then `cargo build --release -p delight-server`, `env -i HOME=$HOME ./target/release/delight --project-dir <copy>`, and `docker build -f packaging/Dockerfile -t delight:test .` if a container runtime is installed (report if not).

### W2-09 Design system and token export

- **Goal:** export the design system so code can use it.
- **Owns:** `crates/export/src/design_system/**`, plus one additive line in `crates/export/src/lib.rs`.
- **Contracts:** `mcp` (`ExportInput` with `kind: "designSystem"`, `ExportOutput`, `ExportFile`, `ExportManifest`), `model` (collections, modes, variables, components).
- **Scope:** CSS variables per mode, Tailwind theme mappings, component source, CVA variants, lint contracts, and structured token data in DTCG 2025.10 format with unsupported fields and lossy conversions reported.
- **Acceptance tests:** the export of the seeded project yields `--primary` in Light and Dark blocks, a Tailwind theme the fixture app builds with, and a DTCG file that lists every lossy conversion.
- **Mac Mini commands:** **S**, then `cargo test -p delight-export design_system`.

### W2-10 Agent browser pane and phone layouts

- **Goal:** Delight works inside an agent's browser pane and on a phone.
- **Owns:** `apps/editor/src/shell/**`, `e2e/layouts/**`.
- **Contracts:** `link` (copy selection reference), `sync` (`PresenceState.following`), `actor`.
- **Scope (spec tabs):** agent browser pane: artboard and selection stay visible; both panels collapse into drawers, one open at a time; Fit compensates for the drawer; selection and zoom survive resizing the host pane; copy selection reference, open Issues, follow an agent and switch Edit and Preview without a second window. Phone: open a link, pan, pinch zoom, review an artboard, change preview modes, read findings, compare versions, details in a bottom sheet. Drawers and sheets move smoothly.
- **Acceptance tests (spec):** at 480 px and at a 390 px phone viewport: inspect an instance, change its variant, enter Preview and return; the selection stays visible, there is no horizontal page scroll, and every action has a keyboard route.
- **Mac Mini commands:** **S**, then **RUN**, `bunx playwright test e2e/layouts`.

### W2-11 Agents at work: motion on the canvas

- **Goal:** people see agents working: the agent's cursor travels to its work, elements arrive and move smoothly, and nothing jumps.
- **Owns:** `packages/canvas/**`, `apps/editor/src/features/presence/**`, `apps/editor/src/features/agent-activity/**`, `e2e/agents-at-work/**`.
- **Contracts:** `sync` (`presenceUpserted`, `presenceRemoved`, `patch` with `cursor` and `actorId`, `PresenceState`, `CursorTarget`, `Activity`), `actor` (`Actor`, `AgentInfo`, `ClientKind`).
- **Scope:** the sync rule from cross-cutting requirement 1 made visible: the runtime sends the agent's `presenceUpserted` (node cursor, `activity: "writing"`, label) before the write's `patch`, so the cursor starts gliding on `presenceUpserted` and the change animates when the cursor lands or 80 ms after the patch arrives, whichever comes first, using W1-11's `sequenceAgentWrite`; the cursor shows the `ActorBadge` under it (two-word name, client mark, color, label line), with client, model and reasoning effort on hover; inserted nodes arrive, moved nodes glide, deleted nodes fade; a multi-op batch arrives as coherent steps rather than flicker; the artboard shows the agent's activity ("Amber Falcon · Codex · writing"); follow mode keeps its work in view and ends on any manual pan, zoom or selection; the person's viewport otherwise stays where they left it; several agents at once stay smooth, and two agents working in one artboard keep their labels apart and stay distinguishable by name, client mark and color; reduced motion swaps travel for fades.
- **Acceptance tests:** with `agent-sim` running 6 agents building Billing, the frame probe on the Mac Mini shows a median of at least 58 fps and under 1% dropped frames; each cursor shows its two-word name; the viewport is unchanged when not following; commit-to-paint p95 stays under 100 ms with animation on.
  - A Codex agent (`codex-mcp-client`) and a Claude Code agent (`claude-code`) edit the same artboard at once: each cursor shows its own name, client mark (Codex or Claude Code) and color, and hovering each shows its model and reasoning effort.
  - The frame trace for one agent write shows the cursor moving on `presenceUpserted` before the first frame that shows the change, and that frame comes no later than 80 ms after the patch arrived.
- **Mac Mini commands:** **S**, then `bunx turbo run lint typecheck test --filter=@delight/canvas --filter=@delight/editor`, then **RUN**, `bunx playwright test e2e/agents-at-work` (headed, on the Mac Mini's display, so frame times are real).

### W2-12 Attribution view

- **Goal:** answer, for any change or node, which agent made it, with which client, model and reasoning effort.
- **Owns:** `apps/editor/src/features/attribution/**`, `e2e/attribution/**`, plus `apps/server/src/app/attribution.rs`.
- **Contracts:** `history` (`HistoryEntry` with `actor` as it was), `mcp` (`HistoryInput.actorId`, `HistoryOutput`), `model` (`lastEditedBy`, `lastEditedRevision`), `actor` (`Actor`, `AgentInfo`, `ClientInfo`, `ClientKind`).
- **Scope:** an activity feed of changes, each with the `ActorBadge` (two-word name, client mark, color) and the client name and version, model, reasoning effort, time, artboard and a one-line summary; a per-node popover with its change history; filters for the feed by agent and by client kind (the Issues panel's own agent filter is W2-03's); a highlight in the agent's color of everything it touched, drawn as an overlay from this folder using the node boxes W2-02 passes down, so nothing in `packages/canvas/**` (owned by W2-11) changes; checkpoints appear in the feed with their authors shown the same way; the same data over MCP `history`.
- **Acceptance tests:** two `agent-sim` agents from different clients (`codex-mcp-client` with `gpt-6.3-astra` high, `claude-code` with `claude-sonnet-4-5` medium) edit Billing; the feed shows each with its own name, client mark, client name and version, model and effort; selecting a node shows the right agent, model and effort; filtering by one agent, or by client kind Codex, shows only its changes; the attribution survives a server restart; MCP `history` with `actorId` returns the same entries.
- **Mac Mini commands:** **S**, then **RUN**, `bunx playwright test e2e/attribution`.

## 5. Wave 3: proving the spec

Wave 3 is 6 PRs that start once W2-01 and W2-02 have merged; they test the whole product against the spec, and fixes they find go into small separate `fix:` PRs against the owning code.

| PR    | Title                                            | Owns                                                  | Depends on                    |
| ----- | ------------------------------------------------ | ----------------------------------------------------- | ----------------------------- |
| W3-01 | Spec acceptance tests end to end                 | `e2e/acceptance/**`                                   | W2-01 to W2-12 as each merges |
| W3-02 | Load harness and short load checks               | `perf/load/**`, `crates/agent-sim/src/trace/**`       | W2-01, W2-08                  |
| W3-03 | 100,000-node canvas and dense artboard           | `perf/browser/**`                                     | W2-02, W2-11                  |
| W3-04 | Accessibility pass                               | `e2e/a11y/**` (fixes go in separate `fix(a11y):` PRs) | W2-02, W2-10                  |
| W3-05 | Failure drills                                   | `perf/drills/**`                                      | W2-01, W2-05, W2-08           |
| W3-06 | Agent evaluation with the billing reference task | `eval/**`                                             | W2-01 to W2-05, W2-12         |

Results from W3-02, W3-03 and W3-05 are written to `perf-results/<date>-<run>/` with a `summary.md` that names the hardware (chip, memory, disk, OS), the dataset, the expanded instance count, the configuration and the exact build (git SHA).

### W3-01 Spec acceptance tests end to end

- **Goal:** every acceptance test in the spec runs as one automated suite against the real binary.
- **Owns:** `e2e/acceptance/**`.
- **Contracts:** all, through MCP (`agent-sim`) and the browser (Playwright).
- **Scope (one spec file each, using Playwright for the person and `agent-sim` for agents):**
  1. Model: move Billing to a new page during another agent's edit to Profile; the link still opens Billing; a duplicate keeps the Button reference while labels change independently.
  2. Editor: at narrow pane width, inspect an instance, change its variant, enter Preview and return; selection visible, no horizontal page scroll, keyboard route for every action.
  3. Tokens: change the Dark primary, rename the backing token, inspect both modes and a saved checkpoint; dark buttons change, light buttons hold, overrides survive, history is unchanged.
  4. Components: insert a Button manually and through MCP; one definition; a new shared radius reaches both; a text change on one leaves its sibling.
  5. Collaboration: disconnect after committing an insert, retry, race two edits on that node, reopen; one inserted node, exactly one accepted change, a recoverable explanation for the other actor.
  6. History integrity: save a light and dark billing flow, change the shared font, the primary token and the Button shape, remove an image; the checkpoint still resolves the originals after a restart.
  7. Vertical slice (from W2-01) through the real editor.
  8. Stage exits: build Billing manually and through an agent with the same components, change the definition once, check both; fix a real violation in the canvas and through MCP; restore an old design while newer agents are connected; move the file to a clean directory, reopen offline, verify access boundaries, build the exported example.
  9. Handoff: export Billing, build it in `fixtures/export-app`, exercise its form, compare 390 and 1440 px in Light and Dark, run the same lint rules, trace a finding back to its node.
  10. Release decision: a team designs a screen, proves which library decisions it uses, reopens an older version on a second instance (a second server on another port and directory standing in for a second machine) and continues with another agent.
  11. Telling agents apart: a Codex agent (`codex-mcp-client`, no `clientKind` declared) and a Claude Code agent (`claude-code`) work in the same artboard at once; each cursor shows its own two-word name, client mark and color; hovering each shows its model and reasoning effort; the history, the checkpoint list, the Issues panel, the inspector and the layer row's last editor show the same name and mark for each change.
- **Acceptance tests:** the eleven scenarios above, each one Playwright spec that passes on the Mac Mini against the release binary.
- **Blockers that fail the suite outright:** a lost acknowledged edit, a broken historical dependency, an unperformed check reported as passed.
- **Mac Mini commands:** **S**, then **RUN**, `bunx playwright test e2e/acceptance --reporter=list`.
- **Done when:** all eleven pass on the Mac Mini, or each failure has a linked `fix:` PR.

### W3-02 Load harness and short load checks

- **Goal:** the tooling that measures write latency, integrity and memory under the spec's synthetic trace, proven with short load checks; the long runs in section 6 reuse it later with no code change.
- **Owns:** `perf/load/**`, `crates/agent-sim/src/trace/**`.
- **Contracts:** `mcp` (`tools()`, `WriteRequest`, `WriteResult`, `CheckpointInput`), `write` (`OperationId`), `sync` (`Patch`), `error` (`queue_full`, `rate_limited`).
- **Scope:** the synthetic trace in section 6 in `agent-sim`; `perf/load/run.sh <profile> --warmup <minutes> --minutes <minutes> [--target <url>]` with the two profiles `small-server` and `mac-mini-stretch`; `small-server` starts the W2-08 image with `--memory=1g --cpus=1` when a container runtime is installed, else the release binary labelled "not resource-limited", and `--target` points it at a server that is already running; seeding 100,000 nodes per project; RSS and CPU sampled every 5 s; queue depth after each burst; an integrity check after every run, and again after a restart, that compares every acknowledged receipt with the stored state; `summary.md` under `perf-results/` with every measure in section 6. A run shorter than the profile's full length is labelled "SHORT CHECK: not a performance gate" and reports each target as "met in the short check" or "missed in the short check".
- **Acceptance tests:**
  - `perf/load/run.sh small-server --warmup 1 --minutes 5` and `perf/load/run.sh mac-mini-stretch --warmup 1 --minutes 5` each finish, the integrity check reports zero lost acknowledged writes and zero silent conflicts, and the summary reports write ack p50, p95 and p99 by operation type, RSS and queue drain against the section 6 targets, with the short-check label.
  - A unit test that drops one acknowledged receipt from the store makes the integrity check fail.
  - No acceptance test needs a long run; the 8-hour and 24-hour runs are section 6.
- **Mac Mini commands:** **S**, then `cargo test -p delight-agent-sim trace`, `perf/load/run.sh small-server --warmup 1 --minutes 5`, `perf/load/run.sh mac-mini-stretch --warmup 1 --minutes 5`, then `cat perf-results/*/summary.md`.
- **Done when:** both short checks pass their integrity checks and their summaries carry every measure and the short-check label.

### W3-03 100,000-node canvas and dense artboard

- **Goal:** the browser stays smooth at the spec's scale.
- **Owns:** `perf/browser/**`.
- **Contracts:** `model`, `sync` (`artboard` subscriptions, `patch`), `library` (one variable used by thousands of instances).
- **Scope:** a page with 100,000 nodes and a dense artboard; pan and zoom at 60 fps on the Mac Mini as the declared reference desktop; report frame times, initial interaction delay, mounted layers, tab memory and retained memory after repeated navigation; one token used by thousands of instances changed, recording database writes, subscription traffic and repaint time for the visible subset; one huge artboard must not make the canvas unusable.
- **Mac Mini commands:** **S**, then **RUN** with the 100,000-node seed, `bunx playwright test perf/browser --headed`.
- **Acceptance tests:** pan and zoom on the 100,000-node page and the dense artboard hold 60 fps on the Mac Mini (median frame time at most 16.7 ms); with one huge artboard, selection and pan still respond; the token change repaints only the visible subset and the summary reports its writes, traffic and repaint time. Each check runs in minutes as part of normal testing.
- **Done when:** the summary reports each measure against 60 fps, with traces attached.

### W3-04 Accessibility pass

- **Goal:** the editor and starter flows meet WCAG 2.2 AA.
- **Owns:** `e2e/a11y/**`.
- **Contracts:** `actor` (accessible names for actor badges and cursors).
- **Fixes:** what it finds go in separate small `fix(a11y):` PRs against the code that owns them, so no two Wave 3 PRs touch the same files.
- **Scope:** axe-core on every editor screen in Light and Dark; keyboard paths (tab order, activation, dialog dismissal, focus return), zoom to 200%, reduced motion honoured by every animation, visible focus, target sizes, names and labels; a written screen reader pass with VoiceOver on the Mac Mini recorded in `e2e/a11y/manual.md`. A clean issue list does not certify accessibility, so the manual notes are required.
- **Mac Mini commands:** **S**, then **RUN**, `bunx playwright test e2e/a11y`.
- **Acceptance tests:** zero axe violations at AA in both themes; every keyboard path above passes; every animation respects reduced motion; agent cursor labels and actor badges have accessible names that include the agent's name and client ("Amber Falcon, Codex").
- **Done when:** the tests pass (with linked `fix(a11y):` PRs merged) and the manual notes are complete.

### W3-05 Failure drills

- **Goal:** prove Delight keeps acknowledged work through crashes, full disks and stalled viewers.
- **Owns:** `perf/drills/**`.
- **Contracts:** `write` (`WriteResult`, `OperationId`, `replayed`), `sync` (`resyncRequired`), `error` (`disk_full`, `io`, `integrity_failed`).
- **Scope:** kill the runtime with `SIGKILL` mid-writes and reconcile receipts after restart (zero lost acknowledged writes); exhaust disk during a checkpoint and during an export using a small disk image (`hdiutil` on macOS), and confirm a clear error, kept pending input and an intact file; stall a viewer, reconnect, and compare its state with a fresh read; cold start against warm session timings.
- **Acceptance tests:** after `SIGKILL` and restart, every acknowledged receipt is in the stored state, and retrying an acknowledged `operationId` returns `replayed: true`; a full disk gives `disk_full`, keeps the pending input and leaves a file that reopens without `integrity_failed`; a stalled viewer that reconnects matches a fresh read; cold and warm start timings are reported. Each drill takes minutes and is part of normal testing.
- **Mac Mini commands:** **S**, then `perf/drills/run.sh all`.
- **Done when:** every drill passes and its summary is written.

### W3-06 Agent evaluation with the billing reference task

- **Goal:** a fresh agent with only a project link and an authorized connection builds the billing page well, judged by the spec's rubric.
- **Owns:** `eval/**` (the seeded Atom file, the task brief, the scoring sheet and results).
- **Contracts:** `mcp` (all 15 tools, as Codex sees them), `actor` (`AgentDeclaration`, `ClientKind`).
- **Scope:** the setup, run and scoring below, on both paths.
- **Setup on the Mac Mini, once `/mcp` works (after W2-01):** start Delight with **RUN**; install Delight's MCP into Codex, which the T3 Code session runs, so the same session can use it. In `~/.codex/config.toml`:

```toml
[mcp_servers.delight]
url = "http://127.0.0.1:7410/mcp"
bearer_token_env_var = "DELIGHT_AGENT_TOKEN"   # once W2-07 adds credentials
```

or the equivalent `codex mcp add` command, then confirm with `codex mcp list`. The T3 session restarts its Codex thread if needed to pick up the server.

- **Run:** in the T3 Code session, with GPT-6.3 Astra at high reasoning effort, give the agent only the project link and the spec's brief: "Build a billing page for Atom. Use our existing settings screens. Give me a compact option and a roomier one, and show both at phone width." Run it on the existing-file path (Profile artboard selected, its link pasted) and on the empty-file path (create `Atom.delight`, start from the bundled starter, agent defines palette, type scale, spacing and core controls, inspects a specimen artboard, saves "Foundation"). The agent declares its model and reasoning effort at `context`, and Codex's `clientInfo.name` gives `clientKind` `codex`; its cursor, history entries, checkpoints and the attribution view must show its two-word name, the Codex mark, the model and `high` effort.
- **Score (spec):** component reuse (no duplicate Button, Input or Card); token use (no unexplained raw colors); task completion (both alternatives, both widths, both modes, named checkpoint recoverable); review (zero unresolved blocking issues, every required check ran on the final revision, manual keyboard and screen reader review recorded); effort (corrections, tool calls, context size, elapsed time, interventions; first runs are the baseline). Compare against a human-reviewed inventory that Kuru signs off.
- **Hosts:** the spec asks for a plain browser plus Codex, Claude Code and T3 Code. This build runs T3 Code (Codex) on the Mac Mini; other hosts are listed as not yet run unless they are available.
- **Acceptance tests:** both paths run to completion and are scored against the rubric; every change in the attribution view shows the agent's two-word name, the Codex mark, its model and `high` effort; the named checkpoints reopen from their links.
- **Mac Mini commands:** **S**, then **RUN**, the Codex setup above and `codex mcp list`, then the run above in the T3 Code session (GPT-6.3 Astra, high reasoning effort).
- **Done when:** both paths are scored in `eval/results/<date>.md`, with the agent's identity, the checkpoint IDs and links.

## 6. Later: long performance runs

These two runs are not part of any wave, and no PR waits on them. They run after Wave 3 has merged, when Kuru chooses (an overnight window suits them), on the harness that W3-02 built, with no new code. The waves do their own normal testing, including the spec's acceptance tests for each wave's features (section 1, Testing); these runs are the full performance gate on top of that.

### Run A: small server, 8 hours

- **What it does:** runs the synthetic trace below on a 1 GB RAM, 1 vCPU host with local disk and 100,000 stored nodes per project: 10 minutes of warmup, then 480 measured minutes, the first half with 6 projects and one active external agent each, the second half with 6 writers on one project.
- **Host:** the W2-08 container on the Mac Mini with `--memory=1g --cpus=1`, or a real 1 GB, 1 vCPU server running the release binary (then pass `--target`). The summary records which.
- **Commands (on the Mac Mini):**

```sh
cargo build --release -p delight-server
docker build -f packaging/Dockerfile -t delight:test .
perf/load/run.sh small-server --warmup 10 --minutes 480
# or, against a real 1 GB server: perf/load/run.sh small-server --target https://<host> --warmup 10 --minutes 480
cat perf-results/*small-server*/summary.md
```

- **Pass criteria (spec):** write ack p95 under 100 ms; zero lost acknowledged writes and zero silent conflicts, checked after the run and again after a restart; under 512 MiB resident at steady state, with no out-of-memory, swapping or growth after warmup; the queue drains after each burst and a quiet project schedules no periodic redraws or whole-project scans; commit-to-paint p95 under 100 ms locally with an editor connected.

### Run B: Mac mini stretch, 24 hours

- **What it does:** runs the same trace on the Mac Mini with 100 active writers (5 projects, repeated across 10) and at least 100,000 nodes per project: 10 minutes of warmup, then 1,440 measured minutes.
- **Host:** the release binary on the Mac Mini; the summary records chip, memory, disk and OS.
- **Commands (on the Mac Mini):**

```sh
cargo build --release -p delight-server
perf/load/run.sh mac-mini-stretch --warmup 10 --minutes 1440
cat perf-results/*mac-mini-stretch*/summary.md
```

- **Pass criteria (spec):** write ack p95 under 50 ms; zero lost acknowledged writes and zero silent conflicts, checked after the run and again after a restart; no out-of-memory, swapping or growth after warmup; the queue drains after each burst. Memory and CPU are reported separately from the small server.

A run that misses a target is reported as missed, with its measurements; fixes go in `fix:` PRs, and the run is repeated when Kuru chooses.

### Synthetic trace (both runs)

- Each client sends one write batch every 2 s, reads context every 10 s and saves a named checkpoint every 10 min, all staggered, plus a synchronized burst every minute.
- Mix: 70% property or text edits, 20% subtree inserts or replacements of 10 to 50 nodes, 10% move, duplicate or delete; inserts and removals balance.
- Published per client: attempted, accepted, conflicted, retried and timed out.
- "100 agents" means 100 active writers, not idle connections or 100 renders.
- Run separately: growing documents, library-wide changes, exports and screenshot bursts. A replay of a real session comes later.

### Measures in each run's summary

| Measure                                       | Target                                                                                                  | How                                                                          |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Write latency p50, p95, p99 by operation type | p95 under 100 ms (A), under 50 ms (B); strict lint waits reported separately                            | `agent-sim` timings from send to acknowledgement                             |
| Integrity                                     | Zero lost acknowledged writes, zero silent conflicts                                                    | Every receipt checked against stored state after the run and after a restart |
| Live updates                                  | Commit-to-paint p95 under 100 ms locally; end to end reported separately                                | Frame probe in a connected editor                                            |
| Memory                                        | Under 512 MiB resident at steady state (A); no out-of-memory, swapping or growth after warmup (A and B) | RSS sampled every 5 s                                                        |
| CPU                                           | Queue drains after each burst; a quiet project schedules no periodic redraws or whole-project scans     | CPU sampled every 5 s; queue depth after bursts                              |
| Rendering and lint                            | Queue wait, execution time, peak memory, explicit status when missing                                   | Render and lint job logs                                                     |
| History                                       | 200 checkpoints: bytes, recovery time, growth against full copies                                       | W1-02 and W1-18 counters                                                     |

Browser scale (the 100,000-node page and the dense artboard) and the shared token edit are measured in Wave 3 by W3-03, and the failure drills are W3-05; neither is part of these runs.

### Reporting

Every result names the hardware (chip, memory, disk, OS), the dataset, the expanded instance count, the configuration and the exact build (git SHA). Results live in `perf-results/<date>-<run>/summary.md`, and the release notes publish measured limits for the small server and report the Mac mini separately.
