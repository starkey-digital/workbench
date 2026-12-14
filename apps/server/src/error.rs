use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;

/// Wraps any `anyhow::Error` so handlers can use `?` on `workbench_core`'s
/// `anyhow::Result` and still return a JSON error body. Defaults to 500; callers
/// that need 400/404 can construct those variants explicitly.
pub struct ApiError {
    pub status: StatusCode,
    pub message: String,
}

impl ApiError {
    pub fn bad_request(message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            message: message.into(),
        }
    }
}

impl<E> From<E> for ApiError
where
    E: Into<anyhow::Error>,
{
    fn from(err: E) -> Self {
        let err = err.into();
        let status = if err
            .downcast_ref::<workbench_core::cwd::NotAllowed>()
            .is_some()
        {
            StatusCode::FORBIDDEN
        } else if err
            .downcast_ref::<workbench_core::files::Conflict>()
            .is_some()
        {
            StatusCode::CONFLICT
        } else if err
            .downcast_ref::<workbench_core::claude_plugins::Refused>()
            .is_some()
            || err
                .downcast_ref::<workbench_core::projects::Invalid>()
                .is_some()
        {
            StatusCode::BAD_REQUEST
        } else {
            StatusCode::INTERNAL_SERVER_ERROR
        };
        Self {
            status,
            message: err.to_string(),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(json!({ "error": self.message }))).into_response()
    }
}

pub type ApiResult<T> = Result<T, ApiError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn anyhow_errors_map_to_500() {
        let err: ApiError = anyhow::anyhow!("boom").into();
        assert_eq!(err.status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(err.message, "boom");
    }

    #[test]
    fn a_path_outside_the_allowlist_maps_to_403() {
        let refused = workbench_core::cwd::NotAllowed("not registered".into());
        let err: ApiError = anyhow::Error::new(refused).context("creating").into();
        assert_eq!(err.status, StatusCode::FORBIDDEN);
    }

    #[test]
    fn a_stale_save_maps_to_409() {
        let stale = workbench_core::files::Conflict("changed on disk".into());
        let err: ApiError = anyhow::Error::new(stale).into();
        assert_eq!(err.status, StatusCode::CONFLICT);
    }

    #[test]
    fn bad_request_maps_to_400() {
        let err = ApiError::bad_request("nope");
        assert_eq!(err.status, StatusCode::BAD_REQUEST);
        assert_eq!(err.message, "nope");
    }

    #[test]
    fn a_refused_plugin_change_maps_to_400() {
        let refused = workbench_core::claude_plugins::Refused("already disabled".into());
        let err: ApiError = anyhow::Error::new(refused).into();
        assert_eq!(err.status, StatusCode::BAD_REQUEST);
        assert_eq!(err.message, "already disabled");
    }

    #[test]
    fn into_response_uses_the_status() {
        let resp = ApiError::bad_request("x").into_response();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    }
}
