# <img src="apps/editor/public/favicon.svg" width="32" height="32" alt=""> Delight

A self-hosted design canvas for people and coding agents.

Delight runs on your own machine or server. You design in the browser, your agent works on the same canvas over MCP, and the whole project lives in one portable `.delight` file.

> **Status:** early. This repository holds the foundation; there is nothing to use yet.

## How it fits together

- **Server:** one Rust binary that serves the editor, the MCP endpoint at `/mcp` and live updates.
- **Editor:** React and TypeScript, styled with Tailwind CSS v4, with components from shadcn/ui on Base UI.
- **Files:** each project is a single SQLite file holding its designs, component library and history.

## Repository

| Path           | What it is                                          |
| -------------- | --------------------------------------------------- |
| `apps/editor`  | The React editor                                    |
| `apps/server`  | The `delight` server binary (Rust)                  |
| `crates/store` | Reading and writing `.delight` files (Rust, SQLite) |
| `docs`         | Design docs                                         |

## Development

You need [Bun](https://bun.sh) and [Rust](https://rustup.rs).

```sh
bun install
bun run dev     # editor and server
bun run check   # lint, typecheck, test and build everything
```

With `bun run dev` running, open <http://localhost:5173/> for the projects
home. The editor there is always your current code; the server at
<http://127.0.0.1:7410/> sends you to it in dev. The demo editor, which needs
no server, is at <http://localhost:5173/stand-in>.

For the single `delight` binary, build the editor first so it is baked in:

```sh
bunx turbo run build --filter=@delight/editor
cargo build --release -p delight-server
./target/release/delight   # http://127.0.0.1:7410/
```

[Turborepo](https://turborepo.com) runs the tasks across the TypeScript and Rust packages.

## License

[MIT](LICENSE)
