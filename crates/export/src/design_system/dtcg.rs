//! Project tokens as DTCG 2025.10 token files.
//!
//! The main file holds every token with its default-mode value. Each value
//! of a non-default mode is kept on the token under
//! `$extensions["dev.delight"].modes`, and each non-default mode also gets
//! a small override file with just that collection's tokens, for tools that
//! layer one file over another. Token paths are the variables' dot names;
//! a token that is also a group (`spacing` next to `spacing.lg`) becomes
//! the group's `$root` token.
//!
//! What DTCG cannot hold exactly is never dropped silently: a conversion
//! that changes meaning is listed in `lossy`, and a token or mode value that
//! could not be written at all is listed in `unsupported`. Both lists are
//! written into the main file's root `$extensions["dev.delight"]`.

use super::color::dtcg_color;
use crate::names::{css_var_name, fmt_num, kebab_case};
use delight_protocol::{
    Library, Mode, ModeId, NumberValue, PropValue, Shadow, Unit, Variable, VariableCollection,
    VariableId, VariableTier, VariableType, VariableValue,
};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};

/// The DTCG format version written.
pub const DTCG_VERSION: &str = "2025.10";
/// The `$extensions` key Delight writes under.
pub const EXTENSION: &str = "dev.delight";
/// Where the token files go.
pub const TOKENS_DIR: &str = "tokens";
/// The main token file.
pub const MAIN_FILE: &str = "tokens/delight.tokens.json";

/// Token files and what could not be carried over exactly.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct DtcgFiles {
    /// Path and contents.
    pub files: Vec<(String, String)>,
    pub lossy: Vec<String>,
    pub unsupported: Vec<String>,
}

fn quote(name: &str) -> String {
    format!("\u{201c}{name}\u{201d}")
}

fn unit_name(unit: Unit) -> &'static str {
    match unit {
        Unit::None => "",
        Unit::Px => "px",
        Unit::Rem => "rem",
        Unit::Em => "em",
        Unit::Percent => "%",
        Unit::Deg => "deg",
        Unit::Ms => "ms",
    }
}

fn shown(n: &NumberValue) -> String {
    format!("{}{}", fmt_num(n.value), unit_name(n.unit))
}

/// A converted value: its DTCG type and `$value`.
struct Converted {
    ty: &'static str,
    value: Value,
}

/// Converts one variable's values. Notes go to the shared lists with the
/// token and mode named.
struct Converter<'a> {
    library: &'a Library,
    /// Reference path per written variable (`{neutral.900}`).
    paths: &'a BTreeMap<VariableId, String>,
    lossy: Vec<String>,
}

