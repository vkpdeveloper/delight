//! Opening the editor and design links.
//!
//! A design link (`/p/<project>?page=…&artboard=…&node=…&checkpoint=…`)
//! carries stable IDs only. It never grants access: on a server where people
//! sign in, opening one without a session shows a sign-in page, and after
//! sign-in the person lands on the same design. The place to return to is
//! rebuilt from the link's IDs, so nothing else in the address (a token, a
//! redirect to another site) survives the trip.

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use delight_protocol::link::DesignLink;

/// What to do with a request for an editor page.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Gate {
    /// Serve it.
    Open,
    /// Ask for sign-in, then return to `next`, a path on this server.
    SignIn { next: String },
}

/// Decides whether an editor page may be served. Files with an extension
/// (scripts, styles, icons) hold no project data and are always served; every
/// other page, the start screen and design links included, needs a session
/// when sign-in is required.
pub fn gate(path: &str, query: Option<&str>, signin_required: bool, signed_in: bool) -> Gate {
    if !signin_required || signed_in || is_asset_path(path) {
        return Gate::Open;
    }
    Gate::SignIn {
        next: return_path(path, query),
    }
}

/// Whether the last part of a path names a file, such as `assets/index.js`.
pub fn is_asset_path(path: &str) -> bool {
    path.trim_start_matches('/')
        .rsplit('/')
        .next()
        .is_some_and(|last| last.contains('.'))
}

/// Where to go after sign-in: the design link rebuilt from its IDs, or `/`.
pub fn return_path(path: &str, query: Option<&str>) -> String {
    if !path.starts_with("/p/") {
        return "/".into();
    }
    let link = match query.filter(|q| !q.is_empty()) {
        Some(query) => format!("{path}?{query}"),
        None => path.to_string(),
    };
    safe_next(&link)
}

/// Checks a stored return path. Only a design link on this server passes,
/// rebuilt from its IDs; anything else becomes `/`.
pub fn safe_next(value: &str) -> String {
    let value = value.trim();
    if !value.starts_with("/p/") || value.len() > 2048 {
        return "/".into();
    }
    DesignLink::parse(value).map_or_else(|| "/".into(), |link| link.to_path())
}

/// Packs a return path into a cookie value. Base64url, so the commas and
/// question marks of a design link survive.
pub fn encode_next(path: &str) -> String {
    URL_SAFE_NO_PAD.encode(safe_next(path))
}

/// Unpacks [`encode_next`]'s value and checks it again with [`safe_next`].
/// Anything else becomes `/`.
pub fn decode_next(value: &str) -> String {
    URL_SAFE_NO_PAD
        .decode(value.trim())
        .ok()
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .map_or_else(|| "/".into(), |path| safe_next(&path))
}

#[cfg(test)]
mod tests {
    use super::*;

    const LINK: &str = "/p/prj_0193f2a4c1d27b3e";

    #[test]
    fn a_link_without_a_session_asks_for_signin() {
        assert_eq!(
            gate(LINK, Some("artboard=ab_0193f2a4c1d27b3e"), true, false),
            Gate::SignIn {
                next: format!("{LINK}?artboard=ab_0193f2a4c1d27b3e"),
            }
        );
        assert_eq!(
            gate("/", None, true, false),
            Gate::SignIn { next: "/".into() }
        );
        assert_eq!(gate(LINK, None, true, true), Gate::Open);
        assert_eq!(gate(LINK, None, false, false), Gate::Open);
        assert_eq!(gate("/assets/index-abc.js", None, true, false), Gate::Open);
    }

    #[test]
    fn links_never_carry_anything_but_ids() {
        assert_eq!(
            return_path(LINK, Some("token=dlt_secret&node=n_0193f2a4c1d27b3e")),
            format!("{LINK}?node=n_0193f2a4c1d27b3e")
        );
        assert_eq!(
            safe_next("https://evil.example/p/prj_0193f2a4c1d27b3e"),
            "/"
        );
        assert_eq!(safe_next("//evil.example"), "/");
        assert_eq!(safe_next("/p/not-an-id"), "/");
        assert_eq!(safe_next("/api/agents"), "/");
        assert_eq!(safe_next(LINK), LINK);
    }

    #[test]
    fn return_paths_survive_a_cookie() {
        let next = format!("{LINK}?node=n_0193f2a4c1d27b3e,n_0193f2a4c1d27b3f");
        let packed = encode_next(&next);
        assert!(!packed.contains([',', '?', ';', '=']), "{packed}");
        assert_eq!(decode_next(&packed), next);
        assert_eq!(decode_next("not base64!"), "/");
        assert_eq!(decode_next(&URL_SAFE_NO_PAD.encode("//evil.example")), "/");
    }
}
