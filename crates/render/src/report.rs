//! What the render page receives and what it sends back.
//!
//! The same page code runs in a connected viewer's browser and in headless
//! Chromium (`apps/editor/src/features/render-worker`). It draws the artboard
//! with the editor's own preview renderer, measures it and runs axe-core,
//! and returns a [`PageReport`] of raw measurements. Deciding what counts as
//! overflow or low contrast happens here in Rust ([`crate::analyze`]), so the
//! rules are tested once. The TypeScript mirror lives in the render worker's
//! `types.ts`; `fixtures/page-report-*.json` are read by both test suites.

use crate::color::Rgba;
use delight_protocol::mcp::{InspectCheck, ModeSelection};
use delight_protocol::{Artboard, Library, Node, NodeId, ProjectId};
use serde::{Deserialize, Serialize};

/// One render the page is asked to draw and measure.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderPayload {
    pub job_id: String,
    pub project_id: ProjectId,
    pub artboard: Artboard,
    pub nodes: Vec<Node>,
    pub library: Library,
    /// CSS pixels the artboard is laid out at.
    pub width: f64,
    /// Mode overrides on top of the artboard's own modes.
    #[serde(default)]
    pub modes: ModeSelection,
    /// A preview state such as `hover`, `focus` or `disabled`; absent is rest.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<String>,
    /// The node whose subtree the state applies to, when one was asked for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<NodeId>,
    pub checks: Vec<InspectCheck>,
    /// Whether the page should paint its own screenshot. Headless Chromium
    /// captures through the browser instead.
    #[serde(default)]
    pub screenshot: bool,
}

/// The viewport a render was laid out in.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Viewport {
    pub width: f64,
    pub height: f64,
    #[serde(default = "one")]
    pub device_scale_factor: f64,
}

fn one() -> f64 {
    1.0
}

/// One rendered node, measured in CSS pixels relative to the artboard's
/// top-left corner.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeMetrics {
    pub node_id: NodeId,
    /// The nearest rendered ancestor node, absent for top-level nodes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<NodeId>,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub client_width: f64,
    pub client_height: f64,
    pub scroll_width: f64,
    pub scroll_height: f64,
    /// Computed `overflow-x`: `visible`, `hidden`, `clip`, `scroll` or `auto`.
    #[serde(default = "visible")]
    pub overflow_x: String,
    #[serde(default = "visible")]
    pub overflow_y: String,
    /// Computed `text-overflow`: `clip` or `ellipsis`.
    #[serde(default = "clip")]
    pub text_overflow: String,
    /// Absolutely or fixed positioned: placed on purpose, so it is not held
    /// to its parent's box.
    #[serde(default)]
    pub out_of_flow: bool,
    /// Shown: not `display: none`, `visibility: hidden` or zero-sized.
    #[serde(default = "yes")]
    pub shown: bool,
}

fn visible() -> String {
    "visible".into()
}

fn clip() -> String {
    "clip".into()
}

fn yes() -> bool {
    true
}

/// The text a node shows and the colors it is shown in.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextSample {
    pub node_id: NodeId,
    /// The start of the text, for messages.
    pub text: String,
    pub color: Rgba,
    /// The first solid background behind the text, composited.
    pub background: Rgba,
    /// False when an image, gradient or filter sits behind the text, so the
    /// background color alone doesn't say what the text is read against.
    #[serde(default = "yes")]
    pub background_known: bool,
    pub font_size: f64,
    pub font_weight: f64,
}

/// One axe-core violation, with the nodes it was found on.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AxeViolation {
    /// The axe rule, such as `button-name`.
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub impact: Option<String>,
    pub help: String,
    pub nodes: Vec<AxeNode>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AxeNode {
    /// The design node the element belongs to, when it has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<NodeId>,
    /// axe's short explanation of what to fix.
    #[serde(default)]
    pub summary: String,
}

/// What the page measured.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageReport {
    pub job_id: String,
    /// The artboard's laid-out width and height.
    pub width: f64,
    pub height: f64,
    pub viewport: Viewport,
    /// The font families rendered text used, in order of first use, with
    /// `(generic)` or `(not loaded)` after a family no web font drew.
    #[serde(default)]
    pub fonts: Vec<String>,
    #[serde(default)]
    pub nodes: Vec<NodeMetrics>,
    #[serde(default)]
    pub text: Vec<TextSample>,
    /// axe-core's violations; absent when it couldn't run.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accessibility: Option<Vec<AxeViolation>>,
    /// Why axe-core couldn't run, when it couldn't.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accessibility_error: Option<String>,
    /// A PNG data URL the page painted itself, when asked and able.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub screenshot: Option<String>,
    /// The artboard's box in the page, for a browser-side capture.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clip: Option<Clip>,
}

/// A rectangle in page coordinates.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Clip {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// The page's answer: a report, or why it couldn't render.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum PageAnswer {
    Rendered(Box<PageReport>),
    Failed { reason: String },
}
