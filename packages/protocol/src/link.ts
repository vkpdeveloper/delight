// Mirrors crates/protocol/src/link.rs: design links.
//
// A link names a project and optionally a page, artboard, nodes and a
// checkpoint:
// `/p/<project>?page=<page>&artboard=<artboard>&node=<n1>,<n2>&checkpoint=<cp>`.
// Links carry stable IDs only and never grant access by themselves. Opening
// one locates the target and fits it in view; a deleted target falls back to
// its nearest surviving parent with an explanation.

import { z } from "zod";
import {
  ArtboardIdSchema,
  CheckpointIdSchema,
  NodeIdSchema,
  PageIdSchema,
  ProjectIdSchema,
} from "./ids";

export const DesignLinkSchema = z.object({
  projectId: ProjectIdSchema,
  pageId: PageIdSchema.optional(),
  artboardId: ArtboardIdSchema.optional(),
  nodeIds: z.array(NodeIdSchema).default([]),
  checkpointId: CheckpointIdSchema.optional(),
});
export type DesignLink = z.infer<typeof DesignLinkSchema>;

/** A link to a whole project. */
export function designLinkForProject(projectId: string): DesignLink {
  return { projectId, nodeIds: [] };
}

/** The path and query, to append to the runtime's base URL. */
export function designLinkToPath(link: DesignLink): string {
  const query: string[] = [];
  if (link.pageId !== undefined) {
    query.push(`page=${link.pageId}`);
  }
  if (link.artboardId !== undefined) {
    query.push(`artboard=${link.artboardId}`);
  }
  if (link.nodeIds.length > 0) {
    query.push(`node=${link.nodeIds.join(",")}`);
  }
  if (link.checkpointId !== undefined) {
    query.push(`checkpoint=${link.checkpointId}`);
  }
  const path = `/p/${link.projectId}`;
  return query.length > 0 ? `${path}?${query.join("&")}` : path;
}

/**
 * Parses a path such as `/p/prj_...?artboard=ab_...&node=n_...`, or a full
 * URL ending in one. Unknown query keys are ignored; malformed IDs are
 * rejected with `undefined`.
 */
export function parseDesignLink(link: string): DesignLink | undefined {
  const start = link.indexOf("/p/");
  if (start < 0) {
    return undefined;
  }
  const rest = link.slice(start + 3);
  const mark = rest.indexOf("?");
  const head = mark < 0 ? rest : rest.slice(0, mark);
  const query = mark < 0 ? "" : rest.slice(mark + 1);
  const projectId = head.replace(/\/+$/, "");
  if (!ProjectIdSchema.safeParse(projectId).success) {
    return undefined;
  }
  const parsed = designLinkForProject(projectId);
  for (const pair of query.split("&")) {
    if (pair === "") {
      continue;
    }
    const equals = pair.indexOf("=");
    if (equals < 0) {
      return undefined;
    }
    const key = pair.slice(0, equals);
    const value = pair.slice(equals + 1);
    if (key === "page") {
      if (!PageIdSchema.safeParse(value).success) {
        return undefined;
      }
      parsed.pageId = value;
    } else if (key === "artboard") {
      if (!ArtboardIdSchema.safeParse(value).success) {
        return undefined;
      }
      parsed.artboardId = value;
    } else if (key === "node") {
      const nodeIds = value.split(",");
      if (!nodeIds.every((id) => NodeIdSchema.safeParse(id).success)) {
        return undefined;
      }
      parsed.nodeIds = nodeIds;
    } else if (key === "checkpoint") {
      if (!CheckpointIdSchema.safeParse(value).success) {
        return undefined;
      }
      parsed.checkpointId = value;
    }
  }
  return parsed;
}
