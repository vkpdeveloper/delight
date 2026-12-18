//! Headless Chromium, when `DELIGHT_CHROMIUM` points at one. Without it
//! these tests check nothing and say so.
//!
//! The page here is a stand-in for the editor's render page: it lays out a
//! long invoice number on one line inside a 390 px column and reports what
//! the browser measured, so the overflow comes from a real layout.

use std::path::PathBuf;
use std::time::Duration;

use delight_protocol::mcp::InspectCheck;
use delight_protocol::{CheckStatus, NodeId};
use delight_render::chromium::Browser;
use delight_render::{
    PageAnswer, Priority, RenderConfig, RenderJob, RenderPayload, RenderService, Renderer,
};

const PAYLOAD: &str = include_str!("../fixtures/payload-billing-invoice.json");

fn chromium() -> Option<PathBuf> {
    let path = std::env::var("DELIGHT_CHROMIUM").ok()?;
    let path = path.trim();
    if path.is_empty() || path.eq_ignore_ascii_case("off") {
        None
    } else {
        Some(PathBuf::from(path))
    }
}

/// A render page that draws the invoice number with `white-space` from the
/// job's own `textWrap` property and reports its measurements.
fn page_url() -> String {
    let html = r#"<!doctype html>
<html><head><meta charset="utf-8"><style>
  body { margin: 0; font: 16px/1.5 sans-serif; background: #fff; color: #0a0a0a; }
  #main { box-sizing: border-box; padding: 24px; display: flex; flex-direction: column; gap: 16px; }
</style></head>
<body>
<div id="main" data-node-id="n_billingmain1"><div id="title" data-node-id="n_billingtitle" style="font-size:24px">Billing</div><div id="invoice" data-node-id="n_invoicenum01"></div></div>
<script>
  const job = window.__delightRenderJob;
  const main = document.getElementById("main");
  const invoice = document.getElementById("invoice");
  main.style.width = job.width + "px";
  const node = job.nodes.find((n) => n.id === "n_invoicenum01");
  invoice.textContent = node.props.content.value;
  const wrap = node.props.textWrap ? node.props.textWrap.value : "wrap";
  invoice.style.whiteSpace = wrap === "nowrap" ? "nowrap" : "normal";
  invoice.style.overflowWrap = "anywhere";
  const measure = (el, parentId) => {
    const r = el.getBoundingClientRect();
    return {
      nodeId: el.dataset.nodeId, parentId, x: r.x, y: r.y, width: r.width, height: r.height,
      clientWidth: el.clientWidth, clientHeight: el.clientHeight,
      scrollWidth: el.scrollWidth, scrollHeight: el.scrollHeight,
    };
  };
  const box = main.getBoundingClientRect();
  window.__delightRender = Promise.resolve({
    status: "rendered",
    jobId: job.jobId,
    width: job.width,
    height: Math.ceil(box.height),
    viewport: { width: innerWidth, height: innerHeight, deviceScaleFactor: devicePixelRatio },
    fonts: ["sans-serif"],
    nodes: [
      measure(main),
      measure(document.getElementById("title"), "n_billingmain1"),
      measure(invoice, "n_billingmain1"),
    ],
    text: [],
    accessibility: [],
    clip: { x: 0, y: 0, width: job.width, height: Math.ceil(box.height) },
  });
</script>
</body></html>"#;
    format!("data:text/html;charset=utf-8,{}", percent_encode(html))
}

fn percent_encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len() * 3);
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn job(text_wrap: &str) -> RenderJob {
    let payload: RenderPayload = serde_json::from_str(PAYLOAD).expect("payload fixture");
    let mut nodes = payload.nodes;
    let invoice = nodes
        .iter_mut()
        .find(|node| node.id.as_str() == "n_invoicenum01")
        .expect("invoice node");
    let mut props = serde_json::to_value(&invoice.props).expect("props");
    props["textWrap"] = serde_json::json!({ "kind": "string", "value": text_wrap });
    invoice.props = serde_json::from_value(props).expect("props parse");
    RenderJob {
        project_id: payload.project_id,
        artboard: payload.artboard,
        nodes,
        library: payload.library,
        policy: None,
        width: 390.0,
        modes: Default::default(),
        state: None,
        node_id: None,
        checks: vec![
            InspectCheck::Screenshot,
            InspectCheck::Layout,
            InspectCheck::Overflow,
            InspectCheck::Contrast,
            InspectCheck::Accessibility,
        ],
    }
}

