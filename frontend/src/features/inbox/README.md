# inbox feature

Status: active
Owner: Frontend/Notifications Workflow
Last reviewed: 2026-12-21
Scope: clinical Inbox, notification counts and referral entry points.

## Routes

- `/inbox` opens the first authorized tab, starting with Tasks & Alerts.
- `/inbox?tab=referrals` opens Referrals. The Received and Sent views keep
  `/referrals/inbox` and `/referrals/sent` addressable.
- `/inbox?tab=results` opens Lab Results. The embedded results list uses
  `resultsView` to select its own view without changing the Inbox tab.

[InboxWorkspace](pages/InboxWorkspace.jsx) loads the selected view only.
Check each tab independently. Notification access alone does not grant
referral or result access.

## Backend Contracts

- `/api/v2/notifications`
- `/api/v2/notifications/counts`
- `/api/v2/notifications/:id/read`

## Invariants

- Notification payloads must be minimal and PHI-safe.
- Read state is backend-authoritative.
- The [badge](../../hooks/useInboxCount.js) counts unread and actionable
  notifications. Hide it when the count is zero or unavailable. The total
  includes read history and cannot represent outstanding work by itself.
- Realtime updates must use authorized subscription contracts.
