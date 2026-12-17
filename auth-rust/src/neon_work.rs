//! Parameterized SQL-over-HTTPS for the private Neon QA boundary.
//! No caller-supplied SQL, DSN, role, host, user ID or session ID.
use super::{Response, error, projects, reply, unavailable};
use axum::http::HeaderValue;
use reqwest::{Client, Url, redirect::Policy};
use serde_json::{Value, json};
use std::time::Duration;
use uuid::Uuid;

const ROLE: &str = "brief_rust04a_runtime";
const DB: &str = "/brief_rust04a_qa";
const MAX_RESPONSE: usize = 512 * 1024;
const READ: &str = "select brief.neon_work_read($1::uuid,$2::uuid,$3::uuid,$4::text,$5::timestamptz,$6::timestamptz,$7::uuid,$8::integer)::text";
const WRITE: &str =
    "select brief.neon_work_write($1::uuid,$2::uuid,$3::uuid,$4::text,$5::jsonb)::text";
const EXTRA: &str =
    "select brief.neon_work_extra($1::uuid,$2::uuid,$3::uuid,$4::text,$5::jsonb)::text";
const TIMETABLE: &str =
    "select brief.neon_timetable($1::uuid,$2::uuid,$3::uuid,$4::text,$5::jsonb)::text";

#[derive(Clone)]
pub(super) struct WorkClient {
    client: Client,
    endpoint: Url,
    credential: HeaderValue,
    org: Uuid,
}

fn sql_endpoint(dsn: &str, auth: &Url) -> Result<Url, &'static str> {
    let url = Url::parse(dsn).map_err(|_| "invalid runtime DSN")?;
    let host = url.host_str().ok_or("missing runtime host")?;
    let auth_host = auth.host_str().ok_or("missing auth host")?;
    if !matches!(url.scheme(), "postgres" | "postgresql")
        || url.username() != ROLE
        || url.password().is_none_or(str::is_empty)
        || url.path() != DB
        || url.port().is_some_and(|p| p != 5432)
        || url.fragment().is_some()
        || !host.starts_with("ep-")
        || !host.ends_with(".aws.neon.tech")
        || auth_host.replacen(".neonauth.", ".", 1) != host
    {
        return Err("runtime must use dedicated non-owner Neon QA credentials");
    }
    let mut ssl = false;
    let mut binding = false;
    for (key, value) in url.query_pairs() {
        match (key.as_ref(), value.as_ref()) {
            ("sslmode", "require") if !ssl => ssl = true,
            ("channel_binding", "require") if !binding => binding = true,
            _ => return Err("invalid runtime DSN options"),
        }
    }
    if !ssl {
        return Err("runtime TLS required");
    }
    let (_, suffix) = host.split_once('.').ok_or("invalid runtime host")?;
    Url::parse(&format!("https://api.{suffix}/sql")).map_err(|_| "invalid SQL endpoint")
}

fn route(path: &str) -> Option<(&str, &'static str)> {
    let route = match path {
        "/api/access/context" => "calendar-context",
        "/api/access/members" => "announcement-recipients",
        _ => {
            let name = path.strip_prefix("/api/work/")?;
            if matches!(name, "calendar-context" | "announcement-recipients") {
                return None;
            }
            name
        }
    };
    match route {
        "calendar" | "timetable" | "events" | "announcements" => Some((route, READ)),
        "create-event"
        | "change-event"
        | "cancel-event"
        | "signup-event"
        | "withdraw-event"
        | "create-announcement"
        | "acknowledge-announcement" => Some((route, WRITE)),
        "calendar-context"
        | "announcement-recipients"
        | "event-detail"
        | "announcement-detail"
        | "export-event"
        | "event-participants"
        | "event-templates"
        | "save-event-template"
        | "archive-event-template"
        | "event-reminders"
        | "set-reminder-preference"
        | "acknowledge-reminder"
        | "get-timezone"
        | "set-timezone" => Some((route, EXTRA)),
        "import-timetable" | "preview-timetable" | "refresh-timetable" => Some((route, TIMETABLE)),
        _ => None,
    }
}

pub(super) fn supported(path: &str) -> bool {
    route(path).is_some()
}

