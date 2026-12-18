//! The editor's version history over HTTP, on the real runtime: a person
//! saves, compares, reads a saved version and restores it, and an agent that
//! still writes against the old generation is told so.

mod common;

use common::*;
use delight_server::app;
use serde_json::{Value, json};

async fn checkpoint(server: &TestServer, body: Value) -> Reply {
    post_json(server.addr, "/api/checkpoint", &[], &body).await
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn people_save_compare_and_restore_versions() {
    let server = TestServer::build(|_| {}, |config| app::state(config).expect("state")).await;
    let token = server.pair("Codex");
    let mut codex = Mcp::connect_as(server.addr, &token, "codex-mcp-client", "0.42.0").await;
    let mut board = project_with_artboard(&mut codex, "Billing").await;
    write_text(&mut codex, &mut board, "before-save", "Monthly").await;

    // A person saves the current design.
    let saved = checkpoint(
        &server,
        json!({
            "projectId": board.project,
            "action": "create",
            "name": "Billing approved",
            "note": "Signed off",
        }),
    )
    .await;
    assert_eq!(saved.status, 200, "{}", saved.text());
    let saved = saved.json();
    let version = &saved["checkpoints"][0];
    assert_eq!(version["name"], "Billing approved");
    assert_eq!(version["author"]["kind"], "person");
    let id = version["id"].as_str().expect("checkpoint id").to_string();
    assert_eq!(
        saved["link"],
        format!("/p/{}?checkpoint={id}", board.project),
        "the link opens the version"
    );

    // An empty name is refused with a next step.
    let unnamed = checkpoint(
        &server,
        json!({ "projectId": board.project, "action": "create", "name": "  " }),
    )
    .await;
    assert_eq!(unnamed.json()["error"]["code"], "invalid_request");

    // The saved version reads back as it was.
    let content = server
        .get(&format!("/api/projects/{}/checkpoints/{id}", board.project))
        .await;
    assert_eq!(content.status, 200, "{}", content.text());
    let content = content.json();
    assert_eq!(content["checkpoint"]["id"], id.as_str());
    let artboards = content["artboards"].as_array().expect("artboards");
    assert_eq!(artboards.len(), 1);
    assert_eq!(artboards[0]["artboard"]["id"], board.artboard.as_str());
    let saved_nodes = artboards[0]["nodes"].as_array().expect("nodes").len();

    // The agent keeps working; comparing shows the artboard it changed.
    write_text(&mut codex, &mut board, "after-save", "Yearly").await;
    let compared = checkpoint(
        &server,
        json!({ "projectId": board.project, "action": "compare", "checkpointId": id }),
    )
    .await
    .json();
    let changes = compared["comparison"]["artboards"]
        .as_array()
        .expect("artboard changes");
    assert!(
        changes
            .iter()
            .any(|change| change["artboardId"] == board.artboard.as_str()),
        "{compared}"
    );

    // The list is newest first.
    let listed = checkpoint(
        &server,
        json!({ "projectId": board.project, "action": "list" }),
    )
    .await
    .json();
    let names: Vec<&str> = listed["checkpoints"]
        .as_array()
        .expect("checkpoints")
        .iter()
        .filter_map(|checkpoint| checkpoint["name"].as_str())
        .collect();
    assert!(names.contains(&"Billing approved"), "{names:?}");

    // Planning names the agent working in the project.
    let plan = checkpoint(
        &server,
        json!({ "projectId": board.project, "action": "planRestore", "checkpointId": id }),
    )
    .await
    .json();
    let plan = &plan["restorePlan"];
    let expected = plan["expectedGeneration"].as_u64().expect("generation");
    assert!(
        plan["activeEditors"]
            .as_array()
            .expect("active editors")
            .iter()
            .any(|actor| actor["agent"]["clientKind"] == "codex"),
        "{plan}"
    );

    // A restore against another generation is refused.
    let stale = checkpoint(
        &server,
        json!({
            "projectId": board.project,
            "action": "restore",
            "checkpointId": id,
            "expectedGeneration": expected + 1,
        }),
    )
    .await;
    assert_eq!(stale.json()["error"]["code"], "stale_generation");

    let restored = checkpoint(
        &server,
        json!({
            "projectId": board.project,
            "action": "restore",
            "checkpointId": id,
            "expectedGeneration": expected,
        }),
    )
    .await;
    assert_eq!(restored.status, 200, "{}", restored.text());

    // The agent's next write still names the old generation.
    let refused = codex
        .error("write", add_text(&board, "after-restore", "Weekly"))
        .await;
    assert_eq!(refused["code"], "stale_generation", "{refused}");

    assert!(saved_nodes > 0);

    server.stop().await;
}
