import Sun from 'lucide-react/dist/esm/icons/sun.js';
import Moon from 'lucide-react/dist/esm/icons/moon.js';
import Monitor from 'lucide-react/dist/esm/icons/monitor.js';
import Check from 'lucide-react/dist/esm/icons/check.js';
import { usePageMeta } from '@/shared/hooks/usePageMeta';

import { cn } from '@/lib/utils';
import { useTheme } from '@/components/theme-provider';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';

/**
 * Device-specific appearance settings.
 */
const PreferencesSettingsPage = () => {
  const { theme, setTheme } = useTheme();

  const themeOptions = [
    {
      id: 'system',
      label: 'Use device theme',
      description: 'Follow this device’s light or dark appearance',
      icon: Monitor,
      preview: 'bg-muted border-border',
    },
    {
      id: 'light',
      label: 'Light',
      description: 'Bright and clear for daytime use',
      icon: Sun,
      preview: 'bg-white text-slate-800 border-slate-200',
    },
    {
      id: 'dark',
      label: 'Dark',
      description: 'Easy on the eyes in low light',
      icon: Moon,
      preview: 'bg-slate-900 text-white border-slate-700',
    },
  ];

  const pageMeta = usePageMeta({
    title: 'Preferences | HMS',
    breadcrumbs: [
      { label: 'Settings', href: '/settings' },
      { label: 'Preferences' },
    ],
  });

  return (
    <PageShell>
      {pageMeta}
      <PageHeader title="Preferences" />
      <section className="max-w-3xl p-4 sm:p-6">
        <h2 className="font-display text-xl">Appearance</h2>
        <p className="mt-1 mb-4 text-sm text-muted-foreground">Changes apply immediately and are saved on this device.</p>
        <div className="grid gap-3 sm:grid-cols-3">
          {themeOptions.map(({ id, label, description, icon: Icon, preview }) => {
            const selected = theme === id;
            return (
              <button
                type="button"
                key={id}
                onClick={() => setTheme(id)}
                className={cn(
                  'relative flex min-w-0 flex-col items-start rounded-xl border p-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                  selected ? 'border-primary bg-primary/5' : 'border-border hover:border-primary/50 hover:bg-muted/50'
                )}
                aria-pressed={selected}
              >
                <span className={cn('mb-3 hidden h-20 w-full gap-2 rounded-md border p-2 sm:flex', preview)} aria-hidden="true">
                  <span className="w-1/4 rounded-sm bg-current opacity-15" />
                  <span className="flex flex-1 flex-col gap-2 pt-1">
                    <span className="h-2 w-1/2 rounded-sm bg-current opacity-60" />
                    <span className="h-1.5 w-full rounded-sm bg-current opacity-25" />
                    <span className="h-1.5 w-2/3 rounded-sm bg-current opacity-25" />
                  </span>
                </span>
                <span className="flex w-full items-center gap-2 text-sm font-semibold">
                  <Icon className="size-4 shrink-0 text-primary" aria-hidden="true" />
                  {label}
                  {selected && <Check className="ml-auto size-4 shrink-0 text-primary" aria-hidden="true" />}
                </span>
                <span className="mt-1 text-sm text-muted-foreground">{description}</span>
              </button>
            );
          })}
        </div>
      </section>
    </PageShell>
  );
};

export default PreferencesSettingsPage;
