//! Synthetic-only notification transport. No external addresses or account tokens
//! are sent to the receiver. Production needs an approved provider and consent.
use crate::{Provider, field, projects::timetable_source::sync_token};
use serde_json::{Value, json};
use std::{env, path::PathBuf, time::Duration};

fn valid_key(key: &str) -> bool {
    key.len() == 64
        && key
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

async fn deliver(provider: &Provider, token: &str) {
    if !matches!(provider.identity(token).await, Ok(Some(_))) {
        return;
    }
    let Ok(claim) = provider
        .post(
            "/rest/v1/rpc/claim_event_delivery",
            json!({"o":provider.org.to_string()}),
            Some(token),
        )
        .await
    else {
        return;
    };
    let key = field(&claim.body, "key");
    let title = field(&claim.body, "title");
    let start = field(&claim.body, "starts_at");
    if !claim.ok()
        || !valid_key(key)
        || !(2..=150).contains(&title.chars().count())
        || start.is_empty()
        || start.len() > 40
    {
        return;
    }
    let Ok(url) = provider.url.join("/qa/reminder-delivery") else {
        return;
    };
    // The fixed loopback TLS sink must deduplicate by the stable idempotency key.
    let response = provider
        .client
        .post(url)
        .header("Idempotency-Key", key)
        .json(&json!({"title":title,"starts_at":start}))
        .send()
        .await;
    if !response.is_ok_and(|r| r.status() == reqwest::StatusCode::NO_CONTENT) {
        return;
    }
    let _ = provider
        .post(
            "/rest/v1/rpc/complete_event_delivery",
            json!({"o":provider.org.to_string(),"k":key}),
            Some(token),
        )
        .await;
}

pub(crate) fn start(provider: &Provider) -> Option<tokio::task::JoinHandle<()>> {
    if env::var("BRIEF_AUTH_MODE").as_deref() != Ok("integration")
        || env::var("BRIEF_SYNTHETIC_ONLY").as_deref() != Ok("true")
        || env::var_os("VERCEL").is_some()
        || provider.url.host_str() != Some("127.0.0.1")
        || env::var("BRIEF_REMINDER_DELIVERY").as_deref() != Ok("synthetic")
    {
        return None;
    }
    let path = PathBuf::from(env::var_os("BRIEF_REMINDER_TOKEN_FILE")?);
    let interval = match env::var("BRIEF_REMINDER_TEST_SECONDS") {
        Ok(value) => Duration::from_secs(value.parse::<u64>().ok()?.clamp(1, 60)),
        Err(_) => Duration::from_secs(60),
    };
    let provider = provider.clone();
    Some(tokio::spawn(async move {
        let mut ticks = tokio::time::interval(interval);
        ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            ticks.tick().await;
            if let Some(token) = sync_token(&path) {
                deliver(&provider, &token).await;
            }
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delivery_key_is_bounded_hex() {
        assert!(valid_key(&"a1".repeat(32)));
        assert!(!valid_key(&"A1".repeat(32)));
        assert!(!valid_key(&"a".repeat(63)));
        assert!(!valid_key(&"a".repeat(65)));
    }
}
