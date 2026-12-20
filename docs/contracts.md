# Delight contracts

This is the prose companion to the shared contracts: the shapes every part of Delight agrees on when data crosses a boundary between the runtime, the editor, MCP clients and files on disk. Read it with the Rust doc comments in `crates/protocol/src`. Where this page and the Rust code disagree, the Rust code wins and this page is the bug.

## 1. Where the contracts live

| Place                                               | What it holds                                                                                      |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `crates/protocol` (Rust package `delight-protocol`) | The source of truth: serde types, constants, validation helpers and JSON Schemas (via `schemars`). |
| `packages/protocol` (`@delight/protocol`)           | The TypeScript mirror: zod v4 schemas with inferred types, one file per Rust module.               |
| `crates/protocol/fixtures/*.json`                   | Golden examples in canonical JSON, checked by both test suites.                                    |
| `crates/protocol/tests/fixtures.rs`                 | The Rust side of the fixture check.                                                                |
| This page                                           | Conventions and flows in prose.                                                                    |

The Rust modules are `ids`, `actor`, `props`, `model`, `library`, `ops`, `prototype`, `write`, `error`, `issues`, `history`, `link`, `sync` and `mcp`. Everything except `sync` and `mcp` is re-exported from the crate root; use `delight_protocol::sync::…` and `delight_protocol::mcp::…` for those two.

Each fixture file is one example:

```json
{ "type": "WriteRequest", "value": { "projectId": "prj_…", "…": "…" } }
```

`type` is the Rust type name. Both suites parse `value` as that type, serialize it again and require the result to equal the file (numbers compare as floating point, so `12` and `12.0` match). `properties.json` is different: it is the property registry generated from `PROPERTIES`, and both suites check their registry against it.

### Changing a contract

1. Edit the Rust type in `crates/protocol/src` and its doc comment.
2. Mirror the change in `packages/protocol` in the same PR.
3. Add a fixture for anything new, or update the fixtures the change affects. A new variant of a tagged union needs at least one fixture that uses it; the Rust test counts ops, patch changes and message variants and fails when one is missing.
4. Run `cargo test -p delight-protocol` and the TypeScript protocol tests on the Mac Mini. Both must pass.

A feature PR never edits the contracts itself. It opens a small `contracts: …` PR that changes Rust, TypeScript and fixtures together, which is tested and merged first.

## 2. JSON conventions

- Field names and enum values are camelCase: `documentRevision`, `claudeCode`, `insertTsx`. Error codes are the one exception: they are snake_case (`stale_revision`).
- Tagged unions put the tag inside the object, under one of five names: `kind` (values, positions, subscriptions, snapshots, cursors, actors), `op` (edit ops), `type` (sync messages and patch changes), `action` (tool inputs) and `status` (check results).
- Optional fields are omitted when absent, never sent as `null`. Readers must accept a missing field and must not send `null`.
- Lists, maps and booleans are always present in output, even when empty or false. Input may leave them out and they default to empty or false.
- `Node.visible` defaults to `true` on input and is always written.
- Revisions, generations and sequence numbers are non-negative integers.
- Timestamps are RFC 3339 strings in UTC, such as `2026-12-17T09:41:07.512Z`.
- Colors are `#rrggbb`, `#rrggbbaa` or `oklch(L C H / A)` strings.
- Maps keyed by IDs (artboard revisions, values per mode) serialize as JSON objects whose keys are the ID strings, in sorted order.

## 3. IDs

An ID is a prefix, an underscore and 8 to 64 ASCII letters or digits. New IDs are generated from UUID v7, so they sort roughly by creation time. Every ID type has `generate()` and `parse()`, and parsing rejects the wrong prefix.

| Prefix | Names               | Prefix | Names             |
| ------ | ------------------- | ------ | ----------------- |
| `prj`  | project             | `ast`  | asset             |
| `pg`   | page                | `cp`   | checkpoint        |
| `ab`   | artboard            | `iss`  | issue             |
| `n`    | node                | `exc`  | policy exception  |
| `cmp`  | component           | `act`  | actor             |
| `col`  | variable collection | `ses`  | agent session     |
| `mode` | mode                | `sub`  | sync subscription |
| `var`  | variable            |        |                   |

