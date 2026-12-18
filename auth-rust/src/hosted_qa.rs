//! An additional gate for a single disposable HTTPS QA hostname. It is not
//! the Neon user session and is never forwarded to the identity provider.
use axum::{
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use reqwest::Url;
use std::path::Path;
use subtle::ConstantTimeEq;

pub(crate) struct Gate {
    host: String,
    secret: String,
    site: crate::public_qa::Site,
}

pub(crate) fn exact_https_origin(raw: &str) -> Result<Url, &'static str> {
    let url = Url::parse(raw).map_err(|_| "invalid hosted QA origin")?;
    let host = url.host_str().ok_or("missing hosted QA host")?;
    if url.scheme() != "https"
        || url.port().is_some()
        || !host.contains('.')
        || host.parse::<std::net::IpAddr>().is_ok()
        || host.ends_with('.')
        || host.ends_with(".localhost")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || raw != format!("https://{host}")
    {
        return Err("only a canonical DNS HTTPS QA origin is permitted");
    }
    Ok(url)
}

fn valid_key(key: &str) -> bool {
    key.len() == 64
        && key
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        && key.bytes().any(|b| b != key.as_bytes()[0])
}

impl Gate {
    pub(crate) fn load(origin: &str, key: &str, assets: &Path) -> Result<Self, &'static str> {
        let origin = exact_https_origin(origin)?;
        if !valid_key(key) {
            return Err("hosted QA requires a random 32-byte lowercase hex access key");
        }
        Ok(Self {
            host: origin
                .host_str()
                .ok_or("missing hosted QA host")?
                .to_owned(),
            secret: format!("Basic {}", STANDARD.encode(format!("qa:{key}"))),
            site: crate::public_qa::Site::load_hosted(assets)?,
        })
    }

    pub(crate) fn before(
        &self,
        path: &str,
        method: &Method,
        headers: &HeaderMap,
    ) -> Option<Response> {
        if path == "/healthz" && method == Method::GET {
            let mut r = StatusCode::NO_CONTENT.into_response();
            r.headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            return Some(r);
        }
        let host = single(headers, header::HOST);
        if !host.is_some_and(|s| s.eq_ignore_ascii_case(&self.host)) {
            return Some(crate::error(421, "qa_host"));
        }
        if !allowed(headers, &self.secret) {
            let mut r = crate::error(401, "qa_access_required");
            r.headers_mut().insert(
                header::WWW_AUTHENTICATE,
                HeaderValue::from_static("Basic realm=\"BRIEF private QA\""),
            );
            return Some(r);
        }
        if path.starts_with("/api/") {
            return None;
        }
        if method == Method::GET && matches!(path, "/" | "/workspace") {
            let mut r = StatusCode::SEE_OTHER.into_response();
            r.headers_mut()
                .insert(header::LOCATION, HeaderValue::from_static("/workspace/"));
            r.headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            return Some(r);
        }
        Some(self.site.respond_hosted(path, method))
    }
}

fn single(headers: &HeaderMap, name: header::HeaderName) -> Option<&str> {
    let mut values = headers.get_all(name).iter();
    let value = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(value)
}

fn allowed(headers: &HeaderMap, expected: &str) -> bool {
    single(headers, header::AUTHORIZATION)
        .is_some_and(|value| bool::from(value.as_bytes().ct_eq(expected.as_bytes())))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_dns_https_origin_has_no_forwarded_or_variant_forms() {
        assert!(exact_https_origin("https://qa.example.invalid").is_ok());
        for v in [
            "http://qa.example.invalid",
            "https://127.0.0.1",
            "https://qa.example.invalid:443",
            "https://qa.example.invalid/",
            "https://qa.example.invalid./",
            "https://x@qa.example.invalid",
            "https://qa.example.invalid/?",
            "https://qa.example.invalid/#",
            "https://qa.localhost",
        ] {
            assert!(exact_https_origin(v).is_err(), "{v}");
        }
    }

    #[test]
    fn gate_requires_exact_single_authorization() {
        let mut h = HeaderMap::new();
        assert!(!allowed(&h, "Basic sample"));
        h.insert(
            header::AUTHORIZATION,
            HeaderValue::from_static("Basic wrong"),
        );
        assert!(!allowed(&h, "Basic sample"));
        h.insert(
            header::AUTHORIZATION,
            HeaderValue::from_static("Basic sample"),
        );
        assert!(allowed(&h, "Basic sample"));
        h.append(
            header::AUTHORIZATION,
            HeaderValue::from_static("Basic sample"),
        );
        assert!(!allowed(&h, "Basic sample"));
        assert!(valid_key(&"ab".repeat(32)));
        assert!(!valid_key(&"0".repeat(64)));
        assert!(!valid_key(&"AB".repeat(32)));
    }
}
