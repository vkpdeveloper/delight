// Applies snapshots and patch changes to a SyncState, copying each
// collection at most once per message.

import type {
  ActorId,
  Artboard,
  ArtboardId,
  Asset,
  AssetId,
  Change,
  CollectionId,
  ComponentDefinition,
  ComponentId,
  ExceptionId,
  Issue,
  IssueId,
  Node,
  NodeId,
  Page,
  PageId,
  PolicyException,
  PresenceState,
  Snapshot,
  Subscription,
  Variable,
  VariableCollection,
  VariableId,
} from "@delight/protocol";
import type { SyncState } from "./state";

/** One node that a snapshot or patch added, changed or removed. */
export interface NodeEdit {
  artboardId: ArtboardId;
  nodeId: NodeId;
  before?: Node;
  /** Absent when the node was removed. */
  after?: Node;
}

/** A copy-on-write view of a SyncState for one message. */
export class Mutation {
  /** Nodes added, changed or removed, in the order they were applied. */
  readonly nodeEdits: NodeEdit[] = [];

  private state: SyncState;
  private pages?: Map<PageId, Page>;
  private artboards?: Map<ArtboardId, Artboard>;
  private nodes?: Map<ArtboardId, ReadonlyMap<NodeId, Node>>;
  private readonly copiedNodeMaps = new Set<ArtboardId>();
  private presence?: Map<ActorId, PresenceState>;
  private issues?: Map<IssueId, Issue>;
  private exceptions?: Map<ExceptionId, PolicyException>;
  private library?: MutableLibrary;
  private copiedLibraryParts = new Set<LibraryPart>();
  private fieldsChanged = false;

  constructor(state: SyncState) {
    this.state = state;
  }

  /** The state with every change applied. */
  finish(): SyncState {
    const next: SyncState = { ...this.state };
    if (this.pages) next.pages = this.pages;
    if (this.artboards) next.artboards = this.artboards;
    if (this.nodes) next.nodes = this.nodes;
    if (this.presence) next.presence = this.presence;
    if (this.issues) next.issues = this.issues;
    if (this.exceptions) next.exceptions = this.exceptions;
    if (this.library) next.library = { ...this.library };
    return next;
  }

  /** Whether anything changed. */
  get changed(): boolean {
    return (
      this.pages !== undefined ||
      this.artboards !== undefined ||
      this.nodes !== undefined ||
      this.presence !== undefined ||
      this.issues !== undefined ||
      this.exceptions !== undefined ||
      this.library !== undefined ||
      this.fieldsChanged
    );
  }

  /** Replaces top-level fields that are not collections. */
  set(fields: Partial<SyncState>): void {
    this.state = { ...this.state, ...fields };
    this.fieldsChanged = true;
  }

  /** Replaces what a subscription covers with its snapshot. */
  applySnapshot(subscription: Subscription, snapshot: Snapshot): void {
    switch (snapshot.kind) {
      case "outline": {
        this.set({ project: snapshot.project });
        this.pages = new Map(snapshot.pages.map((page) => [page.id, page]));
        this.artboards = new Map(
          snapshot.artboards.map((artboard) => [artboard.id, artboard]),
        );
        return;
      }
      case "library": {
        const { library, policy, exceptions } = snapshot;
        this.library = {
          revision: library.revision,
          collections: new Map(library.collections.map((c) => [c.id, c])),
          variables: new Map(library.variables.map((v) => [v.id, v])),
          components: new Map(library.components.map((c) => [c.id, c])),
          assets: new Map(library.assets.map((a) => [a.id, a])),
        };
        this.copiedLibraryParts = new Set<LibraryPart>([
          "collections",
          "variables",
          "components",
          "assets",
        ]);
        this.set({ policy });
        this.exceptions = new Map(exceptions.map((e) => [e.id, e]));
        return;
      }
      case "artboard": {
        const { artboard, nodes } = snapshot;
        this.artboardMap().set(artboard.id, artboard);
        const before = this.state.nodes.get(artboard.id);
        const fresh = new Map(nodes.map((node) => [node.id, node]));
        if (before) {
          for (const [nodeId, node] of before) {
            const after = fresh.get(nodeId);
            if (after !== node) {
              this.nodeEdits.push({
                artboardId: artboard.id,
                nodeId,
                before: node,
                after,
              });
            }
          }
        }
        for (const node of nodes) {
          if (!before?.has(node.id)) {
            this.nodeEdits.push({
              artboardId: artboard.id,
              nodeId: node.id,
              after: node,
            });
          }
        }
        this.nodeMaps().set(artboard.id, fresh);
        this.copiedNodeMaps.add(artboard.id);
        return;
      }
      case "presence": {
        this.presence = new Map(
          snapshot.presence.map((state) => [state.actor.id, state]),
        );
        return;
      }
      case "issues": {
        const issues = this.issueMap();
        const artboardId =
          subscription.kind === "issues" ? subscription.artboardId : undefined;
        for (const [id, issue] of issues) {
          if (artboardId === undefined || issue.artboardId === artboardId) {
            issues.delete(id);
          }
        }
        for (const issue of snapshot.issues) {
          issues.set(issue.id, issue);
        }
        return;
      }
    }
  }

