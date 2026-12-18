//! A headless Chromium the render queue starts on demand and stops when
//! idle. Each render gets its own browser context (no shared storage,
//! cookies or cache), its own page at the render width, and is closed when
//! done.

use crate::cdp::Cdp;
use crate::report::{PageAnswer, RenderPayload};
use base64::Engine as _;
use serde_json::{Value, json};
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};

/// The viewport height renders are laid out in. Content taller than this is
/// still measured and captured; only `vh` units answer to it.
pub const VIEWPORT_HEIGHT: f64 = 900.0;

/// The tallest screenshot taken, in CSS pixels.
pub const MAX_CAPTURE_HEIGHT: f64 = 16_384.0;

/// How long a render page may take to replace the blank page it opens in.
const NAVIGATION_TIMEOUT: Duration = Duration::from_secs(10);

/// Waits for the render page to publish `window.__delightRender` and for
/// that promise to settle.
const WAIT_FOR_PAGE: &str = r#"new Promise((resolve) => {
  if (location.href === "about:blank") {
    resolve({ status: "notYet" });
    return;
  }
  const started = Date.now();
  const check = () => {
    const pending = window.__delightRender;
    if (pending && typeof pending.then === "function") {
      pending.then(resolve, (error) =>
        resolve({ status: "failed", reason: String((error && error.message) || error) }));
      return;
    }
    if (Date.now() - started > 20000) {
      resolve({ status: "failed", reason: "the render page didn't start" });
      return;
    }
    setTimeout(check, 25);
  };
  check();
})"#;

/// Flags for a quiet, repeatable headless browser.
fn flags(profile: &Path) -> Vec<String> {
    let mut flags: Vec<String> = [
        "--headless=new",
        "--remote-debugging-port=0",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu",
        "--disable-extensions",
        "--disable-background-networking",
        "--disable-sync",
        "--disable-dev-shm-usage",
        "--hide-scrollbars",
        "--mute-audio",
        "--force-device-scale-factor=1",
        "--force-color-profile=srgb",
        "--font-render-hinting=none",
    ]
    .iter()
    .map(|flag| (*flag).to_owned())
    .collect();
    flags.push(format!("--user-data-dir={}", profile.display()));
    if let Ok(extra) = std::env::var("DELIGHT_CHROMIUM_ARGS") {
        flags.extend(extra.split_whitespace().map(str::to_owned));
    }
    flags.push("about:blank".into());
    flags
}

/// A running headless Chromium.
pub struct Browser {
    child: Child,
    cdp: Cdp,
    _profile: tempfile::TempDir,
}

