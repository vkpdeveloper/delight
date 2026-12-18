//! JSON laid out the way Biome and Prettier format it, so exported JSON files
//! pass a project's formatter check: two-space indents, objects one key per
//! line, and arrays on one line when they fit in 80 columns.

const LINE_WIDTH: usize = 80;

enum Json {
    /// A string, number, boolean or null, as serialized.
    Scalar(String),
    Array(Vec<Json>),
    Object(Vec<(String, Json)>),
}

/// Lays out compact JSON text, as `serde_json::to_string` writes it, keeping
/// the order of object keys. Ends with a newline.
pub fn layout(compact: &str) -> String {
    let mut parser = Parser {
        text: compact,
        at: 0,
    };
    let value = parser.value();
    let mut out = String::new();
    write(&value, 0, 0, 0, &mut out);
    out.push('\n');
    out
}

struct Parser<'a> {
    text: &'a str,
    at: usize,
}

impl Parser<'_> {
    fn peek(&self) -> u8 {
        self.text.as_bytes().get(self.at).copied().unwrap_or(b'\0')
    }

    fn skip_space(&mut self) {
        while matches!(self.peek(), b' ' | b'\n' | b'\r' | b'\t') {
            self.at += 1;
        }
    }

    fn string(&mut self) -> String {
        let start = self.at;
        self.at += 1;
        while self.at < self.text.len() {
            match self.peek() {
                b'\\' => self.at += 2,
                b'"' => {
                    self.at += 1;
                    break;
                }
                _ => self.at += 1,
            }
        }
        self.text[start..self.at].to_owned()
    }

    fn value(&mut self) -> Json {
        self.skip_space();
        match self.peek() {
            b'{' => {
                self.at += 1;
                let mut entries = Vec::new();
                loop {
                    self.skip_space();
                    match self.peek() {
                        b'}' => {
                            self.at += 1;
                            break;
                        }
                        b',' => self.at += 1,
                        b'"' => {
                            let key = self.string();
                            self.skip_space();
                            self.at += 1; // ':'
                            let value = self.value();
                            entries.push((key, value));
                        }
                        _ => break,
                    }
                }
                Json::Object(entries)
            }
            b'[' => {
                self.at += 1;
                let mut items = Vec::new();
                loop {
                    self.skip_space();
                    match self.peek() {
                        b']' => {
                            self.at += 1;
                            break;
                        }
                        b',' => self.at += 1,
                        b'\0' => break,
                        _ => items.push(self.value()),
                    }
                }
                Json::Array(items)
            }
            b'"' => Json::Scalar(self.string()),
            _ => {
                let start = self.at;
                while !matches!(
                    self.peek(),
                    b',' | b']' | b'}' | b' ' | b'\n' | b'\r' | b'\t' | b'\0'
                ) {
                    self.at += 1;
                }
                Json::Scalar(self.text[start..self.at].to_owned())
            }
        }
    }
}

/// The value on one line, or `None` when it must break (a non-empty object).
fn flat(value: &Json) -> Option<String> {
    match value {
        Json::Scalar(s) => Some(s.clone()),
        Json::Object(entries) if entries.is_empty() => Some("{}".to_owned()),
        Json::Object(_) => None,
        Json::Array(items) => {
            let parts: Option<Vec<String>> = items.iter().map(flat).collect();
            Some(format!("[{}]", parts?.join(", ")))
        }
    }
}

/// Writes `value` starting at column `column`, with `trailing` characters
/// (a comma) after it on the same line.
fn write(value: &Json, indent: usize, column: usize, trailing: usize, out: &mut String) {
    let pad = "  ".repeat(indent + 1);
    let close = "  ".repeat(indent);
    match value {
        Json::Scalar(s) => out.push_str(s),
        Json::Object(entries) if entries.is_empty() => out.push_str("{}"),
        Json::Object(entries) => {
            out.push_str("{\n");
            for (i, (key, value)) in entries.iter().enumerate() {
                let comma = usize::from(i + 1 < entries.len());
                out.push_str(&pad);
                out.push_str(key);
                out.push_str(": ");
                let column = pad.len() + key.chars().count() + 2;
                write(value, indent + 1, column, comma, out);
                if comma == 1 {
                    out.push(',');
                }
                out.push('\n');
            }
            out.push_str(&close);
            out.push('}');
        }
        Json::Array(items) if items.is_empty() => out.push_str("[]"),
        Json::Array(items) => {
            if let Some(line) = flat(value)
                && column + line.chars().count() + trailing <= LINE_WIDTH
            {
                out.push_str(&line);
                return;
            }
            out.push_str("[\n");
            for (i, item) in items.iter().enumerate() {
                let comma = usize::from(i + 1 < items.len());
                out.push_str(&pad);
                write(item, indent + 1, pad.len(), comma, out);
                if comma == 1 {
                    out.push(',');
                }
                out.push('\n');
            }
            out.push_str(&close);
            out.push(']');
        }
    }
}

#[cfg(test)]
mod tests {
    use super::layout;

    #[test]
    fn arrays_stay_on_one_line_when_they_fit() {
        let text = r#"{"a":["x","y"],"b":{"c":[]},"d":{},"e":[{"f":1}],"g":["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"]}"#;
        assert_eq!(
            layout(text),
            r#"{
  "a": ["x", "y"],
  "b": {
    "c": []
  },
  "d": {},
  "e": [
    {
      "f": 1
    }
  ],
  "g": [
    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  ]
}
"#
        );
    }

    #[test]
    fn the_trailing_comma_counts_toward_the_width() {
        // Seven columns of key, 72 of array and the comma make 80.
        let fits = format!(r#"{{"k":["{}"],"z":1}}"#, "a".repeat(68));
        assert!(layout(&fits).contains(&format!(r#"  "k": ["{}"],"#, "a".repeat(68))));
        let breaks = format!(r#"{{"k":["{}"],"z":1}}"#, "a".repeat(69));
        assert!(layout(&breaks).contains("  \"k\": [\n"));
    }
}
