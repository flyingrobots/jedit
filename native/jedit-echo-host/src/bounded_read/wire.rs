//! The wire shapes of the bounded-read capability: what a client sends and
//! what the host answers. Encoding and decoding happen here, at the boundary;
//! `super` works on typed values.

use serde::{Deserialize, Serialize};

use crate::error::{HostError, HostResult};

/// A node's identity within a warp.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct NodeAddress {
    #[serde(rename = "warpId")]
    pub warp_id: String,
    #[serde(rename = "nodeId")]
    pub node_id: String,
}

/// The typed address a bounded read addresses.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct TypedAddress {
    #[serde(rename = "warpId")]
    pub warp_id: String,
    #[serde(rename = "nodeId")]
    pub node_id: String,
    #[serde(rename = "typeId")]
    pub type_id: String,
}

/// What a node of the session's worldline holds.
#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Attachment {
    /// An atom of `type_id`: the payload bytes in lowercase hex.
    Atom {
        #[serde(rename = "typeId")]
        type_id: String,
        #[serde(rename = "bytesHex")]
        bytes_hex: String,
    },
    /// A non-atom attachment.
    Descend,
    /// A coordinate the worldline holds nothing at.
    Absent,
}

#[derive(Debug, Deserialize)]
pub struct Fact {
    #[serde(rename = "warpId")]
    pub warp_id: String,
    #[serde(rename = "nodeId")]
    pub node_id: String,
    pub attachment: Attachment,
}

/// Which evaluation basis a read is built on.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum BasisChoice {
    /// The worldline's parent now.
    Current,
    /// The parent when the session was opened.
    Opening,
}

#[derive(Debug, Deserialize)]
pub struct ReadSpec {
    pub address: TypedAddress,
    #[serde(rename = "expectedHex")]
    pub expected_hex: String,
    /// The semantic budget `B`, in units of `ambyte-tariff/2`.
    pub budget: u64,
    pub aperture: Vec<NodeAddress>,
    pub basis: BasisChoice,
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum ObservedOutcome {
    Value {
        #[serde(rename = "bytesHex")]
        bytes_hex: String,
    },
    Failure {
        code: &'static str,
    },
}

#[derive(Debug, Serialize)]
pub struct ObservedRead {
    pub kind: &'static str,
    #[serde(rename = "warpId")]
    pub warp_id: String,
    #[serde(rename = "nodeId")]
    pub node_id: String,
    #[serde(rename = "typeId")]
    pub type_id: String,
}

/// The Ambyte observation of an evaluated read.
#[derive(Debug, Serialize)]
pub struct Observation {
    /// SHA-256 of the canonical observation bytes, lowercase hex.
    pub digest: String,
    pub charge: u64,
    #[serde(rename = "canonicalHex")]
    pub canonical_hex: String,
    pub outcome: ObservedOutcome,
    pub reads: Vec<ObservedRead>,
}

#[derive(Debug, Serialize)]
pub struct Violation {
    pub code: &'static str,
    pub capability: Option<&'static str>,
    pub charge: u64,
    /// The admitted bound `U`, for `charge-exceeds-bound` only.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bound: Option<u64>,
}

/// How one submission settled.
#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Posture {
    Committed,
    Failed,
    RefusedStale,
    RefusedOutsideKeys,
    ReadOutsideAperture,
    Violated,
    /// Refused at invocation admission before evaluation; no outcome exists.
    AdmissionObstructed,
    /// Neither settled nor obstructed.
    Unsettled,
    /// An id Echo never witnessed from this session.
    UnknownSubmission,
}

/// Why a batch stopped after some reads were accepted: the accepted reads are
/// in the response, pending, and a tick can advance them.
#[derive(Debug, Serialize)]
pub struct Halt {
    pub code: &'static str,
    pub message: String,
}

#[derive(Debug, Serialize)]
pub struct ReadResult {
    #[serde(rename = "submissionId")]
    pub submission_id: String,
    pub posture: Posture,
    /// The commit of a committed read.
    #[serde(rename = "commitId", skip_serializing_if = "Option::is_none")]
    pub commit_id: Option<String>,
    /// The commit of the unit that decided a non-committing read, if any.
    #[serde(rename = "decidedByCommitId", skip_serializing_if = "Option::is_none")]
    pub decided_by_commit_id: Option<String>,
    /// The identity of the basis a stale read named.
    #[serde(rename = "evaluationBasisId", skip_serializing_if = "Option::is_none")]
    pub evaluation_basis_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub observation: Option<Observation>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub violation: Option<Violation>,
    /// The address an aperture stop was about to read.
    #[serde(rename = "stoppedAt", skip_serializing_if = "Option::is_none")]
    pub stopped_at: Option<NodeAddress>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub obstruction: Option<String>,
}

impl ReadResult {
    /// The answer for an id Echo never witnessed.
    pub fn unknown(submission: &[u8; 32]) -> Self {
        Self {
            submission_id: hex::encode(submission),
            posture: Posture::UnknownSubmission,
            commit_id: None,
            decided_by_commit_id: None,
            evaluation_basis_id: None,
            observation: None,
            violation: None,
            stopped_at: None,
            obstruction: None,
        }
    }
}

/// Parses 32 lowercase-hex bytes.
pub fn parse32(label: &str, value: &str) -> HostResult<[u8; 32]> {
    let bytes = hex::decode(value)
        .map_err(|error| HostError::InvalidRequest(format!("{label} is not hex: {error}")))?;
    bytes
        .try_into()
        .map_err(|_| HostError::InvalidRequest(format!("{label} must contain 32 bytes")))
}

/// Parses any lowercase-hex bytes.
pub fn parse_bytes(label: &str, value: &str) -> HostResult<Vec<u8>> {
    hex::decode(value)
        .map_err(|error| HostError::InvalidRequest(format!("{label} is not hex: {error}")))
}