impl Browser {
    /// Starts Chromium at `path` and connects to it.
    pub async fn launch(path: &Path, timeout: Duration) -> Result<Self, String> {
        let profile = tempfile::Builder::new()
            .prefix("delight-render-")
            .tempdir()
            .map_err(|err| format!("couldn't make a browser profile folder: {err}"))?;
        let mut child = Command::new(path)
            .args(flags(profile.path()))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|err| format!("couldn't start Chromium at {}: {err}", path.display()))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "Chromium started without an error stream".to_owned())?;
        let mut lines = BufReader::new(stderr).lines();
        let found = tokio::time::timeout(timeout, async {
            let mut seen = Vec::new();
            while let Ok(Some(line)) = lines.next_line().await {
                if let Some(at) = line.find("ws://") {
                    return Ok(line[at..].trim().to_owned());
                }
                if seen.len() < 20 {
                    seen.push(line);
                }
            }
            Err(format!(
                "Chromium exited before it was ready: {}",
                seen.join(" | ")
            ))
        })
        .await
        .map_err(|_| "Chromium didn't become ready in time".to_owned())??;
        // Keep draining the error stream so the browser never blocks on it.
        tokio::spawn(async move { while let Ok(Some(_)) = lines.next_line().await {} });
        let cdp = Cdp::connect(&found).await?;
        Ok(Self {
            child,
            cdp,
            _profile: profile,
        })
    }

    /// Whether the browser process is still running.
    pub fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    /// Opens `page_url` with the payload installed, waits for the page's
    /// report and, when `capture` is set, takes a PNG of the artboard.
    pub async fn render(
        &self,
        page_url: &str,
        payload: &RenderPayload,
        capture: bool,
    ) -> Result<(PageAnswer, Option<Vec<u8>>), String> {
        let context = self
            .cdp
            .send(None, "Target.createBrowserContext", json!({}))
            .await?;
        let context_id = context
            .get("browserContextId")
            .and_then(Value::as_str)
            .ok_or("Chromium gave no browser context")?
            .to_owned();
        let outcome = self
            .render_in(&context_id, page_url, payload, capture)
            .await;
        let _ = self
            .cdp
            .send(
                None,
                "Target.disposeBrowserContext",
                json!({ "browserContextId": context_id }),
            )
            .await;
        outcome
    }

    async fn render_in(
        &self,
        context_id: &str,
        page_url: &str,
        payload: &RenderPayload,
        capture: bool,
    ) -> Result<(PageAnswer, Option<Vec<u8>>), String> {
        let target = self
            .cdp
            .send(
                None,
                "Target.createTarget",
                json!({ "url": "about:blank", "browserContextId": context_id }),
            )
            .await?;
        let target_id = target
            .get("targetId")
            .and_then(Value::as_str)
            .ok_or("Chromium gave no page target")?
            .to_owned();
        let attached = self
            .cdp
            .send(
                None,
                "Target.attachToTarget",
                json!({ "targetId": target_id, "flatten": true }),
            )
            .await?;
        let session = attached
            .get("sessionId")
            .and_then(Value::as_str)
            .ok_or("Chromium gave no page session")?
            .to_owned();
        let session = Some(session.as_str());

        let width = payload.width.ceil().max(1.0);
        self.cdp
            .send(
                session,
                "Emulation.setDeviceMetricsOverride",
                json!({
                    "width": width as u32,
                    "height": VIEWPORT_HEIGHT as u32,
                    "deviceScaleFactor": 1,
                    "mobile": false,
                }),
            )
            .await?;
        self.cdp
            .send(
                session,
                "Emulation.setEmulatedMedia",
                json!({ "features": [{ "name": "prefers-reduced-motion", "value": "reduce" }] }),
            )
            .await?;
        self.cdp.send(session, "Page.enable", json!({})).await?;
        let job = serde_json::to_string(payload)
            .map_err(|err| format!("couldn't encode the render job: {err}"))?;
        self.cdp
            .send(
                session,
                "Page.addScriptToEvaluateOnNewDocument",
                json!({ "source": format!("window.__delightRenderJob = {job};") }),
            )
            .await?;
        let navigated = self
            .cdp
            .send(session, "Page.navigate", json!({ "url": page_url }))
            .await?;
        if let Some(error) = navigated.get("errorText").and_then(Value::as_str) {
            return Err(format!("couldn't open the render page {page_url}: {error}"));
        }
        // `Page.navigate` can answer before the new document replaces the
        // blank one, so ask again until the render page itself answers.
        let started = std::time::Instant::now();
        let value = loop {
            let evaluated = self
                .cdp
                .send(
                    session,
                    "Runtime.evaluate",
                    json!({
                        "expression": WAIT_FOR_PAGE,
                        "awaitPromise": true,
                        "returnByValue": true,
                    }),
                )
                .await;
            let navigating = match &evaluated {
                Err(error) => error.contains("context was destroyed"),
                Ok(evaluated) => {
                    evaluated.get("exceptionDetails").is_some_and(|details| {
                        details.to_string().contains("context was destroyed")
                    }) || evaluated
                        .pointer("/result/value/status")
                        .and_then(Value::as_str)
                        == Some("notYet")
                }
            };
            if navigating && started.elapsed() < NAVIGATION_TIMEOUT {
                tokio::time::sleep(Duration::from_millis(25)).await;
                continue;
            }
            let evaluated = evaluated?;
            if let Some(details) = evaluated.get("exceptionDetails") {
                let text = details
                    .get("exception")
                    .and_then(|exception| exception.get("description"))
                    .or_else(|| details.get("text"))
                    .and_then(Value::as_str)
                    .unwrap_or("the render page threw an error");
                return Err(text.to_owned());
            }
            break evaluated
                .get("result")
                .and_then(|result| result.get("value"))
                .cloned()
                .ok_or("the render page returned nothing")?;
        };
        let answer: PageAnswer = serde_json::from_value(value)
            .map_err(|err| format!("the render page's report didn't parse: {err}"))?;

        let mut png = None;
        if capture && let PageAnswer::Rendered(report) = &answer {
            let clip = report.clip.unwrap_or(crate::report::Clip {
                x: 0.0,
                y: 0.0,
                width: report.width,
                height: report.height,
            });
            let height = clip.height.clamp(1.0, MAX_CAPTURE_HEIGHT);
            let shot = self
                .cdp
                .send(
                    session,
                    "Page.captureScreenshot",
                    json!({
                        "format": "png",
                        "captureBeyondViewport": true,
                        "fromSurface": true,
                        "clip": {
                            "x": clip.x,
                            "y": clip.y,
                            "width": clip.width.max(1.0),
                            "height": height,
                            "scale": 1,
                        },
                    }),
                )
                .await?;
            let data = shot
                .get("data")
                .and_then(Value::as_str)
                .ok_or("Chromium returned no screenshot")?;
            png = Some(
                base64::engine::general_purpose::STANDARD
                    .decode(data)
                    .map_err(|err| format!("the screenshot didn't decode: {err}"))?,
            );
        }
        let _ = self
            .cdp
            .send(None, "Target.closeTarget", json!({ "targetId": target_id }))
            .await;
        Ok((answer, png))
    }

    /// Stops the browser.
    pub async fn close(mut self) {
        let _ = tokio::time::timeout(
            Duration::from_secs(1),
            self.cdp.send(None, "Browser.close", json!({})),
        )
        .await;
        if tokio::time::timeout(Duration::from_secs(2), self.child.wait())
            .await
            .is_err()
        {
            let _ = self.child.kill().await;
        }
    }
}
