//! Which hosts and origins may reach the server.
//!
//! On this computer (the default) only loopback host names are accepted,
//! which stops DNS rebinding: a page on another site that points its own
//! name at 127.0.0.1 still sends its own name as `Host`. Browser requests,
//! WebSocket upgrades included, must come from the server's own origin, the
//! public URL or an origin added on purpose, which stops other sites from
//! driving a signed-in person's editor.

/// What the server was told about the names it answers to.
#[derive(Clone, Debug, Default)]
pub struct HostRules {
    /// Remote access is on.
    pub remote: bool,
    /// The address people and agents use, such as `https://delight.example.com`.
    pub public_url: Option<String>,
    /// More host names to accept, with or without a port.
    pub allowed_hosts: Vec<String>,
    /// More browser origins to accept, such as `http://localhost:5173`.
    pub allowed_origins: Vec<String>,
}

impl HostRules {
    /// Whether a request's `Host` header may reach the server.
    pub fn host_allowed(&self, host: &str) -> bool {
        let host = host.trim().to_ascii_lowercase();
        let name = strip_port(&host);
        if is_loopback_name(name) {
            return true;
        }
        if let Some(public) = self.public_url.as_deref().and_then(url_host)
            && (public.eq_ignore_ascii_case(&host) || strip_port(public).eq_ignore_ascii_case(name))
        {
            return true;
        }
        if self
            .allowed_hosts
            .iter()
            .any(|h| h.eq_ignore_ascii_case(&host) || h.eq_ignore_ascii_case(name))
        {
            return true;
        }
        // Remote access with no names configured accepts the addresses people type.
        self.remote && self.public_url.is_none() && self.allowed_hosts.is_empty()
    }

    /// Whether a browser request from `origin` may reach the server. `host`
    /// is the request's own `Host`: a page served by this server is always
    /// allowed to call it.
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
            .public_url
            .as_deref()
            .and_then(url_origin)
            .is_some_and(|o| o == origin)
        {
            return true;
        }
        self.allowed_origins
            .iter()
            .any(|o| o.trim_end_matches('/').eq_ignore_ascii_case(&origin))
    }
}

/// `example.com:80` → `example.com`, `[::1]:80` → `::1`.
pub fn strip_port(host: &str) -> &str {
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

/// `localhost`, `*.localhost` or a loopback address.
pub fn is_loopback_name(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    host == "localhost"
        || host.ends_with(".localhost")
        || host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

/// The host and port of a URL, without any user name.
pub fn url_host(url: &str) -> Option<&str> {
    let rest = url.split_once("://")?.1;
    let authority = rest.split(['/', '?', '#']).next()?;
    Some(authority.rsplit('@').next().unwrap_or(authority))
}

/// `scheme://host[:port]` in lower case.
pub fn url_origin(url: &str) -> Option<String> {
    let scheme = url.split_once("://")?.0;
    Some(format!(
        "{}://{}",
        scheme.to_ascii_lowercase(),
        url_host(url)?.to_ascii_lowercase()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_mode_refuses_other_hosts() {
        let rules = HostRules::default();
        assert!(rules.host_allowed("127.0.0.1:7410"));
        assert!(rules.host_allowed("localhost:7410"));
        assert!(rules.host_allowed("[::1]:7410"));
        assert!(!rules.host_allowed("evil.example:7410"));
        assert!(!rules.host_allowed("192.168.1.4:7410"));
    }

    #[test]
    fn origins_must_match() {
        let rules = HostRules {
            allowed_origins: vec!["http://localhost:5173".into()],
            ..HostRules::default()
        };
        assert!(rules.origin_allowed("http://127.0.0.1:7410", Some("127.0.0.1:7410")));
        assert!(rules.origin_allowed("http://localhost:5173", Some("127.0.0.1:7410")));
        assert!(!rules.origin_allowed("https://evil.example", Some("127.0.0.1:7410")));
        assert!(!rules.origin_allowed("null", Some("127.0.0.1:7410")));
    }

    #[test]
    fn remote_hosts_follow_the_public_url() {
        let rules = HostRules {
            remote: true,
            public_url: Some("https://delight.example.com".into()),
            ..HostRules::default()
        };
        assert!(rules.host_allowed("delight.example.com"));
        assert!(rules.host_allowed("delight.example.com:443"));
        assert!(!rules.host_allowed("other.example.com"));
        assert!(rules.origin_allowed("https://delight.example.com", None));
        assert!(!rules.origin_allowed("https://other.example.com", Some("delight.example.com")));
    }

    #[test]
    fn strips_ports() {
        assert_eq!(strip_port("localhost:80"), "localhost");
        assert_eq!(strip_port("[::1]:80"), "::1");
        assert_eq!(strip_port("example.com"), "example.com");
    }
}
