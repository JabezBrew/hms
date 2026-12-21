import AlertCircle from 'lucide-react/dist/esm/icons/circle-alert.js';
import { useState, useEffect, useContext } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { AuthContext } from '@/lib/auth/AuthContext';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { canManageWardBeds, canViewWards } from '@/shared/lib/features';
import { getAuthJSON } from '@/lib/auth-storage';
import { Card, CardContent, CardFooter } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { useWard, useUpdateWard } from '@/features/wards/hooks/useWardQueries';
import { toast } from 'sonner';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageState } from '@/shared/components/page/PageState';
import { useCatalogRequestScope } from '@/shared/hooks/useStaticCatalogQuery';
import { usePageMeta } from '@/shared/hooks/usePageMeta';

export default function EditWardPage() {
  const { wardId } = useParams();
  const auth = useContext(AuthContext);
  const rust = isRustV2ApiMode();
  const scope = useCatalogRequestScope();
  if (rust && auth?.sessionReady === false) return <PageState variant="loading" />;
  const user = rust ? auth?.user : getAuthJSON('user');
  if (!user) return <Navigate to="/login" replace />;
  if (user.role !== 'admin' || (rust && (!canViewWards(user) || !canManageWardBeds(user)))) {
    return <PageState variant="error" title="Ward editing unavailable"
      description="You need ward viewing and bed management access at this facility." />;
  }
  return <WardEditor key={scope + wardId} wardId={wardId} rust={rust} />;
}

