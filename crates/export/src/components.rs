//! Which component sources the export writes or reuses, where they are
//! imported from, and which packages they need.

use crate::names::kebab_case;
use crate::{ComponentRef, ExistingCodebase};
use delight_protocol::{ComponentDefinition, ComponentId, Library};
use std::collections::{BTreeMap, BTreeSet};

/// Where written component sources go.
pub const UI_DIR: &str = "src/components/ui";

/// Pinned versions for packages the export knows, matching the editor and
/// the fixture app.
pub const KNOWN_VERSIONS: &[(&str, &str)] = &[
    ("@base-ui/react", "1.9.0"),
    ("class-variance-authority", "0.7.1"),
    ("clsx", "2.1.1"),
    ("react", "19.3.1"),
    ("react-dom", "19.3.1"),
    ("tailwind-merge", "3.7.3"),
    ("tailwindcss", "4.3.5"),
];

/// How one instance uses its component, for contract checks against an
/// existing codebase.
#[derive(Clone, Debug, Default)]
pub struct InstanceUse {
    pub node_name: String,
    pub variants: BTreeMap<String, String>,
    pub props: Vec<String>,
}

#[derive(Debug, Default)]
pub struct ComponentPlan {
    /// Import path to the names imported from it.
    pub imports: BTreeMap<String, BTreeSet<String>>,
    /// Written files: path and contents.
    pub files: Vec<(String, String)>,
    pub refs: Vec<ComponentRef>,
    pub needs_utils: bool,
    /// Bare package names the written sources import.
    pub packages: BTreeSet<String>,
    pub mismatches: Vec<String>,
    pub unverified: Vec<String>,
}

/// The file stem a definition's source is written to: the registry item's
/// name (`@shadcn/card` gives `card`, shared by Card and CardHeader) or the
/// component name in kebab case.
fn stem(def: &ComponentDefinition) -> String {
    def.source
        .registry_item
        .as_deref()
        .and_then(|item| item.rsplit('/').next())
        .map(kebab_case)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| kebab_case(&def.name))
}

/// Module specifiers a source imports or re-exports.
pub fn import_specifiers(source: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in source.lines() {
        let line = line.trim();
        if !(line.starts_with("import") || line.starts_with("export") || line.starts_with('}')) {
            continue;
        }
        for marker in ["from \"", "from '", "import \"", "import '"] {
            if let Some(start) = line.find(marker) {
                let rest = &line[start + marker.len()..];
                let quote = if marker.ends_with('"') { '"' } else { '\'' };
                if let Some(end) = rest.find(quote) {
                    out.push(rest[..end].to_owned());
                }
                break;
            }
        }
    }
    out
}

/// The package a bare specifier belongs to (`@base-ui/react/button` gives
/// `@base-ui/react`); `None` for local paths.
pub fn package_name(specifier: &str) -> Option<String> {
    if specifier.starts_with('.')
        || specifier.starts_with('/')
        || specifier.starts_with("@/")
        || specifier.starts_with("node:")
        || specifier.is_empty()
    {
        return None;
    }
    let mut parts = specifier.split('/');
    let first = parts.next()?;
    if first.starts_with('@') {
        let second = parts.next()?;
        Some(format!("{first}/{second}"))
    } else {
        Some(first.to_owned())
    }
}

fn exports_name(source: &str, name: &str) -> bool {
    let word = |s: &str| {
        source.match_indices(s).any(|(i, _)| {
            let after = source[i + s.len()..].chars().next();
            !matches!(after, Some(c) if c.is_ascii_alphanumeric() || c == '_')
        })
    };
    (source.contains("export")
        && (word(&format!("function {name}")) || word(&format!("const {name}"))))
        || word(&format!("export {{ {name}"))
        || word(&format!(", {name}"))
        || export_lists(source).any(|n| n == name)
}

/// Names in `export { ... }` lists, which a formatter may break one name per
/// line. `A as B` exports `B`.
fn export_lists(source: &str) -> impl Iterator<Item = &str> {
    source
        .match_indices("export {")
        .filter_map(move |(i, s)| {
            let rest = &source[i + s.len()..];
            rest.find('}').map(|end| &rest[..end])
        })
        .flat_map(|list| list.split(','))
        .filter_map(|item| item.split_whitespace().last())
}