fn service(path: PathBuf) -> RenderService {
    let mut config = RenderConfig::new("http://127.0.0.1:9");
    config.chromium = Some(path);
    config.page_url = page_url();
    config.idle_shutdown = Duration::from_millis(500);
    RenderService::new(config)
}

#[tokio::test]
async fn headless_chromium_finds_the_overflow_and_it_clears_after_wrapping() {
    let Some(path) = chromium() else {
        eprintln!("DELIGHT_CHROMIUM isn't set; skipping the headless Chromium test");
        return;
    };
    let service = service(path);

    let overflowing = service.render(job("nowrap"), Priority::Foreground).await;
    assert_eq!(
        overflowing.record.renderer,
        Renderer::Headless,
        "{:?}",
        overflowing.result
    );
    let overflow: Vec<_> = overflowing
        .issues
        .iter()
        .filter(|issue| issue.rule == "overflow")
        .collect();
    assert_eq!(overflow.len(), 1, "{:?}", overflowing.issues);
    assert_eq!(overflow[0].node_id, Some(NodeId("n_invoicenum01".into())));
    assert!(matches!(overflowing.result, CheckStatus::Failed(_)));
    let viewport = overflowing.record.viewport.expect("viewport recorded");
    assert_eq!(viewport.width, 390.0);
    assert_eq!(viewport.device_scale_factor, 1.0);

    let url = overflowing.screenshot_url.expect("a screenshot was taken");
    let id = url
        .rsplit('/')
        .next()
        .and_then(|name| name.strip_suffix(".png"))
        .expect("screenshot id");
    let png = service.screenshot(id).expect("the screenshot is kept");
    assert!(png.starts_with(b"\x89PNG"));
    // The PNG is as wide as the artboard.
    let width = u32::from_be_bytes([png[16], png[17], png[18], png[19]]);
    assert_eq!(width, 390);

    let wrapped = service.render(job("wrap"), Priority::Foreground).await;
    assert_eq!(wrapped.record.renderer, Renderer::Headless);
    assert!(
        wrapped.issues.iter().all(|issue| issue.rule != "overflow"),
        "{:?}",
        wrapped.issues
    );
    assert_eq!(wrapped.result, CheckStatus::Passed);
    assert!(service.status().browser_running);

    // The idle browser is shut down, half a second idle plus a check.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while service.status().browser_running && tokio::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(!service.status().browser_running);
}

#[tokio::test]
async fn a_page_that_fails_is_reported_as_a_failure() {
    let Some(path) = chromium() else {
        eprintln!("DELIGHT_CHROMIUM isn't set; skipping the headless Chromium test");
        return;
    };
    let browser = Browser::launch(&path, Duration::from_secs(20))
        .await
        .expect("Chromium starts");
    let payload: RenderPayload = serde_json::from_str(PAYLOAD).expect("payload fixture");
    let page = format!(
        "data:text/html;charset=utf-8,{}",
        percent_encode(
            "<script>window.__delightRender = Promise.reject(new Error('no styles'));</script>"
        )
    );
    let (answer, png) = browser
        .render(&page, &payload, true)
        .await
        .expect("renders");
    assert_eq!(
        answer,
        PageAnswer::Failed {
            reason: "no styles".into()
        }
    );
    assert!(png.is_none());
    browser.close().await;
}
