//! On-demand, read-only official timetable acquisition. No student credentials,
//! Prefetch is bounded and read-only; scheduled additive writes are synthetic-only.
use super::timetable_parser::{campus_weeks, parse_asu_ics, week_ordinal};
use crate::{Provider, Response, error, field, reply, token_valid, unavailable};
use reqwest::{Client, Response as HttpResponse, header, redirect::Policy};
use serde_json::{Value, json};
use std::{
    env,
    io::Read,
    path::Path,
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::sync::Semaphore;

const BASE: &str = "https://www.asu.ru/timetable/students/";
const MAX_ICS: usize = 48 * 1024;
const MAX_JSON: usize = 256 * 1024;
static FETCH_PERMIT: Semaphore = Semaphore::const_new(1);
const REFRESH: Duration = Duration::from_secs(6 * 3600);
static CACHE: Mutex<Option<Snapshot>> = Mutex::new(None);

struct Snapshot {
    url: String,
    group: String,
    fetched: Instant,
    weeks: Vec<Value>,
}

impl Snapshot {
    fn lookup(&self, url: &str, group: &str, week: &str, now: Instant) -> Option<Value> {
        if self.url != url || self.group != group || now.duration_since(self.fetched) >= REFRESH {
            return None;
        }
        self.weeks
            .iter()
            .find(|v| field(v, "week") == week)
            .cloned()
    }
}

fn prefetch_config(raw: &str) -> Option<(String, String)> {
    if raw.len() > 1024 {
        return None;
    }
    let v: Value = serde_json::from_str(raw).ok()?;
    let group = field(&v, "group").trim();
    if group.is_empty() || group.chars().count() > 80 || group.chars().any(char::is_control) {
        return None;
    }
    Some((export_url(field(&v, "source"))?, group.to_owned()))
}

// A deployment operator explicitly selects one public group and one fetch mode.
// No production auth gate is relaxed; no user token or database is needed.
pub(crate) fn start_prefetch() -> Option<tokio::task::JoinHandle<()>> {
    let (url, group) = prefetch_config(&env::var("BRIEF_TIMETABLE_PREFETCH").ok()?)?;
    let mode = env::var("BRIEF_TIMETABLE_SOURCE").ok()?;
    if !matches!(mode.as_str(), "direct" | "apify") {
        return None;
    }
    if mode == "apify" && env::var("BRIEF_APIFY_PREFETCH_OPT_IN").as_deref() != Ok("true") {
        return None;
    }
    Some(tokio::spawn(async move {
        let mut interval = tokio::time::interval(REFRESH);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            let Ok(_permit) = FETCH_PERMIT.try_acquire() else {
                continue;
            };
            let weeks = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .ok()
                .and_then(|d| campus_weeks(d.as_secs()));
            let snapshot = match (weeks, load(&url, &mode).await) {
                (Some(weeks), Some(raw)) => {
                    let rows: Vec<_> = weeks
                        .iter()
                        .filter_map(|week| preview_rows(&raw, &group, week))
                        .collect();
                    (!rows.is_empty()).then(|| Snapshot {
                        url: url.clone(),
                        group: group.clone(),
                        fetched: Instant::now(),
                        weeks: rows,
                    })
                }
                _ => None,
            };
            // Fail closed on source errors. The committed DB snapshot is untouched.
            if let Ok(mut cache) = CACHE.lock() {
                *cache = snapshot;
            }
        }
    }))
}

// Only an explicitly configured, short-lived QA credential is accepted.
// A future production worker requires its own restricted identity and approval.
pub(crate) fn sync_token(path: &Path) -> Option<String> {
    let metadata = std::fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > 4096 {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o077 != 0 {
            return None;
        }
    }
    let mut token = String::new();
    std::fs::File::open(path)
        .ok()?
        .take(4097)
        .read_to_string(&mut token)
        .ok()?;
    let token = token.trim();
    token_valid(token).then(|| token.to_owned())
}

