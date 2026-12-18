//! Who may reach the server: host and origin checks, and people's sign-in.
//!
//! On this computer (the default), the server listens on loopback only, refuses
//! requests whose Host isn't a loopback name (which stops DNS rebinding) and
//! refuses browser requests from other origins. The person at the keyboard is
//! trusted unless `--require-signin` is set. With `--remote`, people sign in
//! with a one-time link from `delight signin-link`, which sets an HttpOnly
//! session cookie. Agents always use a paired bearer token on `/mcp`.

use crate::{
    AppState,
    config::Config,
    error::{Error, ErrorCode},
    util::{FileLock, lock, new_id, now_unix, random_hex, sha256_hex, write_private},
};
use axum::{
    Form,
    extract::{Query, Request, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    middleware::Next,
    response::{Html, IntoResponse, Redirect, Response},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::HashMap,
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::watch;

pub const SESSION_COOKIE: &str = "delight_session";
const LINK_PREFIX: &str = "dls_";
const LINK_LIFETIME_SECS: u64 = 15 * 60;
const SESSION_LIFETIME: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const MAX_SESSIONS: usize = 1024;
const PERSON_COLORS: [&str; 4] = ["#5452D1", "#0D74CE", "#1F7A5A", "#B4458A"];

/// The person using the editor.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Viewer {
    pub id: String,
    pub name: String,
    pub color: String,
    pub signed_in: bool,
    /// The sign-in session this viewer came from, by its hash. `None` when
    /// nobody needs to sign in.
    #[serde(skip)]
    pub session: Option<String>,
}

struct ViewerSession {
    viewer: Viewer,
    expires: Instant,
}

pub struct Access {
    config: Arc<Config>,
    local: Viewer,
    sessions: Mutex<HashMap<String, ViewerSession>>,
    /// Counts sign-outs, so live connections can check their session at once.
    signouts: watch::Sender<u64>,
}

#[derive(Serialize, Deserialize, Default)]
struct LinkFile {
    version: u32,
    links: Vec<Link>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Link {
    token_sha256: String,
    expires_at: u64,
}

fn strip_port(host: &str) -> &str {
    if let Some(rest) = host.strip_prefix('[') {
        return rest.split(']').next().unwrap_or(rest);
    }
    match host.rsplit_once(':') {
        Some((name, port)) if port.chars().all(|c| c.is_ascii_digit()) && !name.contains(':') => {
            name
        }
        _ => host,
    }
}

fn is_loopback_name(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    host == "localhost"
        || host.ends_with(".localhost")
        || host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

fn url_host(url: &str) -> Option<&str> {
    let rest = url.split_once("://")?.1;
    let authority = rest.split(['/', '?', '#']).next()?;
    Some(authority.rsplit('@').next().unwrap_or(authority))
}

fn url_origin(url: &str) -> Option<String> {
    let scheme = url.split_once("://")?.0;
    Some(format!(
        "{}://{}",
        scheme.to_ascii_lowercase(),
        url_host(url)?.to_ascii_lowercase()
    ))
}

fn cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(k, _)| *k == name)
        .map(|(_, v)| v.to_string())
}

impl Access {
    pub fn new(config: Arc<Config>) -> Self {
        let local = Viewer {
            id: "person_local".into(),
            name: config.person_name.clone(),
            color: PERSON_COLORS[0].into(),
            signed_in: true,
            session: None,
        };
        Self {
            config,
            local,
            sessions: Mutex::new(HashMap::new()),
            signouts: watch::Sender::new(0),
        }
    }

    /// Whether people must sign in to use the editor.
    pub fn signin_required(&self) -> bool {
        self.config.remote || self.config.require_signin
    }

    pub fn host_allowed(&self, host: &str) -> bool {
        let host = host.trim().to_ascii_lowercase();
        let name = strip_port(&host);
        if is_loopback_name(name) {
            return true;
        }
        if let Some(public) = self.config.public_url.as_deref().and_then(url_host)
            && (public.eq_ignore_ascii_case(&host) || strip_port(public).eq_ignore_ascii_case(name))
        {
            return true;
        }
        if self
            .config
            .allowed_hosts
            .iter()
            .any(|h| h.eq_ignore_ascii_case(&host) || h.eq_ignore_ascii_case(name))
        {
            return true;
        }
        // Remote access with no names configured accepts the addresses people type.
        self.config.remote
            && self.config.public_url.is_none()
            && self.config.allowed_hosts.is_empty()
    }

    pub fn origin_allowed(&self, origin: &str, host: Option<&str>) -> bool {
        let origin = origin.trim().trim_end_matches('/').to_ascii_lowercase();
        if origin == "null" {
            return false;
        }
        if let Some(host) = host
            && url_host(&origin).is_some_and(|h| h.eq_ignore_ascii_case(host.trim()))
        {
            return true;
        }
        if self
            .config
            .public_url
            .as_deref()
            .and_then(url_origin)
            .is_some_and(|o| o == origin)
        {
            return true;
        }
        self.config
            .allowed_origins
            .iter()
            .any(|o| o.trim_end_matches('/').eq_ignore_ascii_case(&origin))
    }

    /// The signed-in person for a request, if any.
    pub fn viewer(&self, headers: &HeaderMap) -> Option<Viewer> {
        if !self.signin_required() {
            return Some(self.local.clone());
        }
        let token = cookie(headers, SESSION_COOKIE)?;
        let key = sha256_hex(&token);
        let mut sessions = lock(&self.sessions);
        match sessions.get(&key) {
            Some(session) if session.expires > Instant::now() => {
                let mut viewer = session.viewer.clone();
                viewer.session = Some(key);
                Some(viewer)
            }
            Some(_) => {
                sessions.remove(&key);
                None
            }
            None => None,
        }
    }

    /// Whether `viewer`'s sign-in still holds. Live connections check this
    /// before each message and on every heartbeat.
    pub fn still_signed_in(&self, viewer: &Viewer) -> bool {
        let Some(key) = &viewer.session else {
            return !self.signin_required();
        };
        lock(&self.sessions)
            .get(key)
            .is_some_and(|s| s.expires > Instant::now())
    }

    /// Changes whenever someone signs out.
    pub fn signouts(&self) -> watch::Receiver<u64> {
        self.signouts.subscribe()
    }

    fn start_session(&self) -> String {
        let token = random_hex(32);
        let mut sessions = lock(&self.sessions);
        let now = Instant::now();
        sessions.retain(|_, s| s.expires > now);
        if sessions.len() >= MAX_SESSIONS
            && let Some(oldest) = sessions
                .iter()
                .min_by_key(|(_, s)| s.expires)
                .map(|(k, _)| k.clone())
        {
            sessions.remove(&oldest);
        }
        let n = sessions.len();
        sessions.insert(
            sha256_hex(&token),
            ViewerSession {
                viewer: Viewer {
                    id: new_id("person"),
                    name: self.config.person_name.clone(),
                    color: PERSON_COLORS[n % PERSON_COLORS.len()].into(),
                    signed_in: true,
                    session: None,
                },
                expires: now + SESSION_LIFETIME,
            },
        );
        token
    }

    fn end_session(&self, headers: &HeaderMap) {
        if let Some(token) = cookie(headers, SESSION_COOKIE) {
            lock(&self.sessions).remove(&sha256_hex(&token));
            self.signouts.send_modify(|n| *n += 1);
        }
    }

    fn session_cookie(&self, token: &str, max_age: u64) -> HeaderValue {
        let secure = if self.config.secure_cookies() {
            "; Secure"
        } else {
            ""
        };
        HeaderValue::from_str(&format!(
            "{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={max_age}{secure}"
        ))
        .unwrap_or_else(|_| HeaderValue::from_static(""))
    }

    /// Uses up a sign-in link: `Ok(true)` only once the link is gone from the
    /// file, so it can't be used twice. Links live in a file so `delight
    /// signin-link` works while the server runs; both hold a lock shared
    /// between processes for the whole read, change and replace.
    fn redeem_link(&self, token: &str) -> Result<bool, Error> {
        if !token.starts_with(LINK_PREFIX) {
            return Ok(false);
        }
        let path = self.config.signin_links_path();
        let _lock = FileLock::acquire(&path).map_err(|e| Error::io(e, "the sign-in link list"))?;
        let mut file = read_links(&path)?;
        let hash = sha256_hex(token);
        let now = now_unix();
        let before = file.links.len();
        let found = file
            .links
            .iter()
            .any(|l| l.token_sha256 == hash && l.expires_at > now);
        file.links
            .retain(|l| l.token_sha256 != hash && l.expires_at > now);
        if file.links.len() != before {
            save_links(&path, &mut file)?;
        }
        Ok(found)
    }
}

fn read_links(path: &Path) -> Result<LinkFile, Error> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|e| Error::internal(format!("{} is damaged: {e}", path.display()))),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(LinkFile::default()),
        Err(err) => Err(Error::io(err, "the sign-in link list")),
    }
}

