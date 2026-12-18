//! Isolated Neon session verification and optional private QA work transport.
//! The real provider, not a decoded browser claim, determines session validity.
use super::{
    Response, cookie, email_valid, error, exact_origin, loopback_origin, neon_work, reply,
    unavailable,
};
use axum::{
    body::Body,
    http::{HeaderMap, Method, header},
};
use reqwest::{Client, Url, redirect::Policy};
use serde_json::{Value, json};
use std::time::Duration;
use uuid::Uuid;

const SESSION: &str = "__Host-brief_access";
const PROVIDER_COOKIE: &str = "__Secure-neon-auth.session_token";
const MAX_RESPONSE: usize = 128 * 1024;

#[derive(Clone)]
pub(super) struct IdentityClient {
    client: Client,
    endpoint: Url,
    origin: String,
    hosted: bool,
    work: Option<neon_work::WorkClient>,
}

fn endpoint(base: &str) -> Result<Url, &'static str> {
    let mut url = Url::parse(base).map_err(|_| "invalid Neon auth URL")?;
    let host = url.host_str().ok_or("missing Neon host")?;
    if url.scheme() != "https"
        || !host.starts_with("ep-")
        || !host.contains(".neonauth.")
        || !host.ends_with(".aws.neon.tech")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || !matches!(
            url.path(),
            "/brief_rust04a_qa/auth" | "/brief_rust04a_qa/auth/"
        )
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("only dedicated Neon QA auth endpoint is permitted");
    }
    url.set_path("/brief_rust04a_qa/auth/get-session");
    url.set_query(Some("disableCookieCache=true"));
    Ok(url)
}

fn cookie_value(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 3800
        && value.bytes().all(|c| {
            c.is_ascii_alphanumeric()
                || matches!(c, b'-' | b'_' | b'.' | b'~' | b'%' | b'+' | b'/' | b'=')
        })
}

fn session_cookie(headers: &HeaderMap) -> Option<&str> {
    let mut token = None;
    for line in headers.get_all(header::COOKIE) {
        for part in line.to_str().ok()?.split(';') {
            if let Some((name, value)) = part.trim().split_once('=') {
                if name == SESSION {
                    if token.is_some() || !cookie_value(value) {
                        return None;
                    }
                    token = Some(value);
                }
            }
        }
    }
    token
}

fn provider_session_cookie(headers: &HeaderMap) -> Option<&str> {
    let mut session = None;
    for line in headers.get_all(header::SET_COOKIE) {
        let pair = line.to_str().ok()?.split(';').next()?;
        if let Some((name, value)) = pair.split_once('=') {
            if name.trim() == PROVIDER_COOKIE {
                if session.is_some() || !cookie_value(value) {
                    return None;
                }
                session = Some(value);
            }
        }
    }
    session
}

fn verified_session(value: &Value) -> Option<(Uuid, Uuid)> {
    let user = value.get("user")?;
    let session = value.get("session")?;
    let id = Uuid::parse_str(user.get("id")?.as_str()?).ok()?;
    let subject = Uuid::parse_str(session.get("userId")?.as_str()?).ok()?;
    let session_id = Uuid::parse_str(session.get("id")?.as_str()?).ok()?;
    if session_id.is_nil()
        || id.is_nil()
        || id != subject
        || !email_valid(user.get("email")?.as_str()?)
        || user.get("emailVerified")?.as_bool() != Some(true)
        || session.get("expiresAt")?.as_str()?.is_empty()
    {
        return None;
    }
    // Expiration and revocation are checked by the live get-session endpoint,
    // with its cookie cache bypassed. No trust in a caller-supplied JWT or GUC.
    Some((id, session_id))
}

