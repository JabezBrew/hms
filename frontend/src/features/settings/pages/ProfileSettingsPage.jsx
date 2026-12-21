import { usePageMeta } from '@/shared/hooks/usePageMeta';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';

import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useAuth } from '@/lib/auth';
import { useProfile, useUpdateProfile } from '@/features/settings/hooks';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageShell } from '@/shared/components/page/PageShell';

// Validation schema
const profileSchema = z.object({
  first_name: z.string().min(1, 'First name is required').max(50, 'First name too long'),
  last_name: z.string().min(1, 'Last name is required').max(50, 'Last name too long'),
  phone_number: z.string().max(20, 'Phone number too long').optional().or(z.literal('')),
});

/**
 * ProfileSettingsPage - Edit personal information
 * Chronicle Design: Editorial layout with warm typography
 */
const ProfileSettingsPage = () => {
  const { user } = useAuth();
  // The V2 staff profile only accepts display_name on update.
  const canEditPhone = !isRustV2ApiMode();
  const { data: profile, isLoading, isError, refetch } = useProfile();
  const updateProfile = useUpdateProfile();

  const pageMeta = usePageMeta({
    title: 'Profile Settings | HMS',
    breadcrumbs: [
      { label: 'Settings', href: '/settings' },
      { label: 'Profile' },
    ],
  });

  const {
    register,
    handleSubmit,
    formState: { errors, isDirty },
    reset,
  } = useForm({
    resolver: zodResolver(profileSchema),
    defaultValues: {
      first_name: '',
      last_name: '',
      phone_number: '',
    },
    values: profile ? {
      first_name: profile.first_name || '',
      last_name: profile.last_name || '',
      phone_number: profile.phone_number || '',
    } : undefined,
  });

  const onSubmit = async (data) => {
    try {
      await updateProfile.mutateAsync(data);
      toast.success('Profile updated successfully');
      reset(data);
    } catch (error) {
      toast.error(error.message || 'Failed to update profile');
    }
  };

  // Format role for display
  const formatRole = (role) => {
    if (!role) return 'User';
    return role.split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  };

  return (
    <PageShell>
      {pageMeta}
      <PageHeader title="Profile" />
      <div className="max-w-3xl p-4 sm:p-6">
        {isLoading ? (
          <Skeleton className="h-60 w-full" />
        ) : isError ? (
          <div role="alert" className="flex flex-wrap items-center gap-3">
            <p>Could not load your profile.</p>
            <Button variant="outline" onClick={() => refetch()}>Retry</Button>
          </div>
        ) : (
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-5">
            <div className="flex items-center gap-3 border-b pb-4">
              <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xl font-medium text-primary" aria-hidden="true">
                {(profile?.first_name?.[0] || user?.firstName?.[0] || 'U').toUpperCase()}
              </span>
              <div className="min-w-0">
                <h2 className="break-words font-display text-xl">
                  {profile?.first_name || user?.firstName} {profile?.last_name || user?.lastName}
                </h2>
                <p className="text-sm text-muted-foreground">{formatRole(user?.role)}</p>
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <ProfileField name="first_name" label="First name" autoComplete="given-name" register={register} error={errors.first_name} />
              <ProfileField name="last_name" label="Last name" autoComplete="family-name" register={register} error={errors.last_name} />
              <div className={canEditPhone ? "min-w-0 space-y-2" : "min-w-0 space-y-2 sm:col-span-2"}>
                <Label htmlFor="email">Email address</Label>
                <Input id="email" type="email" value={profile?.email || user?.email || ''} aria-describedby="email-note" readOnly className="bg-muted/50" />
                <p id="email-note" className="text-xs text-muted-foreground">Contact an administrator to update your email.</p>
              </div>
              {canEditPhone && <ProfileField name="phone_number" type="tel" label="Phone number" autoComplete="tel" register={register} error={errors.phone_number} />}
            </div>
            <div className="flex justify-end">
              <Button type="submit" disabled={!isDirty || updateProfile.isPending}>
                {updateProfile.isPending ? 'Saving…' : 'Save Changes'}
              </Button>
            </div>
          </form>
        )}
      </div>
    </PageShell>
  );
};

function ProfileField({ name, label, type = 'text', register, error, autoComplete }) {
  return (
    <div className="min-w-0 space-y-2">
      <Label htmlFor={name}>{label}</Label>
      <Input id={name} type={type} autoComplete={autoComplete} {...register(name)}
        aria-invalid={Boolean(error)} aria-describedby={error ? `${name}-error` : undefined} />
      {error && <p id={`${name}-error`} role="alert" className="text-sm text-destructive">{error.message}</p>}
    </div>
  );
}

export default ProfileSettingsPage;
