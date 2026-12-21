import User from 'lucide-react/dist/esm/icons/user.js';
import Shield from 'lucide-react/dist/esm/icons/shield.js';
import Palette from 'lucide-react/dist/esm/icons/palette.js';
import Stethoscope from 'lucide-react/dist/esm/icons/stethoscope.js';
import Building2 from 'lucide-react/dist/esm/icons/building-2.js';
import FileText from 'lucide-react/dist/esm/icons/file-text.js';
import CalendarClock from 'lucide-react/dist/esm/icons/calendar-clock.js';
import Activity from 'lucide-react/dist/esm/icons/activity.js';
import Lock from 'lucide-react/dist/esm/icons/lock.js';
import ChevronRight from 'lucide-react/dist/esm/icons/chevron-right.js';
import Boxes from 'lucide-react/dist/esm/icons/boxes.js';
import { useNavigate } from 'react-router-dom';
import { usePageMeta } from '@/shared/hooks/usePageMeta';

import { cn } from '@/lib/utils';
import { useAuth } from '@/lib/auth';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';
import { ADMIN_CAPABILITIES } from '@/shared/constants/roles';
import { userCanAccess } from '@/shared/lib/access';
import { useSystemCapabilities } from '@/hooks/useSystemQueries';
import { areFeaturesEnabled, canManageAccessGrants, canManageFacilityServices } from '@/shared/lib/features';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { canOpenNoteTemplateCatalog, NOTE_TEMPLATE_CATALOG_PATH } from '@/features/clinical-notes/templateAccess';

/**
 * Account and facility settings grouped by destination.
 * Chronicle Design: Magazine-style layout with editorial typography
 */
const SettingsHubPage = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { data: deploymentCapabilities } = useSystemCapabilities();
  const rust = isRustV2ApiMode();

  const pageMeta = usePageMeta({
    title: 'Settings | HMS',
    breadcrumbs: [
      { label: 'Settings' },
    ],
  });

  // Define all settings categories with role visibility
  const categories = [
    { id: 'network-access', title: 'Network Access', description: 'Review approved facility networks and offsite workflow access', icon: Shield, route: '/settings/network-access', roles: null, capabilities: ['admin.authority.manage'], rustV2Only: true },
    {
      id: 'chart-access',
      title: 'Patient chart access',
      description: 'Choose whether clinical staff need a care relationship to open charts',
      icon: Lock,
      route: '/settings/feature-entitlements#chart-access',
      features: ['admin'],
      rustV2Only: true,
    },
    { id: 'scheduled-booking', title: 'Scheduled appointment booking', description: 'Manage automatic booking of reviewed plans', icon: CalendarClock, route: '/settings/scheduled-booking', roles: null, capabilities: ['admin.authority.manage'], rustV2Only: true },
    { id: 'fluid-monitoring', title: 'Fluid monitoring', description: 'Set daily intake, output and balance thresholds', icon: Activity, route: '/settings/fluid-monitoring', roles: rust ? [] : ['admin'], capabilities: ['admin.authority.manage'] },
    {
      id: 'profile',
      title: 'Profile',
      description: 'Update your name and view your email',
      icon: User,
      route: '/settings/profile',
      roles: null, // All roles
    },
    {
      id: 'security',
      title: 'Security',
      description: 'Password and active sessions',
      icon: Lock,
      route: '/settings/security',
      roles: null, // All roles
    },
    {
      id: 'preferences',
      title: 'Preferences',
      description: 'Choose a light, dark or device theme',
      icon: Palette,
      route: '/settings/preferences',
      roles: null, // All roles
    },
    {
      id: 'clinical',
      title: 'Clinical Templates',
      description: 'Review and manage reusable clinical note templates',
      icon: Stethoscope,
      route: NOTE_TEMPLATE_CATALOG_PATH,
    },
    {
      id: 'facility',
      title: 'Facility Settings',
      description: 'Organization structure, departments, and system configuration',
      icon: Building2,
      route: '/admin/organization',
      roles: ['admin'],
      capabilities: [ADMIN_CAPABILITIES.ORGANIZATION_MANAGE],
    },
    {
      id: 'audit',
      title: 'Audit Logs',
      description: 'View system activity and security events',
      icon: FileText,
      route: '/admin/audit-logs',
      roles: ['admin'],
      capabilities: [ADMIN_CAPABILITIES.AUDIT_VIEW],
    },
    {
      id: 'feature-entitlements',
      title: rust ? 'Facility services' : 'Feature Entitlements',
      description: rust
        ? 'Choose which services this facility offers'
        : 'Manage clinic, hospital, and network product modules',
      icon: Boxes,
      route: '/settings/feature-entitlements',
      roles: rust ? [] : ['admin'],
      features: rust ? ['admin'] : [],
      capabilities: [ADMIN_CAPABILITIES.FEATURE_ENTITLEMENTS_MANAGE],
    },
  ];

  // Filter categories based on user role
  const visibleCategories = categories.filter(category => {
    if (category.route === NOTE_TEMPLATE_CATALOG_PATH) return canOpenNoteTemplateCatalog(user, deploymentCapabilities?.features);
    if (category.rustV2Only && !rust) return false;
    if (!areFeaturesEnabled(category.features, deploymentCapabilities?.features)) return false;
    if (category.id === 'chart-access') return canManageFacilityServices(user) && canManageAccessGrants(user);
    if (rust && category.id === 'feature-entitlements') return canManageFacilityServices(user);
    if (!category.roles && !category.capabilities) return true; // Visible to all
    return userCanAccess(user, {
      roles: category.roles,
      capabilities: category.capabilities,
    });
  });

  const account = new Set(['profile', 'security', 'preferences']);
  const personal = visibleCategories.filter(category => account.has(category.id));
  const facility = visibleCategories.filter(category => !account.has(category.id));

  return (
    <PageShell>
      {pageMeta}
      <PageHeader title="Settings" />
      <div className={cn('grid items-start gap-6 p-4 sm:p-6', facility.length ? 'max-w-6xl md:grid-cols-[2fr_3fr]' : 'max-w-2xl')}>
        <SettingsGroup title="Your account" items={personal} navigate={navigate} />
        <SettingsGroup title="Facility and clinical settings" items={facility} navigate={navigate} />
      </div>
    </PageShell>
  );
};

function SettingsGroup({ title, items, navigate }) {
  if (items.length === 0) return null;
  return (
    <section className="min-w-0">
      <h2 className="mb-2 font-display text-xl">{title}</h2>
      <ul className="divide-y rounded-xl border bg-card">
        {items.map(({ id, title: label, description, route, icon: Icon }) => (
          <li key={id}>
            <button
              type="button"
              className="group flex w-full items-center gap-3 rounded-lg p-3 text-left hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
              onClick={() => navigate(route)}
              aria-label={`${label}: ${description}`}
            >
              <Icon className="size-5 shrink-0 text-primary" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold">{label}</span>
                <span className="block text-sm leading-snug text-muted-foreground">{description}</span>
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default SettingsHubPage;
