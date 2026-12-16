//! Shared domain rules for the BRIEF QA client.
//! These functions do not authenticate users. The future server must establish
//! actor identity, tenant and permissions independently and commit changes atomically.

const ASSIGNED: i32 = 0;
const WORKING: i32 = 1;
const REVIEW: i32 = 2;
const DONE: i32 = 3;
const DECLINED: i32 = 4;
const INVALID: i32 = -1;

#[no_mangle]
pub extern "C" fn brief_abi() -> u32 {
    1
}

/// Exact integer rounding, no overflow even at u32::MAX.
#[no_mangle]
pub extern "C" fn brief_progress(done: u32, total: u32) -> i32 {
    if done > total {
        return INVALID;
    }
    if total == 0 {
        return 0;
    }
    ((u64::from(done) * 100 + u64::from(total) / 2) / u64::from(total)) as i32
}

/// Assignment state counts. Empty or oversized tasks are invalid.
#[no_mangle]
pub extern "C" fn brief_aggregate(a: u32, w: u32, r: u32, d: u32, x: u32) -> i32 {
    let total = [a, w, r, d, x].into_iter().map(u64::from).sum::<u64>();
    if !(1..=30).contains(&total) {
        return INVALID;
    }
    let total = total as u32;
    if x == total {
        DECLINED
    } else if d + x == total {
        DONE
    } else if r + x == total {
        REVIEW
    } else if a == total {
        ASSIGNED
    } else {
        WORKING
    }
}

/// Return the next assignment state, or -1. Actions: 0 accept, 1 submit,
/// 2 decline, 3 approve review assignments, 4 return review assignments.
/// actor=-1 represents a non-assignee. Boolean inputs must be exactly 0 or 1.
/// This pure rule is usable natively and from WebAssembly. It is not auth.
#[no_mangle]
pub extern "C" fn brief_plan(
    task: i32,
    actor: i32,
    action: i32,
    manager: i32,
    reason: i32,
    visible: i32,
) -> i32 {
    if !(ASSIGNED..=REVIEW).contains(&task)
        || !(-1..=DECLINED).contains(&actor)
        || !(0..=1).contains(&manager)
        || !(0..=1).contains(&reason)
        || visible != 1
    {
        return INVALID;
    }
    match action {
        0 if actor == ASSIGNED => WORKING,
        1 if actor == WORKING => REVIEW,
        2 if matches!(actor, ASSIGNED | WORKING) && reason == 1 => DECLINED,
        3 if task == REVIEW && manager == 1 => DONE,
        4 if task == REVIEW && manager == 1 && reason == 1 => WORKING,
        _ => INVALID,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn abi_and_integer_rounding() {
        assert_eq!(brief_abi(), 1);
        assert_eq!(brief_progress(0, 0), 0);
        assert_eq!(brief_progress(1, 3), 33);
        assert_eq!(brief_progress(2, 3), 67);
        assert_eq!(brief_progress(1, 8), 13);
        assert_eq!(brief_progress(u32::MAX, u32::MAX), 100);
        assert_eq!(brief_progress(2, 1), INVALID);
    }

    #[test]
    fn aggregate_is_independent_of_order() {
        assert_eq!(brief_aggregate(2, 0, 0, 0, 0), ASSIGNED);
        assert_eq!(brief_aggregate(1, 0, 1, 0, 0), WORKING);
        assert_eq!(brief_aggregate(0, 0, 1, 0, 1), REVIEW);
        assert_eq!(brief_aggregate(0, 0, 0, 1, 1), DONE);
        assert_eq!(brief_aggregate(0, 0, 0, 0, 2), DECLINED);
    }

    #[test]
    fn bounded_assignment_count() {
        assert_eq!(brief_aggregate(0, 0, 0, 0, 0), INVALID);
        assert_eq!(brief_aggregate(30, 0, 0, 0, 0), ASSIGNED);
        assert_eq!(brief_aggregate(31, 0, 0, 0, 0), INVALID);
        assert_eq!(brief_aggregate(u32::MAX, u32::MAX, 0, 0, 0), INVALID);
    }

    #[test]
    fn self_transitions() {
        assert_eq!(brief_plan(ASSIGNED, ASSIGNED, 0, 0, 0, 1), WORKING);
        assert_eq!(brief_plan(WORKING, WORKING, 1, 0, 0, 1), REVIEW);
        assert_eq!(brief_plan(WORKING, ASSIGNED, 2, 0, 1, 1), DECLINED);
        assert_eq!(brief_plan(WORKING, WORKING, 2, 0, 0, 1), INVALID);
        assert_eq!(brief_plan(WORKING, -1, 0, 1, 1, 1), INVALID);
        assert_eq!(brief_plan(ASSIGNED, ASSIGNED, 1, 0, 0, 1), INVALID);
    }

    #[test]
    fn review_requires_permission_and_reason_for_return() {
        assert_eq!(brief_plan(REVIEW, -1, 3, 1, 0, 1), DONE);
        assert_eq!(brief_plan(REVIEW, -1, 3, 0, 0, 1), INVALID);
        assert_eq!(brief_plan(REVIEW, -1, 4, 1, 0, 1), INVALID);
        assert_eq!(brief_plan(REVIEW, -1, 4, 1, 1, 1), WORKING);
        assert_eq!(brief_plan(WORKING, -1, 3, 1, 0, 1), INVALID);
    }

    #[test]
    fn closed_invalid_and_invisible_are_rejected() {
        assert_eq!(brief_plan(DONE, ASSIGNED, 0, 1, 1, 1), INVALID);
        assert_eq!(brief_plan(DECLINED, WORKING, 1, 1, 1, 1), INVALID);
        assert_eq!(brief_plan(ASSIGNED, ASSIGNED, 0, 0, 0, 0), INVALID);
        assert_eq!(brief_plan(ASSIGNED, ASSIGNED, 0, 2, 0, 1), INVALID);
        assert_eq!(brief_plan(ASSIGNED, 9, 0, 0, 0, 1), INVALID);
        assert_eq!(brief_plan(ASSIGNED, ASSIGNED, 9, 0, 0, 1), INVALID);
    }
}