/// Plans component files and imports for the components the exported
/// instances use. `write_sources` is false for a single-layer TSX export,
/// which imports components but does not carry their sources.
pub fn plan(
    library: &Library,
    used: &BTreeMap<ComponentId, Vec<InstanceUse>>,
    existing: Option<&ExistingCodebase>,
    write_sources: bool,
) -> ComponentPlan {
    let mut plan = ComponentPlan::default();
    let find = |id: &ComponentId| library.components.iter().find(|c| c.id == *id);

    // Match directly used components against the existing codebase first.
    let mut reused: BTreeMap<ComponentId, String> = BTreeMap::new();
    if let Some(existing) = existing {
        for (id, uses) in used {
            let Some(def) = find(id) else { continue };
            let Some(candidate) = existing.components.iter().find(|c| c.name == def.name) else {
                continue;
            };
            if let (Some(theirs), Some(ours)) =
                (&candidate.registry_item, &def.source.registry_item)
                && theirs != ours
            {
                plan.mismatches.push(format!(
                    "{} in your codebase comes from {theirs}, but the design uses {ours}; the design's version is exported as a new file.",
                    def.name
                ));
                continue;
            }
            for usage in uses {
                for (axis, option) in &usage.variants {
                    match candidate.variants.get(axis) {
                        Some(options) if options.contains(option) => {}
                        Some(options) => plan.mismatches.push(format!(
                            "{} \u{201c}{}\u{201d} uses {axis} \u{201c}{option}\u{201d}, which your {} does not have (it has {}).",
                            def.name,
                            usage.node_name,
                            candidate.name,
                            options.join(", ")
                        )),
                        None if candidate.variants.is_empty() => {}
                        None => plan.mismatches.push(format!(
                            "{} \u{201c}{}\u{201d} sets {axis}, which your {} does not have.",
                            def.name, usage.node_name, candidate.name
                        )),
                    }
                }
                if !candidate.props.is_empty() {
                    for prop in &usage.props {
                        if !candidate.props.contains(prop) {
                            plan.mismatches.push(format!(
                                "{} \u{201c}{}\u{201d} sets {prop}, which your {} does not accept.",
                                def.name, usage.node_name, candidate.name
                            ));
                        }
                    }
                }
            }
            reused.insert(id.clone(), candidate.import_path.clone());
        }
    }

    // Everything else is written, with whatever written sources import.
    let mut needed: BTreeSet<ComponentId> = used
        .keys()
        .filter(|id| !reused.contains_key(*id) && find(id).is_some())
        .cloned()
        .collect();
    if write_sources {
        let mut queue: Vec<ComponentId> = needed.iter().cloned().collect();
        while let Some(id) = queue.pop() {
            let Some(def) = find(&id) else { continue };
            for spec in import_specifiers(&def.tsx) {
                let Some(target) = spec.strip_prefix("@/components/ui/") else {
                    continue;
                };
                for other in &library.components {
                    if stem(other) == target && needed.insert(other.id.clone()) {
                        queue.push(other.id.clone());
                    }
                }
            }
        }
    }

    // Group written definitions into files.
    let mut paths: BTreeMap<ComponentId, String> = BTreeMap::new();
    let mut taken: BTreeMap<String, String> = BTreeMap::new(); // file stem -> source
    for def in library.components.iter().filter(|c| needed.contains(&c.id)) {
        let base = stem(def);
        let mut file = base.clone();
        let mut n = 1;
        loop {
            match taken.get(&file) {
                None => {
                    taken.insert(file.clone(), def.tsx.clone());
                    break;
                }
                Some(source) if *source == def.tsx => break,
                Some(_) => {
                    n += 1;
                    file = if n == 2 && kebab_case(&def.name) != base {
                        kebab_case(&def.name)
                    } else {
                        format!("{}-{n}", kebab_case(&def.name))
                    };
                }
            }
        }
        paths.insert(def.id.clone(), file);
    }
    if write_sources {
        for (file, source) in &taken {
            plan.files
                .push((format!("{UI_DIR}/{file}.tsx"), source.clone()));
            for spec in import_specifiers(source) {
                if spec == "@/lib/utils" {
                    plan.needs_utils = true;
                }
                if let Some(package) = package_name(&spec) {
                    plan.packages.insert(package);
                }
            }
        }
    }

    for def in &library.components {
        let direct = used.contains_key(&def.id);
        let (import_path, file, is_reused) = if let Some(path) = reused.get(&def.id) {
            (path.clone(), None, true)
        } else if let Some(file) = paths.get(&def.id) {
            let written = write_sources.then(|| format!("{UI_DIR}/{file}.tsx"));
            (format!("@/components/ui/{file}"), written, false)
        } else {
            continue;
        };
        if direct {
            plan.imports
                .entry(import_path.clone())
                .or_default()
                .insert(def.name.clone());
        }
        if write_sources && !is_reused && !exports_name(&def.tsx, &def.name) {
            plan.unverified.push(format!(
                "The source for {} does not visibly export {}; check its exports before use.",
                def.name, def.name
            ));
        }
        plan.refs.push(ComponentRef {
            component_id: def.id.clone(),
            name: def.name.clone(),
            registry_item: def.source.registry_item.clone(),
            foundation: def.source.foundation.clone(),
            pinned_version: def.source.pinned_version.clone(),
            local_revision: def.source.local_revision,
            revision: def.revision,
            import_path,
            file,
            reused: is_reused,
        });
    }
    plan
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn specifiers_and_packages() {
        let source = "import { Button as ButtonPrimitive } from \"@base-ui/react/button\";\nimport { cva, type VariantProps } from 'class-variance-authority';\nimport {\n  a,\n} from \"@/lib/utils\";\nimport \"./x.css\";\n";
        assert_eq!(
            import_specifiers(source),
            [
                "@base-ui/react/button",
                "class-variance-authority",
                "@/lib/utils",
                "./x.css"
            ]
        );
        assert_eq!(
            package_name("@base-ui/react/button").as_deref(),
            Some("@base-ui/react")
        );
        assert_eq!(package_name("react/jsx-runtime").as_deref(), Some("react"));
        assert_eq!(package_name("@/lib/utils"), None);
    }

    #[test]
    fn export_detection() {
        assert!(exports_name("export function Card() {}", "Card"));
        assert!(!exports_name("export function CardHeader() {}", "Card"));
        assert!(exports_name("function A() {}\nexport { Card, A };", "A"));
        assert!(exports_name(
            "export {\n  Card,\n  CardTitle,\n};",
            "CardTitle"
        ));
        assert!(exports_name("export { X as Shown };", "Shown"));
        assert!(!exports_name("export {\n  Card,\n};", "Car"));
    }
}
