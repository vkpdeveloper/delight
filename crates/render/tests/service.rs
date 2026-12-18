//! The render queue, with a simulated viewer standing in for a person's
//! open editor and no headless Chromium.

use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;

use delight_protocol::mcp::{InspectCheck, ModeSelection};
use delight_protocol::{CheckStatus, CollectionId, ModeId, NodeId, ProjectId};
use delight_render::{
    PageAnswer, PageReport, Priority, RENDER_UNAVAILABLE, RenderConfig, RenderJob, RenderPayload,
    RenderService, Renderer,
};

const PAYLOAD: &str = include_str!("../fixtures/payload-billing-invoice.json");
const OVERFLOWING: &str = include_str!("../fixtures/page-report-invoice-390-overflow.json");
const WRAPPED: &str = include_str!("../fixtures/page-report-invoice-390-wrapped.json");

const COLOR: &str = "col_color00001";
const LIGHT: &str = "mode_light0001";
const DARK: &str = "mode_dark00001";

fn config() -> RenderConfig {
    let mut config = RenderConfig::new("http://127.0.0.1:9");
    config.chromium = None;
    config.viewer_timeout = Duration::from_secs(5);
    config
}

fn job() -> RenderJob {
    let payload: RenderPayload = serde_json::from_str(PAYLOAD).expect("payload fixture");
    RenderJob {
        project_id: payload.project_id,
        artboard: payload.artboard,
        nodes: payload.nodes,
        library: payload.library,
        policy: None,
        width: 390.0,
        modes: ModeSelection::new(),
        state: None,
        node_id: None,
        checks: Vec::new(),
    }
}

fn project() -> ProjectId {
    job().project_id
}

fn mode(id: &str) -> ModeSelection {
    BTreeMap::from([(CollectionId(COLOR.into()), ModeId(id.into()))])
}

/// Stands in for an open editor: answers every render it is handed with
/// `answer(payload)`, until `stop` is dropped.
fn viewer(
    service: &RenderService,
    worker: &str,
    answer: impl Fn(&RenderPayload) -> PageAnswer + Send + 'static,
) -> tokio::sync::mpsc::UnboundedReceiver<RenderPayload> {
    let (seen, received) = tokio::sync::mpsc::unbounded_channel();
    let service = service.clone();
    let worker = worker.to_owned();
    tokio::spawn(async move {
        let projects = BTreeSet::from([project()]);
        loop {
            let Some(payload) = service
                .next_viewer_job(&worker, projects.clone(), Duration::from_millis(200))
                .await
            else {
                if seen.is_closed() {
                    return;
                }
                continue;
            };
            let reply = answer(&payload);
            service.complete_viewer_job(&payload.job_id, reply);
            if seen.send(payload).is_err() {
                return;
            }
        }
    });
    received
}

async fn connected(service: &RenderService) {
    for _ in 0..100 {
        if service.viewer_connected(&project()) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("the viewer never connected");
}

fn report_for(json: &str, payload: &RenderPayload, fonts: &[&str]) -> PageAnswer {
    let mut report: PageReport = serde_json::from_str(json).expect("report fixture");
    report.job_id = payload.job_id.clone();
    report.width = payload.width;
    report.viewport.width = payload.width;
    report.fonts = fonts.iter().map(|font| (*font).to_owned()).collect();
    PageAnswer::Rendered(Box::new(report))
}

#[tokio::test]
async fn with_nothing_to_render_the_result_is_unavailable_not_passed() {
    let service = RenderService::new(config());
    assert!(!service.can_render(&project()));

    let outcome = service.render(job(), Priority::Foreground).await;
    assert_eq!(
        outcome.result,
        CheckStatus::Unavailable(delight_protocol::CheckNotRun {
            reason: RENDER_UNAVAILABLE.into()
        })
    );
    assert_eq!(outcome.record.renderer, Renderer::None);
    assert!(outcome.issues.is_empty());
    assert!(outcome.screenshot_url.is_none());

    let result = outcome.to_render_result(ModeSelection::new());
    assert_eq!(result.width, 390.0);
    assert!(matches!(
        result.result,
        CheckStatus::Unavailable(ref not_run) if not_run.reason == RENDER_UNAVAILABLE
    ));

    // An unavailable render is never cached as an answer.
    assert_eq!(service.status().cached, 0);
    let records = service.records(&project(), None);
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].renderer, Renderer::None);
    assert_eq!(records[0].revision, 7);
}

