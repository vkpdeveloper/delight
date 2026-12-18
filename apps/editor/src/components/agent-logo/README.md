# Agent logos

The marks of the agent tools that connect to Delight, for anywhere the
editor names one: the Connect an agent dialog, and who made a change. Use
`<AgentLogo name="..." />` rather than the files. The marks belong to their
owners and only identify their tools.

Copied from `@lobehub/icons-static-svg` 1.107.0 (MIT,
https://github.com/lobehub/lobe-icons), with the `width`, `height` and
`style` attributes removed so the component sizes them. Marks with their own
colors are drawn as images. The one-color marks (Cursor, GitHub Copilot,
OpenCode) use `currentColor` and are drawn as a mask in the text color, so
they read in light and dark.

To add a mark, put its SVG here, add its name to `AgentLogoName` and the
table in `agent-logo.tsx`, and say in which list (`IMAGE` or `MASK`).
