//! What a credential or a sign-in may do.
//!
//! Every agent credential and every browser sign-in holds a set of
//! [`Permission`]s. `read` is always part of the set, because nothing works
//! without it; the others can be left out one by one. A set is written as a
//! list of names (`["read", "write"]`) in JSON and as a comma-separated list
//! on the command line, where `all` and `read-only` are shorthands and a name
//! after a minus sign is taken away: `all,-restore`.

use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::fmt;

/// One thing a person or agent may be allowed to do.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Permission {
    /// Read the project: outlines, artboards, the library, history, issues.
    Read,
    /// Follow live changes over the sync channel.
    Subscribe,
    /// Change the design, the library and the project.
    Write,
    /// Export code, the design system, images or a copy of the file.
    Export,
    /// Run rendered inspection: screenshots, layout, overflow, contrast.
    Inspect,
    /// Restore or recover a checkpoint, which replaces the current design.
    Restore,
}

impl Permission {
    /// Every permission, in the order they are listed.
    pub const ALL: [Permission; 6] = [
        Permission::Read,
        Permission::Subscribe,
        Permission::Write,
        Permission::Export,
        Permission::Inspect,
        Permission::Restore,
    ];

    /// The name used in JSON and on the command line.
    pub fn name(self) -> &'static str {
        match self {
            Permission::Read => "read",
            Permission::Subscribe => "subscribe",
            Permission::Write => "write",
            Permission::Export => "export",
            Permission::Inspect => "inspect",
            Permission::Restore => "restore",
        }
    }

    /// What the permission allows, to finish "This credential can't …".
    pub fn describe(self) -> &'static str {
        match self {
            Permission::Read => "read this project",
            Permission::Subscribe => "follow live changes",
            Permission::Write => "change the design",
            Permission::Export => "export from this project",
            Permission::Inspect => "run rendered inspection",
            Permission::Restore => "restore or recover a checkpoint",
        }
    }

    /// Parses a name, ignoring case and surrounding spaces.
    pub fn parse(name: &str) -> Option<Self> {
        let name = name.trim();
        Self::ALL
            .into_iter()
            .find(|p| p.name().eq_ignore_ascii_case(name))
    }

    fn bit(self) -> u8 {
        1 << (self as u8)
    }
}

impl fmt::Display for Permission {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.name())
    }
}

/// A set of permissions. Always holds [`Permission::Read`].
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub struct Permissions(u8);

impl Permissions {
    /// Every permission. What a pairing or sign-in gets unless it says otherwise.
    pub fn all() -> Self {
        Self::of(&Permission::ALL)
    }

    /// Reading and following live changes, and nothing that changes or
    /// renders anything.
    pub fn read_only() -> Self {
        Self::of(&[Permission::Read, Permission::Subscribe])
    }

    /// The given permissions, plus `read`.
    pub fn of(list: &[Permission]) -> Self {
        list.iter()
            .fold(Self(Permission::Read.bit()), |set, p| set.with(*p))
    }

    pub fn contains(self, permission: Permission) -> bool {
        self.0 & permission.bit() != 0
    }

    /// Whether every permission in `other` is also in this set.
    pub fn covers(self, other: Permissions) -> bool {
        self.0 & other.0 == other.0
    }

    pub fn is_all(self) -> bool {
        self.covers(Self::all())
    }

    #[must_use]
    pub fn with(self, permission: Permission) -> Self {
        Self(self.0 | permission.bit())
    }

    /// The set without `permission`. `read` can't be taken away.
    #[must_use]
    pub fn without(self, permission: Permission) -> Self {
        if permission == Permission::Read {
            return self;
        }
        Self(self.0 & !permission.bit())
    }

    pub fn iter(self) -> impl Iterator<Item = Permission> {
        Permission::ALL
            .into_iter()
            .filter(move |p| self.contains(*p))
    }

