//! Project file names. A project is one `.delight` file in the projects
//! directory; pairing can limit an agent to some of them by name.

use crate::error::{Error, Result};

pub const EXTENSION: &str = ".delight";
const MAX_FILE_NAME: usize = 120;

/// Checks a project file name: a plain name ending in `.delight`, with no
/// folders or characters that are unsafe in file names.
pub fn file_name(input: &str) -> Result<String> {
    let name = input.trim();
    let bad = name.len() <= EXTENSION.len()
        || name.len() > MAX_FILE_NAME
        || !name.ends_with(EXTENSION)
        || name.starts_with('.')
        || name.ends_with(' ')
        || name.contains("..")
        || name.chars().any(|c| {
            c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        });
    if bad {
        return Err(Error::invalid(format!(
            "\"{}\" isn't a project file name. Use a plain name ending in {EXTENSION}, with no folders.",
            name.chars().take(80).collect::<String>()
        )));
    }
    Ok(name.to_string())
}

/// Turns a project name into a file name stem.
pub fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
        if out.len() >= 60 {
            break;
        }
    }
    let out = out.trim_end_matches('-').to_string();
    if out.is_empty() {
        "untitled".into()
    } else {
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_plain_names_only() {
        assert_eq!(file_name(" Atom.delight ").unwrap(), "Atom.delight");
        for bad in [
            "atom",
            ".delight",
            "../atom.delight",
            "a/b.delight",
            "a..delight",
        ] {
            assert!(file_name(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn slugs_names() {
        assert_eq!(slug("Atom: Design System!"), "atom-design-system");
        assert_eq!(slug("  "), "untitled");
    }
}
