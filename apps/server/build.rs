//! Decides whether the editor's built files are baked into the binary.
//!
//! A release build without `apps/editor/dist` still works (the server says
//! so on `/` and in the startup banner), but it is not the single binary
//! people download. Set `DELIGHT_REQUIRE_EDITOR=1` (the container build and
//! the release script do) to make a missing editor a build error instead.

use std::path::Path;

fn main() {
    println!("cargo::rustc-check-cfg=cfg(editor_built)");
    println!("cargo::rerun-if-changed=../editor/dist");
    println!("cargo::rerun-if-env-changed=DELIGHT_REQUIRE_EDITOR");

    let built = Path::new("../editor/dist/index.html").is_file();
    if built {
        println!("cargo::rustc-cfg=editor_built");
        return;
    }

    let required = std::env::var("DELIGHT_REQUIRE_EDITOR")
        .map(|value| matches!(value.trim(), "1" | "true" | "yes"))
        .unwrap_or(false);
    if required {
        panic!(
            "apps/editor/dist/index.html is missing. Run `bunx turbo run build --filter=@delight/editor` first, or unset DELIGHT_REQUIRE_EDITOR."
        );
    }

    if std::env::var("PROFILE").as_deref() == Ok("release") {
        println!(
            "cargo::warning=building delight without the editor; run `bunx turbo run build --filter=@delight/editor` first for the single binary"
        );
    }
}
