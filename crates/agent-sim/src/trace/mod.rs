//! The synthetic trace from `docs/plan.md` section 6, for the load harness
//! in `perf/load`.
//!
//! - [`profile`]: the two profiles (`small-server`, `mac-mini-stretch`)
//!   and how a run's length splits into phases.
//! - [`seed`]: projects of 100,000 layers each, built through MCP.
//! - [`writer`]: one simulated client: a write every 2 s, context every
//!   10 s, a checkpoint every 10 min, staggered, plus a synchronized burst
//!   every minute, with the 70/20/10 mix from [`mix`].
//! - [`viewer`] and [`probe`]: live-update timing and the server's queue
//!   and memory while the trace runs.
//! - [`ledger`] and [`integrity`]: every acknowledged write, and the check
//!   that the store still holds each one, from the project files
//!   ([`store`]) or a running server ([`live`]).
//! - [`summary`]: `summary.md`, labelled as a short check when the run is
//!   shorter than the profile's full length.

pub mod cli;
pub mod conn;
pub mod dataset;
pub mod driver;
pub mod integrity;
pub mod ledger;
pub mod live;
pub mod mix;
pub mod probe;
pub mod profile;
pub mod rng;
pub mod seed;
pub mod stats;
pub mod store;
pub mod summary;
pub mod viewer;
pub mod writer;
