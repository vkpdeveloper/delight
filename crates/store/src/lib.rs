use rusqlite::{Connection, TransactionBehavior};
use std::{error::Error, path::Path, time::Duration};

const MIGRATIONS: &[&str] = &[include_str!("../migrations/0001_init.sql")];

pub fn open(path: impl AsRef<Path>) -> Result<Connection, Box<dyn Error>> {
    let mut db = Connection::open(path)?;
    db.busy_timeout(Duration::from_secs(5))?;

    // Check compatibility before changing persistent settings such as journal_mode.
    migrate(&mut db)?;
    db.pragma_update_and_check(None, "journal_mode", "WAL", |_| Ok(()))?;
    db.pragma_update(None, "foreign_keys", true)?;
    db.pragma_update(None, "synchronous", "NORMAL")?;
    Ok(db)
}

fn migrate(db: &mut Connection) -> Result<(), Box<dyn Error>> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let version: u32 = tx.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if version as usize > MIGRATIONS.len() {
        return Err(format!("Unsupported .delight file version {version}").into());
    }
    for (index, sql) in MIGRATIONS.iter().enumerate().skip(version as usize) {
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", u32::try_from(index + 1)?)?;
    }
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_and_reopens_version_one() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.delight");
        for _ in 0..2 {
            let db = open(&path).unwrap();
            let version: i64 = db
                .pragma_query_value(None, "user_version", |row| row.get(0))
                .unwrap();
            assert_eq!(version, 1);
            let format: String = db
                .query_row(
                    "SELECT value FROM meta WHERE key = 'format_version'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(format, "1");
        }
    }

    #[test]
    fn refuses_newer_files_without_modifying_them() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("future.delight");
        let db = Connection::open(&path).unwrap();
        db.pragma_update(None, "user_version", 42).unwrap();
        drop(db);
        let before = std::fs::read(&path).unwrap();
        assert!(open(&path).unwrap_err().to_string().contains("version 42"));
        assert_eq!(std::fs::read(path).unwrap(), before);
    }
}
