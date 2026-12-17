import type { Asset, Library, PropValue, Variable } from "@delight/protocol";

/** How a font family stands for embedding in exports and copies. */
export type FontStatus = "embedded" | "restricted" | "unknown" | "missing";

export interface FontRow {
  family: string;
  status: FontStatus;
  /** The font file, when the library has one. */
  asset?: Asset;
  /** The family exports use in its place, when it can't be embedded. */
  fallback?: string;
  /** Tokens that name this family. */
  usedBy: string[];
}

function sameFamily(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function literalFamily(value: PropValue): string | undefined {
  return value.kind === "string" ? value.value : undefined;
}

/** Font families named by tokens, with the tokens that name each one. */
export function referencedFamilies(
  variables: readonly Variable[],
): Map<string, string[]> {
  const families = new Map<string, string[]>();
  const add = (family: string | undefined, token: string) => {
    const name = family?.trim();
    if (!name) {
      return;
    }
    const key =
      [...families.keys()].find((existing) => sameFamily(existing, name)) ??
      name;
    const users = families.get(key) ?? [];
    if (!users.includes(token)) {
      users.push(token);
    }
    families.set(key, users);
  };
  for (const variable of variables) {
    for (const value of Object.values(variable.values)) {
      if (
        value.kind === "fontFamily" ||
        (value.kind === "string" && variable.type === "fontFamily")
      ) {
        add(value.value, variable.name);
      } else if (value.kind === "typography") {
        add(literalFamily(value.fontFamily), variable.name);
      }
    }
  }
  return families;
}

/**
 * Every font the project uses or holds: its file, whether exports can embed
 * it, and what they use instead when they can't.
 */
export function fontRows(library: Library): FontRow[] {
  const families = referencedFamilies(library.variables);
  const rows: FontRow[] = [];
  const fonts = library.assets.filter((asset) => asset.kind === "font");
  for (const asset of fonts) {
    const usedBy =
      [...families.entries()].find(([family]) =>
        sameFamily(family, asset.name),
      )?.[1] ?? [];
    rows.push({
      family: asset.name,
      asset,
      status:
        asset.license === "redistributable"
          ? "embedded"
          : asset.license === "restricted"
            ? "restricted"
            : "unknown",
      fallback:
        asset.license === "redistributable" ? undefined : asset.fallbackFamily,
      usedBy,
    });
  }
  for (const [family, usedBy] of families) {
    if (!fonts.some((asset) => sameFamily(asset.name, family))) {
      rows.push({ family, status: "missing", usedBy });
    }
  }
  const order: Record<FontStatus, number> = {
    missing: 0,
    restricted: 1,
    unknown: 2,
    embedded: 3,
  };
  return rows.sort(
    (a, b) =>
      order[a.status] - order[b.status] || a.family.localeCompare(b.family),
  );
}

/** One sentence on what exports do with a font. */
export function fontStatusText(row: FontRow): string {
  const fallback = row.fallback ?? "the browser's default font";
  switch (row.status) {
    case "embedded":
      return "Embedded in exports.";
    case "restricted":
      return `Its license doesn't allow embedding, so exports use ${fallback}.`;
    case "unknown":
      return `Its license is unknown, so it isn't embedded and exports use ${fallback}.`;
    case "missing":
      return `No font file is in the library, so exports use ${fallback}.`;
  }
}

export function fontStatusLabel(status: FontStatus): string | undefined {
  switch (status) {
    case "embedded":
      return undefined;
    case "restricted":
      return "Restricted";
    case "unknown":
      return "License unknown";
    case "missing":
      return "Missing";
  }
}

/** `98 KB`, `1.6 MB`. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** What a row says about an asset's file. */
export function describeAsset(asset: Asset): string {
  const size = formatBytes(asset.bytes);
  if (asset.kind === "image" && asset.width && asset.height) {
    return `${asset.width} × ${asset.height} · ${size}`;
  }
  return size;
}

/** The library's copy of an uploaded file, matched by content hash. */
export function duplicateOf(library: Library, asset: Asset): Asset | undefined {
  return library.assets.find((existing) => existing.sha256 === asset.sha256);
}

export function assetMatches(asset: Asset, query: string): boolean {
  const needle = query.trim().toLowerCase();
  return (
    needle === "" ||
    asset.name.toLowerCase().includes(needle) ||
    asset.mime.toLowerCase().includes(needle)
  );
}

/** The file types the upload picker offers. */
export const UPLOAD_ACCEPT =
  "image/png,image/jpeg,image/webp,image/gif,image/svg+xml,image/avif,font/woff2,font/woff,font/ttf,font/otf,.woff2,.woff,.ttf,.otf";
