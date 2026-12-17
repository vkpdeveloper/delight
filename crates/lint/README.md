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

To set up the toolchain, write `shadcn::TOOLCHAIN_PACKAGE_JSON` (the exact
pinned versions) to `package.json` in that directory and install it:

```sh
mkdir -p ~/.delight/lint-toolchain
cd ~/.delight/lint-toolchain
# Save the contents of TOOLCHAIN_PACKAGE_JSON from src/shadcn.rs as package.json, then:
bun install
```

## Tests

```sh
cargo test -p delight-lint
```

The adapter tests use a stand-in ESLint run by Bun or Node when either is on
`PATH`. The test against the real toolchain is ignored by default; once the
toolchain is installed, run it with:

```sh
cargo test -p delight-lint -- --ignored
```