fn query(path: &str, body: &Value, user: Uuid, session: Uuid, org: Uuid) -> Option<Value> {
    let (route, statement) = route(path)?;
    if body.get("orgId")?.as_str()? != org.to_string() || user.is_nil() || session.is_nil() {
        return None;
    }
    if matches!(route, "calendar-context" | "announcement-recipients") {
        let data = if route == "calendar-context" {
            json!({})
        } else {
            if body.get("state")?.as_str()? != "active" {
                return None;
            }
            let size = body.get("pageSize")?.as_u64()?;
            if !(1..=40).contains(&size) || !super::access::cursor(body) {
                return None;
            }
            json!({"page_size":size,"after_id":body["after"]})
        };
        let payload = serde_json::to_string(&data).ok()?;
        return Some(
            json!({"query":EXTRA,"params":[user.to_string(),session.to_string(),org.to_string(),route,payload]}),
        );
    }
    let (rpc, mut data) = projects::payload(path, body)?;
    if statement != READ {
        // Never allow the legacy unversioned signup/withdraw fallback.
        if matches!(route, "signup-event" | "withdraw-event") && rpc != "event_signup_versioned" {
            return None;
        }
        data.as_object_mut()?.remove("o");
        let payload = serde_json::to_string(&data).ok()?;
        let limit = if statement == TIMETABLE {
            64 * 1024
        } else {
            16 * 1024
        };
        if payload.len() > limit {
            return None;
        }
        Some(
            json!({"query":statement,"params":[user.to_string(),session.to_string(),org.to_string(),route,payload]}),
        )
    } else {
        Some(
            json!({"query":READ,"params":[user.to_string(),session.to_string(),org.to_string(),route,data["window_start"],data["window_end"],data["after_id"],data["page_size"].as_u64()?.to_string()]}),
        )
    }
}

fn source_query(user: Uuid, session: Uuid, org: Uuid, route: &str, data: &Value) -> Option<Value> {
    if user.is_nil()
        || session.is_nil()
        || org.is_nil()
        || !matches!(
            route,
            "authorize-source" | "review-timetable" | "refresh-source"
        )
    {
        return None;
    }
    let payload = serde_json::to_string(data).ok()?;
    if payload.len() > 64 * 1024 {
        return None;
    }
    Some(
        json!({"query":TIMETABLE,"params":[user.to_string(),session.to_string(),org.to_string(),route,payload]}),
    )
}

fn result(value: &Value) -> Option<Value> {
    if value.get("rowCount")?.as_u64()? != 1 {
        return None;
    }
    let rows = value.get("rows")?.as_array()?;
    if rows.len() != 1 {
        return None;
    }
    let row = rows.first()?.as_array()?;
    if row.len() != 1 {
        return None;
    }
    serde_json::from_str(row.first()?.as_str()?).ok()
}

fn denied(path: &str, status: u16, code: &str) -> Response {
    match code {
        "42501" => error(403, "operation_denied"),
        "40001"
            if matches!(
                path,
                "/api/work/create-event" | "/api/work/create-announcement"
            ) =>
        {
            error(409, "creation_conflict")
        }
        "40001" if path == "/api/work/import-timetable" => error(409, "timetable_changed"),
        "40001" => error(409, "stale_version"),
        "23514" if path == "/api/work/signup-event" => error(409, "event_full"),
        _ if status == 429 => error(429, "try_later"),
        _ if status >= 500 => unavailable(),
        _ => error(400, "operation_denied"),
    }
}