function WardEditor({ wardId, rust }) {
  const navigate = useNavigate();
  const [error, setError] = useState(null);
  const [draft, setDraft] = useState(null);

  // Fetch ward data
  const {
    data: ward,
    isLoading,
    isError,
    error: queryError,
    refetch,
  } = useWard(wardId);

  // Update ward mutation
  const updateMutation = useUpdateWard();
  const pageMeta = usePageMeta({
    title: ward?.name
      ? `Edit ${ward.name} | Hospital Management System`
      : 'Edit Ward | Hospital Management System',
    breadcrumbs: [
      { label: 'Wards', path: '/wards' },
      { label: ward?.name || 'Ward', path: `/wards/${wardId}` },
      { label: 'Edit', path: `/wards/${wardId}/edit` },
    ],
  });

  // Keep edits intact when a background refetch refreshes the ward.
  const formData = draft ?? (rust ? {
    name: ward?.name ?? '',
    code: ward?.code ?? '',
    is_active: ward?.is_active ?? false,
  } : {
    name: ward?.name ?? '',
    ward_type: ward?.ward_type || 'general',
    description: ward?.description ?? '',
    total_beds: ward?.total_beds ?? 0,
    base_rate_per_night: ward?.base_rate_per_night ?? '',
    is_active: ward?.is_active ?? true,
  });

  // Show error toast if query fails
  useEffect(() => {
    if (isError) {
      toast.error(queryError?.message || 'Failed to load ward details');
    }
  }, [isError, queryError]);

  const updateWardFormField = (e) => {
    const { name, value, type, checked } = e.target;
    setDraft(prev => ({
      ...(prev ?? formData),
      [name]: type === 'checkbox' ? checked : value
    }));
  };

  const handleSelectChange = (name, value) => {
    setDraft(prev => ({
      ...(prev ?? formData),
      [name]: value
    }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);

    try {
      // Ensure total_beds and base_rate_per_night are numbers
      const wardData = rust ? formData : {
        ...formData,
        total_beds: parseInt(formData.total_beds, 10),
        base_rate_per_night: parseFloat(formData.base_rate_per_night)
      };

      updateMutation.mutate(
        { id: wardId, data: wardData },
        {
          onSuccess: () => {
            toast.success('Ward updated successfully');
            navigate(`/wards/${wardId}`);
          },
          onError: (err) => {
            setError(err.message || 'Failed to update ward. Please try again.');
            toast.error('Failed to update ward');
          }
        }
      );
    } catch (err) {
      setError(err.message || 'Failed to update ward. Please try again.');
    }
  };

  if (isLoading) {
    return (
      <PageState variant="loading">
        {pageMeta}
        <div className="container mx-auto py-6">
          <Skeleton className="h-8 w-64 mb-6" />
          <Skeleton className="h-[600px] w-full" />
        </div>
      </PageState>
    );
  }

  if (isError) {
    return (
      <>
        {pageMeta}
        <PageState
          variant="error"
          title="Unable to load ward"
          description={queryError?.message || 'Failed to load ward details. Please try again.'}
          action={() => refetch()}
        />
      </>
    );
  }

  if (!ward) {
    return (
      <>
        {pageMeta}
        <PageState
          variant="empty"
          title="Ward not found"
          description="The requested ward could not be found."
          action={
            <Button variant="outline" onClick={() => navigate('/wards')}>
              Back to Wards
            </Button>
          }
        />
      </>
    );
  }

  return (
    <PageShell>
      {pageMeta}
      <PageHeader
        title={`Edit Ward: ${ward.name}`}
        description={rust ? 'Manage bed capacity from the ward overview.' : undefined}
      />

      <div className="mx-auto max-w-5xl p-4 sm:p-6">
        {error && (
          <Alert variant="destructive" className="mb-6">
            <AlertCircle className="size-4" />
            <AlertTitle>Error</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <Card>
          <form onSubmit={handleSubmit}>
            <CardContent className="space-y-4 pt-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="name">Ward Name</Label>
                  <Input
                    id="name"
                    name="name"
                    maxLength={rust ? 160 : undefined}
                    value={formData.name}
                    onChange={updateWardFormField}
                    required
                  />
                </div>
                <div className="space-y-2">
                  {rust ? (
                    <>
                      <Label htmlFor="code">Ward Code</Label>
                      <Input id="code" name="code" maxLength={64} value={formData.code}
                        onChange={updateWardFormField} required />
                    </>
                  ) : (
                    <>
                      <Label htmlFor="ward_type">Ward Type</Label>
                      <Select
                        value={formData.ward_type}
                        onValueChange={(value) => handleSelectChange('ward_type', value)}
                      >
                        <SelectTrigger>
                          <SelectValue placeholder="Select ward type" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="general">General Ward</SelectItem>
                          <SelectItem value="private">Private Ward</SelectItem>
                          <SelectItem value="icu">Intensive Care Unit</SelectItem>
                          <SelectItem value="emergency">Emergency Ward</SelectItem>
                          <SelectItem value="maternity">Maternity Ward</SelectItem>
                          <SelectItem value="pediatric">Pediatric Ward</SelectItem>
                          <SelectItem value="psychiatric">Psychiatric Ward</SelectItem>
                          <SelectItem value="isolation">Isolation Ward</SelectItem>
                        </SelectContent>
                      </Select>
                    </>
                  )}
                </div>
              </div>
              {!rust && <>
                <div className="space-y-2">
                  <Label htmlFor="description">Description</Label>
                  <Textarea
                    id="description"
                    name="description"
                    value={formData.description}
                    onChange={updateWardFormField}
                    rows={4}
                  />
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="total_beds">Total Beds</Label>
                    <Input
                      id="total_beds"
                      name="total_beds"
                      type="number"
                      min="1"
                      value={formData.total_beds}
                      onChange={updateWardFormField}
                      required
                    />
                    <p className="text-sm text-muted-foreground">
                      Note: Changing this will not automatically create or remove beds
                    </p>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="base_rate_per_night">Base Rate Per Night ($)</Label>
                    <Input
                      id="base_rate_per_night"
                      name="base_rate_per_night"
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="0.00"
                      value={formData.base_rate_per_night}
                      onChange={updateWardFormField}
                      required
                    />
                  </div>
                </div>
              </>}
              <div className="flex items-center gap-x-2">
                <input
                  id="is_active"
                  name="is_active"
                  type="checkbox"
                  aria-label="Ward is active"
                  className="size-4 rounded border-input accent-primary focus-visible:outline-ring"
                  checked={formData.is_active}
                  onChange={updateWardFormField}
                />
                <Label htmlFor="is_active">Active</Label>
              </div>
            </CardContent>
            <CardFooter className="flex justify-end gap-x-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => navigate(`/wards/${wardId}`)}
                disabled={updateMutation.isPending}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={updateMutation.isPending}>
                {updateMutation.isPending ? 'Updating...' : 'Update Ward'}
              </Button>
            </CardFooter>
          </form>
        </Card>
      </div>
    </PageShell>
  );
}
