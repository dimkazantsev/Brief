//! On-demand, read-only official timetable acquisition. No student credentials,
//! no arbitrary hosts, no database writes, no background polling or paid retries.
use super::timetable_parser::{parse_asu_ics, week_ordinal};
use crate::{Provider, Response, error, field, reply, unavailable};
use reqwest::{Client, Response as HttpResponse, header, redirect::Policy};
use serde_json::{Value, json};
use std::{env, time::Duration};
use tokio::sync::Semaphore;

const BASE: &str = "https://www.asu.ru/timetable/students/";
const MAX_ICS: usize = 48 * 1024;
const MAX_JSON: usize = 256 * 1024;
static FETCH_PERMIT: Semaphore = Semaphore::const_new(1);

fn digits(value: &str, max: usize) -> bool {
    !value.is_empty()
        && value.len() <= max
        && !value.starts_with('0')
        && value.bytes().all(|b| b.is_ascii_digit())
}

// Accept exactly an official group page or its observed iCal export URL.
// Construct a fresh URL; never follow a caller-provided redirect or query.
fn export_url(source: &str) -> Option<String> {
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
        let response = client
            .get(url)
            .header(header::ACCEPT, "text/calendar")
            .send()
            .await
            .ok()?;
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

pub(crate) async fn preview(provider: &Provider, body: &Value, token: &str) -> Response {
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
    if !matches!(mode.as_str(), "direct" | "apify") {
        return error(503, "timetable_source_disabled");
    }
    let Ok(_permit) = FETCH_PERMIT.try_acquire() else {
        return error(429, "try_later");
    };
    let Some(raw) = load(&url, &mode).await else {
        return error(502, "timetable_source_unavailable");
    };
    let Some(data) = preview_rows(&raw, group, week) else {
        return error(422, "timetable_source_invalid");
    };
    reply(200, json!({"result":data}), vec![])
}

#[cfg(test)]
mod tests {
    use super::*;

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
