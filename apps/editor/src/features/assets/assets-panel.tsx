import type { Asset, Op } from "@delight/protocol";
import { Pencil, Trash2 } from "lucide-react";
import {
  AnimatePresence,
  MotionConfig,
  motion,
  useReducedMotion,
} from "motion/react";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { IconButton } from "@/components/ui/icon-button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { listLayoutTransition } from "@/features/library/motion";
import {
  Badge,
  Button,
  Collapsible,
  ErrorNotice,
  Notice,
  SearchField,
  TextField,
} from "@/features/library/ui";
import { useWrite } from "@/features/library/write";
import { readableError } from "@/lib/readable-error";
import {
  assetMatches,
  describeAsset,
  duplicateOf,
  type FontRow,
  fontRows,
  fontStatusLabel,
  fontStatusText,
  UPLOAD_ACCEPT,
} from "./model";
import type { AssetsPanelProps } from "./types";

/**
 * Images and fonts in the project library: upload, rename and delete, and
 * which fonts exports can't embed, with the family they use instead.
 */
export function AssetsPanel(props: AssetsPanelProps) {
  return (
    <MotionConfig reducedMotion="user">
      <AssetsPanelInner {...props} />
    </MotionConfig>
  );
}

type Section = "images" | "fonts";

function AssetsPanelInner({
  library,
  write,
  upload,
  assetUrl,
}: AssetsPanelProps) {
  const runner = useWrite(write);
  const reduced = useReducedMotion() ?? false;
  const fileInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<ReadonlySet<Section>>(
    new Set<Section>(["images", "fonts"]),
  );
  const [uploading, setUploading] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [uploadError, setUploadError] = useState<string | undefined>(undefined);

  const images = useMemo(
    () =>
      library.assets
        .filter((asset) => asset.kind === "image" && assetMatches(asset, query))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [library.assets, query],
  );
  const fonts = useMemo(
    () =>
      fontRows(library).filter(
        (row) =>
          query.trim() === "" ||
          row.family.toLowerCase().includes(query.trim().toLowerCase()),
      ),
    [library, query],
  );

  const send = async (op: Op, label: string) => {
    const result = await runner.run({ ops: [op], dryRun: false, label });
    return result !== undefined;
  };

  const uploadFiles = async (files: readonly File[]) => {
    setUploadError(undefined);
    runner.clearError();
    const notes: string[] = [];
    const seen = new Set<string>();
    for (const file of files) {
      setUploading((list) => [...list, file.name]);
      try {
        const asset = await upload(file);
        const existing =
          duplicateOf(library, asset) ??
          (seen.has(asset.sha256) ? asset : undefined);
        if (existing) {
          notes.push(
            `${file.name} is already in the library as ${existing.name}.`,
          );
        } else if (await send({ op: "addAsset", asset }, `Add ${asset.name}`)) {
          seen.add(asset.sha256);
          notes.push(`Added ${asset.name}.`);
        }
      } catch (error) {
        // Keep a reason a person can act on, such as the size limit, and
        // leave out codes, paths and server details.
        setUploadError(
          `${file.name} couldn't be uploaded. ${readableError(error, "Try again.")}`,
        );
      } finally {
        setUploading((list) => list.filter((name) => name !== file.name));
      }
    }
    setMessage(notes.join(" "));
  };

  const toggle = (section: Section) => (next: boolean) =>
    setOpen((current) => {
      const copy = new Set(current);
      if (next) {
        copy.add(section);
      } else {
        copy.delete(section);
      }
      return copy;
    });

  return (
    <ScrollArea className="h-full">
      <section aria-label="Assets" className="flex min-w-0 flex-col gap-2 p-2">
        <div className="flex items-center gap-1.5">
          <div className="min-w-0 flex-1">
            <SearchField
              label="Search assets"
              value={query}
              onChange={setQuery}
            />
          </div>
          <Button
            onClick={() => fileInput.current?.click()}
            disabled={uploading.length > 0}
          >
            Upload
          </Button>
          <input
            ref={fileInput}
            type="file"
            multiple
            accept={UPLOAD_ACCEPT}
            aria-label="Upload images or fonts"
            className="sr-only"
            tabIndex={-1}
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              event.target.value = "";
              void uploadFiles(files);
            }}
          />
        </div>
        <output className="block px-1 text-xs text-muted-foreground empty:hidden">
          {uploading.length > 0
            ? `Uploading ${uploading.join(", ")}…`
            : message}
        </output>
        {/* Already readable, so a file named like data.json isn't mistaken
          for a technical error and replaced. */}
        {uploadError ? <Notice tone="error" title={uploadError} /> : null}
        <ErrorNotice error={runner.error} />
        <Collapsible
          title={`Images (${images.length})`}
          open={open.has("images")}
          onOpenChange={toggle("images")}
        >
          {images.length === 0 ? (
            <p className="px-1.5 py-1 text-xs text-muted-foreground">
              {query ? "No images match." : "No images yet."}
            </p>
          ) : (
            <ul aria-label="Images" className="flex flex-col gap-0.5 py-1">
              <AnimatePresence initial={false}>
                {images.map((asset) => (
                  <motion.li
                    key={asset.id}
                    layout="position"
                    transition={listLayoutTransition(reduced)}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                  >
                    <AssetRow
                      asset={asset}
                      detail={describeAsset(asset)}
                      thumbnail={
                        assetUrl ? (
                          <img
                            src={assetUrl(asset)}
                            alt=""
                            className="size-8 shrink-0 rounded-sm bg-muted object-cover"
                          />
                        ) : (
                          <span
                            aria-hidden="true"
                            className="size-8 shrink-0 rounded-sm bg-muted"
                          />
                        )
                      }
                      pending={runner.pending}
                      onRename={(name) =>
                        send(
                          { op: "renameAsset", assetId: asset.id, name },
                          `Rename ${asset.name}`,
                        )
                      }
                      onDelete={() =>
                        send(
                          { op: "deleteAsset", assetId: asset.id },
                          `Delete ${asset.name}`,
                        )
                      }
                    />
                  </motion.li>
                ))}
              </AnimatePresence>
            </ul>
          )}
        </Collapsible>
        <Collapsible
          title={`Fonts (${fonts.length})`}
          open={open.has("fonts")}
          onOpenChange={toggle("fonts")}
        >
          {fonts.length === 0 ? (
            <p className="px-1.5 py-1 text-xs text-muted-foreground">
              {query ? "No fonts match." : "No fonts yet."}
            </p>
          ) : (
            <ul aria-label="Fonts" className="flex flex-col gap-0.5 py-1">
              <AnimatePresence initial={false}>
                {fonts.map((row) => (
                  <motion.li
                    key={row.asset?.id ?? `missing:${row.family}`}
                    layout="position"
                    transition={listLayoutTransition(reduced)}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                  >
                    <FontItem
                      row={row}
                      pending={runner.pending}
                      onRename={(asset, name) =>
                        send(
                          { op: "renameAsset", assetId: asset.id, name },
                          `Rename ${asset.name}`,
                        )
                      }
                      onDelete={(asset) =>
                        send(
                          { op: "deleteAsset", assetId: asset.id },
                          `Delete ${asset.name}`,
                        )
                      }
                    />
                  </motion.li>
                ))}
              </AnimatePresence>
            </ul>
          )}
        </Collapsible>
      </section>
    </ScrollArea>
  );
}

