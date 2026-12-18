//! Checks on what callers send: file names, asset uploads and archive entries.
//!
//! The server runs [`check_tool_input`] on every MCP tool call before the
//! tool sees it, next to the permission check, so a bad name or a file that
//! isn't what it claims to be never reaches the project.

use base64::{
    Engine, alphabet,
    engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig},
};
use delight_protocol::{ErrorCode, ProtocolError};
use serde_json::Value;

/// The largest project file name, in bytes.
pub const MAX_FILE_NAME: usize = 120;
/// The largest asset, after base64 decoding.
pub const MAX_ASSET_BYTES: usize = 16 * 1024 * 1024;
/// The longest asset name, in characters.
pub const MAX_ASSET_NAME: usize = 200;

/// Media types an asset may have, and how to recognise their bytes.
const ASSET_TYPES: [&str; 10] = [
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/avif",
    "image/svg+xml",
    "font/woff2",
    "font/woff",
    "font/ttf",
    "font/otf",
];

fn invalid(message: impl Into<String>, next: &str) -> ProtocolError {
    ProtocolError::new(ErrorCode::InvalidRequest, message).with_next_action(next)
}

fn shown(text: &str) -> String {
    text.chars().take(80).collect()
}

/// Checks a file name the caller wants opened in the projects folder: a plain
/// name, with no folders, no `..` and nothing unsafe in file names. The
/// `.delight` extension is optional here; the runtime adds it.
pub fn project_file_name(input: &str) -> Result<&str, ProtocolError> {
    let name = input.trim();
    let bad = name.is_empty()
        || name.len() > MAX_FILE_NAME
        || name.starts_with('.')
        || name.ends_with(' ')
        || name.contains("..")
        || name.chars().any(|c| {
            c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        });
    if bad {
        return Err(invalid(
            format!("\"{}\" isn't a project file name.", shown(name)),
            "Use a plain name from `project` with `action: \"list\"`, such as `Atom.delight`, with no folders.",
        ));
    }
    Ok(name)
}

/// Decodes base64 the way agents send it: standard or URL-safe, with or
/// without padding, with whitespace and an optional `data:…;base64,` prefix.
pub fn decode_base64(input: &str) -> Option<Vec<u8>> {
    let input = match input.split_once(";base64,") {
        Some((prefix, rest)) if prefix.starts_with("data:") => rest,
        _ => input,
    };
    let compact: String = input.chars().filter(|c| !c.is_whitespace()).collect();
    let config =
        GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent);
    GeneralPurpose::new(&alphabet::STANDARD, config)
        .decode(&compact)
        .or_else(|_| GeneralPurpose::new(&alphabet::URL_SAFE, config).decode(&compact))
        .ok()
}

/// Whether the bytes look like the declared media type.
fn bytes_match(mime: &str, bytes: &[u8]) -> bool {
    let at = |offset: usize, magic: &[u8]| bytes.get(offset..offset + magic.len()) == Some(magic);
    match mime {
        "image/png" => at(0, b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => at(0, b"\xFF\xD8\xFF"),
        "image/gif" => at(0, b"GIF87a") || at(0, b"GIF89a"),
        "image/webp" => at(0, b"RIFF") && at(8, b"WEBP"),
        "image/avif" => at(4, b"ftypavif") || at(4, b"ftypavis"),
        "font/woff2" => at(0, b"wOF2"),
        "font/woff" => at(0, b"wOFF"),
        "font/ttf" => at(0, b"\x00\x01\x00\x00") || at(0, b"true"),
        "font/otf" => at(0, b"OTTO"),
        "image/svg+xml" => std::str::from_utf8(bytes).is_ok_and(|text| text.contains("<svg")),
        _ => false,
    }
}

/// Why an SVG can't be used as an asset: scripts, event handlers, embedded
/// documents and anything loaded from elsewhere.
fn svg_problem(text: &str) -> Option<&'static str> {
    let lower = text.to_ascii_lowercase();
    if lower.contains("<script") {
        return Some("it has a script");
    }
    if lower.contains("javascript:") {
        return Some("it has a javascript: address");
    }
    if lower.contains("<foreignobject") || lower.contains("<iframe") || lower.contains("<embed") {
        return Some("it embeds another document");
    }
    let mut rest = lower.as_str();
    while let Some(index) = rest.find(" on") {
        let after = &rest[index + 3..];
        let name_len = after.chars().take_while(char::is_ascii_alphabetic).count();
        if name_len > 0 && after[name_len..].trim_start().starts_with('=') {
            return Some("it has an event handler");
        }
        rest = after;
    }
    for quote in ['"', '\''] {
        for attribute in ["href=", "src="] {
            let pattern = format!("{attribute}{quote}");
            let mut rest = lower.as_str();
            while let Some(index) = rest.find(&pattern) {
                let value = &rest[index + pattern.len()..];
                if !(value.starts_with('#') || value.starts_with("data:image/")) {
                    return Some("it loads something from elsewhere");
                }
                rest = value;
            }
        }
    }
    if lower.contains("url(http") || lower.contains("url(//") || lower.contains("@import") {
        return Some("its styles load something from elsewhere");
    }
    None
}

