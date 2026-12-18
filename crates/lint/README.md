# delight-lint

Delight's design lint. It turns markup and node properties into
`delight_protocol::Issue` records, so people and agents read one issue list.

- **Rules:** `no-restyle`, `no-raw-colors`, `no-arbitrary-values`,
  `no-inline-styles`, `no-unknown-classes`, `require-static-classes`,
  `duplicate-control`, `detached-value` and `prefer-library-component`. Layout
  utilities such as `w-full`, `mt-4` and `self-end` are always allowed. Page
  authors use components as designed; definition authors may style their own
  component.
- **Fixes:** each finding carries `SuggestedFix` ops (`replaceTsx`,
  `setInstance` or `patchNode`). When more than one fix fits equally, such as
  a primary and an informational blue, every fix starts with
  `Alternative: ` and `safe_fix` returns none, so nothing is applied without
  someone choosing.
- **Lifecycle:** `reconcile` merges a run into the list (keeping IDs,
  resolving fixed findings, dropping runs older than the current revision,
  applying and reopening exceptions), `mark_stale` flags findings on a
  superseded revision, and `group_root_causes` shows a shared cause once.
- **Status:** `status::shadcn_check` and `status::strict_gate` turn findings
  into the `shadcn` check and the `strict` write gate. A checker that cannot
  run is `unavailable`, never `passed`.

## The `@shadcn/lint` runner

`@shadcn/lint` is an ESLint plugin. The adapter runs it with ESLint from a
pinned toolchain directory, using Bun or Node. With no toolchain the check is
`unavailable` with reason `lint_runner_missing`.

The runner is found from the environment:

- `DELIGHT_LINT_RUNTIME`: the `bun` or `node` binary. Defaults to `bun`, then
  `node`, on `PATH`.
- `DELIGHT_LINT_TOOLCHAIN`: the toolchain directory. Defaults to
  `~/.delight/lint-toolchain`.

The pinned versions live in `toolchain/package.json`, with their own
`toolchain/bun.lock`. The toolchain is installed on its own, not as a
workspace of this repository: it pins TypeScript 6 for the parser, while the
workspaces use TypeScript 7, whose package has no compiler API. In one shared
tree a hoisted install puts `ts-api-utils` at the root next to TypeScript 7,
and ESLint crashes. The repository's `postinstall` runs
`bun install --cwd crates/lint/toolchain --frozen-lockfile`, so a plain
`bun install` at the repository root still installs the toolchain in
`crates/lint/toolchain`. `shadcn::bundled_toolchain()` points at it. After
changing `toolchain/package.json`, run `bun install` in `crates/lint/toolchain`
to update its lockfile. On another machine, copy that `package.json` into the
directory named by `DELIGHT_LINT_TOOLCHAIN` and run `bun install` there.

## Tests

```sh
bun install
cargo test -p delight-lint
```

The adapter tests use a stand-in ESLint run by Bun or Node when either is on
`PATH`. One test runs the real pinned `@shadcn/lint` from
`crates/lint/toolchain`; it fails with a clear message if `bun install` has
not been run.