impl Converter<'_> {
    fn lossy(&mut self, note: String) {
        if !self.lossy.contains(&note) {
            self.lossy.push(note);
        }
    }

    fn reference(&self, id: &VariableId) -> Option<Value> {
        self.paths.get(id).map(|p| json!(format!("{{{p}}}")))
    }

    fn dimension(n: &NumberValue) -> Option<Value> {
        match n.unit {
            Unit::Px | Unit::Rem => Some(json!({"value": n.value, "unit": unit_name(n.unit)})),
            _ => None,
        }
    }

    /// A dimension, duration or number, with what had to change.
    fn measure(&mut self, label: &str, n: &NumberValue, want_number: bool) -> Converted {
        match n.unit {
            Unit::Px | Unit::Rem => Converted {
                ty: "dimension",
                value: json!({"value": n.value, "unit": unit_name(n.unit)}),
            },
            Unit::Ms => Converted {
                ty: "duration",
                value: json!({"value": n.value, "unit": "ms"}),
            },
            Unit::None if want_number => Converted {
                ty: "number",
                value: json!(n.value),
            },
            Unit::None => {
                self.lossy(format!(
                    "{label} is a unitless dimension ({}); DTCG dimensions need px or rem, so it was written as a number.",
                    shown(n)
                ));
                Converted {
                    ty: "number",
                    value: json!(n.value),
                }
            }
            Unit::Em | Unit::Percent | Unit::Deg => {
                self.lossy(format!(
                    "{label} is {}; DTCG has no {} unit, so it was written as the number {} and the unit was dropped (the CSS keeps it).",
                    shown(n),
                    unit_name(n.unit),
                    fmt_num(n.value)
                ));
                Converted {
                    ty: "number",
                    value: json!(n.value),
                }
            }
        }
    }

    fn font_family(value: &str) -> Value {
        let families: Vec<String> = value
            .split(',')
            .map(|f| {
                f.trim()
                    .trim_matches(|c| c == '"' || c == '\'')
                    .trim()
                    .to_owned()
            })
            .filter(|f| !f.is_empty())
            .collect();
        if families.len() == 1 {
            json!(families[0])
        } else {
            json!(families)
        }
    }

    fn font_weight(&mut self, label: &str, n: &NumberValue) -> Value {
        let rounded = n.value.round().clamp(1.0, 1000.0);
        if rounded != n.value {
            self.lossy(format!(
                "{label} has font weight {}; DTCG weights are whole numbers from 1 to 1000, so it was written as {}.",
                fmt_num(n.value),
                fmt_num(rounded)
            ));
        }
        json!(rounded)
    }

    fn shadow(&mut self, label: &str, shadows: &[Shadow]) -> Result<Value, String> {
        if shadows.is_empty() {
            return Err(format!(
                "{label} is an empty shadow (none); DTCG shadows need at least one layer"
            ));
        }
        let mut layers = Vec::new();
        for s in shadows {
            let color = match &s.color_token {
                Some(t) => match self.reference(&t.variable_id) {
                    Some(r) => r,
                    None => dtcg_color(&s.color).map_err(|e| format!("{label}: {e}"))?,
                },
                None => dtcg_color(&s.color).map_err(|e| format!("{label}: {e}"))?,
            };
            let px = |v: f64| json!({"value": v, "unit": "px"});
            layers.push(json!({
                "color": color,
                "offsetX": px(s.x),
                "offsetY": px(s.y),
                "blur": px(s.blur),
                "spread": px(s.spread),
                "inset": s.inset,
            }));
        }
        Ok(if layers.len() == 1 {
            layers.remove(0)
        } else {
            Value::Array(layers)
        })
    }

    fn literal_px(&self, value: &PropValue) -> Option<f64> {
        let n = match value {
            PropValue::Number(n) => n.clone(),
            PropValue::Token(t) => {
                let var = self
                    .library
                    .variables
                    .iter()
                    .find(|v| v.id == t.variable_id)?;
                let (_, value) = var.values.iter().next()?;
                match value {
                    VariableValue::Dimension(n) => n.clone(),
                    _ => return None,
                }
            }
            _ => return None,
        };
        match n.unit {
            Unit::Px => Some(n.value),
            Unit::Rem => Some(n.value * 16.0),
            _ => None,
        }
    }

    fn typography(
        &mut self,
        label: &str,
        t: &delight_protocol::Typography,
    ) -> Result<Value, String> {
        let token = |this: &Self, v: &PropValue| match v {
            PropValue::Token(t) => Some(
                this.reference(&t.variable_id)
                    .ok_or_else(|| format!("{label} uses a token that is not in the token file")),
            ),
            _ => None,
        };
        let family = match &t.font_family {
            PropValue::String(s) => Self::font_family(&s.value),
            other => token(self, other)
                .unwrap_or_else(|| Err(format!("{label} has a font family that is not text")))?,
        };
        let size = match &t.font_size {
            PropValue::Number(n) => Self::dimension(n)
                .ok_or_else(|| format!("{label} has font size {}, not px or rem", shown(n)))?,
            other => token(self, other)
                .unwrap_or_else(|| Err(format!("{label} has a font size that is not a length")))?,
        };
        let weight = match &t.font_weight {
            PropValue::Number(n) => self.font_weight(label, n),
            PropValue::String(s) => json!(s.value),
            other => token(self, other).unwrap_or_else(|| {
                Err(format!("{label} has a font weight that is not a number"))
            })?,
        };
        let font_px = self.literal_px(&t.font_size);
        let letter = match &t.letter_spacing {
            PropValue::Number(n) if n.value == 0.0 => json!({"value": 0, "unit": "px"}),
            PropValue::Number(n) => match (Self::dimension(n), n.unit, font_px) {
                (Some(v), _, _) => v,
                (None, Unit::Em, Some(px)) => {
                    let converted = n.value * px;
                    self.lossy(format!(
                        "{label} has letter spacing {}, which DTCG cannot express relative to the font size; it was written as {}px at its {}px font size.",
                        shown(n),
                        fmt_num(converted),
                        fmt_num(px)
                    ));
                    json!({"value": (converted * 10_000.0).round() / 10_000.0, "unit": "px"})
                }
                _ => {
                    return Err(format!(
                        "{label} has letter spacing {}, which DTCG cannot express",
                        shown(n)
                    ));
                }
            },
            other => token(self, other).unwrap_or_else(|| {
                Err(format!("{label} has letter spacing that is not a length"))
            })?,
        };
        let line = match &t.line_height {
            PropValue::Number(n) => match (n.unit, font_px) {
                (Unit::None, _) => json!(n.value),
                (Unit::Percent, _) => json!(n.value / 100.0),
                (Unit::Em, _) => json!(n.value),
                (Unit::Px | Unit::Rem, Some(px)) => {
                    let line_px = if n.unit == Unit::Rem {
                        n.value * 16.0
                    } else {
                        n.value
                    };
                    let ratio = (line_px / px * 10_000.0).round() / 10_000.0;
                    self.lossy(format!(
                        "{label} has a fixed line height of {}; DTCG line heights are ratios, so it was written as {} of its {}px font size.",
                        shown(n),
                        fmt_num(ratio),
                        fmt_num(px)
                    ));
                    json!(ratio)
                }
                _ => {
                    return Err(format!(
                        "{label} has line height {}, which DTCG cannot express",
                        shown(n)
                    ));
                }
            },
            other => token(self, other).unwrap_or_else(|| {
                Err(format!("{label} has a line height that is not a number"))
            })?,
        };
        Ok(json!({
            "fontFamily": family,
            "fontSize": size,
            "fontWeight": weight,
            "letterSpacing": letter,
            "lineHeight": line,
        }))
    }

    /// Converts one value of `var`, labelled for notes.
    fn value(
        &mut self,
        var: &Variable,
        label: &str,
        value: &VariableValue,
    ) -> Result<Converted, String> {
        let typed = |ty: &'static str, value: Value| Ok(Converted { ty, value });
        match value {
            VariableValue::Alias(target) => {
                let Some(reference) = self.reference(&target.variable_id) else {
                    return Err(format!(
                        "{label} points at a token that is missing or could not be written"
                    ));
                };
                typed(dtcg_type(var.value_type), reference)
            }
            VariableValue::Color(c) => typed(
                "color",
                dtcg_color(&c.value).map_err(|e| format!("{label}: {e}"))?,
            ),
            VariableValue::Dimension(n) => Ok(self.measure(label, n, false)),
            VariableValue::Number(n) => Ok(self.measure(label, n, true)),
            VariableValue::FontWeight(n) => typed("fontWeight", self.font_weight(label, n)),
            VariableValue::FontFamily(s) => typed("fontFamily", Self::font_family(&s.value)),
            VariableValue::Shadow(s) => typed("shadow", self.shadow(label, &s.value)?),
            VariableValue::Typography(t) => typed("typography", self.typography(label, t)?),
            VariableValue::String(_) => Err(format!(
                "{label} is a string, and DTCG has no string type; it is only in the CSS"
            )),
            VariableValue::Boolean(_) => Err(format!(
                "{label} is a boolean, and DTCG has no boolean type; it is only in the CSS"
            )),
        }
    }
}

