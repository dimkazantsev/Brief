//! Access RPC adapter: the database remains the authority for roles and permissions.
//! Only explicit routes, typed payloads, verified identities, and configured organization.
use super::{Provider, Response, error, field, reply, unavailable};
use qrcode::{Color, EcLevel, QrCode};
use serde_json::{Value, json};
use std::fmt::Write;
use uuid::Uuid;

const PREFIX: &str = "/api/access/";
const ROUTES: &[&str] = &[
    "context",
    "members",
    "invites",
    "revoke-invite",
    "register",
    "invite",
    "approve",
    "appoint-moderator",
    "appoint-leader",
    "restrict",
];

pub(super) fn known_route(path: &str) -> bool {
    path.strip_prefix(PREFIX)
        .is_some_and(|route| ROUTES.contains(&route))
}
pub(super) fn uuid(value: &str) -> bool {
    value.len() == 36
        && Uuid::parse_str(value)
            .is_ok_and(|id| id.hyphenated().to_string().eq_ignore_ascii_case(value))
}
pub(super) fn optional(body: &Value, key: &str) -> bool {
    body.get(key).is_none_or(Value::is_null)
}
pub(super) fn text(value: &str, min: usize, max: usize) -> bool {
    (min..=max).contains(&value.trim().chars().count())
}
fn invite_token(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
pub(super) fn page(body: &Value) -> Option<u64> {
    match body.get("pageSize") {
        None => Some(40),
        Some(v) => v.as_u64().filter(|n| (1..=100).contains(n)),
    }
}
pub(super) fn cursor(body: &Value) -> bool {
    optional(body, "after") || uuid(field(body, "after"))
}
fn valid_state(value: &str) -> bool {
    matches!(value, "pending" | "active" | "suspended" | "graduated")
}

fn payload(path: &str, body: &Value, email: &str) -> Option<(&'static str, Value)> {
    let org = field(body, "orgId");
    let user = field(body, "userId");
    let direction = field(body, "directionId");
    let state = field(body, "state");
    let role = field(body, "role");
    let invite = field(body, "inviteId");
    if !uuid(org) {
        return None;
    }
    Some(match path.strip_prefix(PREFIX)? {
        "context" => ("access_context", json!({"o":org})),
        "members" if cursor(body) && (optional(body, "state") || valid_state(state)) => (
            "member_directory",
            json!({"o":org,"wanted":body["state"],"after_user":body["after"],"page_size":page(body)?}),
        ),
        "invites" if cursor(body) => (
            "invite_directory",
            json!({"o":org,"after_id":body["after"],"page_size":page(body)?}),
        ),
        "revoke-invite" if uuid(invite) => ("revoke_invite", json!({"o":org,"i":invite})),
        "register"
            if text(field(body, "name"), 2, 150)
                && text(field(body, "phone"), 5, 32)
                && (optional(body, "course")
                    || body["course"]
                        .as_u64()
                        .is_some_and(|n| (1..=10).contains(&n)))
                && (optional(body, "group") || text(field(body, "group"), 1, 60))
                && (optional(body, "invite") || invite_token(field(body, "invite"))) =>
        {
            (
                "register_member",
                json!({"o":org,"n":field(body,"name").trim(),"c":body["course"],
                "g":body["group"],"p":field(body,"phone").trim(),"e":email,"tok":body["invite"]}),
            )
        }
        "invite" if matches!(role, "student" | "external") => {
            ("issue_invite", json!({"o":org,"wanted":role}))
        }
        "approve" if uuid(user) => ("approve_member", json!({"o":org,"u":user})),
        "appoint-moderator" if uuid(user) => ("appoint_moderator", json!({"o":org,"u":user})),
        "appoint-leader" if uuid(user) && uuid(direction) => {
            ("appoint_leader", json!({"o":org,"u":user,"d":direction}))
        }
        "restrict" if uuid(user) && matches!(state, "suspended" | "graduated") => (
            "restrict_member",
            json!({"o":org,"u":user,"new_state":state}),
        ),
        _ => return None,
    })
}

fn invitation(origin: &str, token: &str) -> Option<Value> {
    if !invite_token(token) {
        return None;
    }
    let mut url = super::Url::parse(origin)
        .ok()?
        .join("/registration.html")
        .ok()?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    url.set_fragment(Some(&format!("invite={token}")));
    let link = url.as_str();
    if link.len() > 512 || !link.bytes().all(|b| (32..=126).contains(&b)) {
        return None;
    }
    let qr = QrCode::with_error_correction_level(link.as_bytes(), EcLevel::M).ok()?;
    let n = qr.width();
    let mut path = String::new();
    for y in 0..n {
        for x in 0..n {
            if qr[(x, y)] == Color::Dark {
                write!(&mut path, "M{} {}h1v1h-1z", x + 4, y + 4).ok()?;
            }
        }
    }
    let size = n + 8;
    let svg = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path fill="black" d="{path}"/></svg>"#
    );
    Some(json!({"link":link,"qr":svg}))
}

