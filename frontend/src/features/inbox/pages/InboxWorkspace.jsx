import { lazy, Suspense } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { useSystemCapabilities } from '@/hooks/useSystemQueries';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useAuth } from '@/lib/auth';
import { PageLoader } from '@/shared/components/page/PageState';
import { WorkspaceNav } from '@/shared/components/page/WorkspaceNav';
import { optionalReadAccess } from '@/shared/lib/optionalReadAccess';
import { canOpenWorkspace } from '@/shared/lib/workspaceAccess';
import { canReadInboxTasks } from '../access';
import InboxPage from './InboxPage';

const Received = lazy(() => import('@/features/referrals/pages/ReferralInbox'));
const Sent = lazy(() => import('@/features/referrals/pages/ReferralSent'));
const Results = lazy(() => import('@/features/laboratory/pages/LabResultsPage'));

const tasks = { label: 'Tasks & Alerts', href: '/inbox' };
const referrals = { label: 'Referrals', href: '/inbox?tab=referrals' };
const results = { label: 'Lab Results', href: '/inbox?tab=results' };
const received = { label: 'Received', href: '/referrals/inbox' };
const sent = { label: 'Sent', href: '/referrals/sent' };

function ClinicalInbox({ mailbox }) {
  const { user } = useAuth();
  const scope = useAuthScope(user);
  const [params] = useSearchParams();
  const deployment = useSystemCapabilities();
  const features = deployment.data?.features;
  const tabs = [];
  const directions = [received, sent].filter(({ href }) => canOpenWorkspace(user, href, features));
  if (canReadInboxTasks(user)) tabs.push(tasks);
  if (directions.length) tabs.push(referrals);
  if (canOpenWorkspace(user, '/laboratory/results', features)) tabs.push(results);

  // Existing referral links retain their exact selected record. Tab links use
  // fixed destinations so a selection is never copied into a different queue.
  const tab = mailbox ? 'referrals' : params.get('tab');
  const active = tab === 'referrals' ? referrals : tab === 'results' ? results : tabs[0];
  const direction = mailbox === 'sent' ? sent : received;
  if (!tabs.includes(active) || (active === referrals && !directions.includes(direction))) {
    if (!deployment.admissionDenied && !features && (deployment.isPending || deployment.isLoading)) {
      return <PageLoader rows={3} />;
    }
    return <Navigate replace to="/feature-unavailable" />;
  }

  return <>
    <WorkspaceNav label="Inbox" items={tabs} activeHref={active.href} />
    {active === referrals && <WorkspaceNav label="Referral direction" items={directions} activeHref={direction.href} />}
    <Suspense key={scope} fallback={<PageLoader rows={3} />}>
      {active === tasks && <InboxPage notifications={optionalReadAccess(user).notifications} />}
      {active === referrals && (direction === sent ? <Sent /> : <Received />)}
      {active === results && <Results tabParam="resultsView" />}
    </Suspense>
  </>;
}

export default function InboxWorkspace({ mailbox }) {
  if (isRustV2ApiMode()) return <ClinicalInbox mailbox={mailbox} />;
  if (mailbox === 'received') return <Received />;
  if (mailbox === 'sent') return <Sent />;
  return <InboxPage />;
}
