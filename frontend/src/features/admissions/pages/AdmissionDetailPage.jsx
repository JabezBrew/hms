/* oxlint-disable react-doctor/prefer-useReducer -- These components keep independent UI states; a reducer would add dispatch indirection without a shared transition invariant. */
import ChevronLeft from 'lucide-react/dist/esm/icons/chevron-left.js';
import Clipboard from 'lucide-react/dist/esm/icons/clipboard.js';
import FileText from 'lucide-react/dist/esm/icons/file-text.js';
import Receipt from 'lucide-react/dist/esm/icons/receipt.js';
import { useCallback, useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import format from 'date-fns/format';
import { admissionsApi } from '@/features/admissions/api';
import { dischargeApi } from '@/features/discharge/api';
import { DischargeCasePanel } from '@/features/discharge/components/DischargeCasePanel';
import { canReviewDischargeCancellation } from '@/features/discharge/cancellationAccess';
import { userHasCapability, userHasAnyRole } from '@/shared/lib/access';
import { canAccessPath } from '@/shared/lib/workspaceAccess';
import { ROLE_GROUPS } from '@/shared/constants/roles';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { useAuth } from '@/lib/auth';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { PageState } from '@/shared/components/page/PageState';
import { usePageMeta } from '@/shared/hooks/usePageMeta';
import { useUrlEnumParam } from '@/shared/hooks/useUrlEnumParam';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';

const ADMISSION_DETAIL_TABS = ['notes', 'vitals', 'billing'];

const DISCHARGE_CASE_ROLES = new Set([
  'admin',
  'doctor',
  'nurse',
  'head_nurse',
  'nurse_practitioner',
  'inpatient_doctor',
  'practitioner',
  'physician',
  'billing',
]);

const getNested = (obj, path) => path.reduce((acc, key) => acc?.[key], obj);

const getNameFromUser = (user) => {
  if (!user) return null;
  const fullName = user.full_name || [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
  return fullName || null;
};

function formatAdmissionDate(dateString, includeTime = false) {
  if (!dateString) return 'N/A';
  const date = new Date(dateString);
  return Number.isFinite(date.getTime()) ? format(date, includeTime ? 'PPP p' : 'PPP') : 'N/A';
}

function AdmissionStatusBadge({ status }) {
  switch (status) {
    case 'admitted':
      return <Badge variant="secondary">Admitted</Badge>;
    case 'discharge_pending':
    case 'pending_discharge':
      return <Badge className="bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200">Pending Discharge</Badge>;
    case 'discharged':
      return <Badge className="bg-muted text-muted-foreground">Discharged</Badge>;
    case 'transferred':
      return <Badge className="bg-yellow-100 text-yellow-800">Transferred</Badge>;
    case 'deceased':
      return <Badge className="bg-red-100 text-red-800">Deceased</Badge>;
    default:
      return <Badge variant="outline">{status}</Badge>;
  }
}

function AdmissionHeaderActions({
  admission,
  canRequestDischarge,
  canReviewDischarge,
  canOpenProfile,
  backLabel,
  backToWardPath,
  medicalDischargeAvailable,
  onNavigate,
  onRequestDischarge,
  patientId,
  requestingDischarge,
  rustV2Mode,
}) {
  const pending = ['pending_discharge', 'discharge_pending'].includes(admission.status);
  const canDischarge = admission.status === 'admitted' || pending;

  return (
    <div className="flex flex-wrap gap-2">
      <Button
        variant="outline"
        size="sm"
        onClick={() => onNavigate(backToWardPath)}
      >
        <ChevronLeft className="size-4 mr-2" />
        {backLabel}
      </Button>
      {canOpenProfile && patientId && (
        <Button variant="outline" size="sm" onClick={() => onNavigate(`/patients/${encodeURIComponent(patientId)}/profile`)}>
          View Profile
        </Button>
      )}
      {admission.admission_case_id && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => onNavigate(`/admissions/cases/${admission.admission_case_id}`)}
        >
          Admission Case
        </Button>
      )}
      {medicalDischargeAvailable && canDischarge && (
        <Button
          size="sm"
          disabled={!patientId}
          onClick={() => onNavigate(
            `/patients/${patientId}?action=discharge&admission=${admission.id}&source=admission-detail`
          )}
        >
          {admission.status === 'pending_discharge' ? 'Review Medical Discharge' : 'Medical Discharge'}
        </Button>
      )}
      {rustV2Mode && canReviewDischarge && pending && (
        <Button size="sm" onClick={() => onNavigate(buildDischargeWorkflowPath({
          dischargeCase: { id: admission.discharge_case_id }, patientId, wardId: admission.ward_id,
        }))}>
          Review Discharge
        </Button>
      )}
      {canRequestDischarge && (
        <Button
          size="sm"
          disabled={!admission.id || requestingDischarge}
          onClick={onRequestDischarge}
        >
          {requestingDischarge ? 'Requesting...' : 'Request Discharge'}
        </Button>
      )}
    </div>
  );
}

