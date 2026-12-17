fn main() {
    println!("cargo::rustc-check-cfg=cfg(editor_built)");
    println!("cargo::rerun-if-changed=../editor/dist");
    if std::path::Path::new("../editor/dist/index.html").is_file() {
        println!("cargo::rustc-cfg=editor_built");
    }
}