function FontItem({
  row,
  pending,
  onRename,
  onDelete,
}: {
  row: FontRow;
  pending: boolean;
  onRename: (asset: Asset, name: string) => Promise<boolean>;
  onDelete: (asset: Asset) => Promise<boolean>;
}) {
  const label = fontStatusLabel(row.status);
  const detail = (
    <>
      <span>{fontStatusText(row)}</span>
      {row.usedBy.length > 0 ? (
        <span>Used by {row.usedBy.join(", ")}</span>
      ) : null}
    </>
  );
  const flag = label ? <Badge tone="warning">{label}</Badge> : null;
  if (!row.asset) {
    return (
      <div className="flex flex-col gap-0.5 rounded-md px-1.5 py-1 text-xs">
        <span className="flex items-center gap-1.5">
          <span className="font-medium">{row.family}</span>
          {flag}
        </span>
        <span className="flex flex-col text-muted-foreground">{detail}</span>
      </div>
    );
  }
  const asset = row.asset;
  return (
    <AssetRow
      asset={asset}
      flag={flag}
      detail={
        <span className="flex flex-col">
          <span>{describeAsset(asset)}</span>
          {detail}
        </span>
      }
      thumbnail={
        <span
          aria-hidden="true"
          className="flex size-8 shrink-0 items-center justify-center rounded-sm bg-muted text-sm"
        >
          Aa
        </span>
      }
      pending={pending}
      onRename={(name) => onRename(asset, name)}
      onDelete={() => onDelete(asset)}
    />
  );
}