`OperationId` is looser: 1 to 128 characters from `[A-Za-z0-9._:-]`. Clients that do not have their own scheme generate `op_<hex>`. An operation ID names one logical write and makes retries safe (section 7).

## 4. Revisions and generation

A project carries three counters and each artboard carries one:

- **`generation`** advances only when a checkpoint is restored. A write made against an older generation fails with `stale_generation`, and live clients get `generationChanged`.
- **`documentRevision`** covers pages, artboard placement and project settings.
- **`libraryRevision`** covers variables, collections, components, assets and the policy.
- **`Artboard.revision`** covers that artboard's nodes and fields. Each artboard counts on its own, so two agents working on different artboards never conflict.

Every read returns the revisions it was made at, and every write names the revisions it was made against. Each node records `lastEditedBy` (an actor ID) and `lastEditedRevision` (the artboard revision of that write).

## 5. Document model and library

One project is one `.delight` file. A project has pages; a page has artboards; an artboard has nodes.

- **`Artboard`** has a page position (never exported), a saved `width` and `height`, a background, `modes` (the chosen mode per collection; a collection not listed uses its default mode), `locked`, its own `revision` and `lastEditedBy`. An artboard that starts a prototype flow carries `flow: {name, description}`; the key is absent otherwise.
- **`Node`** is stored flat. Each node names its `artboardId` and its `parentId` (absent for a direct child of the artboard) and carries an `order` key. Siblings sort by `order` compared as byte strings. Order keys are fractional indexes chosen by the runtime; clients never invent them and instead say where things go with a `Position` (`end`, `start`, `index`, `before`, `after`).
- **`NodeKind`** is `frame` (a box with layout and appearance, most layers), `group` (no layout or appearance of its own), `text`, `shape`, `image` or `instance` (a linked library component, with `instance: {componentId, variants, props}`).
- **Slots.** A node whose parent is an instance says which slot it fills in `slot`. Children written plainly inside an instance fill the default slot, named `children` (`DEFAULT_SLOT`).
- **Interactions.** A node may carry `interactions`, the prototype on that layer: a list of `{trigger, action, intent?}` that runs in order. The key is absent when the list is empty, so a node without a prototype stores and hashes exactly as before. Section 14 and `docs/prototypes.md` describe them.
- **Library.** `VariableCollection` with `Mode`s (the first mode is the default); `Variable` with a `type` (`color`, `dimension`, `number`, `string`, `boolean`, `fontFamily`, `fontWeight`, `typography`, `shadow`), a `tier` (`primitive`, `semantic`, `component`), a value for every mode and a public `cssName` such as `--primary`. A value in one mode is either a literal of the variable's type or `{"kind": "alias", "variableId": …}`. `ComponentDefinition` has typed properties, variant axes with complete Tailwind class strings, named slots, override rules, base classes and its TSX source. `Asset` is an image or font, deduplicated by content hash.

## 6. Properties and the registry

A node's visual properties live in `props`, a map from `PropKey` to `PropValue`.

- **Keys.** `PROPERTIES` lists every valid base key, 50 of them, in inspector order, with its group, value kind, allowed values, the variable types it may bind to and whether it is responsive. A responsive key may carry a breakpoint prefix from `BREAKPOINTS` (`sm` 640, `md` 768, `lg` 1024, `xl` 1280, `2xl` 1536), as in `md:gap`. A base key applies at every width; a prefixed key applies from that width up, as in Tailwind.
- **Values.** `PropValue` is tagged by `kind`: `number` (`{value, unit}`, with unit `none`, `px`, `rem`, `em`, `percent`, `deg` or `ms`), `string`, `bool`, `color`, `shadows` (a list of `{x, y, blur, spread, color, colorToken?, inset}`, where `colorToken` binds just the color to a `color` variable and `color` stays as the fallback) or `token` (`{variableId}`, a binding that resolves per mode).
- **Rules.** A literal must match the key's value kind and, for strings with a fixed set, one of its allowed values. A `token` is only allowed where the key lists variable types, and the variable must have one of those types. `tag` names the element and must be one of `ALLOWED_TAGS`.
- On an instance, `props` holds local overrides and may only use keys the definition allows. Setting a reserved key (fill, radius, padding and the like) is a `no-restyle` finding.

