# frontend/src/components/layout

Status: active
Owner: Frontend Platform
Last reviewed: 2026-12-21
Scope: app layout, sidebar, breadcrumbs, notifications, and Omni bar.

## Workspace navigation

The sidebar stays in the same order when a user changes pages. The active
link follows the most specific matching path, including detail routes.
Settings stays in the footer. Put secondary destinations in the workspace
itself. A single available destination opens directly.

| Component | Responsibility |
| --- | --- |
| [Layout](layout.jsx) | Renders the shared shell, skip link, read-only banner and ordinary breadcrumbs. |
| [AppSidebar](sidebar.jsx) | Renders permitted [workspace links](../../shared/lib/workspaceNavigation.js). The Inbox badge reflects unread or actionable work and hides at zero. |
| [WorkspaceTabs](WorkspaceTabs.jsx) | Links related departmental routes, keeping existing detail URLs usable. Feature pages own their internal view selectors. |
| [OmniBar](OmniBar.jsx) | Offers navigation (Ctrl/Command+B), search (Ctrl/Command+K), notifications, theme and account controls. |

Patient Chronicle keeps the chart wide by using a drawer for the same
sidebar. On larger screens the compact top bar identifies Chronicle and
offers permitted shortcuts to Inbox and Ward Board or the user's home.
The patient list beside a chart belongs to Chronicle.

## Invariants

- Layout components should not fetch product data directly when feature hooks
  own it.
- The authenticated session determines the facility. The toolbar has no site selector.
- Navigation labels must not include PHI.
- Use the [shared home resolver](../../shared/lib/workspaceHome.js) for home
  and recovery. Check [session access](../../shared/lib/workspaceAccess.js)
  and deployment features before offering a protected destination. Keep
  [OmniSearch](../../shared/components/omni-search/pageIndex.js) aligned.
- Test each role with Hospital and Clinic services, partial grants and missing
  service metadata. Opening a detail page should preserve navigation order
  and make the active destination clear to keyboard users.
