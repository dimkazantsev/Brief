//! Rust authentication HTTP adapter. Only disabled mode and isolated loopback
//! integration mode are available until the production security gate is passed.
//! Identity and token issuance remain with Supabase Auth, never with the browser.
use axum::{
    Json, Router,
    body::to_bytes,
    extract::{Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use reqwest::{Client, Url, redirect::Policy};
use serde_json::{Value, json};
use std::{env, net::SocketAddr, sync::Arc, time::Duration};
use tokio::sync::Semaphore;
use uuid::Uuid;

mod access;
mod hosted_qa;
mod neon_identity;
mod neon_work;
mod projects;
mod public_qa;
mod reminder_delivery;

const ACCESS: &str = "__Host-brief_access";
const REFRESH: &str = "__Host-brief_refresh";
const MAX_BODY: usize = 16 * 1024;
const MAX_PROVIDER: usize = 128 * 1024;

#[derive(Clone)]
struct Provider {
    client: Client,
    url: Url,
    public_key: String,
    origin: String,
    org: Uuid,
}
#[derive(Clone)]
struct App {
    provider: Option<Provider>,
    permits: Arc<Semaphore>,
    public_qa: Option<Arc<public_qa::Site>>,
    hosted_qa: Option<Arc<hosted_qa::Gate>>,
    neon_identity: Option<neon_identity::IdentityClient>,
}

fn loopback_origin(value: &str) -> Result<Url, &'static str> {
    let url = Url::parse(value).map_err(|_| "invalid URL")?;
    if url.scheme() != "https"
        || url.host_str() != Some("127.0.0.1")
        || url.port().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("only explicit loopback HTTPS origins are permitted");
    }
    Ok(url)
}

fn configuration() -> Result<App, &'static str> {
    let mode = env::var("BRIEF_AUTH_MODE").unwrap_or_else(|_| "disabled".into());
    let provider = match mode.as_str() {
        "disabled" | "neon-identity-qa" | "neon-hosted-qa" => None,
        "integration" => {
            if env::var_os("VERCEL").is_some()
                || env::var("BRIEF_SYNTHETIC_ONLY").as_deref() != Ok("true")
            {
                return Err("synthetic loopback mode only");
            }
            let read = |name| env::var(name).map_err(|_| "missing integration configuration");
            let url = loopback_origin(&read("BRIEF_AUTH_URL")?)?;
            let origin = loopback_origin(&read("BRIEF_ORIGIN")?)?
                .origin()
                .ascii_serialization();
            let org = Uuid::parse_str(&read("BRIEF_ORG_ID")?).map_err(|_| "invalid org")?;
            let ca = std::fs::read(read("BRIEF_AUTH_CA_FILE")?).map_err(|_| "invalid CA file")?;
            let ca = reqwest::Certificate::from_pem(&ca).map_err(|_| "invalid CA")?;
            let key = read("BRIEF_AUTH_PUBLIC_KEY")?;
            if key != "local-gateway" {
                return Err("only synthetic gateway key allowed");
            }
            let client = Client::builder()
                .https_only(true)
                .no_proxy()
                .redirect(Policy::none())
                .connect_timeout(Duration::from_secs(3))
                .timeout(Duration::from_secs(8))
                .add_root_certificate(ca)
                .build()
                .map_err(|_| "TLS client configuration failed")?;
            Some(Provider {
                client,
                url,
                public_key: key,
                origin,
                org,
            })
        }
        _ => return Err("production authentication is not enabled"),
    };
    let hosted_qa = if mode == "neon-hosted-qa" {
        if env::var_os("VERCEL").is_some()
            || env::var("BRIEF_QA_ONLY").as_deref() != Ok("true")
            || env::var("BRIEF_SYNTHETIC_ONLY").as_deref() != Ok("true")
            || env::var("BRIEF_PUBLIC_QA").as_deref() == Ok("true")
            || env::var_os("BRIEF_NEON_RUNTIME_DSN").is_none()
        {
            return Err("hosted QA requires its isolated synthetic settings");
        }
        let origin = env::var("BRIEF_ORIGIN").map_err(|_| "missing hosted QA origin")?;
        let key = env::var("BRIEF_HOSTED_QA_KEY").map_err(|_| "missing hosted QA access key")?;
        let dir = env::var("BRIEF_QA_ASSET_DIR").unwrap_or_else(|_| "/app/site".into());
        Some(Arc::new(hosted_qa::Gate::load(
            &origin,
            &key,
            std::path::Path::new(&dir),
        )?))
    } else {
        None
    };
    let neon_identity = if mode == "neon-identity-qa" || hosted_qa.is_some() {
        if env::var_os("VERCEL").is_some() || env::var("BRIEF_QA_ONLY").as_deref() != Ok("true") {
            return Err("Neon identity QA must remain loopback-only");
        }
        let base = env::var("BRIEF_NEON_AUTH_URL").map_err(|_| "missing Neon auth URL")?;
        let origin = env::var("BRIEF_ORIGIN").map_err(|_| "missing QA origin")?;
        let mut identity = if hosted_qa.is_some() {
            neon_identity::IdentityClient::new_hosted(&base, &origin)?
        } else {
            neon_identity::IdentityClient::new(&base, &origin)?
        };
        if let Some(dsn) = env::var_os("BRIEF_NEON_RUNTIME_DSN") {
            let dsn = dsn.into_string().map_err(|_| "invalid Neon runtime DSN")?;
            let org = env::var("BRIEF_ORG_ID").map_err(|_| "missing QA organization")?;
            identity.enable_work(&dsn, &org)?;
        }
        Some(identity)
    } else {
        None
    };
    let public_qa = if env::var("BRIEF_PUBLIC_QA").as_deref() == Ok("true") {
        if provider.is_some() || neon_identity.is_some() {
            return Err("public QA must have authentication disabled");
        }
        let dir = env::var("BRIEF_QA_ASSET_DIR").unwrap_or_else(|_| "/app/site".into());
        Some(Arc::new(public_qa::Site::load(std::path::Path::new(&dir))?))
    } else {
        None
    };
    Ok(App {
        provider,
        permits: Arc::new(Semaphore::new(32)),
        public_qa,
        hosted_qa,
        neon_identity,
    })
}

