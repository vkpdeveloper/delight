# Export fixture app

A plain Vite, React and Tailwind CSS v4 app that proves a Delight React
export works in a real codebase. It is not part of the Bun workspace, so it
installs and builds on its own.

```sh
cd fixtures/export-app
bun install
bun run build
```

`bun run build`:

1. Exports the Billing fixture (`crates/export/fixtures/billing.json`) into
   this folder with the `export_fixture` example. That writes
   `src/delight/Billing.tsx`, `src/delight/theme.css`, the component sources
   in `src/components/ui/`, `src/lib/utils.ts`, the logo in `public/assets/`
   and `delight-export.json`.
2. Type-checks the app with `tsc --noEmit`.
3. Builds it with `vite build`.
4. Runs `verify.mjs`, which checks that the built CSS has the exported
   tokens and utilities and that the logo was copied.

The exported files are gitignored; run `bun run export` to write them again,
or `bun run dev` to look at the screen in a browser.
