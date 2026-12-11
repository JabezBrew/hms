import { lazy, Suspense } from 'react';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { PageState } from '@/shared/components/page/PageState';

const RustRosterWorkspace = lazy(() => import('./RosterWorkspace'));
const legacyPages = {
  duty: lazy(() => import('../pages/organization/DutyRosterPage')),
  setup: lazy(() => import('../pages/organization/RosterSetupPage')),
  builder: lazy(() => import('../pages/organization/RosterBuilderPage')),
};

export default function RosterRoute({ mode }) {
  const Component = isRustV2ApiMode() ? RustRosterWorkspace : legacyPages[mode];
  return <Suspense fallback={<PageState variant="loading" title="Loading duty roster" />}>
    <Component mode={mode} />
  </Suspense>;
}