/// Checks an asset before it is stored: a plain name, a supported media type,
/// a size within [`MAX_ASSET_BYTES`] and bytes that really are that type. An
/// SVG must not run scripts or load anything from elsewhere.
pub fn check_asset(name: &str, mime: &str, bytes: &[u8]) -> Result<(), ProtocolError> {
    let name = name.trim();
    if name.is_empty()
        || name.chars().count() > MAX_ASSET_NAME
        || name.starts_with('.')
        || name
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\'))
    {
        return Err(invalid(
            format!("\"{}\" isn't an asset name.", shown(name)),
            "Use a plain file name such as `avatar.png`, with no folders.",
        ));
    }
    let mime = mime.trim().to_ascii_lowercase();
    if !ASSET_TYPES.contains(&mime.as_str()) {
        return Err(ProtocolError::new(
            ErrorCode::UnsupportedFormat,
            format!("Delight doesn't take `{}` assets.", shown(&mime)),
        )
        .with_next_action(format!("Use one of: {}.", ASSET_TYPES.join(", "))));
    }
    if bytes.is_empty() {
        return Err(invalid(
            "The asset is empty.",
            "Send the file's bytes as base64.",
        ));
    }
    if bytes.len() > MAX_ASSET_BYTES {
        return Err(ProtocolError::new(
            ErrorCode::PayloadTooLarge,
            format!(
                "The asset is {} bytes, over the {MAX_ASSET_BYTES}-byte limit.",
                bytes.len()
            ),
        )
        .with_next_action("Make the file smaller, or export it at a lower resolution."));
    }
    if !bytes_match(&mime, bytes) {
        return Err(ProtocolError::new(
            ErrorCode::UnsupportedFormat,
            format!("The bytes of \"{}\" aren't a {mime} file.", shown(name)),
        )
        .with_next_action("Send the file itself, with the media type that matches it."));
    }
    if mime == "image/svg+xml" {
        let text = String::from_utf8_lossy(bytes);
        if let Some(problem) = svg_problem(&text) {
            return Err(ProtocolError::new(
                ErrorCode::UnsupportedFormat,
                format!("\"{}\" can't be used as an asset: {problem}.", shown(name)),
            )
            .with_next_action(
                "Remove scripts, event handlers and outside references, or send a PNG instead.",
            ));
        }
    }
    Ok(())
}

/// Checks a tool call's input before the tool runs. Only what this crate can
/// judge is checked; anything missing or malformed is left to the tool, which
/// explains its own input.
pub fn check_tool_input(tool: &str, arguments: &Value) -> Result<(), ProtocolError> {
    let action = arguments.get("action").and_then(Value::as_str);
    let text = |key: &str| arguments.get(key).and_then(Value::as_str);
    match (tool, action) {
        ("project", _) => {
            if let Some(name) = text("fileName") {
                project_file_name(name)?;
            }
            Ok(())
        }
        ("assets", Some("upload")) => {
            let (Some(name), Some(mime), Some(data)) =
                (text("name"), text("mime"), text("dataBase64"))
            else {
                return Ok(());
            };
            if data.len() > MAX_ASSET_BYTES / 3 * 4 + 1024 {
                return Err(ProtocolError::new(
                    ErrorCode::PayloadTooLarge,
                    format!("The asset is over the {MAX_ASSET_BYTES}-byte limit."),
                )
                .with_next_action("Make the file smaller, or export it at a lower resolution."));
            }
            let Some(bytes) = decode_base64(data) else {
                return Ok(());
            };
            check_asset(name, mime, &bytes)
        }
        _ => Ok(()),
    }
}

