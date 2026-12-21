//! Tauri commands exposing the native macOS notification bridge.

use crate::native_notifications;

/// Whether the frontend should use the native path. False on unbundled dev builds,
/// where the frontend falls back to the (currently non-delivering) plugin rather than
/// silently dropping notifications.
#[tauri::command]
pub fn is_native_notification_available() -> bool {
    native_notifications::is_available()
}

/// Whether the user allows notifications (none is posted when they don't), or null when
/// that isn't known.
#[tauri::command]
pub async fn send_native_notification(
    identifier: String,
    title: String,
    body: String,
) -> Option<bool> {
    crate::blocking(move || native_notifications::send(&identifier, &title, &body)).await
}

/// Open System Settings at Workbench's notification permission.
#[tauri::command]
pub async fn open_notification_settings(app: tauri::AppHandle) -> Result<(), String> {
    let url = format!(
        "x-apple.systempreferences:com.apple.preference.notifications?id={}",
        app.config().identifier
    );
    crate::blocking(move || {
        let status = crate::shell::command("/usr/bin/open")
            .arg(url)
            .status()
            .map_err(|e| e.to_string())?;
        status
            .success()
            .then_some(())
            .ok_or_else(|| format!("open exited with {status}"))
    })
    .await
}

/// Withdraw a delivered notification (its session no longer needs anyone).
#[tauri::command]
pub fn remove_native_notification(identifier: String) {
    native_notifications::remove(&identifier);
}
