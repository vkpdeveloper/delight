//! Content fingerprints for idempotent retries.

use delight_protocol::WriteRequest;

const FNV_OFFSET: u128 = 0x6c62_272e_07bb_0142_62b8_2175_6295_c58d;
const FNV_PRIME: u128 = 0x0000_0000_0100_0000_0000_0000_0000_013b;

/// A 128-bit FNV-1a fingerprint of a request's canonical JSON, as 32
/// lowercase hex characters.
///
/// `dryRun` is left out, so a dry run and the real write of the same batch
/// share a fingerprint. Two requests with the same fingerprint carry the
/// same ops, expectations and label, which is what makes a retry under the
/// same operation ID safe to answer from the stored receipt.
pub fn request_fingerprint(request: &WriteRequest) -> String {
    let mut canonical = request.clone();
    canonical.dry_run = false;
    let bytes = serde_json::to_vec(&canonical).unwrap_or_default();
    let mut hash = FNV_OFFSET;
    for byte in bytes {
        hash ^= u128::from(byte);
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    format!("{hash:032x}")
}
