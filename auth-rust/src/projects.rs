//! Project/task RPCs. The caller's verified token is forwarded, never a privileged role.
//! PostgreSQL owns all permissions, row locks, versions and transitions.
use super::{
    access::{cursor, optional, text, uuid},
    field,
};
use serde_json::{Value, json};
use std::collections::HashSet;
mod timetable_parser;
pub(super) mod timetable_source;

const PREFIX: &str = "/api/work/";
const ROUTES: &[&str] = &[
    "projects",
    "project-detail",
    "task-detail",
    "tasks",
    "create-project",
    "create-task",
    "task-action",
    "history",
    "candidates",
    "managed-projects",
    "submit-result",
    "results",
    "calendar",
    "timetable",
    "import-timetable",
    "preview-timetable",
    "refresh-timetable",
    "get-timezone",
    "set-timezone",
    "events",
    "event-detail",
    "export-event",
    "announcement-detail",
    "event-reminders",
    "set-reminder-preference",
    "acknowledge-reminder",
    "create-event",
    "event-templates",
    "save-event-template",
    "archive-event-template",
    "signup-event",
    "withdraw-event",
    "event-participants",
    "change-event",
    "cancel-event",
    "announcements",
    "create-announcement",
    "acknowledge-announcement",
];

pub(super) fn known_route(path: &str) -> bool {
    path.strip_prefix(PREFIX)
        .is_some_and(|route| ROUTES.contains(&route))
}

