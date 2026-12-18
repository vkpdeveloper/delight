// Which screen an address opens. `/` and `/start` open the projects home;
// `/p/<project>` with an optional design link query opens that live
// project; `/stand-in` opens the stand-in editor, which needs no runtime.
// `/render` is the render page. Any other address, and a project link we
// can't read, opens the projects home rather than sample data.

import { parseDesignLink } from "@delight/protocol";

export type Route =
  | { kind: "project"; projectId: string }
  | { kind: "render" }
  | { kind: "stand-in" }
  | { kind: "start" };

/** The projects home. The editor's menu links back to it. */
export const HOME_PATH = "/";

export function matchRoute(pathname: string, search = ""): Route {
  // The page the runtime's headless browser draws renders in.
  if (pathname === "/render") return { kind: "render" };
  if (pathname === "/start" || pathname === "/start/") return { kind: "start" };
  if (pathname === "/stand-in" || pathname === "/stand-in/") {
    return { kind: "stand-in" };
  }
  if (pathname === HOME_PATH || pathname === "") return { kind: "start" };
  if (!pathname.startsWith("/p/")) return { kind: "start" };
  const link = parseDesignLink(pathname + search);
  if (link) return { kind: "project", projectId: link.projectId };
  // A project link with a query we can't read still opens the project.
  const projectId = pathname.slice(3).split("/")[0] ?? "";
  const bare = parseDesignLink(`/p/${projectId}`);
  return bare
    ? { kind: "project", projectId: bare.projectId }
    : { kind: "start" };
}