pub(crate) fn start_sync(provider: &Provider) -> Option<tokio::task::JoinHandle<()>> {
    if env::var("BRIEF_AUTH_MODE").as_deref() != Ok("integration")
        || env::var("BRIEF_SYNTHETIC_ONLY").as_deref() != Ok("true")
        || env::var_os("VERCEL").is_some()
        || provider.url.host_str() != Some("127.0.0.1")
        || env::var("BRIEF_TIMETABLE_SOURCE").as_deref() != Ok("synthetic")
    {
        return None;
    }
    let (url, group) = prefetch_config(&env::var("BRIEF_TIMETABLE_SYNC").ok()?)?;
    if url != format!("{BASE}7/1/?file=1.ics") {
        return None;
    }
    let token_file = std::path::PathBuf::from(env::var_os("BRIEF_TIMETABLE_SYNC_TOKEN_FILE")?);
    let interval = match env::var("BRIEF_TIMETABLE_SYNC_TEST_SECONDS") {
        Ok(value) => Duration::from_secs(value.parse::<u64>().ok()?.clamp(1, 60)),
        Err(_) => REFRESH,
    };
    let provider = provider.clone();
    Some(tokio::spawn(async move {
        let mut ticks = tokio::time::interval(interval);
        ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            ticks.tick().await;
            let Ok(_permit) = FETCH_PERMIT.try_acquire() else {
                continue;
            };
            let Some(token) = sync_token(&token_file) else {
                continue;
            };
            if !matches!(provider.identity(&token).await, Ok(Some(_))) {
                continue;
            }
            let allowed = provider
                .post(
                    "/rest/v1/rpc/can_moderate",
                    json!({"o":provider.org.to_string()}),
                    Some(&token),
                )
                .await
                .is_ok_and(|r| r.ok() && r.body == Value::Bool(true));
            if !allowed {
                continue;
            }
            let Some(weeks) = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .ok()
                .and_then(|d| campus_weeks(d.as_secs()))
            else {
                continue;
            };
            let Some(raw) = synthetic_load(&provider, &url).await else {
                continue;
            };
            for week in weeks {
                if let Some(data) = preview_rows(&raw, &group, &week) {
                    // Existing RPC checks membership again and locks the week.
                    // It cannot create the first snapshot, retire or overlap lessons.
                    let _ = safe_refresh(&provider, data, &token, &url, "synthetic").await;
                }
            }
        }
    }))
}

fn digits(value: &str, max: usize) -> bool {
    !value.is_empty()
        && value.len() <= max
        && !value.starts_with('0')
        && value.bytes().all(|b| b.is_ascii_digit())
}

// Accept exactly an official group page or its observed iCal export URL.
// Construct a fresh URL; never follow a caller-provided redirect or query.
pub(super) fn export_url(source: &str) -> Option<String> {
    let rest = source.strip_prefix(BASE)?;
    let (path, query) = rest.split_once('?').unwrap_or((rest, ""));
    let (institute, group) = path.strip_suffix('/')?.split_once('/')?;
    if !digits(institute, 5) || !digits(group, 12) {
        return None;
    }
    let expected = format!("file={group}.ics");
    if !query.is_empty() && query != expected {
        return None;
    }
    Some(format!("{BASE}{institute}/{group}/?{expected}"))
}

fn calendar_type(value: &str) -> bool {
    value
        .split(';')
        .next()
        .is_some_and(|s| s.trim().eq_ignore_ascii_case("text/calendar"))
}

fn extract_apify(value: &Value, url: &str) -> Option<String> {
    let fetch = value.get("fetch")?;
    if fetch.get("httpStatusCode")?.as_u64()? != 200
        || field(fetch, "loadedUrl") != url
        || !calendar_type(field(fetch, "contentType"))
    {
        return None;
    }
    let raw = value.get("text")?.as_str()?;
    (raw.len() <= MAX_ICS).then(|| raw.to_owned())
}

