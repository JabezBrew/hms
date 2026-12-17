import User from 'lucide-react/dist/esm/icons/user.js';
import Shield from 'lucide-react/dist/esm/icons/shield.js';
import Palette from 'lucide-react/dist/esm/icons/palette.js';
import Stethoscope from 'lucide-react/dist/esm/icons/stethoscope.js';
import Building2 from 'lucide-react/dist/esm/icons/building-2.js';
import FileText from 'lucide-react/dist/esm/icons/file-text.js';
import Settings from 'lucide-react/dist/esm/icons/settings.js';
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
import { areFeaturesEnabled, canManageFacilityServices } from '@/shared/lib/features';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { canOpenNoteTemplateCatalog, NOTE_TEMPLATE_CATALOG_PATH } from '@/features/clinical-notes/templateAccess';

/**
 * SettingsHubPage - Central hub for user settings with role-based category cards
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
    { id: 'network-access', title: 'Network Access', description: 'Review approved facility networks and offsite workflow access', icon: Shield, color: 'sky', route: '/settings/network-access', roles: null, capabilities: ['admin.authority.manage'], rustV2Only: true },
    { id: 'scheduled-booking', title: 'Scheduled appointment booking', description: 'Manage facility opt-in for reviewed appointment plans', icon: Settings, color: 'sky', route: '/settings/scheduled-booking', roles: null, capabilities: ['admin.authority.manage'], rustV2Only: true },
    { id: 'fluid-monitoring', title: 'Fluid monitoring', description: 'Review facility thresholds for effective daily intake, output and balance', icon: Stethoscope, color: 'sky', route: '/settings/fluid-monitoring', roles: ['admin'], capabilities: ['admin.authority.manage'] },
    {
      id: 'profile',
      title: 'Profile',
      description: 'Manage your personal information and contact details',
      icon: User,
      color: 'amber',
      route: '/settings/profile',
      roles: null, // All roles
    },
    {
      id: 'security',
      title: 'Security',
      description: 'Password and active sessions',
      icon: Shield,
      color: 'rose',
      route: '/settings/security',
      roles: null, // All roles
    },
    {
      id: 'preferences',
      title: 'Preferences',
      description: 'Light, dark, or device appearance for your workspace',
      icon: Palette,
      color: 'sky',
      route: '/settings/preferences',
      roles: null, // All roles
    },
    {
      id: 'clinical',
      title: 'Clinical Templates',
      description: 'Review and manage reusable clinical note templates',
      icon: Stethoscope,
      color: 'emerald',
      route: NOTE_TEMPLATE_CATALOG_PATH,
    },
    {
      id: 'facility',
      title: 'Facility Settings',
      description: 'Organization structure, departments, and system configuration',
      icon: Building2,
      color: 'amber',
      route: '/admin/organization',
      roles: ['admin'],
      capabilities: [ADMIN_CAPABILITIES.ORGANIZATION_MANAGE],
    },
    {
      id: 'audit',
      title: 'Audit Logs',
      description: 'View system activity and security events',
      icon: FileText,
      color: 'sky',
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
      color: 'emerald',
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
    if (rust && category.id === 'feature-entitlements') return canManageFacilityServices(user);
    if (!category.roles && !category.capabilities) return true; // Visible to all
    return userCanAccess(user, {
      roles: category.roles,
      capabilities: category.capabilities,
    });
  });

  const handleCategoryClick = (category) => {
    navigate(category.route);
  };

  return (
    <PageShell>
      {pageMeta}
        <PageHeader
          title={(
            <span className="flex items-center gap-3 sm:gap-4">
              <span className="p-2.5 sm:p-3 rounded-xl bg-primary/10 border border-primary/20">
                <Settings className="size-6 sm:h-7 sm:w-7 text-primary" aria-hidden="true" />
              </span>
              Settings
            </span>
          )}
          description="Manage your account and preferences"
          contentClassName="max-w-4xl mx-auto w-full"
          descriptionClassName="text-xs sm:text-sm text-muted-foreground font-mono"
        />

        {/* Settings Categories Grid */}
        <div className="p-4 sm:p-6 lg:p-8">
          <div className="max-w-4xl mx-auto">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6">
              {visibleCategories.map((category, index) => (
                <SettingsCategoryCard
                  key={category.id}
                  category={category}
                  index={index}
                  onClick={() => handleCategoryClick(category)}
                />
              ))}
            </div>
          </div>
        </div>
      </PageShell>
  );
};

/**
 * SettingsCategoryCard - Chronicle-styled card for settings navigation
 */
const SettingsCategoryCard = ({ category, index, onClick }) => {
  const { title, description, icon: Icon, color } = category;

  const colorConfig = {
    amber: {
      iconBg: 'bg-primary/10',
      iconBorder: 'border-primary/20',
      iconColor: 'text-primary',
      hoverBorder: 'hover:border-primary/40',
      glowColor: 'group-hover:shadow-primary/20',
    },
    emerald: {
      iconBg: 'bg-emerald-500/10',
      iconBorder: 'border-emerald-500/20',
      iconColor: 'text-emerald-700 dark:text-emerald-400',
      hoverBorder: 'hover:border-emerald-500/40',
      glowColor: 'group-hover:shadow-emerald-500/20',
    },
    rose: {
      iconBg: 'bg-rose-500/10',
      iconBorder: 'border-rose-500/20',
      iconColor: 'text-rose-700 dark:text-rose-400',
      hoverBorder: 'hover:border-rose-500/40',
      glowColor: 'group-hover:shadow-rose-500/20',
    },
    sky: {
      iconBg: 'bg-sky-500/10',
      iconBorder: 'border-sky-500/20',
      iconColor: 'text-sky-700 dark:text-sky-400',
      hoverBorder: 'hover:border-sky-500/40',
      glowColor: 'group-hover:shadow-sky-500/20',
    },
  };

  const config = colorConfig[color];

  return (
    <button
      type="button"
      className={cn(
        'group relative rounded-2xl p-5 sm:p-6 text-left',
        'bg-card border border-border',
        'transition-colors duration-150 ease-out',
        'cursor-pointer',
        config.hoverBorder,
        'focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
        'animate-chronicle-enter'
      )}
      style={{ animationDelay: `${index * 75}ms` }}
      onClick={onClick}
      aria-label={`${title}: ${description}`}
    >
      {/* Icon */}
      <div className={cn(
        'size-12 sm:w-14 sm:h-14 rounded-xl flex items-center justify-center mb-4',
        config.iconBg,
        config.iconBorder,
        'border'
      )}>
        <Icon className={cn('size-6 sm:h-7 sm:w-7', config.iconColor)} aria-hidden="true" />
      </div>

      {/* Content */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-lg sm:text-xl font-medium text-foreground">
            {title}
          </h2>
          <ChevronRight
            className="size-5 text-muted-foreground/50 group-hover:text-foreground group-hover:translate-x-1 transition-all"
            aria-hidden="true"
          />
        </div>
        <p className="text-sm text-muted-foreground leading-relaxed">
          {description}
        </p>
      </div>

    </button>
  );
};

export default SettingsHubPage;
