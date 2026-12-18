//! Public visual QA only: the same prototype assets, no connected identity or DB.
use axum::{
    body::{Body, Bytes},
    http::{HeaderValue, Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::json;
use std::{collections::HashMap, path::Path};

const ASSETS: [(&str, &str); 7] = [
    ("index.html", "text/html; charset=utf-8"),
    ("style.css", "text/css; charset=utf-8"),
    ("app.mjs", "text/javascript; charset=utf-8"),
    ("rust-core.mjs", "text/javascript; charset=utf-8"),
    ("bootstrap.mjs", "text/javascript; charset=utf-8"),
    ("shell.mjs", "text/javascript; charset=utf-8"),
    ("brief_core.wasm", "application/wasm"),
];

const HOSTED_ASSETS: [(&str, &str); 3] = [
    ("work.html", "text/html; charset=utf-8"),
    ("work-live.mjs", "text/javascript; charset=utf-8"),
    ("calendar-zone.mjs", "text/javascript; charset=utf-8"),
];

pub(crate) struct Site {
    assets: HashMap<&'static str, (Bytes, &'static str)>,
}

impl Site {
    pub(crate) fn load(dir: &Path) -> Result<Self, &'static str> {
        Self::load_assets(dir, ASSETS.into_iter())
    }

    pub(crate) fn load_hosted(dir: &Path) -> Result<Self, &'static str> {
        Self::load_assets(dir, ASSETS.into_iter().chain(HOSTED_ASSETS))
    }

    fn load_assets(
        dir: &Path,
        items: impl Iterator<Item = (&'static str, &'static str)>,
    ) -> Result<Self, &'static str> {
        let mut assets = HashMap::new();
        for (name, mime) in items {
            let data = std::fs::read(dir.join(name)).map_err(|_| "QA asset missing")?;
            if data.is_empty() || data.len() > 2 * 1024 * 1024 {
                return Err("invalid QA asset size");
            }
            assets.insert(name, (Bytes::from(data), mime));
        }
        Ok(Self { assets })
    }

    pub(crate) fn respond_hosted(&self, path: &str, method: &Method) -> Response {
        let path = match path {
            "/workspace/" => "/work.html".to_owned(),
            path if path.starts_with("/workspace/") => {
                format!("/{}", path.strip_prefix("/workspace/").unwrap_or(""))
            }
            path => path.to_owned(),
        };
        // The connected QA is deliberately not the public/demo shell.
        if !matches!(
            path.as_str(),
            "/work.html"
                | "/style.css"
                | "/bootstrap.mjs"
                | "/shell.mjs"
                | "/work-live.mjs"
                | "/calendar-zone.mjs"
                | "/rust-core.mjs"
                | "/brief_core.wasm"
        ) {
            return crate::error(404, "not_found");
        }
        self.respond(&path, method)
            .unwrap_or_else(|| crate::error(404, "not_found"))
    }

    pub(crate) fn respond(&self, path: &str, method: &Method) -> Option<Response> {
        if path.starts_with("/api/") && path != "/api/config" {
            return None;
        }
        let mut response = if method != Method::GET {
            StatusCode::METHOD_NOT_ALLOWED.into_response()
        } else if path == "/healthz" {
            crate::reply(
                200,
                json!({"status":"ok","environment":"public-demo","authEngine":"disabled"}),
                vec![],
            )
        } else if path == "/api/config" {
            crate::reply(
                200,
                json!({"registrationEnabled":false,"environment":"public-demo","release":"0.9.23","engine":"rust-wasm-v1","authEngine":"disabled","workBackend":"not-connected"}),
                vec![],
            )
        } else {
            let name = if path == "/" {
                "index.html"
            } else {
                path.strip_prefix('/').unwrap_or("")
            };
            match self.assets.get(name) {
                Some((bytes, mime)) => {
                    let mut r = Response::new(Body::from(bytes.clone()));
                    r.headers_mut()
                        .insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
                    r
                }
                None => StatusCode::NOT_FOUND.into_response(),
            }
        };
        let headers = response.headers_mut();
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        headers.insert(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        );
        headers.insert("x-robots-tag", HeaderValue::from_static("noindex"));
        headers.insert("referrer-policy", HeaderValue::from_static("no-referrer"));
        headers.insert(
            "content-security-policy",
            HeaderValue::from_static("default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"),
        );
        headers.insert(
            "permissions-policy",
            HeaderValue::from_static("camera=(), microphone=(), geolocation=()"),
        );
        Some(response)
    }
}