fn vercel_preview_origin(env: Option<&str>, host: Option<&str>) -> Option<String> {
    if env != Some("preview") {
        return None;
    }
    let host = host?;
    if !host.ends_with(".vercel.app") {
        return None;
    }
    let origin = format!("https://{host}");
    hosted_qa::exact_https_origin(&origin).ok()?;
    Some(origin)
}

/// Only a Vercel Preview may host this isolated synthetic QA mode.
/// A preview without all secrets exposes no workspace, assets or API.
pub fn vercel_preview_router(asset_dir: &std::path::Path) -> Router {
    async fn off() -> Response {
        error(404, "not_found")
    }
    let mode = env::var("VERCEL_ENV").ok();
    let host = env::var("VERCEL_URL").ok();
    let Some(origin) = vercel_preview_origin(mode.as_deref(), host.as_deref()) else {
        return Router::new().fallback(off);
    };
    let ready = || -> Result<App, &'static str> {
        if env::var("BRIEF_QA_ONLY").as_deref() != Ok("true")
            || env::var("BRIEF_SYNTHETIC_ONLY").as_deref() != Ok("true")
            || env::var("BRIEF_PUBLIC_QA").as_deref() == Ok("true")
        {
            return Err("isolated synthetic preview required");
        }
        let read = |key| env::var(key).map_err(|_| "QA configuration missing");
        let gate = hosted_qa::Gate::load(&origin, &read("BRIEF_HOSTED_QA_KEY")?, asset_dir)?;
        let mut identity =
            neon_identity::IdentityClient::new_hosted(&read("BRIEF_NEON_AUTH_URL")?, &origin)?;
        identity.enable_work(&read("BRIEF_NEON_RUNTIME_DSN")?, &read("BRIEF_ORG_ID")?)?;
        Ok(App {
            provider: None,
            permits: Arc::new(Semaphore::new(32)),
            public_qa: None,
            hosted_qa: Some(Arc::new(gate)),
            neon_identity: Some(identity),
        })
    };
    let Ok(app) = ready() else {
        let expected_host = origin.trim_start_matches("https://").to_owned();
        return Router::new()
            .route(
                "/healthz",
                axum::routing::get(move |headers: HeaderMap| {
                    let expected_host = expected_host.clone();
                    async move {
                        let mut hosts = headers.get_all(header::HOST).iter();
                        let host = hosts.next().and_then(|value| value.to_str().ok());
                        if hosts.next().is_some() || host != Some(expected_host.as_str()) {
                            return error(421, "qa_host");
                        }
                        (
                            StatusCode::NO_CONTENT,
                            [(header::CACHE_CONTROL, "no-store")],
                        )
                            .into_response()
                    }
                }),
            )
            .fallback(off);
    };
    Router::new().fallback(handle).with_state(app)
}