impl WorkClient {
    pub(super) fn new(dsn: &str, auth: &Url, org: &str) -> Result<Self, &'static str> {
        let endpoint = sql_endpoint(dsn, auth)?;
        let org = Uuid::parse_str(org).map_err(|_| "invalid QA organization")?;
        if org.is_nil() {
            return Err("invalid QA organization");
        }
        let mut credential = HeaderValue::from_str(dsn).map_err(|_| "invalid runtime DSN")?;
        credential.set_sensitive(true);
        let client = Client::builder()
            .https_only(true)
            .no_proxy()
            .redirect(Policy::none())
            .retry(reqwest::retry::never())
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_secs(8))
            .build()
            .map_err(|_| "runtime TLS configuration failed")?;
        Ok(Self {
            client,
            endpoint,
            credential,
            org,
        })
    }

    pub(super) fn org(&self) -> Uuid {
        self.org
    }

    pub(super) async fn handle(
        &self,
        path: &str,
        body: &Value,
        user: Uuid,
        session: Uuid,
    ) -> Response {
        if body.get("orgId").and_then(Value::as_str) != Some(self.org.to_string().as_str()) {
            return error(403, "organization_scope");
        }
        if matches!(
            path,
            "/api/work/preview-timetable" | "/api/work/refresh-timetable"
        ) {
            return self.source(path, body, user, session).await;
        }
        let Some(query) = query(path, body, user, session, self.org) else {
            return error(400, "invalid_payload");
        };
        match self.execute(path, &query).await {
            Ok(data) if path == "/api/work/export-event" => {
                match projects::calendar_export(&data) {
                    Some(export) => reply(200, json!({"result":export}), vec![]),
                    None => unavailable(),
                }
            }
            Ok(data) => reply(200, json!({"result":data}), vec![]),
            Err(response) => response,
        }
    }

    async fn execute(&self, path: &str, query: &Value) -> Result<Value, Response> {
        let mut response = match self
            .client
            .post(self.endpoint.clone())
            .header("Neon-Connection-String", self.credential.clone())
            .header("Neon-Raw-Text-Output", "true")
            .header("Neon-Array-Mode", "true")
            .json(&query)
            .send()
            .await
        {
            Ok(response) => response,
            Err(_) => return Err(unavailable()),
        };
        let status = response.status().as_u16();
        if response
            .content_length()
            .is_some_and(|n| n > MAX_RESPONSE as u64)
        {
            return Err(unavailable());
        }
        let mut bytes = Vec::new();
        loop {
            match response.chunk().await {
                Ok(Some(chunk)) if chunk.len() <= MAX_RESPONSE - bytes.len() => {
                    bytes.extend_from_slice(&chunk);
                }
                Ok(None) => break,
                _ => return Err(unavailable()),
            }
        }
        let Ok(value) = serde_json::from_slice::<Value>(&bytes) else {
            return Err(unavailable());
        };
        if !(200..300).contains(&status) {
            return Err(denied(path, status, value["code"].as_str().unwrap_or("")));
        }
        result(&value).ok_or_else(unavailable)
    }

    async fn source(&self, path: &str, body: &Value, user: Uuid, session: Uuid) -> Response {
        use projects::timetable_source as source;
        let refresh = path == "/api/work/refresh-timetable";
        let Some((url, group, week)) = source::neon_scope(body, refresh) else {
            return error(400, "invalid_payload");
        };
        let scope = json!({"g":group,"w":week});
        let Some(permission) = source_query(user, session, self.org, "authorize-source", &scope)
        else {
            return error(400, "invalid_payload");
        };
        match self.execute(path, &permission).await {
            Ok(Value::Bool(true)) => {}
            Ok(_) => return error(403, "operation_denied"),
            Err(response) => return response,
        }
        let data = match source::neon_direct_snapshot(&url, &group, &week).await {
            Ok(data) => data,
            Err(response) => return response,
        };
        let payload = json!({"g":group,"w":week,"entries":data["entries"],"s":url});
        let operation = if refresh {
            "refresh-source"
        } else {
            "review-timetable"
        };
        let Some(q) = source_query(user, session, self.org, operation, &payload) else {
            return error(400, "invalid_payload");
        };
        let result = match self.execute(path, &q).await {
            Ok(result) => result,
            Err(response) => return response,
        };
        if refresh {
            if !matches!(
                result["status"].as_str(),
                Some("requires_review" | "unchanged" | "updated")
            ) || result["retired"].as_u64() != Some(0)
                || result["activated"].as_u64().is_none()
            {
                return unavailable();
            }
            return reply(200, json!({"result":result}), vec![]);
        }
        match source::neon_review(data, &result) {
            Some(data) => reply(200, json!({"result":data}), vec![]),
            None => unavailable(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const AUTH: &str = concat!(
        "https://ep-example.neonauth.c-10.eu-central-1.aws.",
        "neon.tech/brief_rust04a_qa/auth/get-session"
    );
    fn dsn() -> Url {
        let mut u = Url::parse(concat!(
            "postgresql://ep-example.c-10.eu-central-1.aws.",
            "neon.tech/brief_rust04a_qa?sslmode=require"
        ))
        .unwrap();
        u.set_username(ROLE).unwrap();
        u.set_password(Some("synthetic-fixture")).unwrap();
        u
    }

    // Explicit, read-only smoke using the protected credentials of an empty,
    // isolated Neon QA project. Never run from ordinary CI or a public route.
    #[tokio::test]
    #[ignore = "requires dedicated Neon QA runtime credentials"]
    async fn live_neon_runtime_denies_unverified_session() {
        let dsn = std::env::var("BRIEF_NEON_LIVE_DSN").expect("QA runtime DSN required");
        let auth = std::env::var("BRIEF_NEON_LIVE_AUTH").expect("QA auth URL required");
        let auth = Url::parse(&auth).expect("invalid QA auth URL");
        let u = Uuid::from_u128(1);
        let s = Uuid::from_u128(2);
        let o = Uuid::from_u128(3);
        let client = WorkClient::new(&dsn, &auth, &o.to_string()).expect("invalid QA runtime");
        let identity = json!({"query":"select to_jsonb(current_user::text)::text","params":[]});
        let database =
            json!({"query":"select to_jsonb(current_database()::text)::text","params":[]});
        assert_eq!(
            client
                .execute("/api/work/announcements", &identity)
                .await
                .ok(),
            Some(json!(ROLE)),
            "live SQL role mismatch"
        );
        assert_eq!(
            client
                .execute("/api/work/announcements", &database)
                .await
                .ok(),
            Some(json!("brief_rust04a_qa")),
            "live SQL database mismatch"
        );
        let body = json!({"orgId":o.to_string()});
        let read = query("/api/work/announcements", &body, u, s, o).unwrap();
        let write = json!({"query":WRITE,"params":[u.to_string(),s.to_string(),o.to_string(),"create-announcement","{}"]});
        let extra = json!({"query":EXTRA,"params":[u.to_string(),s.to_string(),o.to_string(),"event-detail","{}"]});
        let source = source_query(
            u,
            s,
            o,
            "authorize-source",
            &json!({"g":"QA","w":"2026-12-14"}),
        )
        .unwrap();
        let direct = json!({"query":"select count(*)::text from brief.events","params":[]});
        for (path, request) in [
            ("/api/work/announcements", read),
            ("/api/work/create-announcement", write),
            ("/api/work/event-detail", extra),
            ("/api/work/preview-timetable", source),
            ("/api/work/events", direct),
        ] {
            let status = client
                .execute(path, &request)
                .await
                .err()
                .map(|response| response.status().as_u16());
            assert_eq!(status, Some(403), "live SQL permission boundary failed");
        }
    }

    #[test]
    fn only_dedicated_non_owner_connection() {
        let auth = Url::parse(AUTH).unwrap();
        let url = dsn();
        assert_eq!(
            sql_endpoint(url.as_str(), &auth).unwrap().as_str(),
            "https://api.c-10.eu-central-1.aws.neon.tech/sql"
        );
        let mut owner = url.clone();
        owner.set_username("brief_qa_owner").unwrap();
        assert!(sql_endpoint(owner.as_str(), &auth).is_err());
        let mut wrong = url.clone();
        wrong.set_path("/brief_qa");
        assert!(sql_endpoint(wrong.as_str(), &auth).is_err());
        let mut wrong_host = url.clone();
        wrong_host.set_host(Some("other.invalid")).unwrap();
        assert!(sql_endpoint(wrong_host.as_str(), &auth).is_err());
        let mut options = url.clone();
        options.set_query(Some("sslmode=require&options=untrusted"));
        assert!(sql_endpoint(options.as_str(), &auth).is_err());
    }

    #[test]
    fn fixed_query_parameters_and_version_guard() {
        let u = Uuid::from_u128(1);
        let s = Uuid::from_u128(2);
        let o = Uuid::from_u128(3);
        let body = json!({"orgId":o.to_string(),"userId":"forged","sessionId":"forged"});
        let read = query("/api/work/announcements", &body, u, s, o).unwrap();
        assert_eq!(read["query"], READ);
        assert_eq!(read["params"][0], u.to_string());
        assert_eq!(read["params"][1], s.to_string());
        assert!(read["params"][4].is_null());
        assert!(query("/api/work/projects", &body, u, s, o).is_none());
        assert!(query("/api/work/announcements", &body, u, s, u).is_none());
        let mut signup = json!({"orgId":o.to_string(),"eventId":u.to_string()});
        assert!(query("/api/work/signup-event", &signup, u, s, o).is_none());
        signup["version"] = json!(1);
        let write = query("/api/work/signup-event", &signup, u, s, o).unwrap();
        assert_eq!(write["query"], WRITE);
        let payload: Value = serde_json::from_str(write["params"][4].as_str().unwrap()).unwrap();
        assert_eq!(payload["expected"], 1);
        assert!(payload.get("o").is_none());
    }

    #[test]
    fn calendar_browser_context_and_minimal_recipient_query() {
        let u = Uuid::from_u128(1);
        let s = Uuid::from_u128(2);
        let o = Uuid::from_u128(3);
        let mut body = json!({"orgId":o.to_string(),"state":"active","pageSize":40});
        let context = query("/api/access/context", &body, u, s, o).unwrap();
        assert_eq!(context["params"][3], "calendar-context");
        let recipients = query("/api/access/members", &body, u, s, o).unwrap();
        assert_eq!(recipients["params"][3], "announcement-recipients");
        assert_eq!(recipients["query"], EXTRA);
        body["pageSize"] = json!(41);
        assert!(query("/api/access/members", &body, u, s, o).is_none());
        body["pageSize"] = json!(40);
        body["state"] = json!("pending");
        assert!(query("/api/access/members", &body, u, s, o).is_none());
        assert!(!supported("/api/access/register"));
        assert!(!supported("/api/work/calendar-context"));
    }

    #[test]
    fn extra_routes_use_private_parameterized_query() {
        let u = Uuid::from_u128(1);
        let s = Uuid::from_u128(2);
        let o = Uuid::from_u128(3);
        let body = json!({"orgId":o.to_string(),"eventId":u.to_string(),"sessionId":"forged"});
        for path in [
            "/api/work/event-detail",
            "/api/work/export-event",
            "/api/work/event-participants",
        ] {
            let q = query(path, &body, u, s, o).unwrap();
            assert_eq!(q["query"], EXTRA);
            assert_eq!(q["params"][1], s.to_string());
            let payload: Value = serde_json::from_str(q["params"][4].as_str().unwrap()).unwrap();
            assert_eq!(payload["e"], u.to_string());
            assert!(payload.get("sessionId").is_none());
        }
        assert!(query("/api/work/set-timezone", &body, u, s, o).is_none());
        assert!(supported("/api/work/preview-timetable"));
    }

    #[test]
    fn timetable_import_uses_validated_parameters() {
        let u = Uuid::from_u128(1);
        let s = Uuid::from_u128(2);
        let o = Uuid::from_u128(3);
        let mut body = json!({"orgId":o.to_string(),"group":"QA","week":"2026-12-14",
            "entries":[{"day":1,"start":"09:00","end":"10:00","title":"QA lesson","location":"QA room"}],
            "confirmed":true,"expectedRevision":"a".repeat(64)});
        let q = query("/api/work/import-timetable", &body, u, s, o).unwrap();
        assert_eq!(q["query"], TIMETABLE);
        let payload: Value = serde_json::from_str(q["params"][4].as_str().unwrap()).unwrap();
        assert_eq!(payload["expected"], "a".repeat(64));
        assert!(payload.get("o").is_none());
        body["confirmed"] = json!(false);
        assert!(query("/api/work/import-timetable", &body, u, s, o).is_none());
    }

    #[test]
    fn raw_result_shape_and_errors() {
        assert_eq!(
            result(&json!({"rowCount":1,"rows":[["[]"]]})),
            Some(json!([]))
        );
        assert!(result(&json!({"rowCount":0,"rows":[]})).is_none());
        assert!(result(&json!({"rowCount":1,"rows":[["[]","extra"]]})).is_none());
        assert!(result(&json!({"rowCount":1,"rows":[[{}]]})).is_none());
        assert_eq!(denied("/api/work/signup-event", 400, "40001").status(), 409);
        assert_eq!(
            denied("/api/work/announcements", 400, "42501").status(),
            403
        );
    }
}