async fn bounded_body(mut response: HttpResponse, limit: usize) -> Option<Vec<u8>> {
    if response.status() != reqwest::StatusCode::OK
        || response.content_length().is_some_and(|n| n > limit as u64)
    {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if chunk.len() > limit.saturating_sub(bytes.len()) {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    Some(bytes)
}

async fn calendar_body(response: HttpResponse) -> Option<String> {
    if !calendar_type(
        response
            .headers()
            .get(header::CONTENT_TYPE)?
            .to_str()
            .ok()?,
    ) {
        return None;
    }
    String::from_utf8(bounded_body(response, MAX_ICS).await?).ok()
}

// The synthetic gateway is already restricted to loopback TLS and a disposable
// identity provider. This path never sends identity headers or reaches AltSU.
async fn synthetic_load(provider: &Provider, url: &str) -> Option<String> {
    if env::var("BRIEF_AUTH_MODE").as_deref() != Ok("integration")
        || env::var("BRIEF_SYNTHETIC_ONLY").as_deref() != Ok("true")
        || env::var_os("VERCEL").is_some()
        || provider.url.host_str() != Some("127.0.0.1")
        || url != format!("{BASE}7/1/?file=1.ics")
    {
        return None;
    }
    let response = provider
        .client
        .get(provider.url.join("/qa/timetable.ics").ok()?)
        .send()
        .await
        .ok()?;
    calendar_body(response).await
}

fn retryable_ics_status(status: reqwest::StatusCode) -> bool {
    matches!(
        status,
        reqwest::StatusCode::TOO_MANY_REQUESTS
            | reqwest::StatusCode::BAD_GATEWAY
            | reqwest::StatusCode::SERVICE_UNAVAILABLE
            | reqwest::StatusCode::GATEWAY_TIMEOUT
    )
}

async fn direct_calendar(client: &Client, url: &str) -> Option<String> {
    // At most one extra request within the existing ten-second budget.
    // Redirects, invalid media and 4xx other than 429 never trigger a retry.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    for attempt in 0..2 {
        let response = client
            .get(url)
            .timeout(Duration::from_secs(4))
            .header(header::ACCEPT, "text/calendar")
            .send()
            .await;
        match response {
            Ok(response) if !retryable_ics_status(response.status()) => {
                return tokio::time::timeout_at(deadline, calendar_body(response))
                    .await
                    .ok()
                    .flatten();
            }
            Err(error) if !error.is_connect() && !error.is_timeout() => return None,
            _ if attempt == 0 => tokio::time::sleep(Duration::from_millis(300)).await,
            _ => return None,
        }
    }
    None
}

async fn load(url: &str, mode: &str) -> Option<String> {
    let client = Client::builder()
        .https_only(true)
        .no_proxy()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(10))
        .build()
        .ok()?;
    if mode == "direct" {
        direct_calendar(&client, url).await
    } else if mode == "apify" {
        // Explicit opt-in only: the provider can bill a successful fetch.
        let key = env::var("BRIEF_APIFY_TOKEN").ok()?;
        if key.is_empty() {
            return None;
        }
        let response = client
            .post("https://web-fetch.apify.actor/")
            .bearer_auth(key)
            .json(&json!({"url":url,"formats":["text"]}))
            .send()
            .await
            .ok()?;
        let value: Value = serde_json::from_slice(&bounded_body(response, MAX_JSON).await?).ok()?;
        extract_apify(&value, url)
    } else {
        None
    }
}

fn preview_rows(raw: &str, group: &str, week: &str) -> Option<Value> {
    let entries = parse_asu_ics(raw, group, week)?;
    Some(json!({"entries":entries,"group":group,"week":week}))
}

// Neon QA accepts only the direct public source, with no paid provider calls.
pub(crate) fn neon_scope(body: &Value, refresh: bool) -> Option<(String, String, String)> {
    if refresh && body.get("confirmed") != Some(&Value::Bool(true)) {
        return None;
    }
    let group = field(body, "group").trim();
    let week = field(body, "week");
    if group.is_empty()
        || group.chars().count() > 80
        || group.chars().any(char::is_control)
        || week_ordinal(week).is_none()
    {
        return None;
    }
    Some((
        export_url(field(body, "source"))?,
        group.to_owned(),
        week.to_owned(),
    ))
}

pub(crate) async fn neon_direct_snapshot(
    url: &str,
    group: &str,
    week: &str,
) -> Result<Value, Response> {
    if env::var("BRIEF_TIMETABLE_SOURCE").as_deref() != Ok("direct") {
        return Err(error(503, "timetable_source_disabled"));
    }
    let _permit = FETCH_PERMIT
        .try_acquire()
        .map_err(|_| error(429, "try_later"))?;
    let raw = load(url, "direct")
        .await
        .ok_or_else(|| error(502, "timetable_source_unavailable"))?;
    preview_rows(&raw, group, week).ok_or_else(|| error(422, "timetable_source_invalid"))
}