  /** Applies a patch's changes. Applying the same change twice is harmless. */
  applyChanges(changes: readonly Change[]): void {
    for (const change of changes) {
      this.applyChange(change);
    }
  }

  private applyChange(change: Change): void {
    switch (change.type) {
      case "projectUpdated":
        this.set({ project: change.project });
        return;
      case "pageUpserted":
        this.pageMap().set(change.page.id, change.page);
        return;
      case "pageRemoved":
        this.pageMap().delete(change.id);
        return;
      case "artboardUpserted":
        this.artboardMap().set(change.artboard.id, change.artboard);
        return;
      case "artboardRemoved": {
        this.artboardMap().delete(change.id);
        const nodes = (this.nodes ?? this.state.nodes).get(change.id);
        if (nodes) {
          for (const [nodeId, before] of nodes) {
            this.nodeEdits.push({ artboardId: change.id, nodeId, before });
          }
          this.nodeMaps().delete(change.id);
        }
        return;
      }
      case "nodeUpserted": {
        const { node } = change;
        const nodes = this.nodeMapFor(node.artboardId);
        const before = nodes.get(node.id);
        nodes.set(node.id, node);
        this.nodeEdits.push({
          artboardId: node.artboardId,
          nodeId: node.id,
          before,
          after: node,
        });
        return;
      }
      case "nodeRemoved": {
        const artboardId = this.artboardOfNode(change.id);
        if (artboardId === undefined) {
          return;
        }
        const nodes = this.nodeMapFor(artboardId);
        const before = nodes.get(change.id);
        nodes.delete(change.id);
        this.nodeEdits.push({ artboardId, nodeId: change.id, before });
        return;
      }
      case "collectionUpserted":
        this.collectionMap()?.set(change.collection.id, change.collection);
        return;
      case "collectionRemoved":
        this.collectionMap()?.delete(change.id);
        return;
      case "variableUpserted":
        this.variableMap()?.set(change.variable.id, change.variable);
        return;
      case "variableRemoved":
        this.variableMap()?.delete(change.id);
        return;
      case "componentUpserted":
        this.componentMap()?.set(change.component.id, change.component);
        return;
      case "componentRemoved":
        this.componentMap()?.delete(change.id);
        return;
      case "assetUpserted":
        this.assetMap()?.set(change.asset.id, change.asset);
        return;
      case "assetRemoved":
        this.assetMap()?.delete(change.id);
        return;
      case "issueUpserted":
        this.issueMap().set(change.issue.id, change.issue);
        return;
      case "issueRemoved":
        this.issueMap().delete(change.id);
        return;
      case "policyUpdated":
        this.set({ policy: change.policy });
        return;
      case "exceptionUpserted":
        this.exceptionMap().set(change.exception.id, change.exception);
        return;
      case "exceptionRemoved":
        this.exceptionMap().delete(change.id);
        return;
    }
  }

  /** Sets the library revision after a library patch. */
  setLibraryRevision(revision: number): void {
    const library = this.libraryState();
    if (library) {
      library.revision = revision;
    }
  }