fn reply(status: u16, body: Value, cookies: Vec<String>) -> Response {
    let mut response = (
        StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
        Json(body),
    )
        .into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    for cookie in cookies {
        if let Ok(value) = HeaderValue::from_str(&cookie) {
            response.headers_mut().append(header::SET_COOKIE, value);
        }
    }
    response
}
fn error(status: u16, code: &str) -> Response {
    reply(status, json!({"error":code}), vec![])
}
fn unavailable() -> Response {
    error(503, "provider_unavailable")
}
fn cookie(name: &str, value: &str, seconds: u64) -> String {
    format!("{name}={value}; Path=/; Max-Age={seconds}; HttpOnly; Secure; SameSite=Strict")
}
fn clear() -> Vec<String> {
    vec![cookie(ACCESS, "", 0), cookie(REFRESH, "", 0)]
}
fn auth_failed(status: u16, code: &str) -> Response {
    reply(status, json!({"error":code}), clear())
}
fn token_valid(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 3800
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.' | b'~'))
}
fn read_cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    let mut found = None;
    for h in headers.get_all(header::COOKIE) {
        let h = h.to_str().ok()?;
        for part in h.split(';') {
            if let Some((key, value)) = part.trim().split_once('=') {
                if key == name {
                    if found.is_some() || !token_valid(value) {
                        return None;
                    }
                    found = Some(value.to_owned());
                }
            }
        }
    }
    found
}
fn exact_origin(headers: &HeaderMap, origin: &str) -> bool {
    let mut values = headers.get_all(header::ORIGIN).iter();
    values.next().and_then(|v| v.to_str().ok()) == Some(origin) && values.next().is_none()
}
fn json_type(headers: &HeaderMap) -> bool {
    let mut values = headers.get_all(header::CONTENT_TYPE).iter();
    values
        .next()
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| {
            v.split(';')
                .next()
                .is_some_and(|s| s.trim().eq_ignore_ascii_case("application/json"))
        })
        && values.next().is_none()
}
fn field<'a>(body: &'a Value, key: &str) -> &'a str {
    body.get(key).and_then(Value::as_str).unwrap_or("")
}
fn email_valid(email: &str) -> bool {
    if !(3..=254).contains(&email.len()) || email.chars().any(char::is_whitespace) {
        return false;
    }
    email.split_once('@').is_some_and(|(local, domain)| {
        !local.is_empty()
            && !domain.contains('@')
            && domain
                .split_once('.')
                .is_some_and(|(a, b)| !a.is_empty() && !b.is_empty())
    })
}
fn password_ok(value: &str, email: &str) -> bool {
    let len = value.chars().count();
    let lower = value.to_lowercase();
    (15..=128).contains(&len)
        && lower != email.to_lowercase()
        && !value.chars().all(|c| value.starts_with(c))
        && !["password12345678", "123456789012345", "qwertyuiopasdfgh"].contains(&lower.as_str())
}
fn verified_user(value: &Value) -> Option<(&str, &str)> {
    let id = value.get("id")?.as_str()?;
    Uuid::parse_str(id).ok()?;
    let email = value.get("email")?.as_str()?;
    if !email_valid(email) || value.get("email_confirmed_at")?.as_str()?.is_empty() {
        return None;
    }
    Some((id, email))
}