pub(super) async fn handle(
    provider: &Provider,
    path: &str,
    body: &Value,
    token: Option<&str>,
) -> Response {
    let Some(token) = token else {
        return error(401, "session_required");
    };
    let user = match provider.identity(token).await {
        Ok(Some(user)) => user,
        Ok(None) => return error(401, "session_required"),
        Err(_) => return unavailable(),
    };
    if field(body, "orgId") != provider.org.to_string() {
        return error(403, "organization_scope");
    }
    if matches!(
        path,
        "/api/work/preview-timetable" | "/api/work/refresh-timetable"
    ) {
        return super::projects::timetable_source::preview(
            provider,
            body,
            token,
            path == "/api/work/refresh-timetable",
        )
        .await;
    }
    let mapped = if super::projects::known_route(path) {
        super::projects::payload(path, body)
    } else {
        payload(path, body, field(&user, "email"))
    };
    let Some((rpc, data)) = mapped else {
        return error(400, "invalid_payload");
    };
    // RPC names come only from the fixed map, not arbitrary request parameters.
    let r = match provider
        .post(&format!("/rest/v1/rpc/{rpc}"), data, Some(token))
        .await
    {
        Ok(r) => r,
        Err(_) => return unavailable(),
    };
    if !r.ok() {
        if matches!(
            rpc,
            "create_project_replay"
                | "create_task_replay"
                | "publish_calendar_event_v3"
                | "publish_announcement_v3"
        ) && field(&r.body, "code") == "40001"
        {
            return error(409, "creation_conflict");
        }
        if rpc == "import_group_timetable_reviewed" && field(&r.body, "code") == "40001" {
            return error(409, "timetable_changed");
        }
        if matches!(rpc, "signup_calendar_event" | "event_signup_versioned")
            && field(&r.body, "code") == "23514"
        {
            return error(409, "event_full");
        }
        if matches!(
            rpc,
            "task_action"
                | "submit_result"
                | "change_calendar_event"
                | "cancel_calendar_event"
                | "save_event_template"
                | "acknowledge_event_reminder"
                | "event_signup_versioned"
        ) && field(&r.body, "code") == "40001"
        {
            return error(409, "stale_version");
        }
        let status = if r.status == 401 {
            401
        } else if r.status == 403 || field(&r.body, "code") == "42501" {
            403
        } else if r.status == 429 {
            429
        } else if r.status >= 500 {
            return unavailable();
        } else {
            400
        };
        return error(status, "operation_denied");
    }
    if rpc == "issue_invite" {
        return match invitation(&provider.origin, r.body.as_str().unwrap_or("")) {
            Some(data) => reply(200, data, vec![]),
            None => unavailable(),
        };
    }
    let mut result = r.body;
    if rpc == "calendar_export_event" {
        let Some(export) = super::projects::calendar_export(&result) else {
            return unavailable();
        };
        result = export;
    }
    if matches!(rpc, "project_summary_page" | "project_summary_page_v2")
        && super::projects::project_progress(&mut result).is_none()
    {
        return unavailable();
    }
    reply(200, json!({"result":result}), vec![])
}

