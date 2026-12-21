import { useAuth } from '@/lib/auth';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { canAccessPath } from '@/shared/lib/workspaceAccess';
import { usePatientDemographics } from '@/features/patients/hooks/usePatientQueries';
import { usePatientInsurance, usePatientInvoices } from '@/features/billing/hooks';
import { formatInvoiceAmount } from '../invoiceMoney';

function RecentRecords({ title, query, patientId, empty, children }) {
  const rows = query.data?.results ?? query.data;
  if (query.isLoading) return <p role="status">Loading {title.toLowerCase()}…</p>;
  if (query.isError || !Array.isArray(rows) || rows.some(row => !row || ((isRustV2ApiMode() || row.patient_id) && row.patient_id !== patientId))) {
    return <p role="alert">{title} unavailable</p>;
  }
  return (
    <section>
      <h3 className="mb-1 font-heading font-semibold">{title}</h3>
      {rows.length ? <ul className="divide-y divide-border">{rows.slice(0, 3).map(children)}</ul> : <p>{empty}</p>}
    </section>
  );
}

// Only mounted for the expanded row. The patient reads are bounded and may
// contain mixed currencies, so report each balance exactly as supplied.
export function InvoicePatientDetails({ invoice }) {
  const patientId = invoice.patient;
  const { user } = useAuth();
  if (!patientId || (isRustV2ApiMode() && (!canAccessPath(user, '/patients/:id/profile') || !canAccessPath(user, '/billing')))) {
    return <p className="p-3" role="alert">Patient details unavailable</p>;
  }
  return <AuthorizedPatientDetails patientId={patientId} invoice={invoice} />;
}

function AuthorizedPatientDetails({ patientId, invoice }) {
  const details = usePatientDemographics(patientId);
  const records = useBillingRecords(patientId);
  const patient = details.data?.local_data ?? details.data;

  if (details.isLoading) return <p className="p-3" role="status">Loading patient details…</p>;
  if (details.isError || !patient || ((isRustV2ApiMode() || patient.id) && patient.id !== patientId)) {
    return <p className="p-3 text-destructive" role="alert">Patient details unavailable</p>;
  }

  const name = details.data.name || [patient.user_details?.first_name, patient.user_details?.last_name].filter(Boolean).join(' ') || invoice.patient_name;
  const birthDate = patient.user_details?.date_of_birth || patient.date_of_birth;
  const gender = patient.user_details?.gender || patient.gender;

  return (
    <section
      aria-label="Patient details"
      className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-4 border-t border-border bg-muted/40 p-3 text-sm [overflow-wrap:anywhere]"
    >
      <div>
        <h3 className="mb-1 font-heading font-semibold">{name}</h3>
        <p className="font-mono text-xs">MRN {patient.medical_record_number || invoice.patient_mrn || 'unavailable'}</p>
        {birthDate && <p>DOB {birthDate}</p>}
        {gender && <p>Gender {gender}</p>}
      </div>
      <Records patientId={patientId} {...records} />
    </section>
  );
}

function useBillingRecords(patientId) {
  const { user } = useAuth();
  const scope = useAuthScope(user);
  const params = isRustV2ApiMode() ? { limit: 3, authorization_scope: scope } : { limit: 3 };
  const insurance = usePatientInsurance(patientId, params);
  const invoices = usePatientInvoices(patientId, params);
  return { insurance, invoices };
}

export function BillingPatientRecords({ patientId }) {
  const { user } = useAuth();
  if (!patientId || !canAccessPath(user, '/billing')) return null;
  return <AuthorizedBillingRecords patientId={patientId} />;
}

function AuthorizedBillingRecords({ patientId }) {
  const records = useBillingRecords(patientId);
  return <Records patientId={patientId} {...records} />;
}

function Records({ patientId, insurance, invoices }) {
  return (
    <>
      <RecentRecords title="Insurance" query={insurance} patientId={patientId} empty="No insurance on file">
        {plan => (
          <li key={plan.id} className="py-1">
            <span>{plan.plan_name || plan.provider_name || 'Plan name unavailable'}</span>
            {plan.plan_name && plan.provider_name && <span> · {plan.provider_name}</span>}
            {plan.is_active === false && <span> · Inactive</span>}
            {plan.policy_number && <p className="font-mono text-xs">Policy {plan.policy_number}</p>}
            {plan.member_id && <p className="font-mono text-xs">Member {plan.member_id}</p>}
            {plan.coverage_percentage != null && <span className="ml-2 tabular-nums">{plan.coverage_percentage}%</span>}
          </li>
        )}
      </RecentRecords>
      <RecentRecords title="Recent invoice balances" query={invoices} patientId={patientId} empty="No invoices found">
        {row => (
          <li key={row.id} className="flex flex-wrap justify-between gap-1 py-1 tabular-nums">
            <span>{row.invoice_number}</span>
            <span>{formatInvoiceAmount(row.balance_due, row.currency)}</span>
          </li>
        )}
      </RecentRecords>
    </>
  );
}
