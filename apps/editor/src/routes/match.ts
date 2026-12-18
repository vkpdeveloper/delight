// Which screen an address opens. `/p/<project>` with an optional design
// link query opens that live project; `/start` opens the start screen, and
// `/` opens it too in the built app; anything else opens the stand-in
// editor, which needs no runtime. `/render` is the render page.

import { parseDesignLink } from "@delight/protocol";

export type Route =
  | { kind: "project"; projectId: string }
  | { kind: "render" }
  | { kind: "stand-in" }
  | { kind: "start" };

/** What `/` opens: the start screen in the built app, the stand-in in dev. */
export type Home = "start" | "stand-in";

export function matchRoute(
  pathname: string,
  search = "",
  home: Home = "stand-in",
): Route {
  // The page the runtime's headless browser draws renders in.
  if (pathname === "/render") return { kind: "render" };
  if (pathname === "/start" || pathname === "/start/") return { kind: "start" };
  if (pathname === "/stand-in" || pathname === "/stand-in/") {
    return { kind: "stand-in" };
  }
  if (pathname === "/" || pathname === "") return { kind: home };
  if (!pathname.startsWith("/p/")) return { kind: "stand-in" };
  const link = parseDesignLink(pathname + search);
  if (link) return { kind: "project", projectId: link.projectId };
  // A project link with a query we can't read still opens the project.
  const projectId = pathname.slice(3).split("/")[0] ?? "";
  const bare = parseDesignLink(`/p/${projectId}`);
  return bare
    ? { kind: "project", projectId: bare.projectId }
    : { kind: "stand-in" };
}