pub(crate) fn neon_review(mut data: Value, result: &Value) -> Option<Value> {
    let revision = field(result, "revision");
    let counts = ["active", "added", "removed", "retained", "incoming"];
    if revision.len() != 64
        || !revision
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        || counts.iter().any(|key| result[*key].as_u64().is_none())
    {
        return None;
    }
    let count = |key: &str| result[key].as_u64().unwrap_or_default();
    if count("added").checked_add(count("retained")) != Some(count("incoming"))
        || count("removed").checked_add(count("retained")) != Some(count("active"))
        || data["entries"].as_array().map(|rows| rows.len() as u64) != Some(count("incoming"))
    {
        return None;
    }
    data["revision"] = json!(revision);
    data["previousCount"] = result["active"].clone();
    data["diff"] =
        json!({"added":count("added"),"removed":count("removed"),"retained":count("retained")});
    data["lastProvenance"] = result["lastProvenance"].clone();
    Some(data)
}

async fn reviewed_preview(
    provider: &Provider,
    mut data: Value,
    group: &str,
    week: &str,
    token: &str,
) -> Response {
    let r = match provider
        .post(
            "/rest/v1/rpc/timetable_preview_diff",
            json!({"o":provider.org.to_string(),"g":group,"w":week,"entries":data["entries"]}),
            Some(token),
        )
        .await
    {
        Ok(r) => r,
        Err(_) => return unavailable(),
    };
    if !r.ok() {
        return if r.status == 403 || field(&r.body, "code") == "42501" {
            error(403, "operation_denied")
        } else {
            unavailable()
        };
    }
    let revision = field(&r.body, "revision");
    let counts = ["active", "added", "removed", "retained", "incoming"];
    if revision.len() != 64 || counts.iter().any(|key| r.body[*key].as_u64().is_none()) {
        return unavailable();
    }
    let count = |key: &str| r.body[key].as_u64().unwrap_or_default();
    if count("added").checked_add(count("retained")) != Some(count("incoming"))
        || count("removed").checked_add(count("retained")) != Some(count("active"))
        || data["entries"].as_array().map(|rows| rows.len() as u64) != Some(count("incoming"))
    {
        return unavailable();
    }
    data["revision"] = json!(revision);
    data["previousCount"] = r.body["active"].clone();
    data["diff"] =
        json!({"added":count("added"),"removed":count("removed"),"retained":count("retained")});
    let prior = provider
        .post(
            "/rest/v1/rpc/timetable_last_provenance",
            json!({"o":provider.org.to_string(),"g":group,"w":week}),
            Some(token),
        )
        .await;
    if let Ok(prior) = prior {
        if prior.ok() {
            data["lastProvenance"] = prior.body;
        }
    }
    reply(200, json!({"result":data}), vec![])
}

async fn safe_refresh(
    provider: &Provider,
    data: Value,
    token: &str,
    source: &str,
    mode: &str,
) -> Response {
    let r = match provider
        .post(
            "/rest/v1/rpc/refresh_group_timetable_tracked",
            json!({"o":provider.org.to_string(),"g":data["group"],"w":data["week"],"entries":data["entries"],"s":source,"m":mode}),
            Some(token),
        )
        .await
    {
        Ok(r) => r,
        Err(_) => return unavailable(),
    };
    if !r.ok() {
        return if r.status == 403 || field(&r.body, "code") == "42501" {
            error(403, "operation_denied")
        } else {
            unavailable()
        };
    }
    if !matches!(
        field(&r.body, "status"),
        "requires_review" | "unchanged" | "updated"
    ) || r.body["retired"].as_u64() != Some(0)
        || r.body["activated"].as_u64().is_none()
    {
        return unavailable();
    }
    reply(200, json!({"result":r.body}), vec![])
}

