//! Optional stream-local state. NOTIFY is only a wake-up. Neither its bytes
//! nor any identifiers from an unverified message are ever sent to a client.
use chrono::{DateTime, Utc};
use hms_access::RequestContext;
use hms_db::dashboard::RealtimeWardTasks;
use hms_domain::laboratory::LabOrderStatus;
use hms_events::RealtimeDeltaEnvelope;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::time;
use uuid::Uuid;

use super::{Revision, Target, DB_TIMEOUT};
use crate::error::ApiError;
use crate::state::AppState;

#[derive(Default)]
pub(super) struct Cursor {
    previous: Option<Snapshot>,
}

enum Snapshot {
    Dashboard(Option<DateTime<Utc>>),
    Laboratory(LabOrderStatus, DateTime<Utc>),
    Ward(Vec<RealtimeWardTasks>),
}

impl Cursor {
    pub(super) async fn observe(
        &mut self,
        state: &AppState,
        ctx: &RequestContext,
        target: Target,
        revision: Revision,
        occurred_at: DateTime<Utc>,
    ) -> Option<Patch> {
        // Drop the comparison point on missing data, failed authorization,
        // a timeout or a race with a subsequent commit. In those cases the
        // client receives the usual seven-field invalidation hint.
        let previous = self.previous.take();
        let next = match (target, revision) {
            (Target::Dashboard, Revision::Dashboard(value)) => Snapshot::Dashboard(value),
            (Target::Laboratory { .. }, Revision::Laboratory { status, updated_at }) => {
                let status = serde_json::from_value(Value::String(status)).ok()?;
                Snapshot::Laboratory(status, updated_at)
            }
            (Target::Ward(ward), Revision::Ward(expected)) => {
                // WardView alone permits placement hints, not task updates.
                // Check the nursing actor and all task scopes independently.
                let service = state.ward_services().nursing_task_board();
                let (revision, rows) = time::timeout(
                    DB_TIMEOUT,
                    service.realtime_ward_tasks(ctx, ward, ctx.authorization_deadline?),
                )
                .await
                .ok()?
                .ok()?;
                if revision != expected || rows.iter().any(|row| row.truncated) {
                    return None;
                }
                Snapshot::Ward(rows)
            }
            _ => return None,
        };
        self.previous = Some(next);
        between(previous.as_ref()?, self.previous.as_ref()?, occurred_at)
    }
}

fn between(previous: &Snapshot, current: &Snapshot, at: DateTime<Utc>) -> Option<Patch> {
    match (previous, current) {
        (Snapshot::Dashboard(old), Snapshot::Dashboard(Some(now)))
            if *now == at && old.is_none_or(|then| *now > then) =>
        {
            Some(Patch {
                event: "dashboard.projection_freshness",
                entity: "dashboard_projection",
                fields: &["generated_at"],
                values: json!({"generated_at": now}),
            })
        }
        (Snapshot::Laboratory(old, then), Snapshot::Laboratory(status, now))
            if *now == at && now > then && status != old =>
        {
            // The socket's exact order and original patient were rechecked.
            // Never transmit either identifier, a result, or the raw DB token.
            Some(Patch {
                event: "laboratory.order_status_summary_updated",
                entity: "laboratory_order_summary",
                fields: &["status"],
                values: json!({"status": status}),
            })
        }
        (Snapshot::Ward(old), Snapshot::Ward(new)) => ward_delta(old, new, at),
        _ => None,
    }
}

