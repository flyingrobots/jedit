//! The host's ceilings for the bounded-read capability. Each is a stated
//! choice of this host, not a figure Echo requires, unless noted.

use crate::error::{HostError, HostResult};

/// The longest request line the host reads, in bytes. Room for the one
/// negative fixture of W9: an atom of `M + 1` bytes is 2,097,154 hexadecimal
/// characters, and a session may hold twice that in atoms.
pub const MAX_FRAME_BYTES: usize = 8 * 1024 * 1024;
/// Echo's retained host limit for a package (`max_package_bytes`, the
/// `ambyte-node-atom-read` manifest).
pub const MAX_PACKAGE_BYTES: usize = 65_536;
/// `M + 1`: the largest atom a fact may hold, so that `too_large` is testable.
pub const MAX_ATOM_BYTES: usize = 1_048_577;
/// The atom bytes one session may hold in all.
pub const MAX_SESSION_ATOM_BYTES: usize = 2 * MAX_ATOM_BYTES;
/// The facts one session may hold.
pub const MAX_FACTS: usize = 64;
/// The sessions open at once.
pub const MAX_SESSIONS: usize = 8;
/// Echo's candidate window per head (`crates/warp-core/src/echo_operation.rs`,
/// 64): the reads one session may have unsettled at once.
pub const ADMISSION_WINDOW: usize = 64;
/// The nodes of one aperture or one authorization.
pub const MAX_APERTURE_NODES: usize = 16;
/// The bytes of a session key.
pub const MAX_KEY_BYTES: usize = 64;
/// Echo's retained execution ceilings for the package: `budget_ceiling`
/// (`max_steps`, `max_allocated_bytes`, `max_output_bytes`), the target
/// configuration's `maxReads` and `maxReadBytes` (`M`).
pub const CEILING_STEPS: u64 = 1_048_576;
pub const CEILING_ALLOCATED_BYTES: u64 = 16_777_216;
pub const CEILING_OUTPUT_BYTES: u64 = 8_388_608;
pub const CEILING_READS: u64 = 64;
pub const CEILING_READ_BYTES: u64 = 1_048_576;

fn too_many(what: &str, got: usize, limit: usize) -> HostError {
    HostError::InvalidRequest(format!("{what}: {got} exceeds the host limit {limit}"))
}

pub fn within(what: &str, got: usize, limit: usize) -> HostResult<()> {
    if got > limit {
        return Err(too_many(what, got, limit));
    }
    Ok(())
}

/// A session key is 1 to 64 bytes of `A-Z a-z 0-9 . _ -`.
pub fn session_key(key: &str) -> HostResult<()> {
    let lawful = !key.is_empty()
        && key.len() <= MAX_KEY_BYTES
        && key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'));
    if lawful {
        Ok(())
    } else {
        Err(HostError::InvalidRequest(format!(
            "session key must be 1 to {MAX_KEY_BYTES} bytes of A-Z a-z 0-9 . _ -"
        )))
    }
}