  upsertPresence(state: PresenceState): void {
    this.presenceMap().set(state.actor.id, state);
  }

  removePresence(actorId: ActorId): void {
    this.presenceMap().delete(actorId);
  }

  /** Forgets the nodes of an artboard no longer watched in detail. */
  dropNodes(artboardId: ArtboardId): void {
    if (this.state.nodes.has(artboardId) || this.nodes?.has(artboardId)) {
      this.nodeMaps().delete(artboardId);
    }
  }

  private artboardOfNode(nodeId: NodeId): ArtboardId | undefined {
    const maps = this.nodes ?? this.state.nodes;
    for (const [artboardId, nodes] of maps) {
      if (nodes.has(nodeId)) {
        return artboardId;
      }
    }
    return undefined;
  }

  private pageMap(): Map<PageId, Page> {
    this.pages ??= new Map(this.state.pages);
    return this.pages;
  }

  private artboardMap(): Map<ArtboardId, Artboard> {
    this.artboards ??= new Map(this.state.artboards);
    return this.artboards;
  }

  private nodeMaps(): Map<ArtboardId, ReadonlyMap<NodeId, Node>> {
    this.nodes ??= new Map(this.state.nodes);
    return this.nodes;
  }

  private nodeMapFor(artboardId: ArtboardId): Map<NodeId, Node> {
    const maps = this.nodeMaps();
    const existing = maps.get(artboardId);
    if (existing && this.copiedNodeMaps.has(artboardId)) {
      return existing as Map<NodeId, Node>;
    }
    const copy = new Map(existing ?? []);
    maps.set(artboardId, copy);
    this.copiedNodeMaps.add(artboardId);
    return copy;
  }

  private presenceMap(): Map<ActorId, PresenceState> {
    this.presence ??= new Map(this.state.presence);
    return this.presence;
  }

  private exceptionMap(): Map<ExceptionId, PolicyException> {
    this.exceptions ??= new Map(this.state.exceptions);
    return this.exceptions;
  }

  private issueMap(): Map<IssueId, Issue> {
    this.issues ??= new Map(this.state.issues);
    return this.issues;
  }

  private libraryState(): MutableLibrary | undefined {
    if (this.library) {
      return this.library;
    }
    const base = this.state.library;
    if (!base) {
      return undefined;
    }
    // Parts are copied by claim() before this message changes them.
    this.library = {
      revision: base.revision,
      collections: base.collections as Map<CollectionId, VariableCollection>,
      variables: base.variables as Map<VariableId, Variable>,
      components: base.components as Map<ComponentId, ComponentDefinition>,
      assets: base.assets as Map<AssetId, Asset>,
    };
    return this.library;
  }

  /** The library with `part` copied so this message may change it. */
  private claim(part: LibraryPart): MutableLibrary | undefined {
    const library = this.libraryState();
    if (!library) {
      return undefined;
    }
    if (this.copiedLibraryParts.has(part)) {
      return library;
    }
    this.copiedLibraryParts.add(part);
    switch (part) {
      case "collections":
        library.collections = new Map(library.collections);
        break;
      case "variables":
        library.variables = new Map(library.variables);
        break;
      case "components":
        library.components = new Map(library.components);
        break;
      case "assets":
        library.assets = new Map(library.assets);
        break;
    }
    return library;
  }

  private collectionMap(): Map<CollectionId, VariableCollection> | undefined {
    return this.claim("collections")?.collections;
  }

  private variableMap(): Map<VariableId, Variable> | undefined {
    return this.claim("variables")?.variables;
  }

  private componentMap(): Map<ComponentId, ComponentDefinition> | undefined {
    return this.claim("components")?.components;
  }

  private assetMap(): Map<AssetId, Asset> | undefined {
    return this.claim("assets")?.assets;
  }
}

type LibraryPart = "collections" | "variables" | "components" | "assets";

/** A LibraryState whose parts this message may replace. */
interface MutableLibrary {
  revision: number;
  collections: Map<CollectionId, VariableCollection>;
  variables: Map<VariableId, Variable>;
  components: Map<ComponentId, ComponentDefinition>;
  assets: Map<AssetId, Asset>;
}