## 7. Ops and the write batch

Every change to a project, from an agent, the editor or the runtime's own jobs, is a `WriteRequest`:

```json
{
  "projectId": "prj_…",
  "operationId": "op_…",
  "expect": { "generation": 3, "artboards": { "ab_…": 12 } },
  "ops": [
    {
      "op": "insertTsx",
      "parent": { "artboardId": "ab_…", "nodeId": "n_…" },
      "position": { "kind": "end" },
      "tsx": "<Button label=\"Save\" />"
    }
  ],
  "dryRun": false,
  "label": "Adding save button"
}
```

- **Ops** are tagged by `op`. Nodes: `insertNodes`, `insertTsx`, `patchNode`, `moveNodes`, `wrapNodes`, `unwrapNode`, `replaceTsx`, `deleteNodes`, `duplicateNodes`, `setInstance`, `unbindProps`. Artboards: `createArtboard`, `updateArtboard`, `moveArtboard`, `duplicateArtboard`, `deleteArtboard`. Pages and project: `createPage`, `renamePage`, `movePage`, `duplicatePage`, `deletePage`, `renameProject`. Library: `createCollection`, `updateCollection`, `deleteCollection`, `addMode`, `renameMode`, `removeMode`, `createVariable`, `updateVariable`, `duplicateVariable`, `deleteVariable`, `replaceVariable`, `createComponent`, `updateComponent`, `deleteComponent`, `addAsset`, `renameAsset`, `deleteAsset`, `setPolicy`, `recordException`, `removeException`. The fixture `write-request-all-ops.json` shows each one.
- **Atomic.** All ops in a batch commit together with their new revisions, or none do. A failure names the failing op with `opIndex`.
- **Expectations.** `Op::scope()` says which revision each op needs. Ops on an artboard's nodes need that artboard in `expect.artboards`; structural ops need `expect.document`; library ops need `expect.library`. `expect.generation` is always required. Any stale value fails the whole batch with `stale_revision` or `stale_generation`, and the error carries the current revision (and, for an artboard, its current markup) so the writer can read, rebase and retry.
- **Replay.** Retrying with the same `operationId` and identical content returns the stored result with `replayed: true` and changes nothing. Different content under a used operation ID fails with `operation_id_reused`.
- **Dry run.** `dryRun: true` validates and reports impact in `dryRun` on the result (affected definitions, instance and artboard counts, likely conflicts and active editors) without committing anything.
- **Limits.** At most 500 ops per batch, 256 KiB of TSX per op, and an 80-character `label`. The label says what the writer is doing in a few words; it appears under an agent's cursor and in history.
- **Prototypes.** `patchNode` with `interactions` replaces a layer's whole list (`[]` removes them all; absent leaves it alone). `insertNodes` takes `interactions` on each new node. `updateArtboard` takes `flow: {name, description}` to start or rename a flow and `removeFlow: true` to end it; both together fail. Only new or changed interactions are checked (section 14), so a link to a screen deleted later never blocks an edit.
- **Result.** `WriteResult` returns the new `generation`, `documentRevision`, `libraryRevision` and artboard revisions, the entities `created` in op order, a design `link` to the written work and `checks`.
- **Checks.** `checks` has three families, `structure`, `shadcn` and `visual`, each a `CheckStatus` tagged by `status`: `passed`, `failed` (with its findings), `pending` (the result attaches to this revision later), `unavailable` (no trusted checker could run, with a reason) or `skipped` (not required for this write). A saved write is not a verified design, and `unavailable` is never reported as a pass.

## 8. Errors

Every interface returns failures as `ProtocolError {code, message, opIndex?, path?, line?, column?, snippet?, nextAction?, current?, retryAfterMs?}`. Codes are stable; messages are for people. `path` points at the offending value, such as `ops[2].set.fill` or an alias chain. `line`, `column` and `snippet` locate a TSX problem. `nextAction` tells an agent what to do next.