function AssetRow({
  asset,
  detail,
  thumbnail,
  flag,
  pending,
  onRename,
  onDelete,
}: {
  asset: Asset;
  detail: ReactNode;
  thumbnail: ReactNode;
  flag?: ReactNode;
  pending: boolean;
  onRename: (name: string) => Promise<boolean>;
  onDelete: () => Promise<boolean>;
}) {
  const [mode, setMode] = useState<"view" | "rename" | "delete">("view");
  const [name, setName] = useState(asset.name);
  const trimmed = name.trim();
  const rowRef = useRef<HTMLDivElement>(null);
  const moved = useRef(false);

  // Keep focus with the row as it switches between viewing, renaming and
  // confirming a delete.
  useEffect(() => {
    const row = rowRef.current;
    if (!row) {
      return;
    }
    if (mode === "view") {
      if (moved.current) {
        row.querySelector<HTMLElement>("[data-focus-view]")?.focus();
      }
      return;
    }
    moved.current = true;
    row
      .querySelector<HTMLElement>(
        mode === "rename" ? "input" : "[data-focus-delete]",
      )
      ?.focus();
  }, [mode]);

  const save = async () => {
    if (trimmed === "" || trimmed === asset.name) {
      setMode("view");
      return;
    }
    if (await onRename(trimmed)) {
      setMode("view");
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void save();
    } else if (event.key === "Escape") {
      event.preventDefault();
      setName(asset.name);
      setMode("view");
    }
  };

  return (
    <div
      ref={rowRef}
      className="flex items-start gap-2 rounded-md px-1.5 py-1 text-xs hover:bg-accent/60"
    >
      {thumbnail}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {mode === "rename" ? (
          <TextField
            label={`New name for ${asset.name}`}
            hideLabel
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={onKeyDown}
          />
        ) : (
          <span className="flex items-center gap-1.5">
            <span className="truncate font-medium">{asset.name}</span>
            {flag}
          </span>
        )}
        <span className="text-muted-foreground">{detail}</span>
        {mode === "delete" ? (
          <span className="text-foreground">
            Delete {asset.name}? If layers still use it, the library keeps it
            and says where.
          </span>
        ) : null}
        {/* Saving or deleting asks under the name, where the words have
            the row's whole width. */}
        {mode === "rename" ? (
          <div className="flex gap-1 pt-0.5">
            <Button
              size="xs"
              variant="default"
              disabled={pending}
              onClick={save}
            >
              Save
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setMode("view")}>
              Cancel
            </Button>
          </div>
        ) : null}
        {mode === "delete" ? (
          <div className="flex gap-1 pt-0.5">
            <Button
              size="xs"
              variant="destructive"
              data-focus-delete
              disabled={pending}
              onClick={async () => {
                if (await onDelete()) {
                  setMode("view");
                }
              }}
            >
              Yes, delete
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setMode("view")}>
              Keep it
            </Button>
          </div>
        ) : null}
      </div>
      {mode === "view" ? (
        <div className="flex shrink-0 gap-0.5">
          <IconButton
            label={`Rename ${asset.name}`}
            icon={Pencil}
            className="size-6"
            data-focus-view
            onClick={() => {
              setName(asset.name);
              setMode("rename");
            }}
          />
          <IconButton
            label={`Delete ${asset.name}`}
            icon={Trash2}
            className="size-6"
            onClick={() => setMode("delete")}
          />
        </div>
      ) : null}
    </div>
  );
}
