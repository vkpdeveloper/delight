//! Rendered checks and screenshots: bounds, overflow, contrast and
//! accessible semantics at chosen widths, modes and states.
//!
//! A design is only checked when something actually drew it. The
//! [`RenderService`] queue sends each render to a person's open editor
//! first (its own trusted preview, drawn offscreen so their camera never
//! moves), else to a bounded headless Chromium driven over the DevTools
//! protocol (`DELIGHT_CHROMIUM`, off unless set), else reports the render
//! `unavailable` with reason `render_unavailable`. Nothing is ever reported
//! as passed without a render.
//!
//! - [`report`] is what the render page receives ([`RenderPayload`]) and
//!   sends back ([`PageReport`]): raw measurements, colors and axe-core
//!   results.
//! - [`analyze`] turns a report into the contract's [`LayoutBox`]es,
//!   findings ([`delight_protocol::Issue`] from source `render`) and a
//!   [`delight_protocol::CheckStatus`].
//! - [`service`] is the queue: dedupe, superseded background work, viewer
//!   first, headless fallback, idle shutdown, screenshots and a record of
//!   the conditions every render was drawn under (revision, viewport, font
//!   set, modes and state).
//! - [`chromium`] and [`cdp`] drive headless Chromium.
//!
//! [`LayoutBox`]: delight_protocol::mcp::LayoutBox

pub mod analyze;
pub mod cdp;
pub mod chromium;
pub mod color;
pub mod report;
pub mod service;
pub mod store;
pub mod time;

pub use analyze::{Analysis, AnalysisInput, RENDERER_ACTOR, analyze};
pub use report::{PageAnswer, PageReport, RenderPayload};
pub use service::{
    ALL_CHECKS, Priority, RENDER_UNAVAILABLE, RenderConfig, RenderJob, RenderOutcome, RenderRecord,
    RenderService, RenderStatus, Renderer,
};