#[cfg(test)]
mod tests {
    use super::*;
    const ORG: &str = "20000000-0000-0000-0000-000000000001";
    const USER: &str = "10000000-0000-0000-0000-000000000001";
    #[test]
    fn all_ten_routes_map_to_fixed_rpcs() {
        let cases = [
            ("context", "access_context"),
            ("members", "member_directory"),
            ("invites", "invite_directory"),
            ("revoke-invite", "revoke_invite"),
            ("register", "register_member"),
            ("invite", "issue_invite"),
            ("approve", "approve_member"),
            ("appoint-moderator", "appoint_moderator"),
            ("appoint-leader", "appoint_leader"),
            ("restrict", "restrict_member"),
        ];
        let body = json!({"orgId":ORG,"userId":USER,"directionId":USER,"inviteId":USER,
            "name":"QA Student","phone":"00000","course":1,"group":"QA","role":"student","state":"suspended"});
        for (route, rpc) in cases {
            let path = format!("{PREFIX}{route}");
            assert!(known_route(&path));
            assert_eq!(
                payload(&path, &body, "verified@example.invalid").unwrap().0,
                rpc
            );
        }
        assert!(!known_route("/api/access/arbitrary"));
        assert!(!known_route("/api/access/context/"));
    }
    #[test]
    fn registration_does_not_trust_email_or_role() {
        let body = json!({"orgId":ORG,"name":" QA Student ","phone":"00000","course":1,
            "group":"QA","email":"spoof@example.invalid","role":"owner"});
        let (_, data) = payload("/api/access/register", &body, "verified@example.invalid").unwrap();
        assert_eq!(data["e"], "verified@example.invalid");
        assert_eq!(data["n"], "QA Student");
        assert!(data.get("role").is_none());
        assert!(data["tok"].is_null());
    }
    #[test]
    fn malformed_values_are_rejected() {
        for page in [json!(0), json!(101), json!(1.5), json!("40"), Value::Null] {
            assert!(
                payload(
                    "/api/access/members",
                    &json!({"orgId":ORG,"pageSize":page}),
                    ""
                )
                .is_none()
            );
        }
        assert!(
            payload(
                "/api/access/members",
                &json!({"orgId":ORG,"after":"invalid"}),
                ""
            )
            .is_none()
        );
        assert!(
            payload(
                "/api/access/members",
                &json!({"orgId":ORG,"state":"owner"}),
                ""
            )
            .is_none()
        );
        assert!(
            payload(
                "/api/access/invite",
                &json!({"orgId":ORG,"role":"owner"}),
                ""
            )
            .is_none()
        );
        assert!(
            payload(
                "/api/access/appoint-leader",
                &json!({"orgId":ORG,"userId":USER}),
                ""
            )
            .is_none()
        );
        assert!(
            payload(
                "/api/access/restrict",
                &json!({"orgId":ORG,"userId":USER,"state":"active"}),
                ""
            )
            .is_none()
        );
        assert!(payload("/api/access/context", &json!({"orgId":"invalid"}), "").is_none());
    }
    #[test]
    fn pagination_and_invitation_shape() {
        let (_, data) = payload(
            "/api/access/invites",
            &json!({"orgId":ORG,"after":USER,"pageSize":1}),
            "",
        )
        .unwrap();
        assert_eq!(data["page_size"], 1);
        assert_eq!(data["after_id"], USER);
        let (_, data) = payload("/api/access/members", &json!({"orgId":ORG}), "").unwrap();
        assert_eq!(data["page_size"], 40);
        let token = "a".repeat(64);
        let result = invitation("https://127.0.0.1:8443", &token).unwrap();
        assert_eq!(
            result["link"],
            format!("https://127.0.0.1:8443/registration.html#invite={token}")
        );
        let svg = result["qr"].as_str().unwrap();
        assert!(svg.starts_with("<svg xmlns="));
        assert!(svg.contains("shape-rendering=\"crispEdges\""));
        assert!(svg.contains("<path fill=\"black\" d=\"M4 4h1v1h-1z"));
        assert!(!svg.contains(&token));
        assert!(invitation("http://127.0.0.1:8443", &token).is_none());
        assert!(invitation("https://127.0.0.1:8443", "invalid").is_none());
    }
}