// The task page contains descriptions and up to 30 assignees per row. Bound
// response memory independently of project pages. Clients use keyset cursors.
fn task_page_size(body: &Value) -> Option<u64> {
    match body.get("pageSize") {
        None => Some(10),
        Some(v) => v.as_u64().filter(|n| (1..=20).contains(n)),
    }
}
fn bounded_page(body: &Value, max: u64) -> Option<u64> {
    match body.get("pageSize") {
        None => Some(max),
        Some(v) => v.as_u64().filter(|n| (1..=max).contains(n)),
    }
}
fn due_date(body: &Value) -> bool {
    if optional(body, "due") {
        return true;
    }
    utc_timestamp(field(body, "due"))
}
fn utc_timestamp(value: &str) -> bool {
    let b = value.as_bytes();
    if b.len() != 20 {
        return false;
    }
    b.iter().enumerate().all(|(i, c)| match i {
        4 | 7 => *c == b'-',
        10 => *c == b'T',
        13 | 16 => *c == b':',
        19 => *c == b'Z',
        _ => c.is_ascii_digit(),
    })
    // Actual calendar validity is checked by PostgreSQL's timestamptz parser.
}
fn assignees(body: &Value) -> bool {
    let Some(ids) = body.get("assignees").and_then(Value::as_array) else {
        return false;
    };
    if !(1..=30).contains(&ids.len()) {
        return false;
    }
    let mut seen = HashSet::with_capacity(ids.len());
    ids.iter().all(|v| {
        v.as_str()
            .is_some_and(|id| uuid(id) && seen.insert(id.to_ascii_lowercase()))
    })
}
fn reason_ok(body: &Value, required: bool) -> bool {
    if optional(body, "reason") {
        return !required;
    }
    body["reason"]
        .as_str()
        .is_some_and(|s| s.chars().count() <= 1000 && (!required || !s.trim().is_empty()))
}
fn version(body: &Value, key: &str) -> Option<u64> {
    body.get(key)?
        .as_u64()
        .filter(|n| (1..=9_007_199_254_740_991).contains(n))
}
fn safe_link(value: &str) -> bool {
    if value.len() > 1000
        || !value.starts_with("https://")
        || !value.bytes().all(|b| (33..=126).contains(&b) && b != b'\\')
    {
        return false;
    }
    let Ok(url) = super::Url::parse(value) else {
        return false;
    };
    let authority = value[8..].split(['/', '?', '#']).next().unwrap_or("");
    let host = authority.strip_suffix(":443").unwrap_or(authority);
    !host.is_empty()
        && host.as_bytes()[0].is_ascii_alphanumeric()
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
        && url.scheme() == "https"
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.port_or_known_default() == Some(443)
}
fn result_fields(body: &Value) -> Option<(&str, &Vec<Value>)> {
    let result = body.get("result")?.as_str()?;
    let links = body.get("links")?.as_array()?;
    if result.chars().count() > 2000 || links.len() > 3 {
        return None;
    }
    let mut seen = HashSet::new();
    if !links.iter().all(|v| {
        v.as_str()
            .is_some_and(|link| safe_link(link) && seen.insert(link))
    }) {
        return None;
    }
    Some((result.trim(), links))
}
pub(super) fn payload(path: &str, body: &Value) -> Option<(&'static str, Value)> {
    let org = field(body, "orgId");
    let project = field(body, "projectId");
    let task = field(body, "taskId");
    let direction = field(body, "directionId");
    let title = field(body, "title").trim();
    let action = field(body, "action");
    if !uuid(org) {
        return None;
    }
    Some(match path.strip_prefix(PREFIX)? {
        "projects" if cursor(body) && (optional(body, "directionId") || uuid(direction)) => (
            "project_summary_page_v2",
            json!({"o":org,"after_id":body["after"],"page_size":bounded_page(body,40)?,"d":body["directionId"]}),
        ),
        "project-detail" if uuid(project) => (
            "project_summary_page_v2",
            json!({"o":org,"page_size":1,"project_id_filter":project}),
        ),
        "task-detail" if uuid(task) => (
            "filtered_task_page_v2",
            json!({"o":org,"page_size":1,"task_id_filter":task}),
        ),
        "event-reminders" if cursor(body) => (
            "event_reminder_page",
            json!({"o":org,"after_id":body["after"],"page_size":bounded_page(body,20)?}),
        ),
        "set-reminder-preference" => {
            let minutes = body.get("minutes")?.as_u64()?;
            if !matches!(minutes, 0 | 15 | 60 | 1440) {
                return None;
            }
            (
                "set_event_reminder_preference",
                json!({"o":org,"minutes":minutes}),
            )
        }
        "acknowledge-reminder" if uuid(field(body, "eventId")) => (
            "acknowledge_event_reminder",
            json!({"o":org,"e":field(body,"eventId"),"expected":version(body,"version")?}),
        ),
        "get-timezone" => ("get_user_timezone", json!({"o":org})),
        "set-timezone" => {
            let zone = body.get("zone")?;
            if !zone.is_null() {
                let s = zone.as_str()?;
                if s.is_empty()
                    || s.len() > 100
                    || !s.bytes().all(|c| {
                        c.is_ascii_alphanumeric() || matches!(c, b'/' | b'_' | b'+' | b'-')
                    })
                {
                    return None;
                }
            }
            ("set_user_timezone", json!({"o":org,"z":zone}))
        }
        "calendar" if cursor(body) => {
            let start = field(body, "start");
            let end = field(body, "end");
            if !utc_timestamp(start) || !utc_timestamp(end) || start >= end {
                return None;
            }
            (
                "calendar_task_page",
                json!({"o":org,"window_start":start,"window_end":end,"after_id":body["after"],"page_size":task_page_size(body)?}),
            )
        }
        "timetable" if cursor(body) => {
            let start = field(body, "start");
            let end = field(body, "end");
            if !utc_timestamp(start) || !utc_timestamp(end) || start >= end {
                return None;
            }
            (
                "group_timetable_page",
                json!({"o":org,"window_start":start,"window_end":end,"after_id":body["after"],"page_size":bounded_page(body,20)?}),
            )
        }
        "import-timetable" => {
            let group = field(body, "group").trim();
            let week = field(body, "week");
            let parsed;
            let entries = if let Some(raw) = body.get("table") {
                if body.get("entries").is_some()
                    || body.get("confirmed") != Some(&Value::Bool(true))
                {
                    return None;
                }
                let raw = raw.as_str()?;
                parsed = if raw.starts_with("BEGIN:VCALENDAR") {
                    timetable_parser::parse_asu_ics(raw, group, week)?
                } else {
                    timetable_parser::parse(raw)?
                };
                &parsed
            } else {
                body.get("entries")?.as_array()?
            };
            if !text(group, 1, 80)
                || !utc_timestamp(&format!("{week}T00:00:00Z"))
                || !(1..=40).contains(&entries.len())
            {
                return None;
            }
            for row in entries {
                let day = row.get("day")?.as_u64()?;
                let start = field(row, "start");
                let end = field(row, "end");
                let location = row.get("location")?.as_str()?;
                if !(1..=7).contains(&day)
                    || !utc_timestamp(&format!("2000-01-01T{start}:00Z"))
                    || !utc_timestamp(&format!("2000-01-01T{end}:00Z"))
                    || start >= end
                    || !text(field(row, "title").trim(), 2, 150)
                    || location.chars().count() > 150
                {
                    return None;
                }
            }
            let source = match body.get("source") {
                Some(v) => Some(timetable_source::export_url(v.as_str()?)?),
                None => None,
            };
            if let Some(expected) = body.get("expectedRevision") {
                let expected = expected.as_str()?;
                if expected.len() != 64
                    || !expected
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                    || body.get("confirmed") != Some(&Value::Bool(true))
                {
                    return None;
                }
                (
                    "import_group_timetable_tracked",
                    json!({"o":org,"g":group,"w":week,"entries":entries,"expected":expected,"s":source}),
                )
            } else {
                (
                    "import_group_timetable_tracked",
                    json!({"o":org,"g":group,"w":week,"entries":entries,"expected":null,"s":source}),
                )
            }
        }
        "events" if cursor(body) => {
            let start = field(body, "start");
            let end = field(body, "end");
            if !utc_timestamp(start) || !utc_timestamp(end) || start >= end {
                return None;
            }
            (
                "published_event_page_v3",
                json!({"o":org,"window_start":start,"window_end":end,"after_id":body["after"],"page_size":bounded_page(body,20)?}),
            )
        }
        "export-event" if uuid(field(body, "eventId")) => (
            "calendar_export_event",
            json!({"o":org,"e":field(body,"eventId")}),
        ),
        "event-detail" if uuid(field(body, "eventId")) => (
            "calendar_event_detail",
            json!({"o":org,"e":field(body,"eventId")}),
        ),
        "announcement-detail" if uuid(field(body, "announcementId")) => (
            "announcement_detail",
            json!({"o":org,"a_id":field(body,"announcementId")}),
        ),
        "announcements" if cursor(body) => (
            "announcement_page",
            json!({"o":org,"after_id":body["after"],"page_size":bounded_page(body,20)?}),
        ),
        "create-announcement" if uuid(field(body, "announcementId")) && text(title, 2, 180) => {
            let description = body.get("description")?.as_str()?.trim();
            if !text(description, 1, 2000) {
                return None;
            }
            let recipients = &body["recipients"];
            if !recipients.is_null() {
                let ids = recipients.as_array()?;
                let mut seen = HashSet::with_capacity(ids.len());
                if !(1..=30).contains(&ids.len())
                    || !ids.iter().all(|v| {
                        v.as_str()
                            .is_some_and(|id| uuid(id) && seen.insert(id.to_ascii_lowercase()))
                    })
                {
                    return None;
                }
            }
            (
                "publish_announcement_v3",
                json!({"o":org,"a":field(body,"announcementId"),"n":title,"descr":description,"recipients":recipients}),
            )
        }
        "acknowledge-announcement" if uuid(field(body, "announcementId")) => (
            "acknowledge_announcement",
            json!({"o":org,"a":field(body,"announcementId")}),
        ),
        "withdraw-event" if uuid(field(body, "eventId")) && body.get("version").is_some() => (
            "event_signup_versioned",
            json!({"o":org,"e":field(body,"eventId"),"expected":version(body,"version")?,"withdraw":true}),
        ),
        "withdraw-event" if uuid(field(body, "eventId")) => (
            "withdraw_calendar_signup",
            json!({"o":org,"e":field(body,"eventId")}),
        ),
        "event-participants" if uuid(field(body, "eventId")) && cursor(body) => (
            "event_participant_page",
            json!({"o":org,"e":field(body,"eventId"),"after_id":body["after"],"page_size":bounded_page(body,20)?}),
        ),
        "signup-event" if uuid(field(body, "eventId")) && body.get("version").is_some() => (
            "event_signup_versioned",
            json!({"o":org,"e":field(body,"eventId"),"expected":version(body,"version")?,"withdraw":false}),
        ),
        "signup-event" if uuid(field(body, "eventId")) => (
            "signup_calendar_event",
            json!({"o":org,"e":field(body,"eventId")}),
        ),
        "event-templates" if cursor(body) => (
            "event_template_page",
            json!({"o":org,"after_id":body["after"],"page_size":bounded_page(body,20)?}),
        ),
        "archive-event-template" if uuid(field(body, "templateId")) => (
            "archive_event_template",
            json!({"o":org,"t":field(body,"templateId")}),
        ),
        "save-event-template" if uuid(field(body, "templateId")) && text(title, 2, 150) => {
            let kind = field(body, "kind");
            let description = body.get("description")?.as_str()?;
            let location = body.get("location")?.as_str()?;
            let minutes = body.get("durationMinutes")?.as_u64()?;
            let capacity = match body.get("capacity") {
                None | Some(Value::Null) => None,
                Some(v) => Some(v.as_u64().filter(|n| (1..=2_147_483_647).contains(n))?),
            };
            if !matches!(kind, "event" | "consultation")
                || !(1..=1440).contains(&minutes)
                || description.chars().count() > 1000
                || location.chars().count() > 150
            {
                return None;
            }
            (
                "save_event_template",
                json!({"o":org,"t":field(body,"templateId"),"k":kind,"n":title,"descr":description,"place":location,"places":capacity,"minutes":minutes}),
            )
        }
        "cancel-event" if uuid(field(body, "eventId")) => (
            "cancel_calendar_event",
            json!({"o":org,"e":field(body,"eventId"),"expected":version(body,"version")?}),
        ),
        "create-event" | "change-event" if uuid(field(body, "eventId")) && text(title, 2, 150) => {
            let capacity = match body.get("capacity") {
                None | Some(Value::Null) => None,
                Some(v) => Some(v.as_u64().filter(|n| (1..=2_147_483_647).contains(n))?),
            };
            let kind = field(body, "kind");
            let start = field(body, "start");
            let end = field(body, "end");
            let description = body.get("description")?.as_str()?;
            let location = body.get("location")?.as_str()?;
            if !matches!(kind, "event" | "consultation")
                || !utc_timestamp(start)
                || !utc_timestamp(end)
                || start >= end
                || description.chars().count() > 1000
                || location.chars().count() > 150
            {
                return None;
            }
            if path.ends_with("/change-event") {
                return Some((
                    "change_calendar_event",
                    json!({"o":org,"e":field(body,"eventId"),"expected":version(body,"version")?,"n":title,"descr":description,"place":location,"starts":start,"ends":end,"places":capacity}),
                ));
            }
            (
                "publish_calendar_event_v3",
                json!({"o":org,"e":field(body,"eventId"),"k":kind,"n":title,"descr":description,"place":location,"starts":start,"ends":end,"places":capacity}),
            )
        }
        "history" if uuid(task) && cursor(body) => (
            "task_history",
            json!({"o":org,"t":task,"after_id":body["after"],"page_size":bounded_page(body,20)?}),
        ),
        "candidates" if uuid(project) && cursor(body) => {
            let query = match body.get("query") {
                None => "",
                Some(v) => v.as_str()?.trim(),
            };
            if query.chars().count() > 100 || query.chars().any(char::is_control) {
                return None;
            }
            (
                "assignment_candidates_v2",
                json!({"o":org,"p":project,"after_id":body["after"],"page_size":bounded_page(body,40)?,"q":query}),
            )
        }
        "managed-projects" if cursor(body) => (
            "managed_project_page",
            json!({"o":org,"after_id":body["after"],"page_size":bounded_page(body,40)?}),
        ),
        "tasks" if cursor(body) && (optional(body, "projectId") || uuid(project)) => {
            let mine = match body.get("mine") {
                None => false,
                Some(v) => v.as_bool()?,
            };
            let wanted = match body.get("state") {
                None | Some(Value::Null) => Value::Null,
                Some(v) => {
                    let state = v.as_str()?;
                    if !matches!(
                        state,
                        "assigned" | "in_progress" | "review" | "done" | "declined" | "cancelled"
                    ) {
                        return None;
                    }
                    v.clone()
                }
            };
            let review = match body.get("reviewOnly") {
                None => false,
                Some(v) => v.as_bool()?,
            };
            (
                "filtered_task_page_v2",
                json!({"o":org,"p":body["projectId"],"after_id":body["after"],"page_size":task_page_size(body)?,"mine":mine,"wanted":wanted,"review_only":review}),
            )
        }
        "create-project"
            if uuid(project) && uuid(direction) && text(title, 2, 150) && due_date(body) =>
        {
            let description = match body.get("description") {
                None => "",
                Some(v) => v.as_str()?,
            };
            if description.chars().count() > 500 {
                return None;
            }
            (
                "create_project_replay",
                json!({"o":org,"d":direction,"p":project,"n":title,"descr":description,"due":body["due"]}),
            )
        }
        "create-task"
            if uuid(project)
                && uuid(task)
                && text(title, 2, 150)
                && due_date(body)
                && assignees(body) =>
        {
            let description = match body.get("description") {
                None => "",
                Some(v) => v.as_str()?,
            };
            if description.chars().count() > 8000 {
                return None;
            }
            (
                "create_task_replay",
                json!({"o":org,"p":project,"t":task,"n":title,"descr":description,"due":body["due"],"assignees":body["assignees"]}),
            )
        }
        "results" if uuid(task) => {
            let before = if optional(body, "beforeVersion") {
                Value::Null
            } else {
                json!(version(body, "beforeVersion").filter(|n| *n >= 2)?)
            };
            (
                "task_result_page",
                json!({"o":org,"t":task,"before_version":before,"page_size":bounded_page(body,10)?}),
            )
        }
        "submit-result" if uuid(task) => {
            let expected = version(body, "version")?;
            let (result, links) = result_fields(body)?;
            (
                "submit_result",
                json!({"o":org,"t":task,"expected":expected,"result_body":result,"materials":links}),
            )
        }
        "task-action"
            if uuid(task)
                && matches!(
                    action,
                    "accept" | "submit" | "decline" | "approve" | "return"
                )
                && reason_ok(body, matches!(action, "decline" | "return")) =>
        {
            let expected = body
                .get("version")?
                .as_u64()
                .filter(|n| (1..=9_007_199_254_740_991).contains(n))?;
            (
                "task_action",
                json!({"o":org,"t":task,"expected":expected,"a":action,"reason":body["reason"]}),
            )
        }
        _ => return None,
    })
}