| Code                      | Meaning                                                                         | Retry                |
| ------------------------- | ------------------------------------------------------------------------------- | -------------------- |
| `invalid_request`         | The request does not match its schema.                                          | No                   |
| `invalid_op`              | An op is malformed or contradicts itself.                                       | No                   |
| `payload_too_large`       | Too many ops, too much TSX or too big a message.                                | No                   |
| `unauthorized`            | No valid session or token.                                                      | No                   |
| `permission_denied`       | The actor may not do this (for example `setPolicy` without being a maintainer). | No                   |
| `agent_identity_required` | An agent tried to change something before declaring itself in `context`.        | No                   |
| `not_found`               | A named project, page, artboard, node or library entry does not exist.          | No                   |
| `project_not_open`        | The project is not open in the runtime.                                         | No                   |
| `locked`                  | The target artboard or node is locked.                                          | No                   |
| `stale_revision`          | A revision in `expect` is out of date. `current` has the latest.                | No, read again first |
| `stale_generation`        | A checkpoint was restored since the read.                                       | No, read again first |
| `operation_id_reused`     | The operation ID was used for different content.                                | No                   |
| `conflict`                | The change collides with another committed change in a way a rebase cannot fix. | No                   |
| `invalid_tsx`             | The markup is outside the accepted subset (section 12).                         | No                   |
| `unknown_component`       | A PascalCase element names no library component.                                | No                   |
| `unknown_class`           | A class maps to no registered property or theme token.                          | No                   |
| `unknown_property`        | A prop key is not in the registry or not allowed here.                          | No                   |
| `type_mismatch`           | A value or token has the wrong kind or variable type.                           | No                   |
| `unit_mismatch`           | A number has a unit the property or variable does not take.                     | No                   |
| `token_cycle`             | Aliases would form a cycle.                                                     | No                   |
| `unresolved_alias`        | An alias points at nothing in some mode.                                        | No                   |
| `referenced_by_others`    | A variable, component or asset is still used and needs a replacement.           | No                   |
| `migration_required`      | A component change breaks existing instances and needs a migration.             | No                   |
| `policy_blocked`          | Strict enforcement found a blocking issue.                                      | No                   |
| `rate_limited`            | Too many requests; wait `retryAfterMs`.                                         | Yes                  |
| `queue_full`              | The project's write queue is full.                                              | Yes                  |
| `render_unavailable`      | No renderer could run the requested check.                                      | Yes                  |
| `lint_unavailable`        | The lint runner could not run.                                                  | Yes                  |
| `unsupported_format`      | A file or export format the runtime cannot handle.                              | No                   |
| `newer_format`            | The file was written by a newer Delight.                                        | No                   |
| `integrity_failed`        | A file failed its integrity check.                                              | No                   |
| `disk_full`               | No space to save.                                                               | No                   |
| `io`                      | Another file system error.                                                      | No                   |
| `internal`                | A bug in Delight.                                                               | No                   |

`ErrorCode::is_retryable()` is true for exactly the four codes marked Yes.

## 9. Agent identity

People and agents are both `Actor {id, kind, displayName, color, agent?}` with `kind` `person`, `agent` or `system`. `agent` is present exactly when `kind` is `agent` and holds `AgentInfo {sessionId, client, clientKind, model, reasoningEffort}`.

1. An MCP client connects and sends `clientInfo {name, version}` in `initialize`. The runtime keeps it as `client` and guesses `clientKind` from the name with `ClientKind::from_client_name`.
2. The agent calls `context` first, with `agent: AgentDeclaration {model, reasoningEffort, displayName?, clientKind?}`. `model` and `reasoningEffort` are required, at most 64 characters each. An agent whose host does not say its effort sends `unknown`. A declared `clientKind` overrides the guess.
3. Until an agent has declared itself, every tool call that changes the project fails with `agent_identity_required`. Reads still work. `mcp::check_agent_identity` (TypeScript `checkAgentIdentity`) is the rule, and `call_mutates` says which calls count: `write`; `canvas` with ops; `tokens` and `components` with `apply`; `assets` with `upload` or `apply`; `lint` with `applyFix` or `recordException`; `history` with `undo` or `redo`; `checkpoint` with `create`, `restore`, `recover` or `delete`. `project` is exempt, because an agent may create or open a project before calling `context`. The fixture `error-agent-identity-required.json` is the exact error both languages return.
4. The runtime gives each agent session a two-word display name (two capitalized words of 2 to 12 letters, such as `Amber Fox`) and a color from `AGENT_COLORS`. It uses the declared `displayName` when it is valid and unused in the project; otherwise it picks one with `agent_display_name`, trying further seeds until the name is free.
5. A session that declares a different model or reasoning effort becomes a new actor with its own name and color, so attribution never mixes two configurations.
6. The actor is stamped on every write (`WriteResult.actorId`), every node it changes (`lastEditedBy`), history entries, checkpoints, issues it causes (`changeAuthor`) or reports (`reportedBy`) and its presence.

