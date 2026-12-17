//! Project/task RPCs. The caller's verified token is forwarded, never a privileged role.
//! PostgreSQL owns all permissions, row locks, versions and transitions.
use super::{
    access::{cursor, optional, page, text, uuid},
    field,
};
use serde_json::{Value, json};
use std::collections::HashSet;

const PREFIX: &str = "/api/work/";
const ROUTES: &[&str] = &[
    "projects",
    "tasks",
    "create-project",
    "create-task",
    "task-action",
    "history",
    "candidates",
    "managed-projects",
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
    let b = field(body, "due").as_bytes();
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
        "projects" if cursor(body) => (
            "project_page",
            json!({"o":org,"after_id":body["after"],"page_size":page(body)?}),
        ),
        "history" if uuid(task) && cursor(body) => (
            "task_history",
            json!({"o":org,"t":task,"after_id":body["after"],"page_size":bounded_page(body,20)?}),
        ),
        "candidates" if uuid(project) && cursor(body) => (
            "assignment_candidates",
            json!({"o":org,"p":project,"after_id":body["after"],"page_size":bounded_page(body,40)?}),
        ),
        "managed-projects" if cursor(body) => (
            "managed_project_page",
            json!({"o":org,"after_id":body["after"],"page_size":bounded_page(body,40)?}),
        ),
        "tasks" if cursor(body) && (optional(body, "projectId") || uuid(project)) => {
            let mine = match body.get("mine") {
                None => false,
                Some(v) => v.as_bool()?,
            };
            (
                "task_page",
                json!({"o":org,"p":body["projectId"],"after_id":body["after"],"page_size":task_page_size(body)?,"mine":mine}),
            )
        }
        "create-project" if uuid(project) && uuid(direction) && text(title, 2, 150) => (
            "create_project",
            json!({"o":org,"d":direction,"p":project,"n":title}),
        ),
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
                "create_task",
                json!({"o":org,"p":project,"t":task,"n":title,"descr":description,"due":body["due"],"assignees":body["assignees"]}),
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

#[cfg(test)]
mod tests {
    use super::*;
    const O: &str = "20000000-0000-0000-0000-000000000001";
    const A: &str = "10000000-0000-0000-0000-000000000001";
    const B: &str = "10000000-0000-0000-0000-000000000002";
    #[test]
    fn fixed_routes_and_bounded_pages() {
        assert_eq!(
            payload("/api/work/projects", &json!({"orgId":O}),)
                .unwrap()
                .0,
            "project_page"
        );
        let (_, v) = payload("/api/work/tasks", &json!({"orgId":O,"mine":true})).unwrap();
        assert_eq!(v["page_size"], 10);
        assert_eq!(v["mine"], true);
        assert!(payload("/api/work/tasks", &json!({"orgId":O,"pageSize":21})).is_none());
        assert!(payload("/api/work/tasks", &json!({"orgId":O,"mine":"true"})).is_none());
        assert!(!known_route("/api/work/rpc"));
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
            "create_task"
        );
        t["assignees"] = json!([A, A]);
        assert!(payload("/api/work/create-task", &t).is_none());
        t["assignees"] = json!([A]);
        t["due"] = json!("infinity");
        assert!(payload("/api/work/create-task", &t).is_none());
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