// Calculate integer percentages only from access-filtered counts.
pub(super) fn project_progress(rows: &mut Value) -> Option<()> {
    for row in rows.as_array_mut()? {
        let total = row.get("visible_tasks")?.as_u64()?;
        let done = row.get("visible_done")?.as_u64()?;
        if done > total {
            return None;
        }
        let percent = if total == 0 {
            0
        } else {
            ((u128::from(done) * 100 + u128::from(total) / 2) / u128::from(total)) as u64
        };
        row.as_object_mut()?
            .insert("progress".into(), json!(percent));
    }
    Some(())
}

// RFC 5545 TEXT escaping and UTF-8-safe content-line folding. No attendee data.
fn calendar_text(value: &str) -> String {
    let mut out = String::new();
    for c in value.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            ';' => out.push_str("\\;"),
            ',' => out.push_str("\\,"),
            '\n' => out.push_str("\\n"),
            '\r' => {}
            c if c.is_control() => out.push(' '),
            c => out.push(c),
        }
    }
    out
}

fn calendar_line(out: &mut String, line: &str) {
    let mut bytes = 0;
    for c in line.chars() {
        if bytes + c.len_utf8() > 75 {
            out.push_str("\r\n ");
            bytes = 1;
        }
        out.push(c);
        bytes += c.len_utf8();
    }
    out.push_str("\r\n");
}

