//! Writes the seeded Atom project into a folder.
//!
//! ```text
//! cargo run -p delight-runtime --example seed_atom -- <dir>
//! ```

fn main() {
    let Some(dir) = std::env::args_os().nth(1) else {
        eprintln!("usage: seed_atom <dir>");
        std::process::exit(2);
    };
    match delight_runtime::seed::seed_atom(std::path::Path::new(&dir)) {
        Ok(path) => println!("Seeded the Atom project at {}", path.display()),
        Err(error) => {
            eprintln!("Could not seed the Atom project: {error}");
            std::process::exit(1);
        }
    }
}