struct ProviderReply {
    status: u16,
    body: Value,
}
impl ProviderReply {
    fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }
}
impl Provider {
    async fn request(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<Value>,
        token: Option<&str>,
    ) -> Result<ProviderReply, ()> {
        // path values are fixed call sites. Never accept provider URL/path from the request.
        let url = self.url.join(path).map_err(|_| ())?;
        let mut request = self
            .client
            .request(method, url)
            .header("apikey", &self.public_key);
        if path.starts_with("/rest/v1/rpc/") {
            request = request.header("Content-Profile", "brief");
        }
        if let Some(token) = token {
            if !token_valid(token) {
                return Err(());
            }
            request = request.bearer_auth(token);
        }
        if let Some(body) = body {
            request = request.json(&body);
        }
        let mut response = request.send().await.map_err(|_| ())?;
        let status = response.status().as_u16();
        let limit = if matches!(
            path,
            "/rest/v1/rpc/filtered_task_page"
                | "/rest/v1/rpc/filtered_task_page_v2"
                | "/rest/v1/rpc/calendar_task_page"
        ) {
            2 * 1024 * 1024
        } else if matches!(
            path,
            "/rest/v1/rpc/project_summary_page"
                | "/rest/v1/rpc/project_summary_page_v2"
                | "/rest/v1/rpc/task_result_page"
                | "/rest/v1/rpc/published_event_page"
                | "/rest/v1/rpc/published_event_page_v2"
                | "/rest/v1/rpc/published_event_page_v3"
                | "/rest/v1/rpc/event_template_page"
                | "/rest/v1/rpc/event_reminder_page"
                | "/rest/v1/rpc/announcement_page"
        ) {
            512 * 1024
        } else {
            MAX_PROVIDER
        };
        if response
            .content_length()
            .is_some_and(|size| size > limit as u64)
        {
            return Err(());
        }
        let mut data = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| ())? {
            if chunk.len() > limit - data.len() {
                return Err(());
            }
            data.extend_from_slice(&chunk);
        }
        let body = serde_json::from_slice(&data).unwrap_or(Value::Null);
        Ok(ProviderReply { status, body })
    }
    async fn post(
        &self,
        path: &str,
        body: Value,
        token: Option<&str>,
    ) -> Result<ProviderReply, ()> {
        self.request(reqwest::Method::POST, path, Some(body), token)
            .await
    }
    async fn identity(&self, token: &str) -> Result<Option<Value>, ()> {
        let r = self
            .request(reqwest::Method::GET, "/auth/v1/user", None, Some(token))
            .await?;
        if r.status >= 500 {
            return Err(());
        }
        Ok((r.ok() && verified_user(&r.body).is_some()).then_some(r.body))
    }
    async fn revoke(&self, token: &str, global: bool) -> bool {
        let path = if global {
            "/auth/v1/logout?scope=global"
        } else {
            "/auth/v1/logout?scope=local"
        };
        self.post(path, json!({}), Some(token))
            .await
            .is_ok_and(|r| r.ok())
    }
    async fn session_cookies(&self, r: &ProviderReply) -> Result<Option<Vec<String>>, ()> {
        if !r.ok() {
            return Ok(None);
        }
        let access = field(&r.body, "access_token");
        let refresh = field(&r.body, "refresh_token");
        let seconds = r
            .body
            .get("expires_in")
            .and_then(Value::as_u64)
            .unwrap_or(0)
            .min(3600);
        if !token_valid(access) || !token_valid(refresh) || seconds == 0 {
            return Ok(None);
        }
        if self.identity(access).await?.is_none() {
            self.revoke(access, false).await;
            return Ok(None);
        }
        Ok(Some(vec![
            cookie(ACCESS, access, seconds),
            cookie(REFRESH, refresh, 604800),
        ]))
    }
}

