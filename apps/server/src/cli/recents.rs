//! The files each person opened from the start screen, newest first.
//!
//! Kept beside the agent credentials in the data folder, never in a project
//! file. Each person (one viewer ID) has their own list, so on a shared
//! server one person's recent files don't show up for another.

use crate::util::{FileLock, lock, now_rfc3339, write_private};
use delight_protocol::ProjectId;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, path::PathBuf, sync::Mutex};

/// How many files each person's list keeps.
pub const MAX_RECENTS: usize = 20;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recent {
    pub file_name: String,
    pub project_id: ProjectId,
    pub name: String,
    pub opened_at: String,
}

#[derive(Default, Serialize, Deserialize)]
struct File {
    #[serde(default)]
    people: BTreeMap<String, Vec<Recent>>,
}

pub struct Recents {
    path: PathBuf,
    guard: Mutex<()>,
}

impl Recents {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            guard: Mutex::new(()),
        }
    }

    fn read(&self) -> File {
        std::fs::read(&self.path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    fn update<T>(&self, change: impl FnOnce(&mut File) -> T) -> std::io::Result<T> {
        let _guard = lock(&self.guard);
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let _file_lock = FileLock::acquire(&self.path)?;
        let mut file = self.read();
        let out = change(&mut file);
        let bytes = serde_json::to_vec_pretty(&file).map_err(std::io::Error::other)?;
        write_private(&self.path, &bytes)?;
        Ok(out)
    }

    /// One person's list, newest first.
    pub fn list(&self, viewer: &str) -> Vec<Recent> {
        let _guard = lock(&self.guard);
        self.read().people.remove(viewer).unwrap_or_default()
    }

    /// Puts a file at the top of the person's list. A file that holds the
    /// same project under another name replaces the older entry.
    pub fn touch(
        &self,
        viewer: &str,
        file_name: &str,
        project_id: &ProjectId,
        name: &str,
    ) -> std::io::Result<()> {
        let entry = Recent {
            file_name: file_name.to_owned(),
            project_id: project_id.clone(),
            name: name.to_owned(),
            opened_at: now_rfc3339(),
        };
        self.update(|file| {
            let list = file.people.entry(viewer.to_owned()).or_default();
            list.retain(|r| r.file_name != entry.file_name && r.project_id != entry.project_id);
            list.insert(0, entry);
            list.truncate(MAX_RECENTS);
        })
    }

    /// Renames a project in every list that holds it, keeping its place.
    pub fn renamed(&self, project_id: &ProjectId, name: &str) -> std::io::Result<()> {
        self.update(|file| {
            for list in file.people.values_mut() {
                for recent in list.iter_mut().filter(|r| &r.project_id == project_id) {
                    recent.name = name.to_owned();
                }
            }
        })
    }

    /// Points a person's entry at the file where the project now lives.
    pub fn relocate(&self, viewer: &str, from: &str, to: &str) -> std::io::Result<Option<Recent>> {
        self.update(|file| {
            let list = file.people.entry(viewer.to_owned()).or_default();
            let found = list.iter().position(|r| r.file_name == from)?;
            let mut recent = list.remove(found);
            list.retain(|r| r.file_name != to);
            recent.file_name = to.to_owned();
            recent.opened_at = now_rfc3339();
            list.insert(0, recent.clone());
            Some(recent)
        })
    }

    /// Takes a file off a person's list. The file itself stays.
    pub fn forget(&self, viewer: &str, file_name: &str) -> std::io::Result<bool> {
        self.update(|file| {
            let list = file.people.entry(viewer.to_owned()).or_default();
            let before = list.len();
            list.retain(|r| r.file_name != file_name);
            before != list.len()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(n: u8) -> ProjectId {
        ProjectId(format!("prj_test{n:04}"))
    }

    #[test]
    fn keeps_each_persons_files_newest_first() {
        let dir = tempfile::tempdir().unwrap();
        let recents = Recents::new(dir.path().join("recent-projects.json"));
        recents
            .touch("vw_a", "atom.delight", &id(1), "Atom")
            .unwrap();
        recents
            .touch("vw_a", "beta.delight", &id(2), "Beta")
            .unwrap();
        recents
            .touch("vw_b", "beta.delight", &id(2), "Beta")
            .unwrap();
        recents
            .touch("vw_a", "atom.delight", &id(1), "Atom")
            .unwrap();
        let names: Vec<_> = recents
            .list("vw_a")
            .into_iter()
            .map(|r| r.file_name)
            .collect();
        assert_eq!(names, ["atom.delight", "beta.delight"]);
        assert_eq!(recents.list("vw_b").len(), 1);
        assert!(recents.list("vw_c").is_empty());

        recents.renamed(&id(2), "Beta 2").unwrap();
        assert_eq!(recents.list("vw_b")[0].name, "Beta 2");

        let moved = recents
            .relocate("vw_a", "beta.delight", "beta-moved.delight")
            .unwrap();
        assert_eq!(moved.unwrap().file_name, "beta-moved.delight");
        assert_eq!(recents.list("vw_a")[0].file_name, "beta-moved.delight");

        assert!(recents.forget("vw_a", "atom.delight").unwrap());
        assert!(!recents.forget("vw_a", "atom.delight").unwrap());
        assert_eq!(recents.list("vw_a").len(), 1);
    }

    #[test]
    fn caps_the_list() {
        let dir = tempfile::tempdir().unwrap();
        let recents = Recents::new(dir.path().join("recent-projects.json"));
        for n in 0..(MAX_RECENTS as u8 + 5) {
            recents
                .touch("vw_a", &format!("p{n}.delight"), &id(n), "P")
                .unwrap();
        }
        assert_eq!(recents.list("vw_a").len(), MAX_RECENTS);
    }
}