    pub fn names(self) -> Vec<&'static str> {
        self.iter().map(Permission::name).collect()
    }

    /// Parses a comma-separated list such as `read,write`, `read-only` or
    /// `all,-restore`. Names are added left to right; `-name` takes one away.
    pub fn parse(text: &str) -> Result<Self, String> {
        let mut set = Self(Permission::Read.bit());
        let mut any = false;
        for part in text.split(',').map(str::trim).filter(|p| !p.is_empty()) {
            any = true;
            let (remove, name) = match part.strip_prefix('-') {
                Some(name) => (true, name.trim()),
                None => (false, part),
            };
            let lower = name.to_ascii_lowercase();
            if !remove && lower == "all" {
                set = Self::all();
                continue;
            }
            if !remove && (lower == "read-only" || lower == "readonly") {
                set = Self::read_only();
                continue;
            }
            let Some(permission) = Permission::parse(name) else {
                let known: Vec<&str> = Permission::ALL.iter().map(|p| p.name()).collect();
                return Err(format!(
                    "\"{}\" isn't a permission. Use {}, or `all` and `read-only`.",
                    name.chars().take(40).collect::<String>(),
                    known.join(", ")
                ));
            };
            if remove && permission == Permission::Read {
                return Err("Every credential can read, so `read` can't be taken away.".into());
            }
            set = if remove {
                set.without(permission)
            } else {
                set.with(permission)
            };
        }
        if !any {
            return Err("Name at least one permission, such as `read,write`, or `all`.".into());
        }
        Ok(set)
    }
}

impl Default for Permissions {
    /// Every permission, so credentials and sign-ins made before permissions
    /// existed keep working as they did.
    fn default() -> Self {
        Self::all()
    }
}

impl fmt::Debug for Permissions {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_list().entries(self.names()).finish()
    }
}

impl fmt::Display for Permissions {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.is_all() {
            return f.write_str("all");
        }
        f.write_str(&self.names().join(", "))
    }
}

impl Serialize for Permissions {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_seq(self.names())
    }
}

impl<'de> Deserialize<'de> for Permissions {
    /// Reads a list of names. Names this version doesn't know are dropped,
    /// so a file written by a newer version never grants more than it says.
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let names = Vec::<String>::deserialize(deserializer)?;
        let known: Vec<Permission> = names.iter().filter_map(|n| Permission::parse(n)).collect();
        Ok(Self::of(&known))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_is_always_held() {
        assert!(Permissions::of(&[]).contains(Permission::Read));
        assert!(
            Permissions::all()
                .without(Permission::Read)
                .contains(Permission::Read)
        );
        assert!(Permissions::parse("-read").is_err());
    }

    #[test]
    fn parses_lists_and_shorthands() {
        let set = Permissions::parse("write, Export").unwrap();
        assert_eq!(set.names(), vec!["read", "write", "export"]);
        assert!(Permissions::parse("all").unwrap().is_all());
        assert_eq!(
            Permissions::parse("read-only").unwrap(),
            Permissions::read_only()
        );
        let no_restore = Permissions::parse("all,-restore").unwrap();
        assert!(!no_restore.contains(Permission::Restore));
        assert!(no_restore.contains(Permission::Write));
        assert!(Permissions::parse("delete").is_err());
        assert!(Permissions::parse(" , ").is_err());
    }

    #[test]
    fn covers_is_a_superset_check() {
        let all = Permissions::all();
        let read_only = Permissions::read_only();
        assert!(all.covers(read_only));
        assert!(!read_only.covers(all));
        assert!(read_only.covers(read_only));
    }

    #[test]
    fn json_is_a_list_of_names_and_drops_unknown_ones() {
        let set = Permissions::of(&[Permission::Write]);
        assert_eq!(serde_json::to_string(&set).unwrap(), r#"["read","write"]"#);
        let read: Permissions = serde_json::from_str(r#"["write","teleport","RESTORE"]"#).unwrap();
        assert_eq!(read.names(), vec!["read", "write", "restore"]);
        assert_eq!(Permissions::default(), Permissions::all());
        assert_eq!(Permissions::all().to_string(), "all");
        assert_eq!(Permissions::read_only().to_string(), "read, subscribe");
    }
}