/// Limits for reading an archive, such as an imported bundle.
#[derive(Clone, Copy, Debug)]
pub struct ArchiveLimits {
    pub max_entries: usize,
    pub max_total_bytes: u64,
    /// How many times larger an entry may get when unpacked.
    pub max_ratio: u64,
}

impl Default for ArchiveLimits {
    fn default() -> Self {
        Self {
            max_entries: 10_000,
            max_total_bytes: 512 * 1024 * 1024,
            max_ratio: 200,
        }
    }
}

/// Counts what an archive unpacks to, entry by entry, and refuses once it
/// goes over its [`ArchiveLimits`].
#[derive(Clone, Debug)]
pub struct ArchiveBudget {
    limits: ArchiveLimits,
    entries: usize,
    total: u64,
}

impl ArchiveBudget {
    pub fn new(limits: ArchiveLimits) -> Self {
        Self {
            limits,
            entries: 0,
            total: 0,
        }
    }

    /// Checks one entry's path and sizes and returns the path to unpack it
    /// to, relative to the destination, with `/` between folders.
    pub fn entry(
        &mut self,
        path: &str,
        packed: u64,
        unpacked: u64,
    ) -> Result<String, ProtocolError> {
        let path = archive_path(path)?;
        self.entries += 1;
        self.total = self.total.saturating_add(unpacked);
        let too_big = |message: String| {
            ProtocolError::new(ErrorCode::PayloadTooLarge, message)
                .with_next_action("Split the archive, or leave out large files.")
        };
        if self.entries > self.limits.max_entries {
            return Err(too_big(format!(
                "The archive has more than {} entries.",
                self.limits.max_entries
            )));
        }
        if self.total > self.limits.max_total_bytes {
            return Err(too_big(format!(
                "The archive unpacks to more than {} bytes.",
                self.limits.max_total_bytes
            )));
        }
        if unpacked > packed.max(1).saturating_mul(self.limits.max_ratio) {
            return Err(too_big(format!(
                "\"{}\" unpacks to {unpacked} bytes from {packed}, which looks like a decompression bomb.",
                shown(&path)
            )));
        }
        Ok(path)
    }
}

