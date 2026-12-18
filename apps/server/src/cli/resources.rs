//! Resource controls, so one Delight fits a small server.
//!
//! - **Cache caps across projects.** `--cache-mib` is a budget for every open
//!   project together. Each open project's SQLite page cache gets an equal
//!   share of it for `--max-open-projects` projects, between 256 KiB and
//!   16 MiB. When the budget can't give every allowed project the 256 KiB
//!   floor, fewer projects stay open at once, so the total always stays inside
//!   the budget. The runtime holds that cap as projects open: an unused
//!   project closes first to make room, and while every open project is in
//!   use, opening another is refused with a message saying so.
//! - **Idle project eviction.** A project nobody has used for
//!   `--idle-timeout` seconds is closed, and the least recently used ones go
//!   first when more than `--max-open-projects` are open. A project with
//!   someone present (an editor or an agent cursor) is never evicted. The next
//!   call or subscription reopens it, so nobody sees the difference.
//! - **Headless rendering off on a small host.** Rendered checks start a
//!   headless browser only when the host has more than 2 GiB of memory, or
//!   when `DELIGHT_HEADLESS_RENDERING=1` asks for it; otherwise they report
//!   `unavailable`, never passed.

use crate::config::{Config, Limits};
use delight_runtime::{Runtime, RuntimeConfig};
use std::time::Duration;
use tokio::task::JoinHandle;

/// Hosts with this much memory or less count as small.
pub const SMALL_HOST_BYTES: u64 = 2 * 1024 * 1024 * 1024;

/// The fewest and most KiB of page cache one open project gets.
pub const MIN_CACHE_KIB: u32 = 256;
pub const MAX_CACHE_KIB: u32 = 16 * 1024;

/// How often idle projects are looked for.
pub const UPKEEP_EVERY: Duration = Duration::from_secs(15);

/// How many projects stay open at once: `--max-open-projects`, or fewer when
/// the cache budget can't give each of them [`MIN_CACHE_KIB`]. Always at least
/// one.
pub fn max_open_projects(limits: &Limits) -> usize {
    let fit = limits.cache_budget_bytes / (MIN_CACHE_KIB as usize * 1024);
    limits.max_open_projects.min(fit).max(1)
}

/// Each open project's page cache, in KiB.
pub fn cache_kib_per_project(limits: &Limits) -> u32 {
    let per = limits.cache_budget_bytes / max_open_projects(limits) / 1024;
    u32::try_from(per)
        .unwrap_or(MAX_CACHE_KIB)
        .clamp(MIN_CACHE_KIB, MAX_CACHE_KIB)
}

/// The runtime's settings for `config`: the projects folder, with each open
/// project's page cache sized from the shared budget, and the open-project
/// cap that keeps those caches inside it. The runtime enforces the cap as
/// projects open (closing an unused one first, or refusing while every open
/// project is in use), so the budget holds between upkeep passes too.
pub fn runtime_config(config: &Config) -> RuntimeConfig {
    let mut runtime = RuntimeConfig::new(config.projects_dir.clone());
    runtime.open.cache_kib = cache_kib_per_project(&config.limits);
    runtime.max_open = Some(max_open_projects(&config.limits));
    runtime
}

/// Closes idle projects every [`UPKEEP_EVERY`], and the least recently used
/// ones past `--max-open-projects`. `None` outside a Tokio runtime.
pub fn spawn_upkeep(runtime: Runtime, limits: &Limits) -> Option<JoinHandle<()>> {
    let handle = tokio::runtime::Handle::try_current().ok()?;
    let idle = limits.idle_timeout;
    let max_open = max_open_projects(limits);
    Some(handle.spawn(async move {
        let mut every = tokio::time::interval(UPKEEP_EVERY);
        every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            every.tick().await;
            let runtime = runtime.clone();
            let closed =
                tokio::task::spawn_blocking(move || runtime.evict_idle(idle, max_open)).await;
            if let Ok(closed) = closed
                && !closed.is_empty()
            {
                tracing::debug!(count = closed.len(), "closed idle projects");
            }
        }
    }))
}

/// The memory this process may use: a container limit when there is one,
/// else the machine's memory. `None` when it can't be read.
pub fn memory_limit_bytes() -> Option<u64> {
    let cgroup = [
        "/sys/fs/cgroup/memory.max",
        "/sys/fs/cgroup/memory/memory.limit_in_bytes",
    ]
    .iter()
    .filter_map(|path| std::fs::read_to_string(path).ok())
    .filter_map(|text| text.trim().parse::<u64>().ok())
    // cgroup v1 reports "no limit" as a huge number.
    .find(|bytes| *bytes < (1 << 60));
    cgroup.or_else(machine_memory_bytes)
}

#[cfg(target_os = "linux")]
fn machine_memory_bytes() -> Option<u64> {
    let text = std::fs::read_to_string("/proc/meminfo").ok()?;
    parse_meminfo(&text)
}