function AdmissionActionError({ message }) {
  if (!message) return null;

  return (
    <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive">
      {message}
    </div>
  );
}

function buildDischargeWorkflowPath({ dischargeCase, patientId, wardId }) {
  const dischargeCaseId = dischargeCase?.id || null;
  const resolvedPatientId = patientId
    || dischargeCase?.patient
    || dischargeCase?.patient_id
    || null;
  const basePath = wardId ? `/wards/${wardId}/board` : '/ward-board';

  if (!resolvedPatientId) {
    const params = new URLSearchParams({ view: 'discharge' });
    if (dischargeCaseId) params.set('case', dischargeCaseId);
    return `${basePath}?${params.toString()}`;
  }

  const params = new URLSearchParams({ view: 'discharge' });
  params.set('patient', resolvedPatientId);
  if (dischargeCaseId) params.set('case', dischargeCaseId);

  return `${basePath}?${params.toString()}`;
}

function AdmissionSummaryField({ label, value, className = 'text-sm font-medium [overflow-wrap:anywhere]' }) {
  return (
    <div>
      <h3 className="text-sm font-medium text-muted-foreground">{label}</h3>
      <p className={className}>{value}</p>
    </div>
  );
}

function AdmissionSummaryCard({
  admission,
  admissionTypeLabel,
  admittingDoctorName,
  bedLocationLabel,
  dailyRateLabel,
  lengthOfStayLabel,
  totalCostLabel,
  rustV2Mode,
}) {
  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle>Admission Summary</CardTitle>
      </CardHeader>
      <CardContent className="px-4">
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(11rem,100%),1fr))] gap-3">
          <AdmissionSummaryField label="Admission Date" value={formatAdmissionDate(admission.admission_date || admission.admitted_at, rustV2Mode)} />
          <AdmissionSummaryField label="Ward & Bed" value={bedLocationLabel} />
          {rustV2Mode ? (
            admission.actual_discharge_date
              ? <AdmissionSummaryField label="Actual Discharge" value={formatAdmissionDate(admission.actual_discharge_date, true)} />
              : <AdmissionSummaryField label="Open discharge blockers" value={admission.open_discharge_blocker_count ?? 'Unavailable'} />
          ) : (
            <>
              <AdmissionSummaryField label="Expected Discharge" value={formatAdmissionDate(admission.expected_discharge_date)} />
              <AdmissionSummaryField label="Actual Discharge" value={formatAdmissionDate(admission.actual_discharge_date)} />
              <AdmissionSummaryField label="Admission Type" value={admissionTypeLabel} className="capitalize" />
              <AdmissionSummaryField label="Daily Rate" value={dailyRateLabel} />
              <AdmissionSummaryField label="Length of Stay" value={lengthOfStayLabel} />
              <AdmissionSummaryField label="Total Cost" value={totalCostLabel} />
              <AdmissionSummaryField label="Admitting Doctor" value={admittingDoctorName} />
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function AdmissionClinicalTabs({
  admission,
  dailyRateLabel,
  lengthOfStayLabel,
  totalCostLabel,
  patientId,
  user,
  rustV2Mode,
}) {
  const navigate = useNavigate();
  const patientPath = patientId && `/patients/${encodeURIComponent(patientId)}/chronicle`;
  const access = user?.accessContext;
  const canRecordVitals = !rustV2Mode || (access?.patient_visibility?.includes('full_clinical')
    && access.features?.includes('nursing') && userHasCapability(user, 'nursing.task.manage'));
  const canViewInvoices = rustV2Mode
    ? canAccessPath(user, '/billing/invoices')
    : userHasAnyRole(user, ROLE_GROUPS.BILLING);
  const canCreateInvoice = canViewInvoices && (!rustV2Mode || userHasCapability(user, 'billing.manage'));
  const openBilling = (path) => navigate(path, {
    state: { 'billing:invoicesPrivateFilters': { patientId, search: '' } },
  });
  const [activeTab, setActiveTab] = useUrlEnumParam({
    param: 'tab',
    values: ADMISSION_DETAIL_TABS,
    defaultValue: 'notes',
  });

  const billing = (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle>Billing Information</CardTitle>
      </CardHeader>
      <CardContent className="px-4">
        <div className="space-y-4">
          {!rustV2Mode && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <AdmissionSummaryField label="Daily Rate" value={dailyRateLabel} className="text-lg font-medium" />
              <AdmissionSummaryField label="Length of Stay" value={lengthOfStayLabel} className="text-lg font-medium" />
              <AdmissionSummaryField label="Total Room Cost" value={totalCostLabel} className="text-lg font-medium" />
              <AdmissionSummaryField
                label="Billing Status"
                value={admission.is_billed ? 'Billed' : 'Not Billed'}
                className="text-lg font-medium"
              />
            </div>
          )}
          {canViewInvoices && patientId ? (
            <>
              <p className="text-sm text-muted-foreground">Invoices cover all care for this patient. Check the services and dates before creating a new invoice.</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={() => openBilling('/billing/invoices')}>
                  View Invoices
                </Button>
                {canCreateInvoice && (
                  <Button variant="outline" onClick={() => openBilling('/billing/invoices/new')}>
                    Create Invoice
                  </Button>
                )}
              </div>
            </>
          ) : (
            <p className="text-muted-foreground">Contact billing staff to review this patient’s invoices.</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
  if (rustV2Mode && !canAccessPath(user, '/patients/:id/chronicle')) {
    return canViewInvoices || activeTab === 'billing' ? billing : null;
  }

  return (
    <Tabs value={activeTab} onValueChange={setActiveTab}>
      <TabsList>
        <TabsTrigger value="notes">
          <Clipboard className="size-4 mr-2" />
          Notes
        </TabsTrigger>
        <TabsTrigger value="vitals">
          <FileText className="size-4 mr-2" />
          Vital Signs
        </TabsTrigger>
        <TabsTrigger value="billing">
          <Receipt className="size-4 mr-2" />
          Billing
        </TabsTrigger>
      </TabsList>

      <TabsContent value="notes" className="mt-2">
        <Card className="gap-3 py-4">
          <CardHeader className="px-4">
            <CardTitle>Admission Notes</CardTitle>
          </CardHeader>
          <CardContent className="px-4">
            {!rustV2Mode && admission.admission_notes ? (
              <div className="whitespace-pre-wrap">{admission.admission_notes}</div>
            ) : (
              rustV2Mode ? (
                <Button variant="outline" disabled={!patientPath} onClick={() => navigate(patientPath)}>
                  Open Patient Chronicle
                </Button>
              ) : <p className="text-muted-foreground">No admission notes available.</p>
            )}
          </CardContent>
        </Card>

        {!rustV2Mode && admission.discharge_notes && (
          <Card className="mt-2">
            <CardHeader className="px-4">
              <CardTitle>Discharge Notes</CardTitle>
            </CardHeader>
            <CardContent className="px-4">
              <div className="whitespace-pre-wrap">{admission.discharge_notes}</div>
            </CardContent>
          </Card>
        )}
      </TabsContent>

      <TabsContent value="vitals" className="mt-2">
        <Card className="gap-3 py-4">
          <CardHeader className="px-4">
            <CardTitle>Vital Signs</CardTitle>
          </CardHeader>
          <CardContent className="px-4">
            <p className="text-sm text-muted-foreground">Review observations in Patient Chronicle.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="outline" disabled={!patientPath} onClick={() => navigate(patientPath)}>
                Open Patient Chronicle
              </Button>
              {canRecordVitals && ['admitted', 'discharge_pending', 'pending_discharge'].includes(admission.status) && (
                <Button variant="outline" disabled={!patientPath} onClick={() => navigate(`${patientPath}?action=vitals`)}>
                  <FileText className="size-4 mr-2" />
                  Record Vital Signs
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
      </TabsContent>

      <TabsContent value="billing" className="mt-2">
        {billing}
      </TabsContent>
    </Tabs>
  );
}

export default function AdmissionDetailPage() {
  const { admissionId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const scope = useAuthScope(user);
  return <AdmissionDetail key={`${scope}:${admissionId}`} admissionId={admissionId} navigate={navigate} user={user} />;
}

function AdmissionDetail({ admissionId, navigate, user }) {
  const [admission, setAdmission] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [requestingDischarge, setRequestingDischarge] = useState(false);

  const loadAdmission = useCallback(async () => {
    if (!admissionId) return;

    try {
      setLoading(true);
      setError(null);
      const data = await admissionsApi.getAdmission(admissionId);
      setAdmission(data);
    } catch {
      setError('Failed to load admission details. Please try again.');
    } finally {
      setLoading(false);
    }
  }, [admissionId]);

  // Fetch admission details
  useEffect(() => {
    loadAdmission();
  }, [loadAdmission]);

  const patientId = (typeof admission?.patient === 'object' && admission?.patient?.id)
    || admission?.patient_details?.id
    || admission?.patient_id
    || (typeof admission?.patient === 'string' && admission.patient)
    || null;

  const patientName = admission?.patient_name
    || getNameFromUser(admission?.patient_details?.user_details)
    || getNameFromUser(admission?.patient?.user_details)
    || getNameFromUser(admission?.patient?.user)
    || admission?.patient?.full_name
    || null;

  const bedDetails = admission?.bed_details;
  const wardDetails = bedDetails?.ward_details;

  const wardId = admission?.ward_id || wardDetails?.id
    || getNested(admission, ['bed', 'ward', 'id'])
    || null;

  const wardName = admission?.ward_name || wardDetails?.name
    || getNested(admission, ['bed', 'ward', 'name'])
    || null;

  const bedNumber = bedDetails?.bed_number
    || getNested(admission, ['bed', 'bed_number'])
    || null;

  const bedLocationLabel = wardName && bedNumber
    ? `${wardName} - Bed ${bedNumber}`
    : wardName || (bedNumber ? `Bed ${bedNumber}` : 'Not assigned');

  const doctorUser = admission?.admitting_doctor_details?.staff_details?.user_details
    || admission?.admitting_doctor?.staff?.user_details
    || admission?.admitting_doctor?.user
    || null;
  const admittingDoctorName = getNameFromUser(doctorUser) || admission?.admitting_doctor_name || 'Not assigned';

  const admissionTypeLabel = admission?.admission_type
    ? admission.admission_type.replace('_', ' ')
    : 'Not specified';

  const dailyRateLabel = admission?.daily_rate != null ? `$${admission.daily_rate}/night` : 'N/A';
  const totalCostLabel = admission?.total_cost != null ? `$${admission.total_cost}` : 'N/A';
  const lengthOfStayLabel = admission?.length_of_stay != null ? `${admission.length_of_stay} days` : 'N/A';

  const userRole = user?.user_type || user?.role;
  const rustV2Mode = isRustV2ApiMode();
  const canChart = rustV2Mode && canAccessPath(user, '/patients/:id/chronicle');
  const canManageDischarge = canChart && canReviewDischargeCancellation(user);
  const canRequestDischarge = canManageDischarge && admission?.status === 'admitted' && !admission.discharge_case_id;
  const canViewDischargeCase = rustV2Mode
    ? canManageDischarge && Boolean(admission?.discharge_case_id)
    : DISCHARGE_CASE_ROLES.has(userRole);
  const medicalDischargeAvailable = !rustV2Mode;
  const backToWardPath = wardId ? `/wards/${wardId}` : '/wards';
  const backLabel = wardId ? 'Back to Ward' : 'Back to Wards';
  const pageMeta = usePageMeta({
    title: 'Admission | Hospital Management System',
    breadcrumbs: [
      { label: 'Wards', path: '/wards' },
      ...(wardId && wardName ? [{ label: wardName, path: `/wards/${wardId}` }] : []),
      { label: 'Admission', path: `/admissions/${admissionId}` },
    ],
  });

  if (loading) {
    return (
      <PageState variant="loading">
        {pageMeta}
      </PageState>
    );
  }

  if (error) {
    return (
      <>
        {pageMeta}
        <PageState
          variant="error"
          title="Unable to load admission"
          description={error}
          action={() => loadAdmission()}
        />
      </>
    );
  }

  if (!admission) {
    return (
      <>
        {pageMeta}
        <PageState
          variant="empty"
          title="Admission not found"
          description="The requested admission could not be found."
          action={
            <Button variant="outline" onClick={() => navigate('/wards')}>
              Back to Wards
            </Button>
          }
        />
      </>
    );
  }

  async function handleRequestDischarge() {
    if (!admission?.id || !canRequestDischarge || requestingDischarge) {
      return;
    }
    try {
      setRequestingDischarge(true);
      setActionError(null);
      const dischargeCase = await dischargeApi.requestCase(admission.id);
      navigate(buildDischargeWorkflowPath({ dischargeCase, patientId, wardId }));
    } catch {
      setActionError('Unable to request discharge. Please try again.');
    } finally {
      setRequestingDischarge(false);
    }
  }

  return (
    <PageShell>
      {pageMeta}
      <PageHeader
        title={patientName || 'Admission'}
        actions={(
          <AdmissionHeaderActions
            admission={admission}
            canRequestDischarge={canRequestDischarge}
            canReviewDischarge={canManageDischarge && canAccessPath(user, '/ward-board')}
            canOpenProfile={rustV2Mode && !canChart && canAccessPath(user, '/patients/:id/profile')}
            backLabel={backLabel}
            backToWardPath={backToWardPath}
            medicalDischargeAvailable={medicalDischargeAvailable}
            onNavigate={navigate}
            onRequestDischarge={handleRequestDischarge}
            patientId={patientId}
            requestingDischarge={requestingDischarge}
            rustV2Mode={rustV2Mode}
          />
        )}
      >
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {(admission.medical_record_number || patientId) && (
            <span className="font-mono text-sm text-muted-foreground [overflow-wrap:anywhere]">
              {admission.medical_record_number ? `MRN ${admission.medical_record_number}` : `Patient ID: ${patientId}`}
            </span>
          )}
          <AdmissionStatusBadge status={admission.status} />
        </div>
      </PageHeader>

      <div className="space-y-4 p-3 sm:p-4">
        <AdmissionActionError message={actionError} />

        <AdmissionSummaryCard
          rustV2Mode={rustV2Mode}
          admission={admission}
          admissionTypeLabel={admissionTypeLabel}
          admittingDoctorName={admittingDoctorName}
          bedLocationLabel={bedLocationLabel}
          dailyRateLabel={dailyRateLabel}
          lengthOfStayLabel={lengthOfStayLabel}
          totalCostLabel={totalCostLabel}
        />

        {canViewDischargeCase && (
          <DischargeCasePanel
            admissionId={admission.id}
            patientId={patientId}
            dischargeCaseId={admission.discharge_case_id}
            title="Discharge Clearance"
            onCancelled={loadAdmission}
            onFinalized={(dischargedAt) => setAdmission((current) => current?.id === admission.id ? {
              ...current,
              status: 'discharged',
              admission_status: 'discharged',
              actual_discharge_date: dischargedAt,
            } : current)}
          />
        )}

        <AdmissionClinicalTabs
          patientId={patientId}
          user={user}
          rustV2Mode={rustV2Mode}
          admission={admission}
          dailyRateLabel={dailyRateLabel}
          lengthOfStayLabel={lengthOfStayLabel}
          totalCostLabel={totalCostLabel}
        />
      </div>
    </PageShell>
  );
}