`ClientKind` is `codex`, `claudeCode`, `claude`, `cursor`, `vscode`, `gemini` or `other`, labeled Codex, Claude Code, Claude, Cursor, VS Code, Gemini and Agent. The editor shows that label and a mark for it on every agent cursor and in attribution, next to the agent's name, model and reasoning effort, so people can tell at a glance which agent is Codex and which is Claude.

## 10. Live sync

The editor talks to the runtime over one WebSocket per tab at `/ws`. Each text frame is one JSON message tagged by `type`. `PROTOCOL_VERSION` is 1.

1. **Hello.** The client sends `hello {protocolVersion, clientId}`; `clientId` is stable per tab so a reconnect matches its session. The server answers `welcome {protocolVersion, sessionId, actor, serverTime, limits}`.
2. **Subscribe.** The client subscribes to what it shows: `outline` (pages and artboard placement, no nodes), `library`, `presence`, `issues` (optionally for one artboard) and `artboard` for the few artboards that need detail. Each `subscribe {requestId, subscription}` is answered by `subscribed {requestId, subscriptionId, seq, generation, snapshot}` with a full snapshot of the same kind. The next patch has `seq + 1`.
3. **Patches.** Every committed write sends one `patch` per affected subscription: `{subscriptionId, seq, generation, revision, operationId?, actorId?, cursor?, changes}`. `seq` increases by exactly one per subscription; `revision` is the subscription's scope revision after the patch. Changes are whole-record upserts and removals tagged by `type`: `projectUpdated`, `pageUpserted`, `pageRemoved`, `artboardUpserted`, `artboardRemoved`, `nodeUpserted`, `nodeRemoved`, `collectionUpserted`, `collectionRemoved`, `variableUpserted`, `variableRemoved`, `componentUpserted`, `componentRemoved`, `assetUpserted`, `assetRemoved`, `issueUpserted`, `issueRemoved`, `policyUpdated`, `exceptionUpserted`, `exceptionRemoved`. Exceptions are library-scoped: the `library` snapshot carries `exceptions` next to `policy`, and `recordException` and `removeException` send their changes on library subscriptions. Applying a patch twice is harmless.
4. **Resync.** A client that sees a gap in `seq`, or receives `resyncRequired` (reason `behind`, `unpatchable` or `reopened`), sends `resync {subscriptionId}` and gets a fresh `subscribed`. A slow viewer never holds up a save: when its queue passes `limits.maxQueuedPatches` it is marked behind and told to resync. A hidden tab unsubscribes from artboard detail and resubscribes when shown.
5. **Generation.** A restore sends `generationChanged {projectId, generation, checkpointId?, actorId}`. The client drops pending writes made against the old generation and resubscribes.
6. **Writes from the editor.** The editor sends `write {requestId, request}` with a normal `WriteRequest` and gets `writeAccepted {requestId, result}` or `error {requestId, error}`.
7. **Presence.** A person's client sends `presence {projectId, update}` with its page, artboard, cursor point (only when a real pointer exists), selection, activity and whom it is following. The server broadcasts `presenceUpserted {projectId, state}` and `presenceRemoved {projectId, actorId}`. Presence expires after `limits.presenceTtlMs` and is never saved. `PresenceState.actor` carries everything a cursor label needs.
8. **Ping.** `ping {t}` is answered by `pong {t}` with the same client clock.

**Agents at work.** When an agent's write commits, the runtime first sends `presenceUpserted` for that agent, with its cursor on the first created or changed node (`CursorTarget` `node`), its `activity` (`idle`, `reading`, `writing`, `inspecting`, `reviewing`) and the write's `label`. It then sends the patch with the same `cursor`, `operationId` and `actorId`. The editor moves the agent's cursor to that spot first and then animates the new or changed elements in, so people can watch where each agent is working.