#[tokio::test]
async fn a_connected_viewer_renders_first_and_its_findings_come_back() {
    let service = RenderService::new(config());
    let mut seen = viewer(&service, "viewer-a", |payload| {
        report_for(OVERFLOWING, payload, &["Geist Variable"])
    });
    connected(&service).await;
    assert!(service.can_render(&project()));

    let outcome = service.render(job(), Priority::Foreground).await;
    assert_eq!(outcome.record.renderer, Renderer::Viewer);
    assert_eq!(
        outcome.result,
        CheckStatus::Failed(delight_protocol::CheckFailed { issue_count: 1 })
    );
    assert_eq!(
        outcome.issues[0].node_id,
        Some(NodeId("n_invoicenum01".into()))
    );
    assert_eq!(outcome.record.font_set, ["Geist Variable"]);
    assert_eq!(outcome.record.revision, 7);
    assert_eq!(outcome.record.library_revision, 3);

    let payload = seen.recv().await.expect("the viewer got the render");
    assert_eq!(payload.width, 390.0);
    assert_eq!(payload.artboard.id.as_str(), "ab_billing0001");
    assert!(!payload.screenshot, "viewers never take screenshots");
}

#[tokio::test]
async fn identical_renders_share_one_run_and_then_the_cache() {
    let service = RenderService::new(config());
    let mut seen = viewer(&service, "viewer-a", |payload| {
        report_for(WRAPPED, payload, &["Geist Variable"])
    });
    connected(&service).await;

    let (first, second) = tokio::join!(
        service.render(job(), Priority::Foreground),
        service.render(job(), Priority::Foreground),
    );
    assert_eq!(first, second);
    assert_eq!(first.result, CheckStatus::Passed);
    let third = service.render(job(), Priority::Foreground).await;
    assert_eq!(third, first);

    seen.recv().await.expect("one render");
    assert!(
        tokio::time::timeout(Duration::from_millis(300), seen.recv())
            .await
            .is_err(),
        "the same render is drawn once"
    );

    // A change to the design is a new render.
    let mut changed = job();
    changed.artboard.revision = 8;
    let fourth = service.render(changed, Priority::Foreground).await;
    assert_eq!(fourth.record.revision, 8);
    seen.recv().await.expect("the new revision is drawn");
}

#[tokio::test]
async fn a_newer_background_render_replaces_one_that_has_not_started() {
    let service = RenderService::new(config());
    let mut seen = viewer(&service, "viewer-a", |payload| {
        report_for(WRAPPED, payload, &["Geist Variable"])
    });
    connected(&service).await;

    let older = job();
    let mut newer = job();
    newer.artboard.revision = 8;
    service.render_in_background(older);
    service.render_in_background(newer);

    let drawn = seen.recv().await.expect("the newer render is drawn");
    assert_eq!(drawn.artboard.revision, 8);
    assert!(
        tokio::time::timeout(Duration::from_millis(300), seen.recv())
            .await
            .is_err(),
        "the older render is skipped"
    );
}

