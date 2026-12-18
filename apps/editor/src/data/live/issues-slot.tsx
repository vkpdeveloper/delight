// The issues panel on the live project (W2-03): the runtime's stored
// findings, kept current by the issues subscription; fixes and exceptions
// leave as writes; reveal opens the layer on its page.

import type {
  ActorId,
  CheckSummary,
  Issue,
  NodeId,
  Op,
} from "@delight/protocol";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type IssuePlaces,
  IssuesPanel,
  type RevealTarget,
  ruleName,
} from "@/features/issues";
import { readableError } from "@/lib/readable-error";
import { useEditor } from "@/shell/context";
import type { PanelSlotProps } from "@/shell/slots";
import { renderActor, useActors, useLiveSession, useLiveView } from "./context";

function message(error: unknown): string {
  return readableError(error, "The change couldn't be saved. Try again.");
}

export function LiveIssuesSlot(_props: PanelSlotProps) {
  const session = useLiveSession();
  const view = useLiveView();
  const actors = useActors(session);
  const { actions } = useEditor();
  const [checks, setChecks] = useState<CheckSummary | undefined>();

  useEffect(() => session.client.watch({ kind: "issues" }), [session]);
  const stored = useSyncExternalStore(
    session.client.subscribe,
    () => session.client.getSnapshot().issues,
    () => session.client.getSnapshot().issues,
  );
  const issues = useMemo(() => [...stored.values()], [stored]);

  const places = useMemo<IssuePlaces>(() => {
    const pages = new Map(view.pages.map((page) => [page.id, page.name]));
    const components = new Map(
      view.library.components.map((component) => [
        component.id,
        component.name,
      ]),
    );
    const variables = new Map(
      view.library.variables.map((variable) => [variable.id, variable.name]),
    );
    return {
      pageName: (id) => pages.get(id),
      artboardName: (id) => view.artboards.get(id)?.name,
      nodeName: (id) => session.findNode(id as NodeId, view)?.name,
      componentName: (id) => components.get(id),
      variableName: (id) => variables.get(id),
      modeName: (collectionId, modeId) =>
        view.library.collections
          .find((collection) => collection.id === collectionId)
          ?.modes.find((mode) => mode.id === modeId)?.name,
    };
  }, [session, view]);

  const actor = useCallback(
    (id: string) => actors.get(id as ActorId),
    [actors],
  );

  const onReveal = useCallback(
    (target: RevealTarget) => {
      if (target.nodeId) {
        actions.focusNode(target.nodeId);
      } else if (target.artboardId) {
        actions.focusNode(target.artboardId);
      }
    },
    [actions],
  );

  const write = useCallback(
    async (ops: Op[], label: string) => {
      try {
        const result = await session.writeForResult({ ops, label });
        setChecks(result.checks);
      } catch (error) {
        throw new Error(message(error));
      }
    },
    [session],
  );

  return (
    <IssuesPanel
      issues={issues}
      actor={actor}
      places={places}
      checks={checks}
      canEdit
      onReveal={onReveal}
      onApplyFix={(issue: Issue, fix) =>
        write(fix.ops, `Fix ${ruleName(issue.rule).toLowerCase()}`)
      }
      onRecordException={(issue: Issue, op) =>
        write([op], `Allow ${ruleName(issue.rule).toLowerCase()}`)
      }
      onSendToAgent={async (_issue, reference) => {
        await navigator.clipboard.writeText(reference);
      }}
      origin={window.location.origin}
      renderActor={renderActor}
    />
  );
}
