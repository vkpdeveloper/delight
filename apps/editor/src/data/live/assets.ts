// Where the server serves an asset's bytes: the library as it is now, or as
// a checkpoint saved it, so an image removed since still shows in history.

import type { AssetId, CheckpointId } from "@delight/protocol";

export function assetPath(
  projectId: string,
  assetId: AssetId,
  checkpointId?: CheckpointId,
): string {
  const base = `/api/assets/${encodeURIComponent(projectId)}`;
  const asset = encodeURIComponent(assetId);
  if (!checkpointId) return `${base}/${asset}`;
  return `${base}/checkpoints/${encodeURIComponent(checkpointId)}/${asset}`;
}
