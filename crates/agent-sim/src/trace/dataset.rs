//! The seeded dataset, written to `dataset.json` in the run folder.

use crate::{Result, SimError};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Dataset {
    pub projects: Vec<SeededProject>,
    /// Layers asked for per project.
    pub nodes_per_project: usize,
    /// Wall time of the whole seeding, in seconds.
    pub seconds: f64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeededProject {
    pub id: String,
    pub file_name: String,
    pub name: String,
    pub page_id: String,
    pub artboards: Vec<String>,
    /// Layers stored by the seeding writes.
    pub nodes: usize,
    /// Of those, linked component instances (each expands to its definition).
    pub instances: usize,
    pub seed_writes: usize,
    pub seconds: f64,
}

impl Dataset {
    pub fn total_nodes(&self) -> usize {
        self.projects.iter().map(|p| p.nodes).sum()
    }

    pub fn total_instances(&self) -> usize {
        self.projects.iter().map(|p| p.instances).sum()
    }

    pub fn save(&self, path: &Path) -> Result<()> {
        write_json(path, self)
    }

    pub fn load(path: &Path) -> Result<Self> {
        read_json(path)
    }
}

pub fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<()> {
    let text = serde_json::to_string_pretty(value)
        .map_err(|err| SimError(format!("Couldn't encode {}: {err}.", path.display())))?;
    std::fs::write(path, text)
        .map_err(|err| SimError(format!("Couldn't write {}: {err}.", path.display())))
}

pub fn read_json<T: for<'de> Deserialize<'de>>(path: &Path) -> Result<T> {
    let text = std::fs::read_to_string(path)
        .map_err(|err| SimError(format!("Couldn't read {}: {err}.", path.display())))?;
    serde_json::from_str(&text)
        .map_err(|err| SimError(format!("{} is not valid: {err}.", path.display())))
}