/// The DTCG type for a Delight variable type, used for aliases.
fn dtcg_type(ty: VariableType) -> &'static str {
    match ty {
        VariableType::Color => "color",
        VariableType::Dimension => "dimension",
        VariableType::Number => "number",
        VariableType::FontFamily => "fontFamily",
        VariableType::FontWeight => "fontWeight",
        VariableType::Typography => "typography",
        VariableType::Shadow => "shadow",
        VariableType::String | VariableType::Boolean => "string",
    }
}

fn tier_name(tier: VariableTier) -> &'static str {
    match tier {
        VariableTier::Primitive => "primitive",
        VariableTier::Semantic => "semantic",
        VariableTier::Component => "component",
    }
}

/// Why a name cannot be a DTCG path, if it cannot.
fn path_problem(name: &str) -> Option<String> {
    for segment in name.split('.') {
        if segment.is_empty() {
            return Some("has an empty path segment".to_owned());
        }
        if segment.starts_with('$') {
            return Some("has a segment starting with $".to_owned());
        }
        if segment.contains(['{', '}']) {
            return Some("contains a curly brace".to_owned());
        }
    }
    None
}

/// Inserts `token` at `path` in `root`, as the group's `$root` token when
/// the path is also a group.
fn insert(root: &mut Map<String, Value>, path: &[&str], is_group: bool, token: Value) {
    let mut node = root;
    for segment in path {
        node = node
            .entry((*segment).to_owned())
            .or_insert_with(|| Value::Object(Map::new()))
            .as_object_mut()
            .expect("groups are objects");
    }
    if is_group {
        node.insert("$root".to_owned(), token);
    } else {
        for (k, v) in token.as_object().cloned().unwrap_or_default() {
            node.insert(k, v);
        }
    }
}