#[cfg(target_os = "macos")]
fn machine_memory_bytes() -> Option<u64> {
    // The full path, so this works with PATH stripped.
    let out = std::process::Command::new("/usr/sbin/sysctl")
        .args(["-n", "hw.memsize"])
        .output()
        .ok()?;
    String::from_utf8(out.stdout).ok()?.trim().parse().ok()
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn machine_memory_bytes() -> Option<u64> {
    None
}

/// `MemTotal` from `/proc/meminfo`, in bytes.
pub fn parse_meminfo(text: &str) -> Option<u64> {
    let line = text.lines().find(|l| l.starts_with("MemTotal:"))?;
    let kib: u64 = line.split_whitespace().nth(1)?.parse().ok()?;
    Some(kib * 1024)
}

/// Whether headless rendering may start, from the host's memory and
/// `DELIGHT_HEADLESS_RENDERING` (`1` forces it on, `0` off).
pub fn headless_rendering(memory: Option<u64>, setting: Option<&str>) -> bool {
    match setting.map(|v| v.trim().to_ascii_lowercase()) {
        Some(v) if matches!(v.as_str(), "1" | "true" | "yes" | "on") => true,
        Some(v) if matches!(v.as_str(), "0" | "false" | "no" | "off") => false,
        _ => memory.is_some_and(|bytes| bytes > SMALL_HOST_BYTES),
    }
}

/// Whether headless rendering may start on this host now.
pub fn headless_rendering_allowed() -> bool {
    headless_rendering(
        memory_limit_bytes(),
        std::env::var("DELIGHT_HEADLESS_RENDERING").ok().as_deref(),
    )
}

/// One line for the start banner.
pub fn describe(config: &Config) -> String {
    let limits = &config.limits;
    let memory = memory_limit_bytes();
    let render = if headless_rendering(
        memory,
        std::env::var("DELIGHT_HEADLESS_RENDERING").ok().as_deref(),
    ) {
        "headless rendering allowed"
    } else {
        "headless rendering off"
    };
    let host = memory
        .map(|bytes| format!("{} MiB host", bytes / (1024 * 1024)))
        .unwrap_or_else(|| "host memory unknown".into());
    format!(
        "up to {} open, {} KiB cache each, idle close after {}s, {render} ({host})",
        max_open_projects(limits),
        cache_kib_per_project(limits),
        limits.idle_timeout.as_secs(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shares_the_cache_budget_between_open_projects() {
        let mut limits = Limits {
            cache_budget_bytes: 256 * 1024 * 1024,
            max_open_projects: 32,
            ..Limits::default()
        };
        assert_eq!(cache_kib_per_project(&limits), 8 * 1024);
        limits.max_open_projects = 1;
        assert_eq!(cache_kib_per_project(&limits), MAX_CACHE_KIB);
        limits.max_open_projects = 10_000;
        assert_eq!(cache_kib_per_project(&limits), MIN_CACHE_KIB);
        assert_eq!(max_open_projects(&limits), 1024);
        // The whole budget is never passed, whatever the budget and cap.
        for budget_mib in [1, 4, 64, 256, 1024] {
            for cap in [1, 8, 32, 64, 10_000] {
                limits.cache_budget_bytes = budget_mib * 1024 * 1024;
                limits.max_open_projects = cap;
                let total =
                    cache_kib_per_project(&limits) as usize * 1024 * max_open_projects(&limits);
                assert!(
                    total <= limits.cache_budget_bytes,
                    "{budget_mib} MiB with up to {cap} open uses {total} bytes"
                );
            }
        }
        // A 1 MiB budget keeps four projects open with the 256 KiB floor.
        limits.cache_budget_bytes = 1024 * 1024;
        limits.max_open_projects = 32;
        assert_eq!(max_open_projects(&limits), 4);
        assert_eq!(cache_kib_per_project(&limits), MIN_CACHE_KIB);
    }

    #[test]
    fn evicts_idle_projects_and_reopens_them_on_use() {
        use delight_mcp::Backend;
        let dir = tempfile::tempdir().unwrap();
        let seeded = delight_runtime::seed::seed_atom(dir.path()).unwrap();
        let first = seeded.file_name().unwrap().to_string_lossy().to_string();
        let second = crate::cli::duplicate::duplicate(dir.path(), &first, "Second").unwrap();

        let mut config = Config::local(dir.path().to_path_buf(), dir.path().join("state"));
        config.limits.cache_budget_bytes = 64 * 1024 * 1024;
        config.limits.max_open_projects = 8;
        let runtime_config = runtime_config(&config);
        assert_eq!(runtime_config.open.cache_kib, 8 * 1024);
        assert_eq!(runtime_config.max_open, Some(8));
        let runtime = Runtime::new(runtime_config).unwrap();

        let a = runtime.open_project(&first).unwrap().project.id;
        let b = runtime.open_project(&second.file_name).unwrap().project.id;
        assert_eq!(runtime.open_projects().len(), 2);

        // Nothing is idle yet, and both fit.
        assert!(runtime.evict_idle(Duration::from_secs(600), 8).is_empty());
        // Over the cap, the least recently used goes first.
        std::thread::sleep(Duration::from_millis(20));
        runtime.project(&b).unwrap();
        assert_eq!(
            runtime.evict_idle(Duration::from_secs(600), 1),
            vec![a.clone()]
        );
        assert_eq!(runtime.open_projects(), vec![b.clone()]);
        // Idle past the timeout, everything goes.
        assert_eq!(runtime.evict_idle(Duration::ZERO, 8), vec![b.clone()]);
        assert!(runtime.open_projects().is_empty());

        // An evicted project reopens on its next use, unlike a closed one.
        assert_eq!(runtime.project(&a).unwrap().id, a);
        assert_eq!(runtime.open_projects(), vec![a]);
        runtime.shutdown();
    }

    #[test]
    fn reads_meminfo() {
        let text = "MemTotal:        1015808 kB\nMemFree:  1 kB\n";
        assert_eq!(parse_meminfo(text), Some(1_015_808 * 1024));
        assert_eq!(parse_meminfo("nothing"), None);
    }

    #[test]
    fn rendering_is_off_on_small_hosts_unless_asked() {
        let gib = 1024 * 1024 * 1024;
        assert!(!headless_rendering(Some(gib), None));
        assert!(headless_rendering(Some(16 * gib), None));
        assert!(!headless_rendering(None, None));
        assert!(headless_rendering(Some(gib), Some("1")));
        assert!(!headless_rendering(Some(16 * gib), Some("off")));
    }
}