#[tokio::test]
async fn renders_at_two_widths_in_light_and_dark_record_their_conditions() {
    let service = RenderService::new(config());
    let _seen = viewer(&service, "viewer-a", |payload| {
        let fonts: &[&str] = if payload.width > 1000.0 {
            &["Geist Variable", "Geist Mono"]
        } else {
            &["Geist Variable"]
        };
        report_for(WRAPPED, payload, fonts)
    });
    connected(&service).await;

    for width in [390.0, 1440.0] {
        for modes in [mode(LIGHT), mode(DARK)] {
            let mut job = job();
            job.width = width;
            job.modes = modes.clone();
            job.checks = vec![InspectCheck::Layout, InspectCheck::Overflow];
            let outcome = service.render(job, Priority::Foreground).await;
            assert_eq!(outcome.record.width, width);
            assert_eq!(outcome.record.modes, modes);
            let result = outcome.to_render_result(modes.clone());
            assert_eq!(result.width, width);
            assert_eq!(result.modes, modes);
        }
    }

    let records = service.records(&project(), None);
    assert_eq!(records.len(), 4);
    let conditions: BTreeSet<(u32, String)> = records
        .iter()
        .map(|record| {
            (
                record.width as u32,
                record.modes[&CollectionId(COLOR.into())].0.clone(),
            )
        })
        .collect();
    assert_eq!(
        conditions,
        BTreeSet::from([
            (390, LIGHT.into()),
            (390, DARK.into()),
            (1440, LIGHT.into()),
            (1440, DARK.into()),
        ])
    );
    for record in &records {
        assert_eq!(record.renderer, Renderer::Viewer);
        assert_eq!(record.revision, 7);
        assert_eq!(record.state, None);
        let viewport = record.viewport.as_ref().expect("the viewport is recorded");
        assert_eq!(viewport.width, record.width);
        assert!(!record.font_set.is_empty(), "the font set is recorded");
        assert!(!record.rendered_at.is_empty());
    }
    assert_eq!(
        records
            .iter()
            .find(|record| record.width == 1440.0)
            .map(|record| record.font_set.len()),
        Some(2)
    );
}

#[tokio::test]
async fn a_viewer_that_fails_leaves_the_render_unavailable_with_its_reason() {
    let service = RenderService::new(config());
    let _seen = viewer(&service, "viewer-a", |_| PageAnswer::Failed {
        reason: "the styles didn't load".into(),
    });
    connected(&service).await;

    let outcome = service.render(job(), Priority::Foreground).await;
    match &outcome.result {
        CheckStatus::Unavailable(not_run) => {
            assert!(not_run.reason.starts_with(RENDER_UNAVAILABLE));
            assert!(not_run.reason.contains("the styles didn't load"));
        }
        other => panic!("expected unavailable, got {other:?}"),
    }
}

#[tokio::test]
async fn a_viewer_that_leaves_stops_counting_as_connected() {
    let service = RenderService::new(config());
    let mut seen = viewer(&service, "viewer-a", |payload| {
        report_for(WRAPPED, payload, &[])
    });
    connected(&service).await;
    seen.close();
    // Let the worker notice and stop asking.
    tokio::time::sleep(Duration::from_millis(400)).await;
    service.viewer_left("viewer-a");
    assert!(!service.viewer_connected(&project()));
    assert!(!service.can_render(&project()));
}

#[test]
fn chromium_is_off_unless_configured() {
    let config = RenderConfig::new("http://127.0.0.1:9").with_env(|_| None);
    assert!(config.chromium.is_none());
    let config = RenderConfig::new("http://127.0.0.1:9")
        .with_env(|name| (name == "DELIGHT_CHROMIUM").then(|| "off".to_owned()));
    assert!(config.chromium.is_none());
    let config = RenderConfig::new("http://127.0.0.1:9")
        .with_env(|name| (name == "DELIGHT_CHROMIUM").then(|| "/opt/chromium/chrome".to_owned()));
    assert_eq!(
        config.chromium.as_deref(),
        Some(std::path::Path::new("/opt/chromium/chrome"))
    );
    assert_eq!(config.page_url, "http://127.0.0.1:9/render");
}

#[test]
fn render_keys_follow_the_design_and_its_conditions() {
    let base = job();
    let mut wider = job();
    wider.width = 1440.0;
    let mut dark = job();
    dark.modes = mode(DARK);
    let mut edited = job();
    edited.nodes[2].name = "Invoice".into();
    assert_eq!(base.key(), job().key());
    assert_ne!(base.key(), wider.key());
    assert_ne!(base.key(), dark.key());
    assert_ne!(base.slot(), wider.slot());
    assert_eq!(base.slot(), edited.slot());
    assert_ne!(base.key(), edited.key());

    // Requested modes sit on top of the artboard's own.
    assert_eq!(base.effective_modes(), mode(LIGHT));
    assert_eq!(dark.effective_modes(), mode(DARK));
}