/// Only one changed row and at most one changed task can be represented
/// exactly. A move, reorder, discharge or coalesced batch needs a fresh read.
fn ward_delta(
    old: &[RealtimeWardTasks],
    new: &[RealtimeWardTasks],
    at: DateTime<Utc>,
) -> Option<Patch> {
    if old.len() != new.len() {
        return None;
    }
    let mut changes = old.iter().zip(new).filter(|(a, b)| a != b);
    let (before, row) = changes.next()?;
    if changes.next().is_some()
        || before.admission_id != row.admission_id
        || before.admission_status != row.admission_status
        || before.placement_revision != row.placement_revision
        || row.open_tasks < 0
        || !(0..=row.open_tasks).contains(&row.overdue)
        || (row.open_tasks == 0) != row.next_nursing_task_due_at.is_none()
    {
        return None;
    }
    let task = if before.tasks.len() == row.tasks.len() {
        let mut changed = None;
        for (id, status, updated_at) in &row.tasks {
            let prior = before.tasks.iter().find(|item| item.0 == *id)?;
            if status == &prior.1 && updated_at == &prior.2 {
                continue;
            }
            if changed.is_some()
                || prior.1 != "open"
                || *updated_at <= prior.2
                || !matches!(status.as_str(), "completed" | "cancelled")
                || row.open_tasks + 1 != before.open_tasks
            {
                return None;
            }
            changed = Some((id, status));
        }
        if changed.is_none() && before.overdue == row.overdue {
            return None;
        }
        changed
    } else {
        // An insertion changes the queue. It cannot manufacture a detail row.
        if before.tasks.len() + 1 != row.tasks.len()
            || before.open_tasks + 1 != row.open_tasks
            || !before.tasks.iter().all(|task| row.tasks.contains(task))
        {
            return None;
        }
        None
    };
    // Admission UUIDs remain off the wire. The browser compares against its
    // existing, authorized board window and never derives a patient identity.
    let key = Sha256::digest(row.admission_id.to_string().as_bytes());
    let mut values = json!({
        "admission_key": format!("{key:x}"),
        "placement_revision": row.placement_revision,
        "open_tasks": row.open_tasks,
        "overdue": row.overdue,
        "next_nursing_task_due_at": row.next_nursing_task_due_at,
        "last_updated": at,
    });
    if let Some((id, status)) = task {
        values["task_id"] = json!(id);
        values["status"] = json!(status);
        Some(Patch {
            event: "ward_board.task_state_changed",
            entity: "ward_board_task",
            fields: &[
                "status",
                "open_tasks",
                "overdue",
                "next_nursing_task_due_at",
                "last_updated",
            ],
            values,
        })
    } else {
        Some(Patch {
            event: "ward_board.queue_status_updated",
            entity: "ward_board_projection",
            fields: &[
                "open_tasks",
                "overdue",
                "next_nursing_task_due_at",
                "last_updated",
            ],
            values,
        })
    }
}

pub(super) struct Patch {
    event: &'static str,
    entity: &'static str,
    fields: &'static [&'static str],
    values: Value,
}