## 11. MCP tools

The runtime serves 15 tools, in this order. Each takes `<Tool>Input` and returns `<Tool>Output` from the `mcp` module (`write` uses `WriteRequest` and `WriteResult`). `tools()` builds their descriptors with JSON Schemas, and `SERVER_INSTRUCTIONS` goes in the `initialize` result.

| Tool         | Changes the project | What it does                                                                                                                                                         |
| ------------ | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `context`    | No                  | Call first. Declares the agent's model and reasoning effort; returns pages and artboards with revisions, enforcement and rules, modes, useful components, prototype `flows` and a link. |
| `project`    | Yes                 | List, open, create, rename, duplicate, export a copy of or close a project.                                                                                          |
| `selection`  | No                  | What people have selected and shared, or the exact target of a design link.                                                                                          |
| `find`       | No                  | Search pages, artboards, layer names, text, components and variables, with links.                                                                                    |
| `read`       | No                  | Read a bounded subtree as TSX with `data-id`, as node records, as an outline, or (`format: "prototype"`) as a `PrototypeMap` of screens and links, with the revisions to write against. |
| `canvas`     | Yes                 | The page and artboard outline, or page and artboard ops as one batch.                                                                                                |
| `write`      | Yes                 | Apply an atomic batch of ops (section 7).                                                                                                                            |
| `tokens`     | Yes                 | Variables, collections and modes: list, get, resolve alias chains per mode, usages, and token ops.                                                                   |
| `components` | Yes                 | Library components: summaries, definitions, usages, and component ops.                                                                                               |
| `assets`     | Yes                 | Images and fonts: list, get, upload (deduplicated by hash), rename or delete.                                                                                        |
| `inspect`    | No                  | Render at given widths, modes and states: screenshots, layout, overflow, contrast, accessibility. An unavailable renderer reports `unavailable`.                     |
| `lint`       | Yes                 | Run checks, list findings, apply a suggested fix or record an exception with a reason.                                                                               |
| `history`    | Yes                 | The attributed activity log, and undo or redo of the caller's own writes.                                                                                            |
| `checkpoint` | Yes                 | Save, list, compare, plan and perform a restore, recover one artboard, or delete a checkpoint.                                                                       |
| `export`     | No                  | Export TSX, React and Tailwind, the design system, PNGs or a `.delight` copy, with open issues. The manifest's `nodeRefs` map each exported element to its node, and its `interactions` list each prototype interaction with its sentence and the callback it became. |

`TOOL_NAMES` lists them as `project`, `context`, `selection`, `find`, `read`, `canvas`, `write`, `tokens`, `components`, `assets`, `inspect`, `lint`, `history`, `checkpoint`, `export`; the table above puts `context` first because agents should call it first. Tool inputs with several actions are tagged by `action`.

## 12. The TSX subset

`insertTsx`, `replaceTsx` and `read` use a small, static subset of TSX. It is markup, not code: the runtime parses it into nodes and never runs it.

**Elements**

- A lowercase element from `ALLOWED_TAGS` (`div`, `section`, `p`, `span`, `h1` to `h6`, `ul`, `li`, `img` and the rest of that list) becomes a node: `img` becomes an `image` node, an element that holds only text becomes a `text` node, and any other becomes a `frame`. The tag is kept in the `tag` property.
- A PascalCase element names a library component by its `name`, such as `Button` or `CardHeader`, and becomes a linked `instance`. An unknown name fails with `unknown_component`.
- Text children become text nodes.

**Instance props**

- A prop named after a variant axis picks an option: `variant="secondary"`, `size="lg"`.
- A prop named after a declared component property sets it, as a string, number or boolean literal: `label="Update"`, `count={3}`, `disabled`.
- Children fill the default slot, `children`. `<Slot name="icon">…</Slot>` fills a named slot.

**Classes and attributes**

