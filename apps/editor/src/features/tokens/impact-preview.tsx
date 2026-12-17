import type { DryRunReport, ModeId, Variable } from "@delight/protocol";
import { Badge, plural } from "@/features/library/ui";
import { cn } from "@/lib/utils";
import { artboardsByMode, type LibraryIndex, tierLabel } from "./model";
import type { ArtboardSummary } from "./types";

/**
 * What a token change reaches, from the runtime's dry run: dependent tokens,
 * linked instances and the affected artboards grouped by mode, with the
 * edited mode marked. Nothing is materialized to compute it.
 */
export function ImpactPreview({
  index,
  variable,
  modeId,
  report,
  artboards,
}: {
  index: LibraryIndex;
  variable: Variable;
  /** The mode being edited, or undefined when every mode changes. */
  modeId?: ModeId;
  report: DryRunReport;
  artboards: readonly ArtboardSummary[];
}) {
  const dependents = report.affectedVariables
    .filter((id) => id !== variable.id)
    .map((id) => index.variables.get(id))
    .filter((v): v is Variable => v !== undefined);
  const collection = index.collections.get(variable.collectionId);
  const byMode = collection
    ? artboardsByMode(collection, artboards, report.affectedArtboards)
    : [];
  return (
    <section
      aria-label="Impact preview"
      className="flex flex-col gap-3 rounded-md bg-muted/60 p-2.5 text-xs"
    >
      <div className="grid grid-cols-3 gap-2">
        <Figure label="Dependent tokens" value={dependents.length} />
        <Figure label="Linked instances" value={report.affectedInstances} />
        <Figure label="Artboards" value={report.affectedArtboards.length} />
      </div>
      <p className="text-muted-foreground">
        {plural(dependents.length, "dependent token")},{" "}
        {plural(report.affectedInstances, "linked instance")} and{" "}
        {plural(report.affectedArtboards.length, "artboard")} would update.
      </p>
      {dependents.length > 0 ? (
        <div className="flex flex-col gap-1">
          <h4 className="font-medium">Dependents</h4>
          <ul className="flex flex-col gap-0.5">
            {dependents.map((dependent) => (
              <li key={dependent.id} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-mono">
                  {dependent.name}
                </span>
                <Badge>{tierLabel(dependent.tier)}</Badge>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {byMode.length > 0 ? (
        <div className="flex flex-col gap-1">
          <h4 className="font-medium">Artboards by mode</h4>
          <ul className="flex flex-col gap-1">
            {byMode.map((group) => {
              const changes = modeId === undefined || group.modeId === modeId;
              return (
                <li
                  key={group.modeId}
                  className={cn(
                    "flex flex-col gap-0.5 rounded-sm px-1.5 py-1",
                    changes ? "bg-card ring-1 ring-border" : "opacity-70",
                  )}
                >
                  <span className="font-medium">
                    {group.modeName}: {changes ? "changes" : "keeps its look"}
                  </span>
                  <span className="text-muted-foreground">
                    {group.artboards.length === 0
                      ? "No artboards"
                      : group.artboards.map((a) => a.name).join(", ")}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {report.likelyConflicts.length > 0 ? (
        <div className="flex flex-col gap-1">
          <h4 className="font-medium">Likely conflicts</h4>
          <ul className="list-disc pl-4">
            {report.likelyConflicts.map((conflict) => (
              <li
                key={`${conflict.nodeId ?? ""}:${conflict.property ?? ""}:${conflict.reason}`}
              >
                {conflict.reason}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function Figure({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex flex-col rounded-sm bg-card px-2 py-1.5 ring-1 ring-border">
      <span className="text-base font-semibold tabular-nums">{value}</span>
      <span className="text-2xs text-muted-foreground">{label}</span>
    </div>
  );
}
