// The library as the feature panels take it: plain arrays, built once per
// library revision from the sync client's maps.

import type { Library } from "@delight/protocol";
import type { LibraryState } from "@delight/sync-client";

export const EMPTY_LIBRARY: Library = {
  revision: 0,
  collections: [],
  variables: [],
  components: [],
  assets: [],
};

const cache = new WeakMap<LibraryState, Library>();

export function toLibrary(state: LibraryState | undefined): Library {
  if (!state) return EMPTY_LIBRARY;
  let library = cache.get(state);
  if (!library) {
    library = {
      revision: state.revision,
      collections: [...state.collections.values()],
      variables: [...state.variables.values()],
      components: [...state.components.values()],
      assets: [...state.assets.values()],
    };
    cache.set(state, library);
  }
  return library;
}
