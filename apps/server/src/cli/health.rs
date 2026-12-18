//! `delight health`: asks a running server whether it is up.
//!
//! Used as the container's health check, where no other HTTP client is
//! installed. Talks plain HTTP to the loopback address the server listens
//! on, so it needs no network beyond the machine itself.

use std::{
    io::{Read, Write},
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream},
    time::Duration,
};

const TIMEOUT: Duration = Duration::from_secs(3);

/// The address to reach a server that listens on `addr`.
pub fn target(addr: SocketAddr) -> SocketAddr {
    if !addr.ip().is_unspecified() {
        return addr;
    }
    let ip = match addr.ip() {
        IpAddr::V4(_) => IpAddr::V4(Ipv4Addr::LOCALHOST),
        IpAddr::V6(_) => IpAddr::V6(Ipv6Addr::LOCALHOST),
    };
    SocketAddr::new(ip, addr.port())
}

/// Whether the server at `addr` answers `/health` with `ok`.
pub fn check(addr: SocketAddr) -> Result<(), String> {
    let addr = target(addr);
    let mut stream = TcpStream::connect_timeout(&addr, TIMEOUT)
        .map_err(|err| format!("Nothing answers at {addr}: {err}"))?;
    stream
        .set_read_timeout(Some(TIMEOUT))
        .and_then(|()| stream.set_write_timeout(Some(TIMEOUT)))
        .map_err(|err| err.to_string())?;
    let request = format!(
        "GET /health HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\nAccept: text/plain\r\n\r\n"
    );
    stream
        .write_all(request.as_bytes())
        .map_err(|err| format!("Couldn't ask {addr}: {err}"))?;
    let mut response = String::new();
    stream
        .take(64 * 1024)
        .read_to_string(&mut response)
        .map_err(|err| format!("{addr} didn't answer: {err}"))?;
    let status_ok = response
        .lines()
        .next()
        .is_some_and(|line| line.split_whitespace().nth(1) == Some("200"));
    let body_ok = response
        .split("\r\n\r\n")
        .nth(1)
        .is_some_and(|body| body.trim_end().ends_with("ok"));
    if status_ok && body_ok {
        Ok(())
    } else {
        let first = response.lines().next().unwrap_or("no answer");
        Err(format!("{addr} isn't healthy: {first}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reaches_unspecified_addresses_on_loopback() {
        let any: SocketAddr = "0.0.0.0:7410".parse().unwrap();
        assert_eq!(target(any).to_string(), "127.0.0.1:7410");
        let any6: SocketAddr = "[::]:7410".parse().unwrap();
        assert_eq!(target(any6).to_string(), "[::1]:7410");
        let own: SocketAddr = "127.0.0.1:9000".parse().unwrap();
        assert_eq!(target(own), own);
    }

    #[test]
    fn reports_a_closed_port() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        drop(listener);
        assert!(check(addr).is_err());
    }

    #[test]
    fn accepts_an_ok_answer() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0u8; 1024];
            let _ = stream.read(&mut buf).unwrap();
            stream
                .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok")
                .unwrap();
        });
        check(addr).unwrap();
        server.join().unwrap();
    }
}