pub(super) fn calendar_export(row: &Value) -> Option<Value> {
    let id = field(row, "id");
    let org = field(row, "org");
    let start = field(row, "start");
    let end = field(row, "end");
    let stamp = field(row, "stamp");
    let valid_stamp = |s: &str| {
        s.len() == 16
            && s.bytes().enumerate().all(|(i, b)| match i {
                8 => b == b'T',
                15 => b == b'Z',
                _ => b.is_ascii_digit(),
            })
    };
    let seq = version(row, "version")?;
    let minutes = row.get("minutes")?.as_u64()?;
    if !uuid(id)
        || !uuid(org)
        || ![start, end, stamp].into_iter().all(valid_stamp)
        || start >= end
        || !matches!(minutes, 0 | 15 | 60 | 1440)
    {
        return None;
    }
    let title = row.get("title")?.as_str()?;
    let location = row.get("location")?.as_str()?;
    if !text(title, 2, 150) || location.chars().count() > 150 {
        return None;
    }
    let mut out = String::with_capacity(2048);
    for line in [
        "BEGIN:VCALENDAR".to_owned(),
        "VERSION:2.0".to_owned(),
        "PRODID:-//BRIEF//Personal calendar//RU".to_owned(),
        "CALSCALE:GREGORIAN".to_owned(),
        "BEGIN:VEVENT".to_owned(),
        format!("UID:{org}-{id}@brief.invalid"),
        format!("SEQUENCE:{seq}"),
        format!("DTSTAMP:{stamp}"),
        format!("DTSTART:{start}"),
        format!("DTEND:{end}"),
        format!("SUMMARY:{}", calendar_text(title)),
        format!("LOCATION:{}", calendar_text(location)),
    ] {
        calendar_line(&mut out, &line);
    }
    if minutes != 0 {
        for line in [
            "BEGIN:VALARM".to_owned(),
            "ACTION:DISPLAY".to_owned(),
            format!("TRIGGER:-PT{minutes}M"),
            format!("DESCRIPTION:{}", calendar_text(title)),
            "END:VALARM".to_owned(),
        ] {
            calendar_line(&mut out, &line);
        }
    }
    calendar_line(&mut out, "END:VEVENT");
    calendar_line(&mut out, "END:VCALENDAR");
    Some(json!({"filename":"brief-event.ics","content":out}))
}