async fn handle(State(app): State<App>, req: Request) -> Response {
    let path = req.uri().path().to_owned();
    let method = req.method().clone();
    let headers = req.headers().clone();
    if let Some(gate) = &app.hosted_qa {
        if let Some(response) = gate.before(&path, &method, &headers) {
            return response;
        }
    }
    if let Some(identity) = &app.neon_identity {
        let Some(_permit) = app.permits.try_acquire().ok() else {
            return error(429, "try_later");
        };
        return identity
            .handle(&path, &method, &headers, req.into_body())
            .await;
    }
    if let Some(site) = &app.public_qa {
        if let Some(response) = site.respond(&path, &method) {
            return response;
        }
    }
    if path == "/api/config" {
        if method != Method::GET {
            let mut r = error(405, "method");
            r.headers_mut()
                .insert(header::ALLOW, HeaderValue::from_static("GET"));
            return r;
        }
        return match &app.provider {
            Some(p) => reply(
                200,
                json!({"registrationEnabled":true,"organizationId":p.org.to_string(),"environment":"synthetic-loopback","authEngine":"rust-http-v1"}),
                vec![],
            ),
            None => reply(
                200,
                json!({"registrationEnabled":false,"environment":"qa","release":"0.8.0","authEngine":"disabled"}),
                vec![],
            ),
        };
    }
    let Some(provider) = app.provider.as_ref() else {
        return error(503, "registration_disabled");
    };
    if path == "/api/auth/session" && method == Method::GET {
        if headers.contains_key(header::ORIGIN) && !exact_origin(&headers, &provider.origin) {
            return error(403, "origin");
        }
        let Some(_permit) = app.permits.try_acquire().ok() else {
            return error(429, "try_later");
        };
        return match read_cookie(&headers, ACCESS) {
            Some(token) => match provider.identity(&token).await {
                Ok(Some(user)) => reply(
                    200,
                    json!({"authenticated":true,"id":field(&user,"id")}),
                    vec![],
                ),
                Ok(None) => reply(401, json!({"authenticated":false}), vec![]),
                Err(_) => unavailable(),
            },
            None => reply(401, json!({"authenticated":false}), vec![]),
        };
    }
    if method != Method::POST {
        return error(405, "method");
    }
    if !exact_origin(&headers, &provider.origin) || !json_type(&headers) {
        return error(403, "origin_or_type");
    }
    if !matches!(
        path.as_str(),
        "/api/auth/signup"
            | "/api/auth/login"
            | "/api/auth/refresh"
            | "/api/auth/logout"
            | "/api/auth/recovery"
            | "/api/auth/reset"
    ) && !access::known_route(&path)
        && !projects::known_route(&path)
    {
        return error(404, "not_found");
    }
    let Some(_permit) = app.permits.try_acquire().ok() else {
        return error(429, "try_later");
    };
    // An 8000-character description can require 48000 bytes of escaped JSON.
    let body_limit = if matches!(
        path.as_str(),
        "/api/work/create-task" | "/api/work/import-timetable"
    ) {
        64 * 1024
    } else if path == "/api/work/submit-result" {
        32 * 1024
    } else {
        MAX_BODY
    };
    let bytes = match tokio::time::timeout(
        Duration::from_secs(5),
        to_bytes(req.into_body(), body_limit),
    )
    .await
    {
        Ok(Ok(bytes)) => bytes,
        Ok(Err(_)) => return error(413, "body_too_large"),
        Err(_) => return error(408, "body_timeout"),
    };
    let body: Value = match serde_json::from_slice::<Value>(&bytes) {
        Ok(v) if v.is_object() => v,
        _ => return error(400, "body"),
    };
    let email = field(&body, "email").trim().to_lowercase();
    let password = field(&body, "password");
    let token = read_cookie(&headers, ACCESS);
    let refresh = read_cookie(&headers, REFRESH);
    if access::known_route(&path) || projects::known_route(&path) {
        return access::handle(provider, &path, &body, token.as_deref()).await;
    }
    match path.as_str() {
        "/api/auth/signup" => {
            if !email_valid(&email) || !password_ok(password, &email) {
                return error(400, "invalid_credentials");
            }
            let r = match provider
                .post(
                    "/auth/v1/signup",
                    json!({"email":email,"password":password}),
                    None,
                )
                .await
            {
                Ok(r) => r,
                Err(_) => return unavailable(),
            };
            if r.status == 429 {
                return error(429, "signup_failed");
            }
            if r.status >= 500 {
                return unavailable();
            }
            if !r.ok() {
                return error(400, "signup_failed");
            }
            if !field(&r.body, "access_token").is_empty() {
                provider.revoke(field(&r.body, "access_token"), false).await;
                return auth_failed(503, "email_confirmation_not_enforced");
            }
            if !r.body.is_object() {
                return unavailable();
            }
            reply(202, json!({"status":"email_confirmation_required"}), vec![])
        }
        "/api/auth/login" | "/api/auth/refresh" => {
            let login = path.ends_with("/login");
            let (endpoint, data) = if login {
                if !email_valid(&email)
                    || !(1..=128).contains(&password.chars().count())
                    || password.trim().is_empty()
                {
                    return error(400, "invalid_credentials");
                }
                (
                    "/auth/v1/token?grant_type=password",
                    json!({"email":email,"password":password}),
                )
            } else {
                let Some(refresh) = refresh else {
                    return auth_failed(401, "session_required");
                };
                (
                    "/auth/v1/token?grant_type=refresh_token",
                    json!({"refresh_token":refresh}),
                )
            };
            let r = match provider.post(endpoint, data, None).await {
                Ok(r) => r,
                Err(_) => return unavailable(),
            };
            if r.status == 429 {
                return auth_failed(429, "auth_failed");
            }
            if r.status >= 500 {
                return unavailable();
            }
            match provider.session_cookies(&r).await {
                Ok(Some(cookies)) => reply(200, json!({"authenticated":true}), cookies),
                Ok(None) => auth_failed(401, "auth_failed"),
                Err(_) => unavailable(),
            }
        }
        "/api/auth/logout" => {
            let revoked = match token {
                Some(token) => provider.revoke(&token, false).await,
                None => false,
            };
            reply(
                200,
                json!({"authenticated":false,"providerRevocationConfirmed":revoked}),
                clear(),
            )
        }
        "/api/auth/recovery" => {
            if !email_valid(&email) {
                return error(400, "invalid_email");
            }
            let r = match provider
                .post("/auth/v1/recover", json!({"email":email}), None)
                .await
            {
                Ok(r) => r,
                Err(_) => return unavailable(),
            };
            if r.status == 429 {
                return error(429, "try_later");
            }
            if r.status >= 500 {
                return unavailable();
            }
            reply(202, json!({"status":"recovery_requested"}), vec![])
        }
        "/api/auth/reset" => {
            let code = field(&body, "code");
            if !email_valid(&email) {
                return error(400, "invalid_email");
            }
            if !(6..=10).contains(&code.len())
                || !code.bytes().all(|b| b.is_ascii_digit())
                || !password_ok(password, &email)
            {
                return error(400, "recovery_failed");
            }
            let r = match provider
                .post(
                    "/auth/v1/verify",
                    json!({"type":"recovery","email":email,"token":code}),
                    None,
                )
                .await
            {
                Ok(r) => r,
                Err(_) => return unavailable(),
            };
            if r.status == 429 {
                return error(429, "try_later");
            }
            if r.status >= 500 {
                return unavailable();
            }
            let recovery = field(&r.body, "access_token");
            if !r.ok() || !token_valid(recovery) {
                return error(400, "recovery_failed");
            }
            let changed = match provider.identity(recovery).await {
                Ok(Some(user)) if field(&user, "email").trim().eq_ignore_ascii_case(&email) => {
                    provider
                        .request(
                            reqwest::Method::PUT,
                            "/auth/v1/user",
                            Some(json!({"password":password})),
                            Some(recovery),
                        )
                        .await
                        .is_ok_and(|r| r.ok())
                }
                _ => false,
            };
            let revoked = provider.revoke(recovery, changed).await;
            if !changed {
                return error(400, "recovery_failed");
            }
            reply(
                200,
                json!({"passwordChanged":true,"providerRevocationConfirmed":revoked}),
                clear(),
            )
        }
        _ => error(404, "not_found"),
    }
}