impl Patch {
    pub(super) fn payload(
        self,
        facility: Uuid,
        previous_version: i64,
        version: i64,
        occurred_at: DateTime<Utc>,
    ) -> Result<Value, ApiError> {
        let failed = || ApiError::conflict("realtime_delta_failed", "Realtime delta failed.");
        let envelope = RealtimeDeltaEnvelope::try_new(
            self.event,
            facility,
            self.entity,
            facility,
            version,
            self.fields,
            occurred_at,
        )
        .map_err(|_| failed())?;
        let mut value = serde_json::to_value(envelope).map_err(|_| failed())?;
        value["previous_version"] = json!(previous_version);
        value["patch"] = self.values;
        Ok(value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row() -> RealtimeWardTasks {
        RealtimeWardTasks {
            admission_id: Uuid::new_v4(),
            admission_status: "admitted".into(),
            placement_revision: 1,
            open_tasks: 0,
            overdue: 0,
            next_nursing_task_due_at: None,
            tasks: vec![],
            truncated: false,
        }
    }

    #[test]
    fn queue_and_task_updates_never_reveal_admissions_or_unapproved_values() {
        let facility = Uuid::new_v4();
        let task = Uuid::new_v4();
        let before = row();
        let now = Utc::now();
        let due = now + chrono::Duration::hours(1);
        let open = RealtimeWardTasks {
            open_tasks: 1,
            next_nursing_task_due_at: Some(due),
            tasks: vec![(task, "open".into(), now)],
            ..before.clone()
        };
        let queue = ward_delta(
            std::slice::from_ref(&before),
            std::slice::from_ref(&open),
            now,
        )
        .unwrap()
        .payload(facility, 6, 7, now)
        .unwrap();
        assert_eq!(queue["event_type"], "ward_board.queue_status_updated");
        assert_eq!(queue["previous_version"], 6);
        assert_eq!(queue["patch"]["open_tasks"], 1);
        assert_eq!(queue["patch"]["next_nursing_task_due_at"], json!(due));
        assert_eq!(queue["patch"]["last_updated"], queue["occurred_at"]);
        assert_eq!(queue["patch"].as_object().unwrap().len(), 6);
        assert!(!queue.to_string().contains(&task.to_string()));
        assert!(!queue.to_string().contains(&before.admission_id.to_string()));

        let at = now + chrono::Duration::seconds(1);
        for (status, allowed) in [("completed", true), ("cancelled", true), ("unknown", false)] {
            let terminal = RealtimeWardTasks {
                tasks: vec![(task, status.into(), at)],
                ..before.clone()
            };
            let patch = ward_delta(std::slice::from_ref(&open), &[terminal], at);
            assert_eq!(patch.is_some(), allowed);
            if let Some(patch) = patch {
                let payload = patch.payload(facility, 7, 9, at).unwrap();
                assert_eq!(payload["event_type"], "ward_board.task_state_changed");
                assert_eq!(payload["previous_version"], 7);
                assert_eq!(
                    payload["patch"]["admission_key"],
                    queue["patch"]["admission_key"]
                );
                assert_eq!(payload["patch"]["task_id"], task.to_string());
                assert_eq!(payload["patch"]["status"], status);
                assert_eq!(payload["patch"]["open_tasks"], 0);
                assert!(payload["patch"]["next_nursing_task_due_at"].is_null());
                assert_eq!(payload["patch"].as_object().unwrap().len(), 8);
                assert!(!payload
                    .to_string()
                    .contains(&before.admission_id.to_string()));
            }
        }
    }

    #[test]
    fn placement_and_coalesced_changes_fall_back_to_invalidation() {
        let old = row();
        let at = Utc::now();
        let one = RealtimeWardTasks {
            open_tasks: 1,
            overdue: 1,
            next_nursing_task_due_at: Some(at),
            tasks: vec![(Uuid::new_v4(), "open".into(), at)],
            ..old.clone()
        };
        let moved = RealtimeWardTasks {
            placement_revision: 2,
            ..one.clone()
        };
        let mut two = one.clone();
        two.tasks.push((Uuid::new_v4(), "open".into(), at));
        two.open_tasks += 1;
        for changed in [moved, two] {
            assert!(ward_delta(std::slice::from_ref(&old), &[changed], at).is_none());
        }
        let other = row();
        assert!(ward_delta(&[old, other], &[one], at).is_none());
    }

    #[test]
    fn projection_and_order_patches_are_forward_only_and_exact() {
        let old = Utc::now();
        let now = old + chrono::Duration::seconds(1);
        let dashboard = Snapshot::Dashboard(Some(now));
        let fresh = between(&Snapshot::Dashboard(None), &dashboard, now).unwrap();
        assert_eq!(fresh.values, json!({"generated_at": now}));
        assert!(between(&dashboard, &Snapshot::Dashboard(None), old).is_none());
        assert!(between(&dashboard, &Snapshot::Dashboard(Some(old)), old).is_none());

        let placed = Snapshot::Laboratory(LabOrderStatus::Ordered, old);
        let cancelled = Snapshot::Laboratory(LabOrderStatus::Cancelled, now);
        let status = between(&placed, &cancelled, now).unwrap();
        assert_eq!(status.values, json!({"status": "cancelled"}));
        assert!(between(&cancelled, &placed, old).is_none());
        assert!(between(
            &placed,
            &Snapshot::Laboratory(LabOrderStatus::Ordered, now),
            now
        )
        .is_none());
    }
}
