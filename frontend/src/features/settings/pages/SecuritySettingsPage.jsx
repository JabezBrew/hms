import { usePageMeta } from '@/shared/hooks/usePageMeta';

import ChangePasswordForm from '@/components/settings/ChangePasswordForm';
import SessionManagement from '@/components/settings/SessionManagement';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';

const SecuritySettingsPage = () => {

  const pageMeta = usePageMeta({
    title: 'Security Settings | HMS',
    breadcrumbs: [
      { label: 'Settings', href: '/settings' },
      { label: 'Security' },
    ],
  });

  return (
    <PageShell>
      {pageMeta}
      <PageHeader title="Security" />
      <div className="grid max-w-6xl items-start gap-6 p-4 sm:p-6 md:grid-cols-2">
        <section className="min-w-0">
          <h2 className="mb-4 font-display text-xl">Change Password</h2>
          <ChangePasswordForm />
        </section>
        <section className="min-w-0 border-t pt-5 md:border-t-0 md:border-l md:pt-0 md:pl-6">
          <h2 className="font-display text-xl">Active Sessions</h2>
          <p className="mt-1 mb-4 text-sm text-muted-foreground">Sign out any session you don’t recognize.</p>
          <SessionManagement />
        </section>
      </div>
    </PageShell>
  );
};

export default SecuritySettingsPage;