fn collection_file(collection: &VariableCollection, mode: &Mode) -> String {
    let c = kebab_case(&collection.name);
    let m = kebab_case(&mode.name);
    format!(
        "{TOKENS_DIR}/{}.{}.tokens.json",
        if c.is_empty() { "collection" } else { &c },
        if m.is_empty() { "mode" } else { &m }
    )
}

fn note(list: &mut Vec<String>, n: String) {
    if !list.contains(&n) {
        list.push(n);
    }
}

fn pretty(value: &Value) -> String {
    format!(
        "{}\n",
        serde_json::to_string_pretty(value).unwrap_or_else(|_| "{}".to_owned())
    )
}

/// Builds the token files for a library.
pub fn dtcg_files(library: &Library, project_name: &str) -> DtcgFiles {
    let collections = super::css::sorted_collections(library);
    let mut unsupported: Vec<String> = Vec::new();

    // Variables in collection order, with a unique, valid path each.
    let mut ordered: Vec<(&VariableCollection, &Variable)> = Vec::new();
    let mut taken: BTreeSet<String> = BTreeSet::new();
    for collection in &collections {
        for var in library
            .variables
            .iter()
            .filter(|v| v.collection_id == collection.id)
        {
            if let Some(problem) = path_problem(&var.name) {
                note(
                    &mut unsupported,
                    format!(
                        "Token {} {problem}, so it cannot be a DTCG token path; it is only in the CSS.",
                        quote(&var.name)
                    ),
                );
                continue;
            }
            if !taken.insert(var.name.clone()) {
                note(
                    &mut unsupported,
                    format!(
                        "Token {} in {} has the same name as a token in an earlier collection; DTCG has one namespace, so only the first is in the token file.",
                        quote(&var.name),
                        collection.name
                    ),
                );
                continue;
            }
            ordered.push((collection, var));
        }
    }
    let collection_ids: BTreeSet<_> = collections.iter().map(|c| &c.id).collect();
    for var in &library.variables {
        if !collection_ids.contains(&var.collection_id) {
            note(
                &mut unsupported,
                format!(
                    "Token {} belongs to a missing collection; it was left out.",
                    quote(&var.name)
                ),
            );
        }
    }
    let groups: BTreeSet<String> = ordered
        .iter()
        .flat_map(|(_, v)| {
            let parts: Vec<&str> = v.name.split('.').collect();
            (1..parts.len())
                .map(|i| parts[..i].join("."))
                .collect::<Vec<_>>()
        })
        .collect();
    let reference_path = |name: &str| {
        if groups.contains(name) {
            format!("{name}.$root")
        } else {
            name.to_owned()
        }
    };

    // Default-mode values first, repeating until aliases settle, so an alias
    // is written only when the token it points at was.
    let mut paths: BTreeMap<VariableId, String> = BTreeMap::new();
    let mut defaults: BTreeMap<VariableId, Converted> = BTreeMap::new();
    let mut failures: BTreeMap<VariableId, String> = BTreeMap::new();
    let mut lossy = Vec::new();
    loop {
        let mut progressed = false;
        for (collection, var) in &ordered {
            if defaults.contains_key(&var.id) {
                continue;
            }
            let Some(mode) = super::css::default_mode(collection) else {
                continue;
            };
            let Some(value) = var.values.get(&mode.id) else {
                failures.insert(
                    var.id.clone(),
                    format!(
                        "Token {} has no value in its default mode {}",
                        quote(&var.name),
                        mode.name
                    ),
                );
                continue;
            };
            let mut converter = Converter {
                library,
                paths: &paths,
                lossy: Vec::new(),
            };
            let label = format!("Token {}", quote(&var.name));
            match converter.value(var, &label, value) {
                Ok(converted) => {
                    for n in converter.lossy {
                        note(&mut lossy, n);
                    }
                    paths.insert(var.id.clone(), reference_path(&var.name));
                    defaults.insert(var.id.clone(), converted);
                    failures.remove(&var.id);
                    progressed = true;
                }
                Err(reason) => {
                    failures.insert(var.id.clone(), reason);
                }
            }
        }
        if !progressed {
            break;
        }
    }
    for (_, var) in &ordered {
        if let Some(reason) = failures.get(&var.id) {
            note(
                &mut unsupported,
                format!("{reason}; it is not in the token file."),
            );
        }
    }

    // Build the main tree and the per-mode override trees.
    let mut root = Map::new();
    let mut overrides: BTreeMap<(usize, usize), Map<String, Value>> = BTreeMap::new();
    for (collection, var) in &ordered {
        let Some(converted) = defaults.get(&var.id) else {
            continue;
        };
        let ci = collections
            .iter()
            .position(|c| c.id == collection.id)
            .unwrap_or(0);
        let default_id: Option<&ModeId> = super::css::default_mode(collection).map(|m| &m.id);
        let mut mode_values = Map::new();
        for (mi, mode) in collection.modes.iter().enumerate() {
            if Some(&mode.id) == default_id {
                continue;
            }
            let Some(value) = var.values.get(&mode.id) else {
                continue;
            };
            let mut converter = Converter {
                library,
                paths: &paths,
                lossy: Vec::new(),
            };
            let label = format!("Token {} in {} mode", quote(&var.name), mode.name);
            match converter.value(var, &label, value) {
                Ok(c) => {
                    for n in converter.lossy {
                        note(&mut lossy, n);
                    }
                    if c.ty != converted.ty {
                        note(
                            &mut lossy,
                            format!(
                                "{label} converts to DTCG type {} while its default value is {}; the token keeps type {}.",
                                c.ty, converted.ty, converted.ty
                            ),
                        );
                    }
                    mode_values.insert(mode.name.clone(), c.value.clone());
                    let parts: Vec<&str> = var.name.split('.').collect();
                    insert(
                        overrides.entry((ci, mi)).or_default(),
                        &parts,
                        groups.contains(&var.name),
                        json!({"$type": converted.ty, "$value": c.value}),
                    );
                }
                Err(reason) => note(
                    &mut unsupported,
                    format!("{reason}; that mode's value is not in the token files."),
                ),
            }
        }
        let mut ext = Map::new();
        ext.insert("id".to_owned(), json!(var.id.as_str()));
        ext.insert("collection".to_owned(), json!(collection.name));
        ext.insert("tier".to_owned(), json!(tier_name(var.tier)));
        ext.insert(
            "cssName".to_owned(),
            json!(format!("--{}", css_var_name(&var.css_name))),
        );
        if !mode_values.is_empty() {
            if let Some(mode) = super::css::default_mode(collection) {
                ext.insert("defaultMode".to_owned(), json!(mode.name));
            }
            ext.insert("modes".to_owned(), Value::Object(mode_values));
        }
        let mut token = Map::new();
        token.insert("$type".to_owned(), json!(converted.ty));
        token.insert("$value".to_owned(), converted.value.clone());
        if !var.description.trim().is_empty() {
            token.insert("$description".to_owned(), json!(var.description.trim()));
        }
        let mut extensions = Map::new();
        extensions.insert(EXTENSION.to_owned(), Value::Object(ext));
        token.insert("$extensions".to_owned(), Value::Object(extensions));
        let parts: Vec<&str> = var.name.split('.').collect();
        insert(
            &mut root,
            &parts,
            groups.contains(&var.name),
            Value::Object(token),
        );
    }

    let mut files = Vec::new();
    let mut collection_info = Vec::new();
    for (ci, collection) in collections.iter().enumerate() {
        let default = super::css::default_mode(collection);
        let mut modes = Vec::new();
        for (mi, mode) in collection.modes.iter().enumerate() {
            let is_default = default.is_some_and(|d| d.id == mode.id);
            let mut info = Map::new();
            info.insert("name".to_owned(), json!(mode.name));
            if is_default {
                info.insert("default".to_owned(), json!(true));
                info.insert("file".to_owned(), json!(MAIN_FILE));
            } else if let Some(tree) = overrides.remove(&(ci, mi)) {
                let path = collection_file(collection, mode);
                let mut tree = tree;
                tree.insert(
                    "$description".to_owned(),
                    json!(format!(
                        "{} tokens in {} mode, to layer over {MAIN_FILE}.",
                        collection.name, mode.name
                    )),
                );
                files.push((path.clone(), pretty(&Value::Object(tree))));
                info.insert("file".to_owned(), json!(path));
            }
            modes.push(Value::Object(info));
        }
        collection_info.push(json!({"name": collection.name, "modes": modes}));
    }

    let mut ext = Map::new();
    ext.insert("format".to_owned(), json!("delight-design-tokens/1"));
    ext.insert("dtcgVersion".to_owned(), json!(DTCG_VERSION));
    ext.insert("project".to_owned(), json!(project_name));
    ext.insert("collections".to_owned(), Value::Array(collection_info));
    ext.insert("lossy".to_owned(), json!(lossy));
    ext.insert("unsupported".to_owned(), json!(unsupported));
    let mut extensions = Map::new();
    extensions.insert(EXTENSION.to_owned(), Value::Object(ext));
    root.insert(
        "$description".to_owned(),
        json!(format!(
            "Design tokens exported from the Delight project \u{201c}{project_name}\u{201d} in DTCG {DTCG_VERSION} format. Default mode values; other modes are in $extensions.{EXTENSION}.modes and in the per-mode files."
        )),
    );
    root.insert("$extensions".to_owned(), Value::Object(extensions));
    files.insert(0, (MAIN_FILE.to_owned(), pretty(&Value::Object(root))));

    DtcgFiles {
        files,
        lossy,
        unsupported,
    }
}
