# Delight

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

[Turborepo](https://turborepo.com) runs the tasks across the TypeScript and Rust packages.

## License

[MIT](LICENSE)