#[cfg(test)]
mod tests {
    use super::*;
    const O: &str = "20000000-0000-0000-0000-000000000001";
    const A: &str = "10000000-0000-0000-0000-000000000001";
    const B: &str = "10000000-0000-0000-0000-000000000002";
    #[test]
    fn event_publication_has_bounded_fields() {
        let b = json!({"orgId":O,"eventId":A,"kind":"consultation","title":"QA event","start":"2026-12-17T10:00:00Z","end":"2026-12-17T11:00:00Z","description":"QA","location":"Room"});
        let (rpc, data) = payload("/api/work/create-event", &b).unwrap();
        assert_eq!(rpc, "publish_calendar_event_v3");
        assert!(data["places"].is_null());
        assert_eq!(data["k"], "consultation");
        let mut invalid = b.clone();
        invalid["kind"] = json!("lesson");
        assert!(payload("/api/work/create-event", &invalid).is_none());
        invalid = b.clone();
        invalid["end"] = b["start"].clone();
        assert!(payload("/api/work/create-event", &invalid).is_none());
        invalid = b;
        invalid["description"] = json!("x".repeat(1001));
        assert!(payload("/api/work/create-event", &invalid).is_none());
        assert!(payload("/api/work/events", &json!({"orgId":O,"start":"2026-12-14T00:00:00Z","end":"2026-12-21T00:00:00Z","pageSize":21})).is_none());
    }
    #[test]
    fn announcement_routes_are_scoped_and_bounded() {
        let b =
            json!({"orgId":O,"announcementId":A,"title":"QA","description":"Notice","userId":B});
        let (rpc, data) = payload("/api/work/create-announcement", &b).unwrap();
        assert_eq!(rpc, "publish_announcement_v3");
        assert!(data["recipients"].is_null());
        assert_eq!(data["descr"], "Notice");
        let (rpc, data) = payload("/api/work/acknowledge-announcement", &b).unwrap();
        assert_eq!(rpc, "acknowledge_announcement");
        assert_eq!(data, json!({"o":O,"a":A}));
        assert!(payload("/api/work/announcements", &json!({"orgId":O,"pageSize":21})).is_none());
        let mut selected = b.clone();
        selected["recipients"] = json!([A, B]);
        let (_, data) = payload("/api/work/create-announcement", &selected).unwrap();
        assert_eq!(data["recipients"], json!([A, B]));
        selected["recipients"] = json!([A, A]);
        assert!(payload("/api/work/create-announcement", &selected).is_none());
        selected["recipients"] = json!([]);
        assert!(payload("/api/work/create-announcement", &selected).is_none());
        let mut invalid = b;
        invalid["description"] = json!("x".repeat(2001));
        assert!(payload("/api/work/create-announcement", &invalid).is_none());
    }
    #[test]
    fn work_context_routes_are_scoped() {
        let b = json!({"orgId":O,"projectId":A,"taskId":B,"directionId":B});
        let (rpc, data) = payload("/api/work/project-detail", &b).unwrap();
        assert_eq!(rpc, "project_summary_page_v2");
        assert_eq!(data["project_id_filter"], A);
        let (rpc, data) = payload("/api/work/task-detail", &b).unwrap();
        assert_eq!(rpc, "filtered_task_page_v2");
        assert_eq!(data["task_id_filter"], B);
        let (_, data) = payload("/api/work/projects", &b).unwrap();
        assert_eq!(data["d"], B);
    }
    #[test]
    fn extracted_timetable_requires_confirmation() {
        let mut b = json!({"orgId":O,"group":"QA","week":"2026-12-14","table":"1\t09:00\t10:30\tQA lesson\tQA room","confirmed":true});
        let (rpc, data) = payload("/api/work/import-timetable", &b).unwrap();
        assert_eq!(rpc, "import_group_timetable_tracked");
        assert_eq!(data["entries"][0]["day"], 1);
        assert!(data["expected"].is_null());
        assert!(data["s"].is_null());
        b["source"] = json!("https://www.asu.ru/timetable/students/7/1/");
        b["expectedRevision"] = json!("a".repeat(64));
        let (_, tracked) = payload("/api/work/import-timetable", &b).unwrap();
        assert_eq!(
            tracked["s"],
            "https://www.asu.ru/timetable/students/7/1/?file=1.ics"
        );
        assert_eq!(tracked["expected"], b["expectedRevision"]);
        b["source"] = json!("https://example.invalid/");
        assert!(payload("/api/work/import-timetable", &b).is_none());
        b.as_object_mut().unwrap().remove("source");
        b["confirmed"] = json!(false);
        assert!(payload("/api/work/import-timetable", &b).is_none());
        b["confirmed"] = json!(true);
        b["entries"] = json!([]);
        assert!(payload("/api/work/import-timetable", &b).is_none());
    }
    #[test]
    fn timetable_import_is_bounded() {
        let mut b = json!({"orgId":O,"group":"QA","week":"2026-12-14","entries":[{"day":1,"start":"09:00","end":"10:30","title":"QA lesson","location":""}]});
        let (rpc, _) = payload("/api/work/import-timetable", &b).unwrap();
        assert_eq!(rpc, "import_group_timetable_tracked");
        b["entries"] = json!([]);
        assert!(payload("/api/work/import-timetable", &b).is_none());
    }
    #[test]
    fn versioned_signup_routes_validate_version() {
        let mut b = json!({"orgId":O,"eventId":A,"version":2,"userId":B});
        let (rpc, data) = payload("/api/work/signup-event", &b).unwrap();
        assert_eq!(rpc, "event_signup_versioned");
        assert_eq!(data, json!({"o":O,"e":A,"expected":2,"withdraw":false}));
        let (_, data) = payload("/api/work/withdraw-event", &b).unwrap();
        assert_eq!(data["withdraw"], true);
        b["version"] = json!(0);
        assert!(payload("/api/work/signup-event", &b).is_none());
        b["version"] = Value::Null;
        assert!(payload("/api/work/withdraw-event", &b).is_none());
    }
    #[test]
    fn calendar_export_escapes_and_folds() {
        let mut row = json!({"id":A,"org":O,"version":2,"title":format!("{};,\nBEGIN:VEVENT","Ж".repeat(70)),"location":"QA","start":"20261217T120000Z","end":"20261217T130000Z","stamp":"20261217T100000Z","minutes":15});
        let result = calendar_export(&row).unwrap();
        let content = result["content"].as_str().unwrap();
        assert!(content.split("\r\n").all(|line| line.len() <= 75));
        let unfolded = content.replace("\r\n ", "");
        assert!(unfolded.contains("\\;\\,\\nBEGIN:VEVENT"));
        assert_eq!(unfolded.matches("\r\nBEGIN:VEVENT\r\n").count(), 1);
        assert!(unfolded.contains("TRIGGER:-PT15M\r\n"));
        row["minutes"] = json!(0);
        assert!(
            !calendar_export(&row).unwrap()["content"]
                .as_str()
                .unwrap()
                .contains("VALARM")
        );
        row["start"] = json!("invalid");
        assert!(calendar_export(&row).is_none());
    }
    #[test]
    fn reminder_routes_validate_preference_and_version() {
        let mut b = json!({"orgId":O,"minutes":15,"userId":B});
        let (rpc, data) = payload("/api/work/set-reminder-preference", &b).unwrap();
        assert_eq!(rpc, "set_event_reminder_preference");
        assert_eq!(data, json!({"o":O,"minutes":15}));
        b["minutes"] = json!(16);
        assert!(payload("/api/work/set-reminder-preference", &b).is_none());
        let b = json!({"orgId":O,"eventId":A,"version":2,"userId":B});
        let (rpc, data) = payload("/api/work/acknowledge-reminder", &b).unwrap();
        assert_eq!(rpc, "acknowledge_event_reminder");
        assert_eq!(data, json!({"o":O,"e":A,"expected":2}));
        assert!(
            payload(
                "/api/work/event-reminders",
                &json!({"orgId":O,"pageSize":21})
            )
            .is_none()
        );
    }
    #[test]
    fn timezone_preference_uses_session_identity() {
        let b = json!({"orgId":O,"zone":"Asia/Barnaul","userId":B});
        let (rpc, data) = payload("/api/work/set-timezone", &b).unwrap();
        assert_eq!(rpc, "set_user_timezone");
        assert_eq!(data, json!({"o":O,"z":"Asia/Barnaul"}));
        let b = json!({"orgId":O,"zone":null});
        assert!(payload("/api/work/set-timezone", &b).is_some());
        assert!(payload("/api/work/set-timezone", &json!({"orgId":O})).is_none());
    }
    #[test]
    fn event_templates_validate_duration_and_identity() {
        let mut b = json!({"orgId":O,"templateId":A,"kind":"event","title":"QA template","description":"","location":"","durationMinutes":60,"userId":B});
        let (rpc, data) = payload("/api/work/save-event-template", &b).unwrap();
        assert_eq!(rpc, "save_event_template");
        assert_eq!(data["minutes"], 60);
        assert!(data.get("userId").is_none());
        b["durationMinutes"] = json!(1441);
        assert!(payload("/api/work/save-event-template", &b).is_none());
    }
    #[test]
    fn event_lifecycle_requires_version() {
        let b = json!({"orgId":O,"eventId":A,"version":2,"userId":B});
        let (rpc, data) = payload("/api/work/cancel-event", &b).unwrap();
        assert_eq!(rpc, "cancel_calendar_event");
        assert_eq!(data, json!({"o":O,"e":A,"expected":2}));
        assert!(payload("/api/work/cancel-event", &json!({"orgId":O,"eventId":A})).is_none());
    }
    #[test]
    fn participant_routes_are_scoped() {
        let b = json!({"orgId":O,"eventId":A,"userId":B});
        let (rpc, data) = payload("/api/work/withdraw-event", &b).unwrap();
        assert_eq!(rpc, "withdraw_calendar_signup");
        assert_eq!(data, json!({"o":O,"e":A}));
        assert!(
            payload(
                "/api/work/event-participants",
                &json!({"orgId":O,"eventId":A,"pageSize":21})
            )
            .is_none()
        );
    }
    #[test]
    fn signup_uses_only_session_identity() {
        let b = json!({"orgId":O,"eventId":A,"userId":B});
        let (rpc, data) = payload("/api/work/signup-event", &b).unwrap();
        assert_eq!(rpc, "signup_calendar_event");
        assert_eq!(data, json!({"o":O,"e":A}));
        assert!(payload("/api/work/signup-event", &json!({"orgId":O})).is_none());
    }
    #[test]
    fn calendar_range_is_explicit_and_bounded() {
        let body = json!({"orgId":O,"start":"2026-12-14T00:00:00Z","end":"2026-12-21T00:00:00Z","pageSize":10});
        let (rpc, data) = payload("/api/work/calendar", &body).unwrap();
        assert_eq!(rpc, "calendar_task_page");
        assert_eq!(data["window_start"], "2026-12-14T00:00:00Z");
        assert_eq!(data["page_size"], 10);
        let mut invalid = body.clone();
        invalid["pageSize"] = json!(21);
        assert!(payload("/api/work/calendar", &invalid).is_none());
        invalid = body.clone();
        invalid["end"] = json!("2026-12-14T00:00:00Z");
        assert!(payload("/api/work/calendar", &invalid).is_none());
        invalid = body;
        invalid["start"] = json!("infinity");
        assert!(payload("/api/work/calendar", &invalid).is_none());
    }
    #[test]
    fn project_metadata_and_visible_progress() {
        let p = json!({"orgId":O,"projectId":A,"directionId":B,"title":"QA","description":"Details","due":"2026-12-18T10:00:00Z"});
        let (rpc, data) = payload("/api/work/create-project", &p).unwrap();
        assert_eq!(rpc, "create_project_replay");
        assert_eq!(data["descr"], "Details");
        let mut invalid = p.clone();
        invalid["description"] = json!("a".repeat(501));
        assert!(payload("/api/work/create-project", &invalid).is_none());
        invalid = p;
        invalid["due"] = json!("infinity");
        assert!(payload("/api/work/create-project", &invalid).is_none());
        let mut rows =
            json!([{"visible_tasks":3,"visible_done":2},{"visible_tasks":0,"visible_done":0}]);
        project_progress(&mut rows).unwrap();
        assert_eq!(rows[0]["progress"], 67);
        assert_eq!(rows[1]["progress"], 0);
        assert!(project_progress(&mut json!([{"visible_tasks":1,"visible_done":2}])).is_none());
    }
    #[test]
    fn fixed_routes_and_bounded_pages() {
        assert_eq!(
            payload("/api/work/projects", &json!({"orgId":O}),)
                .unwrap()
                .0,
            "project_summary_page_v2"
        );
        let (_, v) = payload("/api/work/tasks", &json!({"orgId":O,"mine":true})).unwrap();
        assert_eq!(v["page_size"], 10);
        assert_eq!(v["mine"], true);
        assert!(v["wanted"].is_null());
        assert!(payload("/api/work/tasks", &json!({"orgId":O,"pageSize":21})).is_none());
        assert!(payload("/api/work/tasks", &json!({"orgId":O,"mine":"true"})).is_none());
        assert!(!known_route("/api/work/rpc"));
    }
    #[test]
    fn result_links_and_versions_are_bounded() {
        let body = json!({"orgId":O,"taskId":A,"version":2,"result":"  QA result  ","links":["https://example.invalid/report"]});
        let (rpc, data) = payload("/api/work/submit-result", &body).unwrap();
        assert_eq!(rpc, "submit_result");
        assert_eq!(data["result_body"], "QA result");
        for link in [
            "javascript:alert(1)",
            "http://example.invalid",
            "https://user@example.invalid",
            "https://example.invalid:444/",
            "https://example.invalid/with space",
            "https://example.invalid/\\bad",
            "https:///example.invalid",
        ] {
            let mut invalid = body.clone();
            invalid["links"] = json!([link]);
            assert!(payload("/api/work/submit-result", &invalid).is_none());
        }
        let mut invalid = body.clone();
        invalid["links"] = json!(["https://example.invalid", "https://example.invalid"]);
        assert!(payload("/api/work/submit-result", &invalid).is_none());
        invalid = body;
        invalid["result"] = json!("x".repeat(2001));
        assert!(payload("/api/work/submit-result", &invalid).is_none());
        assert!(
            payload(
                "/api/work/results",
                &json!({"orgId":O,"taskId":A,"beforeVersion":1})
            )
            .is_none()
        );
        assert!(
            payload(
                "/api/work/results",
                &json!({"orgId":O,"taskId":A,"pageSize":11})
            )
            .is_none()
        );
    }
    #[test]
    fn task_filters_are_typed_and_bounded() {
        let body = json!({"orgId":O,"state":"done","mine":true,"pageSize":1,"after":A});
        let (rpc, data) = payload("/api/work/tasks", &body).unwrap();
        assert_eq!(rpc, "filtered_task_page_v2");
        assert_eq!(data["wanted"], "done");
        assert_eq!(data["after_id"], A);
        assert_eq!(data["page_size"], 1);
        for state in [json!("all"), json!("owner"), json!(true), json!({})] {
            let mut invalid = body.clone();
            invalid["state"] = state;
            assert!(payload("/api/work/tasks", &invalid).is_none());
        }
    }
    #[test]
    fn creation_validates_identifiers_and_assignees() {
        let p = json!({"orgId":O,"projectId":A,"directionId":B,"title":" QA project "});
        assert_eq!(
            payload("/api/work/create-project", &p).unwrap().1["n"],
            "QA project"
        );
        let mut t = json!({"orgId":O,"projectId":A,"taskId":B,"title":"QA task","assignees":[A,B],"due":"2026-12-18T10:00:00Z"});
        assert_eq!(
            payload("/api/work/create-task", &t).unwrap().0,
            "create_task_replay"
        );
        t["assignees"] = json!([A, A]);
        assert!(payload("/api/work/create-task", &t).is_none());
        t["assignees"] = json!([A]);
        t["due"] = json!("infinity");
        assert!(payload("/api/work/create-task", &t).is_none());
    }
    #[test]
    fn candidate_search_is_typed_and_bounded() {
        let mut b = json!({"orgId":O,"projectId":A,"query":" QA ","userId":B});
        let (rpc, data) = payload("/api/work/candidates", &b).unwrap();
        assert_eq!(rpc, "assignment_candidates_v2");
        assert_eq!(data["q"], "QA");
        assert!(data.get("userId").is_none());
        b["query"] = json!("x".repeat(101));
        assert!(payload("/api/work/candidates", &b).is_none());
        b["query"] = json!(true);
        assert!(payload("/api/work/candidates", &b).is_none());
        b["query"] = json!("QA\nstudent");
        assert!(payload("/api/work/candidates", &b).is_none());
    }
    #[test]
    fn scoped_read_routes_are_bounded() {
        let b = json!({"orgId":O,"taskId":A,"pageSize":20,"after":B});
        assert_eq!(payload("/api/work/history", &b).unwrap().1["after_id"], B);
        assert!(
            payload(
                "/api/work/history",
                &json!({"orgId":O,"taskId":A,"pageSize":21})
            )
            .is_none()
        );
        assert!(payload("/api/work/candidates", &json!({"orgId":O})).is_none());
        assert!(
            payload(
                "/api/work/candidates",
                &json!({"orgId":O,"projectId":A,"pageSize":41})
            )
            .is_none()
        );
        assert_eq!(
            payload("/api/work/managed-projects", &json!({"orgId":O}))
                .unwrap()
                .0,
            "managed_project_page"
        );
    }
    #[test]
    fn versions_and_reasons_are_mandatory() {
        let mut b = json!({"orgId":O,"taskId":A,"action":"return","version":2});
        assert!(payload("/api/work/task-action", &b).is_none());
        b["reason"] = json!("QA revision");
        assert_eq!(
            payload("/api/work/task-action", &b).unwrap().1["expected"],
            2
        );
        for v in [json!(0), json!(1.5), json!("2"), json!(9007199254740992u64)] {
            b["version"] = v;
            assert!(payload("/api/work/task-action", &b).is_none());
        }
        b["version"] = json!(2);
        b["reason"] = json!(" ");
        assert!(payload("/api/work/task-action", &b).is_none());
        b["action"] = json!("approve");
        assert!(payload("/api/work/task-action", &b).is_some());
    }
}
