//! The editor's file routes over HTTP: list, read, save (409 on a stale
//! version), search, and refusals outside registered projects. Its own test
//! binary because it points `WORKBENCH_CONFIG_DIR` at a temp dir.

use serde_json::{json, Value};
use workbench_server::{spawn_embedded, Managers};

const TOKEN: &str = "e2e-token-0123456789abcdef0123456789";

#[tokio::test]
async fn a_client_reads_saves_and_searches_project_files() {
    let tmp = tempfile::tempdir().unwrap();
    let config = tmp.path().join("config");
    let project = tmp.path().join("project");
    let stranger = tmp.path().join("stranger");
    for dir in [&config, &project.join("src"), &stranger] {
        std::fs::create_dir_all(dir).unwrap();
    }
    std::fs::write(project.join("src/main.rs"), "fn main() {}\n").unwrap();
    std::fs::write(stranger.join("secret"), "x").unwrap();
    std::fs::write(
        config.join("projects.json"),
        json!({ "projects": [{ "name": "project", "path": project }] }).to_string(),
    )
    .unwrap();
    std::env::set_var("WORKBENCH_CONFIG_DIR", &config);

    let handle = spawn_embedded("127.0.0.1", 0, Managers::default(), TOKEN.into())
        .await
        .unwrap();
    let base = format!("http://{}", handle.addr());
    let http = reqwest::Client::new();
    let project_path = project.display().to_string();
    let get = |route: &str, query: Vec<(&str, String)>| {
        http.get(format!("{base}{route}"))
            .query(&query)
            .bearer_auth(TOKEN)
            .send()
    };
    let save = |body: Value| {
        http.put(format!("{base}/files/write"))
            .bearer_auth(TOKEN)
            .json(&body)
            .send()
    };

    let listed: Value = get("/files/list", vec![("projectPath", project_path.clone())])
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(listed[0]["path"], "src");
    assert_eq!(listed[0]["dir"], true);

    let file: Value = get(
        "/files/read",
        vec![
            ("projectPath", project_path.clone()),
            ("path", "src/main.rs".into()),
        ],
    )
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    assert_eq!(file["content"], "fn main() {}\n");
    let version = file["version"].clone();

    let saved = save(json!({
        "projectPath": project, "path": "src/main.rs",
        "content": "fn main() { edited() }\n", "version": version
    }))
    .await
    .unwrap();
    assert_eq!(saved.status(), 200);
    let stale = save(json!({
        "projectPath": project, "path": "src/main.rs",
        "content": "lost\n", "version": version
    }))
    .await
    .unwrap();
    assert_eq!(stale.status(), 409);
    assert_eq!(
        std::fs::read_to_string(project.join("src/main.rs")).unwrap(),
        "fn main() { edited() }\n"
    );

    let found: Value = get(
        "/files/search",
        vec![
            ("projectPath", project_path.clone()),
            ("query", "edited".into()),
        ],
    )
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    assert_eq!(found["hits"][0]["path"], "src/main.rs");
    assert_eq!(found["hits"][0]["line"], 1);

    // Outside the project, or not a registered one: refused.
    let escape = get(
        "/files/read",
        vec![
            ("projectPath", project_path.clone()),
            ("path", "../stranger/secret".into()),
        ],
    )
    .await
    .unwrap();
    assert_eq!(escape.status(), 403);
    let unregistered = get(
        "/files/read",
        vec![
            ("projectPath", stranger.display().to_string()),
            ("path", "secret".into()),
        ],
    )
    .await
    .unwrap();
    assert_eq!(unregistered.status(), 403);
    let foreign_save = save(json!({
        "projectPath": stranger, "path": "secret", "content": "y", "version": null
    }))
    .await
    .unwrap();
    assert_eq!(foreign_save.status(), 403);
    assert_eq!(std::fs::read_to_string(stranger.join("secret")).unwrap(), "x");
    let unauthenticated = http
        .get(format!("{base}/files/list"))
        .query(&[("projectPath", &project_path)])
        .send()
        .await
        .unwrap();
    assert_eq!(unauthenticated.status(), 401);
}
