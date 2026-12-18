// The Tailwind view: the classes a node's properties make at the active
// breakpoint. Editing the classes writes properties back; a class that
// cannot be read exactly is listed and nothing is applied.

import { type Node, propertySpec } from "@delight/protocol";
import { useId, useState } from "react";
import { keyAt, propsAtBreakpoint } from "../model/props";
import { propertyLabel } from "../model/values";
import { classEdit, type TailwindProblem } from "../tailwind/bridge";
import { useInspector } from "./context";
import { fieldClass } from "./controls";
import { Section } from "./section";

function TailwindEditor({ node }: { node: Node }) {
  const { library, breakpoint, tailwind, emit } = useInspector();
  const id = useId();
  const context = { library };
  const current = propsAtBreakpoint(node, breakpoint);
  const shown = tailwind.toClasses(current, context);
  const [draft, setDraft] = useState<string | null>(null);
  const [problems, setProblems] = useState<TailwindProblem[]>([]);
  const prefix = breakpoint === "base" ? "" : `${breakpoint}:`;

  const apply = () => {
    if (draft === null) return;
    if (draft.trim() === shown.trim()) {
      setDraft(null);
      setProblems([]);
      return;
    }
    const edit = classEdit(tailwind, current, draft, context);
    const fixed =
      breakpoint === "base"
        ? []
        : Object.keys(edit.set)
            .filter((key) => propertySpec(key)?.responsive !== true)
            .map((key) => ({
              // The property, not a class, so the line names it in words.
              className: "",
              message: `${propertyLabel(key)} is the same at every width. Change it at Base.`,
            }));
    const found = [...edit.problems, ...fixed];
    if (found.length > 0) {
      setProblems(found);
      return;
    }
    setProblems([]);
    setDraft(null);
    const set: Record<string, (typeof edit.set)[string]> = {};
    for (const [key, value] of Object.entries(edit.set)) {
      set[keyAt(key, breakpoint)] = value;
    }
    const unset = edit.unset.map((key) => keyAt(key, breakpoint));
    if (Object.keys(set).length === 0 && unset.length === 0) return;
    emit(
      [{ op: "patchNode", nodeId: node.id, set, unset }],
      `Edit classes${breakpoint === "base" ? "" : ` at ${breakpoint}`}`,
    );
  };

  return (
    <div className="col-span-2 flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-2xs text-muted-foreground">
        {breakpoint === "base"
          ? "Classes at every width"
          : `Classes from ${breakpoint} up, written with ${prefix}`}
      </label>
      <textarea
        id={id}
        rows={3}
        spellCheck={false}
        autoComplete="off"
        aria-invalid={problems.length > 0}
        aria-describedby={problems.length > 0 ? `${id}-problems` : undefined}
        value={draft ?? shown}
        disabled={node.locked}
        placeholder="No classes"
        className={`${fieldClass} h-auto min-h-16 resize-y py-1.5 font-mono leading-relaxed break-all`}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            apply();
          } else if (event.key === "Escape") {
            event.preventDefault();
            setDraft(null);
            setProblems([]);
          }
        }}
        onBlur={apply}
      />
      <div id={`${id}-problems`} aria-live="polite" className="min-w-0">
        {problems.length === 0 ? null : (
          <ul className="flex min-w-0 flex-col gap-0.5 text-2xs text-destructive">
            {problems.map((problem) => (
              <li key={`${problem.className}:${problem.message}`}>
                {problem.className === "" ? null : (
                  <>
                    <span className="font-mono">{problem.className}</span>:{" "}
                  </>
                )}
                {problem.message}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** Shown for one node at a time; the editor resets when the node changes. */
export function TailwindSection({ node }: { node: Node }) {
  const { breakpoint } = useInspector();
  return (
    <Section title="Tailwind" defaultOpen={false}>
      <TailwindEditor key={`${node.id}:${breakpoint}`} node={node} />
    </Section>
  );
}
