//! Other Claude Code mods' UI as the Workbench plugin hears it in the chat's
//! `claude`: each mod's status line, the band it draws above the prompt and
//! its panes (the trees it drew, shown view-only), and its toasts, which the
//! plugin stores in the session as `workbench.toast` rows so they outlive the
//! process. Status, bands and panes live only as long as the process.

use serde::Serialize;
use serde_json::Value;

use super::items::{EventKind, TranscriptItem};
use super::parse::{clip, str_at};

/// The session row a stored toast is (`pluginRow.name`).
const TOAST_ROW: &str = "workbench.toast";

pub(super) const STATUS: &str = "workbench_mod_status";
pub(super) const VIEW: &str = "workbench_mod_view";

const MAX_MODS: usize = 16;
const MAX_PANES: usize = 4;
const MAX_STATUS_CHARS: usize = 300;
/// A tree any bigger is dropped: the chat shows the mod's status alone.
const MAX_TREE_BYTES: usize = 16 * 1024;

/// One mod's UI the chat can show.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModInfo {
    pub plugin: String,
    /// Its `$.ui.status` line.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    /// The tree it last drew above the prompt.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub band: Option<Value>,
    /// Its open panes, in open order.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub panes: Vec<ModPane>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModPane {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub tree: Value,
}

impl ModInfo {
    fn is_empty(&self) -> bool {
        self.status.is_none() && self.band.is_none() && self.panes.is_empty()
    }
}

/// Folds one of the plugin's mod lines into `mods`.
pub(super) fn apply(mods: &mut Vec<ModInfo>, kind: &str, obj: &Value) {
    let Some(plugin) = str_at(obj, "plugin").filter(|p| !p.is_empty()) else {
        return;
    };
    let at = match mods.iter().position(|m| m.plugin == plugin) {
        Some(at) => at,
        None if mods.len() < MAX_MODS => {
            mods.push(ModInfo {
                plugin: plugin.to_string(),
                ..ModInfo::default()
            });
            mods.len() - 1
        }
        None => return,
    };
    let entry = &mut mods[at];
    match kind {
        STATUS => {
            entry.status = str_at(obj, "text")
                .map(str::trim)
                .filter(|t| !t.is_empty())
                .map(|t| t.chars().take(MAX_STATUS_CHARS).collect())
        }
        VIEW => {
            let tree = obj.get("tree").filter(|t| fits(t)).cloned();
            match str_at(obj, "view") {
                Some("band") => entry.band = tree,
                Some("pane") => {
                    if let Some(id) = str_at(obj, "id") {
                        set_pane(entry, id, str_at(obj, "title"), tree);
                    }
                }
                _ => {}
            }
        }
        _ => {}
    }
    if mods[at].is_empty() {
        mods.remove(at);
    }
}

/// Opens, redraws or (with no tree) closes `id` among `entry`'s panes.
fn set_pane(entry: &mut ModInfo, id: &str, title: Option<&str>, tree: Option<Value>) {
    let open = entry.panes.iter().position(|p| p.id == id);
    match (tree, open) {
        (None, Some(at)) => {
            entry.panes.remove(at);
        }
        (Some(tree), Some(at)) => {
            let pane = &mut entry.panes[at];
            pane.tree = tree;
            if let Some(title) = title {
                pane.title = Some(title.to_string());
            }
        }
        (Some(tree), None) if entry.panes.len() < MAX_PANES => entry.panes.push(ModPane {
            id: id.to_string(),
            title: title.map(String::from),
            tree,
        }),
        _ => {}
    }
}

fn fits(tree: &Value) -> bool {
    !tree.is_null() && serde_json::to_vec(tree).is_ok_and(|b| b.len() <= MAX_TREE_BYTES)
}

/// The event item for a stored toast row, or `None` for any other
/// `informational` system row.
pub(super) fn toast(obj: &Value, id: String) -> Option<TranscriptItem> {
    let row = obj.get("pluginRow")?;
    if str_at(row, "name") != Some(TOAST_ROW) {
        return None;
    }
    let data = row.get("data");
    let text = data
        .and_then(|d| str_at(d, "text"))
        .or_else(|| str_at(obj, "content"))?
        .trim();
    if text.is_empty() {
        return None;
    }
    Some(TranscriptItem::Event {
        id,
        event: EventKind::Toast,
        title: clip(text),
        detail: None,
        files: Vec::new(),
        source: data.and_then(|d| str_at(d, "plugin")).map(String::from),
    })
}

#[cfg(test)]
mod tests;
