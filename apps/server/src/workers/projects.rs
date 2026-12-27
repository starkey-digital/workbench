//! The project tools: list the host's projects, and register one from a new
//! folder, an existing one or a clone. Workers then start in it by its path.

use anyhow::{bail, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use workbench_core::projects::{self, new_project};
use workbench_core::types::{CloneProjectRequest, CreateFolderRequest, ProjectConfig, ProjectEdit};

use super::{text, Located, Tools};

pub(super) fn specs() -> [Value; 4] {
    let parent = json!({ "type": "string", "description": "Absolute path of the folder to put it in. Defaults to the host's clone folder, else home." });
    [
        json!({
            "name": "list_projects",
            "description": "The projects registered in Workbench on this machine: name, path and group.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        }),
        json!({
            "name": "create_project",
            "description": "Make a new, empty folder and add it to Workbench as a project. Returns its path: \
                pass it to start_worker as project_path to work there. \
                As a git repository it has no commits yet, so create_worktree needs a first one.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": "The folder's name, which is the project's too." },
                    "parent": parent,
                    "git": { "type": "boolean", "description": "Make it a git repository (default true)." }
                },
                "required": ["name"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "add_project",
            "description": "Add a folder that already exists on this machine to Workbench as a project.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Its absolute path." },
                    "name": { "type": "string", "description": "Defaults to the folder's name." }
                },
                "required": ["path"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "clone_project",
            "description": "Clone a git repository onto this machine and add it to Workbench as a project. \
                A clone that outlasts this call carries on: list_projects shows it once it is done.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "url": { "type": "string", "description": "What git clone takes, e.g. https://github.com/acme/app." },
                    "parent": parent,
                    "folder": { "type": "string", "description": "Its folder's name. Defaults to the repository's." }
                },
                "required": ["url"],
                "additionalProperties": false
            }
        }),
    ]
}

#[derive(Deserialize)]
pub(super) struct Create {
    name: String,
    parent: Option<String>,
    git: Option<bool>,
}

#[derive(Deserialize)]
pub(super) struct Add {
    path: String,
    name: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct Clone {
    url: String,
    parent: Option<String>,
    folder: Option<String>,
}

fn summary(p: &ProjectConfig) -> Value {
    json!({ "name": p.name, "path": p.path, "group": p.group })
}

impl Tools {
    pub(super) fn list_projects(&self) -> Result<String> {
        let projects = workbench_core::config::load_projects()?;
        text(&projects.iter().map(summary).collect::<Vec<_>>())
    }

    pub(super) fn create_project(&self, a: Create) -> Result<String> {
        self.register(|| {
            let parent = new_project::parent_folder(a.parent.as_deref())?;
            new_project::create(CreateFolderRequest {
                parent: parent.to_string_lossy().into_owned(),
                name: a.name,
                git_init: a.git.unwrap_or(true),
            })
        })
    }

    pub(super) fn add_project(&self, a: Add) -> Result<String> {
        self.register(|| {
            projects::add(ProjectEdit {
                path: a.path,
                name: a.name.unwrap_or_default(),
                group: None,
                claude_account_id: None,
            })
        })
    }

    pub(super) fn clone_project(&self, a: Clone) -> Result<String> {
        self.register(|| {
            new_project::clone(CloneProjectRequest {
                url: a.url,
                parent: a.parent,
                folder: a.folder,
                name: None,
            })
        })
    }

    fn register(&self, make: impl FnOnce() -> Result<ProjectConfig>) -> Result<String> {
        // Every project's folder is writable to sandboxed sessions, so one that
        // could register a folder would widen its own sandbox.
        if self.sandboxed {
            bail!("this chat runs in Workbench's sandbox, which keeps it from adding projects: ask the person to add it in Workbench");
        }
        let project = make()?;
        // Here, not in the route: a clone may outlive the call that asked for it.
        self.projects.notify();
        text(&summary(&project))
    }

    /// The registered project at `path`; `None` for the coordinator's own.
    pub(super) fn other_project(
        &self,
        me: &Located,
        path: Option<&str>,
    ) -> Result<Option<ProjectConfig>> {
        let Some(path) = path
            .map(str::trim)
            .filter(|p| !p.is_empty() && !projects::same_folder(p, &me.project_path))
        else {
            return Ok(None);
        };
        if self.sandboxed {
            bail!("this chat runs in Workbench's sandbox, so it works only in its own project");
        }
        let found = workbench_core::config::load_projects()?
            .into_iter()
            .find(|p| projects::same_folder(&p.path, path));
        match found {
            Some(project) => Ok(Some(project)),
            None => bail!("{path} is not a project in Workbench (list_projects shows them)"),
        }
    }
}