/// Run the existing standalone HTTP server.
pub async fn serve_standalone() -> Result<(), Box<dyn std::error::Error>> {
    let app = configuration()?;
    let port = env::var("PORT")
        .unwrap_or_else(|_| "8081".into())
        .parse::<u16>()?;
    // Only explicit QA demo and guarded synthetic HTTPS preview modes bind externally.
    let host = if app.public_qa.is_some() || app.hosted_qa.is_some() {
        [0, 0, 0, 0]
    } else {
        [127, 0, 0, 1]
    };
    let listener = tokio::net::TcpListener::bind(SocketAddr::from((host, port))).await?;
    let prefetch = app
        .provider
        .as_ref()
        .and_then(|_| projects::timetable_source::start_prefetch());
    let sync = app
        .provider
        .as_ref()
        .and_then(projects::timetable_source::start_sync);
    let delivery = app.provider.as_ref().and_then(reminder_delivery::start);
    // Never log credentials, URLs from requests, cookies, tokens or provider bodies.
    let result = axum::serve(listener, Router::new().fallback(handle).with_state(app))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await;
    for task in [prefetch, sync, delivery].into_iter().flatten() {
        task.abort();
        let _ = task.await;
    }
    result?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vercel_routes_are_enabled_only_for_an_exact_preview_hostname() {
        let host = "brief-qa-test.vercel.app";
        assert_eq!(
            vercel_preview_origin(Some("preview"), Some(host)).as_deref(),
            Some("https://brief-qa-test.vercel.app")
        );
        for env in [
            Some("production"),
            Some("development"),
            Some("staging"),
            None,
        ] {
            assert!(vercel_preview_origin(env, Some(host)).is_none());
        }
        for host in [
            "example.invalid",
            "x@brief-qa-test.vercel.app",
            "https://brief-qa-test.vercel.app",
            "brief-qa-test.vercel.app:443",
            "brief-qa-test.vercel.app.evil.invalid",
        ] {
            assert!(vercel_preview_origin(Some("preview"), Some(host)).is_none());
        }
    }

    #[test]
    fn password_and_email_policy() {
        assert!(password_ok("a-long-unique-passphrase", "x@example.invalid"));
        assert!(!password_ok("123456789012345", "x@example.invalid"));
        assert!(!password_ok("aaaaaaaaaaaaaaa", "x@example.invalid"));
        assert!(email_valid("x@example.invalid"));
        assert!(!email_valid("a@@example.invalid"));
        assert!(!email_valid("a b@example.invalid"));
    }
    #[test]
    fn loopback_configuration_rejects_external_and_credentials() {
        assert!(loopback_origin("https://127.0.0.1:8443").is_ok());
        for url in [
            "http://127.0.0.1:8443",
            "https://example.invalid:8443",
            "https://user@127.0.0.1:8443",
            "https://127.0.0.1:8443/path",
            "https://127.0.0.1:8443/?x=1",
        ] {
            assert!(loopback_origin(url).is_err());
        }
    }
    #[test]
    fn identity_requires_confirmed_email_and_uuid() {
        let mut u = json!({"id":"10000000-0000-0000-0000-000000000001","email":"x@example.invalid","email_confirmed_at":"2026-12-17"});
        assert!(verified_user(&u).is_some());
        u["email_confirmed_at"] = Value::Null;
        assert!(verified_user(&u).is_none());
    }
    #[test]
    fn duplicate_and_unsafe_cookies_are_denied() {
        let mut h = HeaderMap::new();
        h.insert(
            header::COOKIE,
            HeaderValue::from_static("__Host-brief_access=sample; x=y"),
        );
        assert_eq!(read_cookie(&h, ACCESS).as_deref(), Some("sample"));
        h.append(
            header::COOKIE,
            HeaderValue::from_static("__Host-brief_access=other"),
        );
        assert!(read_cookie(&h, ACCESS).is_none());
        assert!(!token_valid("abc; Path=/"));
        assert!(!token_valid(""));
        assert!(!token_valid(&"x".repeat(3801)));
        assert!(
            clear()
                .iter()
                .all(|s| s.contains("Max-Age=0; HttpOnly; Secure; SameSite=Strict"))
        );
    }
    #[test]
    fn rejects_duplicate_origins_and_wrong_media_type() {
        let mut h = HeaderMap::new();
        h.insert(
            header::ORIGIN,
            HeaderValue::from_static("https://127.0.0.1:8443"),
        );
        h.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/json; charset=utf-8"),
        );
        assert!(exact_origin(&h, "https://127.0.0.1:8443"));
        assert!(json_type(&h));
        h.append(
            header::ORIGIN,
            HeaderValue::from_static("https://other.invalid"),
        );
        assert!(!exact_origin(&h, "https://127.0.0.1:8443"));
        h.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain"));
        assert!(!json_type(&h));
    }
}
