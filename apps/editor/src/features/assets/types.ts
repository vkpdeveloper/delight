import type { Asset, Library } from "@delight/protocol";
import type { LibraryWrite } from "@/features/library/types";

export type { LibraryWrite };

/**
 * Sends a file's bytes to the runtime, which hashes and stores them and
 * answers with the asset record to register. Registering it is a separate
 * `addAsset` op, so a file whose hash is already in the library is skipped.
 */
export type UploadAsset = (file: File) => Promise<Asset>;

export interface AssetsPanelProps {
  library: Library;
  write: LibraryWrite;
  upload: UploadAsset;
  /** Where an image's bytes can be loaded for its thumbnail. */
  assetUrl?: (asset: Asset) => string;
}