pub(crate) async fn preview(
    provider: &Provider,
    body: &Value,
    token: &str,
    refresh: bool,
) -> Response {
    if refresh && body.get("confirmed") != Some(&Value::Bool(true)) {
        return error(400, "invalid_payload");
    }
    let group = field(body, "group").trim();
    let week = field(body, "week");
    let Some(url) = export_url(field(body, "source")) else {
        return error(400, "invalid_timetable_source");
    };
    if group.is_empty()
        || group.chars().count() > 80
        || group.chars().any(char::is_control)
        || week_ordinal(week).is_none()
    {
        return error(400, "invalid_payload");
    }
    let permission = match provider
        .post(
            "/rest/v1/rpc/can_moderate",
            json!({"o":provider.org.to_string()}),
            Some(token),
        )
        .await
    {
        Ok(r) => r,
        Err(_) => return unavailable(),
    };
    if !permission.ok() || permission.body != Value::Bool(true) {
        return error(403, "operation_denied");
    }
    let mode = env::var("BRIEF_TIMETABLE_SOURCE").unwrap_or_default();
    if !matches!(mode.as_str(), "direct" | "apify" | "synthetic") {
        return error(503, "timetable_source_disabled");
    }
    let cached = CACHE
        .lock()
        .ok()
        .and_then(|cache| cache.as_ref()?.lookup(&url, group, week, Instant::now()));
    if !refresh {
        if let Some(data) = cached {
            return reviewed_preview(provider, data, group, week, token).await;
        }
    }
    let Ok(_permit) = FETCH_PERMIT.try_acquire() else {
        return error(429, "try_later");
    };
    let raw = if mode == "synthetic" {
        synthetic_load(provider, &url).await
    } else {
        load(&url, &mode).await
    };
    let Some(raw) = raw else {
        return error(502, "timetable_source_unavailable");
    };
    let Some(data) = preview_rows(&raw, group, week) else {
        return error(422, "timetable_source_invalid");
    };
    if refresh {
        safe_refresh(provider, data, token, &url, &mode).await
    } else {
        reviewed_preview(provider, data, group, week, token).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Public, read-only source probe. It does not publish or store lessons.
    #[tokio::test]
    #[ignore = "requires live official AltSU ICS availability"]
    async fn live_asu_ics_source() {
        let url = export_url(&format!("{BASE}7/2129441724/")).unwrap();
        let raw = load(&url, "direct")
            .await
            .expect("official ICS fetch unavailable");
        let seconds = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let weeks = campus_weeks(seconds).unwrap();
        assert!(
            weeks
                .iter()
                .any(|week| preview_rows(&raw, "8.407", week).is_some()),
            "official ICS has no valid current or next week"
        );
    }

    #[test]
    fn neon_source_scope_and_review_contract() {
        let mut body = json!({"group":"QA","week":"2026-12-14","source":format!("{BASE}7/1/")});
        assert!(neon_scope(&body, false).is_some());
        assert!(neon_scope(&body, true).is_none());
        body["confirmed"] = json!(true);
        assert!(neon_scope(&body, true).is_some());
        body["source"] = json!("https://example.invalid/");
        assert!(neon_scope(&body, false).is_none());
        let data = json!({"entries":[{"day":1}]});
        let mut diff = json!({"revision":"a".repeat(64),"active":0,"added":1,"removed":0,"retained":0,"incoming":1});
        assert!(neon_review(data.clone(), &diff).is_some());
        diff["removed"] = json!(1);
        assert!(neon_review(data, &diff).is_none());
    }

    #[test]
    fn scheduled_cache_is_scoped_and_expires() {
        let now = Instant::now();
        let source = format!("{BASE}7/1/");
        let (url, group) =
            prefetch_config(&json!({"group":"QA","source":source}).to_string()).unwrap();
        let snapshot = Snapshot {
            url: url.clone(),
            group: group.clone(),
            fetched: now,
            weeks: vec![json!({"week":"2026-12-14","entries":[{"day":1}]})],
        };
        assert!(snapshot.lookup(&url, &group, "2026-12-14", now).is_some());
        assert!(snapshot.lookup(&url, "Other", "2026-12-14", now).is_none());
        assert!(snapshot.lookup(&url, &group, "2026-12-21", now).is_none());
        assert!(
            snapshot
                .lookup("other", &group, "2026-12-14", now)
                .is_none()
        );
        assert!(
            snapshot
                .lookup(&url, &group, "2026-12-14", now + REFRESH)
                .is_none()
        );
        assert!(prefetch_config(r#"{"group":"QA","source":"https://example.invalid/"}"#).is_none());
    }

    #[tokio::test]
    async fn direct_calendar_recovers_once_but_does_not_retry_forbidden() {
        use axum::{Router, routing::get};
        use std::sync::{
            Arc,
            atomic::{AtomicUsize, Ordering},
        };

        let requests = Arc::new(AtomicUsize::new(0));
        let state = Arc::clone(&requests);
        let app = Router::new()
            .route(
                "/feeds",
                get(move || {
                    let state = Arc::clone(&state);
                    async move {
                        if state.fetch_add(1, Ordering::SeqCst) == 0 {
                            (
                                reqwest::StatusCode::SERVICE_UNAVAILABLE,
                                [(header::CONTENT_TYPE, "text/plain")],
                                "temporary",
                            )
                        } else {
                            (
                                reqwest::StatusCode::OK,
                                [(header::CONTENT_TYPE, "text/calendar")],
                                "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n",
                            )
                        }
                    }
                }),
            )
            .route(
                "/forbidden",
                get({
                    let state = Arc::clone(&requests);
                    move || {
                        let state = Arc::clone(&state);
                        async move {
                            state.fetch_add(1, Ordering::SeqCst);
                            reqwest::StatusCode::FORBIDDEN
                        }
                    }
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .build()
            .unwrap();
        assert!(
            direct_calendar(&client, &format!("{base}/feeds"))
                .await
                .is_some()
        );
        assert_eq!(requests.load(Ordering::SeqCst), 2);
        assert!(
            direct_calendar(&client, &format!("{base}/forbidden"))
                .await
                .is_none()
        );
        assert_eq!(requests.load(Ordering::SeqCst), 3);
        server.abort();
    }

    #[test]
    fn only_transient_ics_http_statuses_retry() {
        for code in [429, 502, 503, 504] {
            assert!(retryable_ics_status(
                reqwest::StatusCode::from_u16(code).unwrap()
            ));
        }
        for code in [200, 301, 302, 401, 403, 404, 410, 422, 500] {
            assert!(!retryable_ics_status(
                reqwest::StatusCode::from_u16(code).unwrap()
            ));
        }
    }

    #[test]
    fn only_exact_official_group_urls_are_accepted() {
        let page = format!("{BASE}7/2129441724/");
        let export = format!("{page}?file=2129441724.ics");
        assert_eq!(export_url(&page), Some(export.clone()));
        assert_eq!(export_url(&export), Some(export));
        for bad in [
            "http://www.asu.ru/timetable/students/7/1/",
            "https://www.asu.ru.evil.invalid/timetable/students/7/1/",
            "https://www.asu.ru/timetable/students/7/1/?file=2.ics",
            "https://www.asu.ru/timetable/students/7/1/?redirect=x",
            "https://www.asu.ru/timetable/students/7/1/#x",
            "https://www.asu.ru/timetable/students/7/../",
        ] {
            assert!(export_url(bad).is_none());
        }
    }

    #[test]
    fn apify_outer_success_is_not_source_success() {
        let url = format!("{BASE}7/1/?file=1.ics");
        let mut data = json!({"fetch":{"httpStatusCode":200,"loadedUrl":url,
            "contentType":"text/calendar; charset=utf-8"},"text":"calendar"});
        assert_eq!(extract_apify(&data, &url).as_deref(), Some("calendar"));
        data["fetch"]["httpStatusCode"] = json!(404);
        assert!(extract_apify(&data, &url).is_none());
        data["fetch"]["httpStatusCode"] = json!(200);
        data["fetch"]["loadedUrl"] = json!("https://example.invalid");
        assert!(extract_apify(&data, &url).is_none());
        data["fetch"]["loadedUrl"] = json!(url);
        data["fetch"]["contentType"] = json!("text/html");
        assert!(extract_apify(&data, &url).is_none());
        assert!(preview_rows("404 Not Found", "QA", "2026-12-14").is_none());
    }
}