- `className` is one static string of Tailwind classes. Each class maps to a registered property, a breakpoint-prefixed property or a theme token: `flex`, `gap-6`, `md:gap-6`, `w-full`, `bg-primary`, `text-muted-foreground`, `rounded-lg`, `shadow-xs`. A class with no mapping fails with `unknown_class`.
- Arbitrary values such as `w-[37px]` and raw colors such as `bg-[#4f46e5]` are accepted only as the policy allows; by default they are kept and reported as findings (`no-arbitrary-values`, `no-raw-colors`), and strict enforcement can block them.
- `data-id="n_…"` keeps an existing node's identity, bindings and history. `read` writes it on every element, so a read followed by an unchanged `replaceTsx` changes nothing. A new element without it gets a new ID.
- `data-name="…"` sets the layer name.
- `<img src="asset:ast_…" alt="…" />` places an image asset.

**Interactions**

`<Interaction>` is Delight's own element for the prototype. It goes inside the element people act on and becomes one of that layer's `interactions`, never a layer of its own; every attribute is a static literal.

- `on` is the trigger: `click`, `whileHovering`, `whilePressing`, `pointerEnter`, `pointerLeave`, `keyDown` (with `shortcut="Escape"`, a key after optional `Mod`, `Ctrl`, `Alt`, `Shift` or `Meta` joined by `+`) or `afterDelay` (with `delay={1500}`, whole milliseconds up to 60000).
- Exactly one action attribute: `navigate`, `openOverlay` or `swapOverlay` with a screen (`"ab_…"` or the artboard's exact name, resolved on the same page first and then in the project; a name that fits several fails and lists them), bare `back` or `closeOverlay`, `scrollTo`, `show`, `hide` or `toggleVisibility` with a layer ID (`"n_…"`), `openUrl` with an `https`, `http`, `mailto` or `tel` address, `set="<axis or property>"` with `value` (a string, number or boolean literal) or `toggle="<axis or property>"`. `set` and `toggle` take `target="n_…"` to change another instance; without it they change their own layer.
- The screen actions (`navigate`, `back`, `openOverlay`, `swapOverlay`, `closeOverlay`) take `transition`: `instant` (the same as leaving it out), `dissolve`, `push`, `slideIn`, `slideOut`, `moveIn`, `moveOut` or `smart`. With an animation they take `from` (`left`, `right`, `top` or `bottom`; directional animations only, `right` by default), `duration` (whole milliseconds up to 5000, `300` by default) and `easing` (`linear`, `easeIn`, `easeOut`, `easeInOut` or `spring`; `easeOut` by default).
- `openOverlay` also takes `position` (`center` by default, `top`, `bottom`, `left`, `right` or `anchor`), `backdrop` and `closeOnOutsideClick` (booleans, written bare for `true` or as `={false}`).
- `intent="…"` says what the interaction means in up to 120 characters.
- An element that holds only text stays a text layer and keeps its interactions. `<Interaction>` cannot stand at the top level or directly inside `<Slot>`, takes no children and no `data-id`, `className` or event handlers, and a detail that does not apply to its action fails.

`read` prints each layer's interactions as `<Interaction>` elements in a fixed attribute order (`on`, its `shortcut` or `delay`, the action, `value`, `target`, the overlay settings, `transition`, `from`, `duration`, `easing`, `intent`), screens by ID and defaults left out: after the words of a text layer, which then sit on their own line, and before the children of any other element. A read followed by an unchanged `replaceTsx` changes nothing; leaving the `<Interaction>` elements out of a `replaceTsx` removes them. A run of plain text inside a mixed element has no element to hold an `<Interaction>`, so it prints none and `replaceTsx` keeps what it had.

**Not accepted** (each fails with `invalid_tsx` and its line and column): expressions other than string, number and boolean literals; spreads; `import` or `export`; hooks, functions and event handlers (an interaction is written with `<Interaction>`, never `onClick`); `style` props; computed or conditional `className`; script and other tags outside `ALLOWED_TAGS`. One op may carry at most 256 KiB of TSX.

Example, as `read` returns it:

```tsx
<Card data-id="n_0193f2a4c1d27601" data-name="Plan" className="w-full md:w-160">
  <CardHeader data-id="n_0193f2a4c1d27602">
    <CardTitle data-id="n_0193f2a4c1d27603">Current plan</CardTitle>
  </CardHeader>
  <Button
    data-id="n_0193f2a4c1d27620"
    variant="default"
    size="lg"
    label="Upgrade plan"
  />
</Card>;
```

## 13. Issues, policy, history and links

- **Issues.** One list for people and agents. Prototypes add two `delight` rules, both warnings: `prototype-broken-link` (an interaction names a screen or layer that no longer exists, or a variant or property its instance no longer has) and `prototype-keyboard-access` (a `click` or `whilePressing` interaction on a layer a keyboard cannot reach). An `Issue` has a `source` (`engine`, `delight`, `shadcnLint`, `render`, `reviewer`), a `rule` from `RULES` or a `@shadcn/lint` rule, a `severity` (`blocking`, `warning`, `suggestion`), a `status` (`open`, `resolved`, `excepted`, `stale`), the revision it was found on, `changeAuthor` and `reportedBy`, the preview `conditions` that show it, `suggestions` (preferred first, empty when no fix is certain) and an optional `rootCause` that groups findings.
- **Policy.** `enforcement` is `explore` (findings collected, invalid markup still blocked), `guided` (the default: valid edits save at once and findings attach) or `strict` (edits are staged; a blocking finding or an unavailable required checker leaves the design unchanged). Rules can be configured per rule, and exceptions are recorded with a scope and a reason and reopen when later edits invalidate them.
- **History.** `HistoryEntry` records each committed write with its sequence, operation ID, actor, label and summary of changes. `Checkpoint` is a named or automatic snapshot with its author and size. `VersionRef` is `current` or a `checkpoint`; `Comparison` lists artboard changes between two versions; `RestorePlan` lists what a restore would change, the expected generation and active editors.
- **Links.** `DesignLink {projectId, pageId?, artboardId?, nodeIds, checkpointId?}` is written as `/p/<projectId>?page=<pageId>&artboard=<artboardId>&node=<id>,<id>&checkpoint=<checkpointId>`, leaving out absent parts. Links carry IDs only and never grant access. Opening one locates the target and fits it in view; a deleted target falls back to its nearest surviving parent.

## 14. Prototypes

A prototype is data on the design, never code: `Node.interactions` on layers and `Artboard.flow` on the screens that start a flow. `docs/prototypes.md` explains the model, how Preview plays it and how the React export keeps its meaning; the types and limits are in `crates/protocol/src/prototype.rs`.

- **Limits.** At most 32 interactions per layer (`MAX_INTERACTIONS`), no two the same; `intent` up to 120 characters; a flow `name` up to 80 and its `description` up to 500; `openUrl` up to 2048 bytes; `afterDelay` up to 60 seconds; a transition up to 5 seconds.
- **Stored form.** The engine stores each interaction normalized: a directional animation always carries `from` (`right` when none was given) and a non-directional one never does, so a read and an unchanged write agree.
- **Checks on write.** Only a new or changed interaction is checked: its screen or layer must exist (a layer written later in the same op counts), `set` and `toggle` must name a variant axis or property of an instance with a value it accepts (`toggle` needs a boolean, or an axis or enum with two options), `openUrl` must use an allowed scheme and `keyDown` a real key. A failure names the interaction, as in `ops[0].interactions[1]` for `patchNode` or `ops[0].nodes[2].interactions[0]` for `insertNodes`, or `ops[0].tsx.interactions[0]` for markup; a screen name in markup that fits no artboard, or several, fails as `invalid_tsx` with the `<Interaction>`'s line and column. An interaction already stored is never checked again, so a screen deleted later never blocks work on the layer that linked to it; lint reports it as `prototype-broken-link`.
- **Copies.** `duplicateNodes` points links to layers inside the copy at the copies. `duplicatePage` copies flows, and its screens link to each other. `duplicateArtboard` keeps its layers' interactions, with links to the screen itself pointing at the copy, but not the flow, since a copy of a screen is not a second start of the same flow. Recovering an artboard from a checkpoint keeps the links that still lead somewhere, with links inside the artboard pointing at the recovered copy.
- **Undo and history.** Interactions and flows undo, redo, checkpoint and restore with the rest of a layer or artboard. Undo leaves out a restored link whose screen or layer someone deleted since, rather than failing the whole undo. Activity lists an interaction change as the field `interactions`.
- **Reads.** `context` returns `flows`, each artboard summary its `flow`, and `read` with `format: "prototype"` returns a `PrototypeMap`. The store indexes each layer's link targets, so `DocumentRead::prototype_links_to` finds every layer that pointed at a screen or layer, even one that was deleted.