fn save_links(path: &Path, file: &mut LinkFile) -> Result<(), Error> {
    file.version = 1;
    let bytes = serde_json::to_vec(file).map_err(|e| Error::internal(e.to_string()))?;
    write_private(path, &bytes).map_err(|e| Error::io(e, "the sign-in link list"))
}

/// Creates a one-time sign-in link and returns its address.
pub fn create_signin_link(config: &Config) -> Result<String, Error> {
    let path = config.signin_links_path();
    let _lock = FileLock::acquire(&path).map_err(|e| Error::io(e, "the sign-in link list"))?;
    let mut file = read_links(&path)?;
    let now = now_unix();
    file.links.retain(|l| l.expires_at > now);
    file.links.truncate(100);
    let token = format!("{LINK_PREFIX}{}", random_hex(32));
    file.links.push(Link {
        token_sha256: sha256_hex(&token),
        expires_at: now + LINK_LIFETIME_SECS,
    });
    save_links(&path, &mut file)?;
    Ok(format!("{}/auth/signin?token={token}", config.base_url()))
}

fn refuse(message: &str) -> Response {
    Error::new(ErrorCode::PermissionDenied, message).into_response()
}

/// Checks Host and Origin on every request and adds protective headers.
pub async fn guard(State(state): State<Arc<AppState>>, request: Request, next: Next) -> Response {
    let headers = request.headers();
    let host = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
        .or_else(|| request.uri().authority().map(|a| a.to_string()));
    let Some(host) = host else {
        return refuse("The request has no Host header.");
    };
    if !state.access.host_allowed(&host) {
        return refuse(
            "This host name isn't allowed. Open Delight at its own address, or add the name with --allowed-host.",
        );
    }
    if let Some(origin) = headers.get(header::ORIGIN) {
        let ok = origin
            .to_str()
            .is_ok_and(|o| state.access.origin_allowed(o, Some(&host)));
        if !ok {
            return refuse(
                "Requests from this web page aren't allowed. Add its origin with --allowed-origin if you trust it.",
            );
        }
    }
    let private = {
        let path = request.uri().path();
        path.starts_with("/api") || path.starts_with("/mcp") || path.starts_with("/auth")
    };
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(
        header::X_FRAME_OPTIONS,
        HeaderValue::from_static("SAMEORIGIN"),
    );
    if private {
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    response
}

/// Lets a request through only for a signed-in person, and passes the [`Viewer`] on.
pub async fn require_viewer(
    State(state): State<Arc<AppState>>,
    mut request: Request,
    next: Next,
) -> Response {
    match state.access.viewer(request.headers()) {
        Some(viewer) => {
            request.extensions_mut().insert(viewer);
            next.run(request).await
        }
        None => Error::new(
            ErrorCode::Unauthorized,
            "Sign in first. On the server, run `delight signin-link` and open the link it prints.",
        )
        .into_response(),
    }
}

#[derive(Deserialize)]
pub struct SigninQuery {
    token: Option<String>,
}

fn escape(text: &str) -> String {
    text.chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        .take(128)
        .collect()
}

pub async fn signin_page(Query(query): Query<SigninQuery>) -> Response {
    let token = escape(query.token.as_deref().unwrap_or_default());
    let body = format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Sign in to Delight</title>\
<style>body{{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#111;color:#eee}}main{{max-width:22rem;text-align:center}}button{{font:inherit;padding:.6rem 1.2rem;border-radius:.5rem;border:0;background:#5452D1;color:#fff;cursor:pointer}}</style></head>\
<body><main><h1>Sign in to Delight</h1><p>This link works once and runs out 15 minutes after it was made.</p>\
<form method=\"post\" action=\"/auth/redeem\"><input type=\"hidden\" name=\"token\" value=\"{token}\"><button type=\"submit\">Sign in</button></form></main></body></html>"
    );
    (
        [(
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
        )],
        Html(body),
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct RedeemForm {
    token: String,
}

pub async fn redeem(State(state): State<Arc<AppState>>, Form(form): Form<RedeemForm>) -> Response {
    let access = state.access.clone();
    let token = form.token;
    let redeemed = tokio::task::spawn_blocking(move || access.redeem_link(&token))
        .await
        .unwrap_or_else(|e| Err(Error::internal(e.to_string())));
    let ok = match redeemed {
        Ok(ok) => ok,
        Err(err) => {
            tracing::error!(error = %err.message(), "couldn't use up a sign-in link");
            return err.into_response();
        }
    };
    if !ok {
        return Error::new(
            ErrorCode::Unauthorized,
            "This sign-in link was already used or has run out. Make a new one with `delight signin-link`.",
        )
        .into_response();
    }
    let session = state.access.start_session();
    let mut response = Redirect::to("/").into_response();
    response.headers_mut().insert(
        header::SET_COOKIE,
        state
            .access
            .session_cookie(&session, SESSION_LIFETIME.as_secs()),
    );
    response
}

pub async fn signout(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    state.access.end_session(&headers);
    let mut response = (StatusCode::OK, axum::Json(json!({ "signedIn": false }))).into_response();
    response
        .headers_mut()
        .insert(header::SET_COOKIE, state.access.session_cookie("", 0));
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn config(remote: bool) -> Config {
        let mut config = Config::local(PathBuf::from("/tmp/p"), PathBuf::from("/tmp/d"));
        config.remote = remote;
        config
    }

    #[test]
    fn loopback_mode_refuses_other_hosts() {
        let access = Access::new(Arc::new(config(false)));
        assert!(access.host_allowed("127.0.0.1:7410"));
        assert!(access.host_allowed("localhost:7410"));
        assert!(access.host_allowed("[::1]:7410"));
        assert!(!access.host_allowed("evil.example:7410"));
        assert!(!access.host_allowed("192.168.1.4:7410"));
    }

    #[test]
    fn origins_must_match() {
        let mut c = config(false);
        c.allowed_origins.push("http://localhost:5173".into());
        let access = Access::new(Arc::new(c));
        assert!(access.origin_allowed("http://127.0.0.1:7410", Some("127.0.0.1:7410")));
        assert!(access.origin_allowed("http://localhost:5173", Some("127.0.0.1:7410")));
        assert!(!access.origin_allowed("https://evil.example", Some("127.0.0.1:7410")));
        assert!(!access.origin_allowed("null", Some("127.0.0.1:7410")));
    }

    #[test]
    fn remote_mode_needs_signin() {
        let mut c = config(true);
        c.public_url = Some("https://delight.example.com".into());
        let access = Access::new(Arc::new(c));
        assert!(access.host_allowed("delight.example.com"));
        assert!(!access.host_allowed("other.example.com"));
        assert!(access.viewer(&HeaderMap::new()).is_none());
        let token = access.start_session();
        let mut headers = HeaderMap::new();
        headers.insert(
            header::COOKIE,
            format!("a=b; {SESSION_COOKIE}={token}").parse().unwrap(),
        );
        assert!(access.viewer(&headers).is_some());
        assert!(
            access
                .session_cookie(&token, 10)
                .to_str()
                .unwrap()
                .contains("Secure")
        );
    }

    #[test]
    fn strips_ports() {
        assert_eq!(strip_port("localhost:80"), "localhost");
        assert_eq!(strip_port("[::1]:80"), "::1");
        assert_eq!(strip_port("example.com"), "example.com");
    }
}
