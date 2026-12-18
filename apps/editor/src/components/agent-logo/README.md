# Agent logos

The marks of the agent tools that connect to Delight, for anywhere the
editor names one: the Connect an agent dialog, agent avatars, cursors and
who made a change. Use `<AgentLogo name="claudeCode" />` (the logo alone)
or `<AgentLogo name="claudeCode" variant="tile" />` (the tool's app icon),
and `agentBrandOf(clientKind, clientName)` to pick the mark for an agent.
The marks belong to their owners and only identify their tools.

The paths in `logo-paths.ts` come from `@lobehub/icons-static-svg` 1.107.0
(MIT, https://github.com/lobehub/lobe-icons), and Zed's from Simple Icons
16.41.0 (CC0). They are drawn inline, so they need no network request and
keep crisp at any size. Shown alone, Claude Code, Claude and Junie keep
their own color, Codex, Gemini and Antigravity draw their own art, and the
rest use `currentColor`, so they read in light and dark. Tiles draw each
logo on the tool's own app-icon colors (`TILES` in `agent-logo.tsx`).

To add a mark, add its path to `LOGO_PATHS`, its name and label to
`brands.ts`, and its tile colors to `TILES`; give it a color in
`MARK_COLORS` if it has one of its own.