impl IdentityClient {
    pub(super) fn new(base: &str, origin: &str) -> Result<Self, &'static str> {
        let origin = loopback_origin(origin)?.origin().ascii_serialization();
        Self::with_origin(base, origin, false)
    }

    pub(super) fn new_hosted(base: &str, origin: &str) -> Result<Self, &'static str> {
        let origin = super::hosted_qa::exact_https_origin(origin)?
            .origin()
            .ascii_serialization();
        Self::with_origin(base, origin, true)
    }

    fn with_origin(base: &str, origin: String, hosted: bool) -> Result<Self, &'static str> {
        let endpoint = endpoint(base)?;
        let client = Client::builder()
            .https_only(true)
            .no_proxy()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_secs(8))
            .build()
            .map_err(|_| "Neon TLS client configuration failed")?;
        Ok(Self {
            client,
            endpoint,
            origin,
            hosted,
            work: None,
        })
    }

    pub(super) fn enable_work(&mut self, dsn: &str, org: &str) -> Result<(), &'static str> {
        self.work = Some(neon_work::WorkClient::new(dsn, &self.endpoint, org)?);
        Ok(())
    }

    async fn identity(&self, token: &str) -> Result<Option<(Uuid, Uuid)>, ()> {
        if !cookie_value(token) {
            return Ok(None);
        }
        // Only the named opaque session cookie is forwarded. No browser
        // Authorization, session-data cache, origin, URL or arbitrary headers.
        let mut response = self
            .client
            .get(self.endpoint.clone())
            .header(header::COOKIE, format!("{PROVIDER_COOKIE}={token}"))
            .header(header::CACHE_CONTROL, "no-store")
            .send()
            .await
            .map_err(|_| ())?;
        if matches!(response.status().as_u16(), 401 | 403) {
            return Ok(None);
        }
        if !response.status().is_success()
            || response
                .content_length()
                .is_some_and(|size| size > MAX_RESPONSE as u64)
        {
            return Err(());
        }
        let mut data = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| ())? {
            if chunk.len() > MAX_RESPONSE - data.len() {
                return Err(());
            }
            data.extend_from_slice(&chunk);
        }
        let value: Value = serde_json::from_slice(&data).map_err(|_| ())?;
        Ok(verified_session(&value))
    }

    async fn browser_auth(&self, path: &str, headers: &HeaderMap, body: Body) -> Response {
        if !exact_origin(headers, &self.origin) || !super::json_type(headers) {
            return error(403, "origin_or_type");
        }
        let mut endpoint = self.endpoint.clone();
        endpoint.set_query(None);
        let provider_origin = endpoint.origin().ascii_serialization();
        if path == "/api/auth/logout" {
            endpoint.set_path("/brief_rust04a_qa/auth/sign-out");
            let revoked = match session_cookie(headers) {
                Some(token) => self
                    .client
                    .post(endpoint)
                    .header(header::ORIGIN, provider_origin)
                    .header(header::COOKIE, format!("{PROVIDER_COOKIE}={token}"))
                    .json(&json!({}))
                    .send()
                    .await
                    .is_ok_and(|r| r.status().is_success() || r.status().as_u16() == 401),
                None => true,
            };
            let clear = vec![cookie(SESSION, "", 0)];
            return if revoked {
                reply(200, json!({"authenticated": false}), clear)
            } else {
                reply(503, json!({"error":"auth_unavailable"}), clear)
            };
        }

        let bytes =
            match tokio::time::timeout(Duration::from_secs(5), axum::body::to_bytes(body, 2048))
                .await
            {
                Ok(Ok(bytes)) => bytes,
                Ok(Err(_)) => return error(413, "body_too_large"),
                Err(_) => return error(408, "body_timeout"),
            };
        let Ok(value) = serde_json::from_slice::<Value>(&bytes) else {
            return error(400, "body");
        };
        let email = super::field(&value, "email").trim();
        let password = super::field(&value, "password");
        if !email_valid(email)
            || password.is_empty()
            || password.chars().count() > 128
            || password.bytes().any(|b| b == 0)
        {
            return error(401, "invalid_credentials");
        }

        endpoint.set_path("/brief_rust04a_qa/auth/sign-in/email");
        let Ok(response) = self
            .client
            .post(endpoint)
            .header(header::ORIGIN, provider_origin)
            .json(&json!({"email":email,"password":password,"rememberMe":false}))
            .send()
            .await
        else {
            return unavailable();
        };
        match response.status().as_u16() {
            429 => return error(429, "try_later"),
            400 | 401 | 403 | 422 => return error(401, "invalid_credentials"),
            200 => {}
            _ => return unavailable(),
        }
        let Some(token) = provider_session_cookie(response.headers()) else {
            return unavailable();
        };
        match self.identity(token).await {
            Ok(Some((id, _))) => reply(
                200,
                json!({"authenticated":true,"id":id.to_string()}),
                vec![cookie(SESSION, token, 3600)],
            ),
            Ok(None) => error(401, "invalid_credentials"),
            Err(()) => unavailable(),
        }
    }

    pub(super) async fn handle(
        &self,
        path: &str,
        method: &Method,
        headers: &HeaderMap,
        body: Body,
    ) -> Response {
        if matches!(path, "/api/auth/login" | "/api/auth/logout") {
            if method != Method::POST {
                return error(405, "method");
            }
            return self.browser_auth(path, headers, body).await;
        }
        if path != "/api/auth/session" && path != "/api/config" {
            let Some(work) = &self.work else {
                return error(503, "neon_work_transport_disabled");
            };
            if !neon_work::supported(path) {
                return error(503, "neon_work_transport_disabled");
            }
            if method != Method::POST {
                return error(405, "method");
            }
            if !exact_origin(headers, &self.origin) || !super::json_type(headers) {
                return error(403, "origin_or_type");
            }
            let Some(token) = session_cookie(headers) else {
                return error(401, "session_required");
            };
            let limit = if path == "/api/work/import-timetable" {
                64 * 1024
            } else {
                16 * 1024
            };
            let bytes = match tokio::time::timeout(
                Duration::from_secs(5),
                axum::body::to_bytes(body, limit),
            )
            .await
            {
                Ok(Ok(bytes)) => bytes,
                Ok(Err(_)) => return error(413, "body_too_large"),
                Err(_) => return error(408, "body_timeout"),
            };
            let body = match serde_json::from_slice::<Value>(&bytes) {
                Ok(v) if v.is_object() => v,
                _ => return error(400, "body"),
            };
            let (user, session) = match self.identity(token).await {
                Ok(Some(pair)) => pair,
                Ok(None) => return error(401, "session_required"),
                Err(_) => return unavailable(),
            };
            return work.handle(path, &body, user, session).await;
        }
        if method != Method::GET {
            return error(405, "method");
        }
        if headers.contains_key(header::ORIGIN) && !exact_origin(headers, &self.origin) {
            return error(403, "origin");
        }
        if path == "/api/config" {
            let mut config = json!({"registrationEnabled":false,"environment":"neon-identity-qa","authEngine":"neon-session-check","workBackend":"not-connected"});
            if self.hosted {
                config["hostedQaOrigin"] = json!(self.origin);
            }
            if let Some(work) = &self.work {
                config["workBackend"] = json!("neon-qa-configured");
                config["organizationId"] = json!(work.org().to_string());
            }
            return reply(200, config, vec![]);
        }
        let Some(token) = session_cookie(headers) else {
            return error(401, "session_required");
        };
        match self.identity(token).await {
            Ok(Some((id, _session_id))) => reply(
                200,
                json!({"authenticated":true,"id":id.to_string()}),
                vec![],
            ),
            Ok(None) => error(401, "session_required"),
            Err(_) => unavailable(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    // Reserved synthetic host assembled from separate test-only labels.
    const BASE: &str = concat!(
        "https://ep-example.neonauth.c-10.eu-central-1.aws.",
        "neon.tech/brief_rust04a_qa/auth"
    );
    const ID: &str = "10000000-0000-0000-0000-000000000001";

    #[test]
    fn only_dedicated_https_endpoint() {
        let url = endpoint(BASE).unwrap();
        assert_eq!(url.path(), "/brief_rust04a_qa/auth/get-session");
        assert_eq!(url.query(), Some("disableCookieCache=true"));
        for bad in [
            BASE.replace("https:", "http:"),
            BASE.replace("brief_rust04a_qa", "brief_qa"),
            format!("{BASE}?url=elsewhere"),
            BASE.replace("aws.neon.tech", "aws.neon.tech.example.invalid"),
            BASE.replace("https://", "https://user@"),
        ] {
            assert!(endpoint(&bad).is_err());
        }
    }

    #[test]
    fn only_one_safe_opaque_cookie() {
        let mut headers = HeaderMap::new();
        headers.insert(
            header::COOKIE,
            "__Host-brief_access=opaque.signature%3D; other=ignored"
                .parse()
                .unwrap(),
        );
        assert_eq!(session_cookie(&headers), Some("opaque.signature%3D"));
        headers.append(header::COOKIE, "__Host-brief_access=other".parse().unwrap());
        assert!(session_cookie(&headers).is_none());
        for value in ["", "x;y", "x y", "x\r\ny", "x,other"] {
            assert!(!cookie_value(value));
        }
        assert!(!cookie_value(&"x".repeat(3801)));
    }

    #[tokio::test]
    async fn browser_auth_rejects_wrong_method_and_origin_before_fetch() {
        let client = IdentityClient::new(BASE, "https://127.0.0.1:8443").unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(header::ORIGIN, "https://attacker.invalid".parse().unwrap());
        headers.insert(header::CONTENT_TYPE, "application/json".parse().unwrap());
        for path in ["/api/auth/login", "/api/auth/logout"] {
            let r = client
                .handle(path, &Method::GET, &headers, Body::empty())
                .await;
            assert_eq!(r.status().as_u16(), 405);
            let r = client
                .handle(path, &Method::POST, &headers, Body::empty())
                .await;
            assert_eq!(r.status().as_u16(), 403);
        }
    }

    #[test]
    fn only_one_provider_session_cookie_is_reissued() {
        let mut headers = HeaderMap::new();
        headers.insert(
            header::SET_COOKIE,
            "unrelated=secret; Path=/".parse().unwrap(),
        );
        assert!(provider_session_cookie(&headers).is_none());
        headers.append(
            header::SET_COOKIE,
            "__Secure-neon-auth.session_token=opaque.signature%3D; Path=/; Secure; HttpOnly"
                .parse()
                .unwrap(),
        );
        assert_eq!(
            provider_session_cookie(&headers),
            Some("opaque.signature%3D")
        );
        headers.append(
            header::SET_COOKIE,
            "__Secure-neon-auth.session_token=other; Path=/"
                .parse()
                .unwrap(),
        );
        assert!(provider_session_cookie(&headers).is_none());
    }

    #[test]
    fn only_matching_verified_session_identity() {
        let mut body = json!({
            "user":{"id":ID,"email":"qa@example.invalid","emailVerified":true},
            "session":{"id":"30000000-0000-0000-0000-000000000001","userId":ID,"expiresAt":"2026-12-18T00:00:00Z"}
        });
        assert_eq!(
            verified_session(&body),
            Some((
                Uuid::parse_str(ID).unwrap(),
                Uuid::parse_str("30000000-0000-0000-0000-000000000001").unwrap()
            ))
        );
        body["session"]["id"] = Value::Null;
        assert!(verified_session(&body).is_none());
        body["session"]["id"] = json!("30000000-0000-0000-0000-000000000001");
        body["user"]["emailVerified"] = json!(false);
        assert!(verified_session(&body).is_none());
        body["user"]["emailVerified"] = json!(true);
        body["session"]["userId"] = json!("20000000-0000-0000-0000-000000000001");
        assert!(verified_session(&body).is_none());
        assert!(verified_session(&Value::Null).is_none());
        assert!(verified_session(&json!({"sub":ID,"emailVerified":true})).is_none());
    }
}
