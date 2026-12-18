//! Where the server may listen.
//!
//! Delight listens on loopback unless remote access is switched on. Remote
//! access sends session cookies and agent credentials over the network, so it
//! needs HTTPS in front: the public URL must start with `https://`, unless
//! plain HTTP is accepted on purpose for a network the person trusts.

use std::net::IpAddr;

/// What the server was asked to do.
#[derive(Clone, Copy, Debug)]
pub struct Listen<'a> {
    /// The address it will bind.
    pub ip: IpAddr,
    /// `--remote` was given.
    pub remote: bool,
    /// `--public-url`, if given.
    pub public_url: Option<&'a str>,
    /// `--insecure-http` was given.
    pub insecure_http: bool,
}

/// Explains why the server shouldn't start this way, or says it may.
pub fn check_listen(listen: Listen<'_>) -> Result<(), String> {
    if !listen.remote && !listen.ip.is_loopback() {
        return Err(format!(
            "Listening on {} would let other machines reach Delight. Pass --remote to allow \
             remote access, and put Delight behind HTTPS.",
            listen.ip
        ));
    }
    if let Some(url) = listen.public_url {
        let lower = url.trim().to_ascii_lowercase();
        if !(lower.starts_with("http://") || lower.starts_with("https://")) {
            return Err("--public-url must start with http:// or https://".into());
        }
    }
    let https = listen
        .public_url
        .is_some_and(|url| url.trim().to_ascii_lowercase().starts_with("https://"));
    if listen.remote && !https && !listen.insecure_http {
        return Err(
            "Remote access needs HTTPS. Put Delight behind an HTTPS proxy and pass \
             --public-url https://<its name>, or pass --insecure-http to accept plain HTTP on a \
             network you trust."
                .into(),
        );
    }
    Ok(())
}

/// Whether session cookies should carry `Secure`.
pub fn secure_cookies(public_url: Option<&str>) -> bool {
    public_url.is_some_and(|url| url.trim().to_ascii_lowercase().starts_with("https://"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{Ipv4Addr, Ipv6Addr};

    fn listen(
        ip: IpAddr,
        remote: bool,
        public_url: Option<&str>,
        insecure_http: bool,
    ) -> Listen<'_> {
        Listen {
            ip,
            remote,
            public_url,
            insecure_http,
        }
    }

    const LOOPBACK: IpAddr = IpAddr::V4(Ipv4Addr::LOCALHOST);
    const ANY: IpAddr = IpAddr::V4(Ipv4Addr::UNSPECIFIED);

    #[test]
    fn loopback_by_default() {
        assert!(check_listen(listen(LOOPBACK, false, None, false)).is_ok());
        assert!(check_listen(listen(IpAddr::V6(Ipv6Addr::LOCALHOST), false, None, false)).is_ok());
        let err = check_listen(listen(ANY, false, None, false)).unwrap_err();
        assert!(err.contains("--remote"), "{err}");
    }

    #[test]
    fn remote_access_needs_https() {
        let err = check_listen(listen(ANY, true, None, false)).unwrap_err();
        assert!(err.contains("HTTPS"), "{err}");
        let err = check_listen(listen(ANY, true, Some("http://delight.lan"), false)).unwrap_err();
        assert!(err.contains("HTTPS"), "{err}");
        assert!(
            check_listen(listen(
                ANY,
                true,
                Some("https://delight.example.com"),
                false
            ))
            .is_ok()
        );
        assert!(check_listen(listen(ANY, true, None, true)).is_ok());
        assert!(check_listen(listen(LOOPBACK, false, Some("ftp://x"), false)).is_err());
    }

    #[test]
    fn cookies_are_secure_behind_https() {
        assert!(secure_cookies(Some("https://delight.example.com")));
        assert!(!secure_cookies(Some("http://delight.lan")));
        assert!(!secure_cookies(None));
    }
}