/// A path inside an archive that stays inside the destination: relative, with
/// no `..`, no drive letter and no empty or control-character parts.
pub fn archive_path(path: &str) -> Result<String, ProtocolError> {
    let unsafe_path = || {
        invalid(
            format!("\"{}\" isn't a safe path inside an archive.", shown(path)),
            "Use relative paths with no `..`, such as `assets/logo.png`.",
        )
    };
    let normal = path.replace('\\', "/");
    if normal.starts_with('/') || normal.len() > 1024 {
        return Err(unsafe_path());
    }
    let parts: Vec<&str> = normal.split('/').collect();
    let last = parts.len() - 1;
    for (index, part) in parts.iter().enumerate() {
        // A folder entry ends in `/`, which leaves one empty part at the end.
        if part.is_empty() && index == last && index > 0 {
            continue;
        }
        if part.is_empty()
            || *part == "."
            || *part == ".."
            || part.contains(':')
            || part.chars().any(char::is_control)
        {
            return Err(unsafe_path());
        }
    }
    Ok(normal)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";

    #[test]
    fn project_names_stay_in_the_folder() {
        assert_eq!(project_file_name(" Atom.delight ").unwrap(), "Atom.delight");
        assert_eq!(project_file_name("Atom").unwrap(), "Atom");
        for bad in [
            "",
            "../Atom.delight",
            "a/b.delight",
            "C:\\x",
            ".hidden",
            "a\0b",
        ] {
            assert!(project_file_name(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn decodes_the_base64_agents_send() {
        assert_eq!(decode_base64("aGVsbG8=").unwrap(), b"hello");
        assert_eq!(decode_base64("aGVs\nbG8").unwrap(), b"hello");
        assert_eq!(decode_base64("data:image/png;base64,aGk=").unwrap(), b"hi");
        assert_eq!(decode_base64("-_8").unwrap(), vec![0xfb, 0xff]);
        assert!(decode_base64("not base64!").is_none());
    }

    #[test]
    fn assets_are_what_they_claim() {
        assert!(check_asset("logo.png", "image/png", PNG).is_ok());
        let wrong = check_asset("logo.png", "image/jpeg", PNG).unwrap_err();
        assert_eq!(wrong.code, ErrorCode::UnsupportedFormat);
        let kind = check_asset("run.sh", "text/x-shellscript", b"#!/bin/sh").unwrap_err();
        assert_eq!(kind.code, ErrorCode::UnsupportedFormat);
        assert!(check_asset("../logo.png", "image/png", PNG).is_err());
        assert!(check_asset("logo.png", "image/png", b"").is_err());
        let big = vec![0u8; MAX_ASSET_BYTES + 1];
        assert_eq!(
            check_asset("big.png", "image/png", &big).unwrap_err().code,
            ErrorCode::PayloadTooLarge
        );
    }

    #[test]
    fn svgs_may_not_run_or_load_anything() {
        let ok =
            br##"<svg xmlns="http://www.w3.org/2000/svg"><use href="#a"/><rect onclick2/></svg>"##;
        assert!(check_asset("ok.svg", "image/svg+xml", ok).is_ok());
        for bad in [
            &br#"<svg><script>alert(1)</script></svg>"#[..],
            br#"<svg onload="alert(1)"></svg>"#,
            br#"<svg><image href="https://tracker.example/p.png"/></svg>"#,
            br#"<svg><foreignObject></foreignObject></svg>"#,
            br#"<svg><style>@import url(//x.example/a.css)</style></svg>"#,
        ] {
            assert!(
                check_asset("bad.svg", "image/svg+xml", bad).is_err(),
                "{}",
                String::from_utf8_lossy(bad)
            );
        }
    }

    #[test]
    fn tool_inputs_are_checked_before_the_tool_runs() {
        let upload = |mime: &str, data: &str| {
            json!({
                "action": "upload",
                "projectId": "prj_0193f2a4c1d27b3e",
                "name": "logo.png",
                "mime": mime,
                "dataBase64": data,
            })
        };
        let png = "iVBORw0KGgoAAAANSUhEUg==";
        assert!(check_tool_input("assets", &upload("image/png", png)).is_ok());
        assert!(check_tool_input("assets", &upload("image/gif", png)).is_err());
        assert!(check_tool_input("assets", &json!({ "action": "list" })).is_ok());
        assert!(
            check_tool_input(
                "project",
                &json!({ "action": "open", "fileName": "../../etc/passwd" })
            )
            .is_err()
        );
        assert!(
            check_tool_input(
                "project",
                &json!({ "action": "open", "fileName": "Atom.delight" })
            )
            .is_ok()
        );
    }

    #[test]
    fn archive_entries_stay_inside_and_small() {
        assert_eq!(archive_path("assets\\logo.png").unwrap(), "assets/logo.png");
        assert_eq!(archive_path("assets/").unwrap(), "assets/");
        for bad in ["/etc/passwd", "../x", "a/../../x", "C:/x", "a//b", ""] {
            assert!(archive_path(bad).is_err(), "{bad:?}");
        }
        let mut budget = ArchiveBudget::new(ArchiveLimits {
            max_entries: 2,
            max_total_bytes: 1000,
            max_ratio: 10,
        });
        assert!(budget.entry("a.txt", 100, 200).is_ok());
        assert!(budget.entry("bomb.txt", 1, 500).is_err(), "ratio");
        let mut budget = ArchiveBudget::new(ArchiveLimits {
            max_entries: 2,
            max_total_bytes: 1000,
            max_ratio: 100,
        });
        assert!(budget.entry("a", 10, 600).is_ok());
        assert!(budget.entry("b", 10, 600).is_err(), "total");
        let mut budget = ArchiveBudget::new(ArchiveLimits::default());
        budget.limits.max_entries = 1;
        assert!(budget.entry("a", 1, 1).is_ok());
        assert!(budget.entry("b", 1, 1).is_err(), "entries");
    }
}
