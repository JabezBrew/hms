import ChevronLeft from 'lucide-react/dist/esm/icons/chevron-left.js';
import Edit from 'lucide-react/dist/esm/icons/square-pen.js';
import Save from 'lucide-react/dist/esm/icons/save.js';
import X from 'lucide-react/dist/esm/icons/x.js';
import User from 'lucide-react/dist/esm/icons/user.js';
import Phone from 'lucide-react/dist/esm/icons/phone.js';
import Mail from 'lucide-react/dist/esm/icons/mail.js';
import MapPin from 'lucide-react/dist/esm/icons/map-pin.js';
import Calendar from 'lucide-react/dist/esm/icons/calendar.js';
import Shield from 'lucide-react/dist/esm/icons/shield.js';
import AlertCircle from 'lucide-react/dist/esm/icons/circle-alert.js';
import CalendarPlus from 'lucide-react/dist/esm/icons/calendar-plus.js';
import Stethoscope from 'lucide-react/dist/esm/icons/stethoscope.js';
import FileText from 'lucide-react/dist/esm/icons/file-text.js';
import { useLayoutEffect, useRef, useState } from 'react';
import { Navigate, useLocation, useParams, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import { toast } from 'sonner';
import { Button as AriaButton, Label, ListBox, ListBoxItem, Popover, Select, SelectValue } from 'react-aria-components';
import format from 'date-fns/format';
import parseISO from 'date-fns/parseISO';
import { cn } from '@/lib/utils';
import { usePatientDemographics, useUpdatePatient } from '@/features/patients/hooks/usePatientQueries';
import { canManageAppointments } from '@/features/appointments/access';
import { BillingPatientRecords } from '@/features/billing/components/InvoicePatientDetails';
import { PatientProfileContext } from '../components/PatientProfileContext';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useUrlEnumParam } from '@/shared/hooks/useUrlEnumParam';
import { canAccessPath } from '@/shared/lib/workspaceAccess';
import { usePatientInsurance } from '@/features/billing/hooks';
import { navigateToReturnTo } from '@/shared/lib/returnTo';
import { userHasCapability } from '@/shared/lib/access';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { inputClasses, labelClasses } from '@/components/ui/field-classes';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { DatePicker } from '@/components/ui/date-picker';
import WalkInCheckInDialog from '@/features/clinics/components/WalkInCheckInDialog';
import { useAuthScope } from '@/features/auth/useAuthScope';
import { canStartIntake } from '@/shared/lib/features';
import PatientArrivalDialog from '@/features/patients/components/PatientArrivalDialog';
import { useAuth } from '@/lib/auth';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { usePageMeta } from '@/shared/hooks/usePageMeta';
import { resolvePatientDisplayName } from '@/features/patients/utils/resolvePatientDisplayName';
import PatientContactDetails from '@/features/patients/components/PatientContactDetails';

// Edit form validation schema
const demographicsSchema = z.object({
  first_name: z.string().min(1, 'First name is required'),
  last_name: z.string().min(1, 'Last name is required'),
  email: z.string().email('Invalid email').optional().or(z.literal('')),
  phone_number: z.string().optional(),
  date_of_birth: z.date().optional(),
  sex: z.enum(['female', 'male', 'other', 'unknown']).optional(),
  nhis_id: z.string().optional(),
  emergency_contact_name: z.string().optional(),
  emergency_contact_phone: z.string().optional(),
  emergency_contact_relationship: z.string().optional(),
  address_line1: z.string().optional(),
  address_line2: z.string().optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  postal_code: z.string().optional(),
  country: z.string().optional(),
});

const DEMOGRAPHICS_FORM_DEFAULTS = {
  first_name: '',
  last_name: '',
  email: '',
  phone_number: '',
  date_of_birth: undefined,
  sex: undefined,
  nhis_id: '',
  emergency_contact_name: '',
  emergency_contact_phone: '',
  emergency_contact_relationship: '',
  address_line1: '',
  address_line2: '',
  city: '',
  state: '',
  postal_code: '',
  country: '',
};

const ADDRESS_FORM_FIELDS = [
  ['address_line1', 'Address Line 1', 'sm:col-span-2'],
  ['address_line2', 'Address Line 2', 'sm:col-span-2'],
  ['city', 'City'],
  ['state', 'State/Region'],
  ['postal_code', 'Postal Code'],
  ['country', 'Country'],
];

const EMERGENCY_CONTACT_FORM_FIELDS = [
  ['emergency_contact_name', 'Contact Name'],
  ['emergency_contact_phone', 'Contact Phone'],
  ['emergency_contact_relationship', 'Relationship', 'e.g., Spouse, Parent'],
];

const SEX_LABELS = { female: 'Female', male: 'Male', other: 'Other', unknown: 'Unknown' };

function getDemographicsFormValues(patient, identity) {
  return {
    first_name: identity.first_name || '',
    last_name: identity.last_name || '',
    email: patient?.user_details?.email || patient?.user?.email || '',
    phone_number: patient?.user_details?.phone_number || patient?.user?.phone_number || '',
    date_of_birth: identity.date_of_birth ? parseISO(identity.date_of_birth) : undefined,
    sex: identity.gender,
    nhis_id: patient?.nhis_id || '',
    emergency_contact_name: patient?.emergency_contact_name || '',
    emergency_contact_phone: patient?.emergency_contact_phone || '',
    emergency_contact_relationship: patient?.emergency_contact_relationship || '',
    address_line1: patient?.address_line1 || '',
    address_line2: patient?.address_line2 || '',
    city: patient?.city || '',
    state: patient?.state || '',
    postal_code: patient?.postal_code || '',
    country: patient?.country || '',
  };
}

function getDemographicsUpdatePayload(data, rustV2, sexChanged) {
  const identity = {
    first_name: data.first_name,
    last_name: data.last_name,
    date_of_birth: data.date_of_birth ? format(data.date_of_birth, 'yyyy-MM-dd') : undefined,
  };
  if (rustV2) return { ...identity, ...(sexChanged ? { sex: data.sex } : {}) };
  return {
    user: {
      ...identity,
      email: data.email || undefined,
      phone_number: data.phone_number || undefined,
    },
    nhis_id: data.nhis_id || undefined,
    emergency_contact_name: data.emergency_contact_name || undefined,
    emergency_contact_phone: data.emergency_contact_phone || undefined,
    emergency_contact_relationship: data.emergency_contact_relationship || undefined,
    address_line1: data.address_line1 || undefined,
    address_line2: data.address_line2 || undefined,
    city: data.city || undefined,
    state: data.state || undefined,
    postal_code: data.postal_code || undefined,
    country: data.country || undefined,
  };
}

function useDemographicsPageMeta() {
  return usePageMeta({
    title: 'Patient Profile',
    breadcrumbs: [
      { label: 'Patients', path: '/patients' },
      { label: 'Patient Profile' },
    ],
  });
}

function PatientDemographicsLoadingState({ pageMeta }) {
  return (
    <>
      {pageMeta}
      <div className="min-h-[calc(100svh-10rem)] bg-transparent">
        <header className="bg-card border-b border-border">
          <div className="max-w-5xl mx-auto px-4 py-3">
            <Skeleton className="mb-2 h-8 w-32" />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <Skeleton className="mb-1 h-8 w-48" />
                <Skeleton className="h-4 w-40" />
              </div>
              <Skeleton className="h-8 w-56" />
            </div>
          </div>
        </header>
        <div className="max-w-5xl mx-auto p-4 space-y-4">
          <Skeleton className="h-32 w-full rounded-xl" />
          <Skeleton className="h-32 w-full rounded-xl" />
        </div>
      </div>
    </>
  );
}

function PatientDemographicsErrorState({ error, onBack, pageMeta }) {
  return (
    <>
      {pageMeta}
      <div className="min-h-[calc(100svh-10rem)] bg-transparent flex items-center justify-center">
        <div className="text-center">
          <AlertCircle className="size-12 text-destructive mx-auto mb-4" />
          <h2 className="text-lg font-semibold mb-2">Failed to load patient</h2>
          <p className="text-muted-foreground mb-4">{error?.message}</p>
          <Button onClick={onBack}>Go Back</Button>
        </div>
      </div>
    </>
  );
}

function DemographicsHeader({ children, dob, fullName, mrn, onBack }) {
  return (
    <header className="border-b border-border bg-card">
      <div className="mx-auto max-w-5xl px-4 pb-4 pt-2 @2xl:px-6">
        <Button variant="ghost" size="sm" onClick={onBack} className="-ml-2 mb-1">
          <ChevronLeft className="size-4" />
          Patient Directory
        </Button>
        <div className="flex flex-col gap-3 @xl:flex-row @xl:items-center @xl:justify-between">
          <div className="min-w-0">
            <h1 className="font-display text-2xl tracking-tight text-foreground wrap-anywhere">
              {fullName || 'Unknown Patient'}
            </h1>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm text-muted-foreground">
              <span className="wrap-anywhere">MRN <span className="font-mono text-foreground">{mrn}</span></span>
              {dob && <span>Born {format(parseISO(dob), 'MMM d, yyyy')}</span>}
            </div>
          </div>
          {children}
        </div>
      </div>
    </header>
  );
}

function PersonalInformationSection({
  canEdit, form, identity, isEditing, isSaving, nhisId, onCancelEdit, onEdit, onSave, rustV2,
}) {
  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-lg text-foreground">Personal Information</h2>
        {isEditing ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={onCancelEdit}>
              <X className="size-4" />
              Cancel
            </Button>
            <Button size="sm" onClick={onSave} disabled={isSaving}>
              <Save className="size-4" />
              {isSaving ? 'Saving...' : rustV2 ? 'Save personal information' : 'Save'}
            </Button>
          </div>
        ) : canEdit ? (
          <Button variant="outline" size="sm" onClick={onEdit}>
            <Edit className="size-4" />
            {rustV2 ? 'Edit personal information' : 'Edit'}
          </Button>
        ) : null}
      </div>
      <div>
        {isEditing ? (
          <div className="grid grid-cols-1 gap-3 @lg:grid-cols-2 @4xl:grid-cols-4">
            <FormField
              control={form.control}
              name="first_name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>First Name</FormLabel>
                  <FormControl>
                    <Input {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="last_name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Last Name</FormLabel>
                  <FormControl>
                    <Input {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="date_of_birth"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Date of Birth</FormLabel>
                  <FormControl>
                    <DatePicker date={field.value} setDate={(value) => { if (value) field.onChange(value); }} closeOnSelect />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            {rustV2 && <FormField control={form.control} name="sex" render={({ field }) => (
              <FormItem>
                <Select className="grid gap-2" name={field.name} selectedKey={field.value ?? null} onSelectionChange={field.onChange}>
                  <Label className={cn(labelClasses)}>Sex</Label>
                  <AriaButton ref={field.ref} onBlur={field.onBlur}
                    className={cn(inputClasses, 'items-center justify-between')}>
                    <SelectValue />
                    <span aria-hidden="true">⌄</span>
                  </AriaButton>
                  <Popover isNonModal className="z-50 w-(--trigger-width) rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md">
                    <ListBox className="outline-none">
                      {Object.entries(SEX_LABELS).map(([key, label]) => (
                        <ListBoxItem key={key} id={key} className="cursor-default rounded-sm px-2 py-1 text-sm outline-none data-focused:bg-accent data-focused:text-accent-foreground data-selected:font-semibold">{label}</ListBoxItem>
                      ))}
                    </ListBox>
                  </Popover>
                </Select>
                <FormMessage />
              </FormItem>
            )} />}
            {!rustV2 && <FormField
              control={form.control}
              name="nhis_id"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>NHIS ID</FormLabel>
                  <FormControl>
                    <Input {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />}
          </div>
        ) : (
          <div className="grid grid-cols-2 @xl:grid-cols-4 gap-4">
            <InfoItem label="First Name" value={identity.first_name} />
            <InfoItem label="Last Name" value={identity.last_name} />
            <InfoItem label="Date of Birth" value={identity.date_of_birth ? format(parseISO(identity.date_of_birth), 'MMM d, yyyy') : null} />
            {rustV2 && <InfoItem label="Sex" value={SEX_LABELS[identity.gender]} />}
            {!rustV2 && <InfoItem label="NHIS ID" value={nhisId} icon={FileText} />}
          </div>
        )}
      </div>
    </section>
  );
}

function ContactInformationSection({ email, form, isEditing, phone }) {
  return (
    <section>
      <h2 className="font-display text-lg sm:text-xl text-foreground mb-4 flex items-center gap-2">
        <Phone className="size-5 text-muted-foreground" />
        Contact Information
      </h2>
      <div className="p-4 sm:p-6 rounded-xl sm:rounded-2xl bg-card/50 border border-border">
        {isEditing ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <FormField
              control={form.control}
              name="email"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Email</FormLabel>
                  <FormControl>
                    <Input type="email" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="phone_number"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Phone Number</FormLabel>
                  <FormControl>
                    <Input {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-6">
            <ContactLink icon={Mail} label="Email" href={email ? `mailto:${email}` : null} value={email} />
            <ContactLink icon={Phone} label="Phone" href={phone ? `tel:${phone}` : null} value={phone} />
          </div>
        )}
      </div>
    </section>
  );
}

function ContactLink({ href, icon: Icon, label, value }) {
  return (
    <div className="flex items-center gap-3">
      <div className="size-10 rounded-lg bg-muted flex items-center justify-center shrink-0">
        <Icon className="size-5 text-muted-foreground" />
      </div>
      <div className="min-w-0">
        <p className="font-mono text-[10px] sm:text-xs uppercase tracking-wider text-muted-foreground">
          {label}
        </p>
        {href ? (
          <a href={href} className="text-sm text-foreground hover:text-primary transition-colors truncate block">
            {value}
          </a>
        ) : (
          <p className="text-sm text-muted-foreground">Not provided</p>
        )}
      </div>
    </div>
  );
}

function AddressSection({ form, isEditing, patient }) {
  return (
    <section>
      <h2 className="font-display text-lg sm:text-xl text-foreground mb-4 flex items-center gap-2">
        <MapPin className="size-5 text-muted-foreground" />
        Address
      </h2>
      <div className="p-4 sm:p-6 rounded-xl sm:rounded-2xl bg-card/50 border border-border">
        {isEditing ? (
          <AddressFormFields form={form} />
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 sm:gap-6">
            <InfoItem label="Address Line 1" value={patient?.address_line1} icon={MapPin} className="col-span-2 sm:col-span-3" />
            {patient?.address_line2 && (
              <InfoItem label="Address Line 2" value={patient.address_line2} className="col-span-2 sm:col-span-3" />
            )}
            <InfoItem label="City" value={patient?.city} />
            <InfoItem label="State/Region" value={patient?.state} />
            <InfoItem label="Postal Code" value={patient?.postal_code} />
            <InfoItem label="Country" value={patient?.country} />
          </div>
        )}
      </div>
    </section>
  );
}

function AddressFormFields({ form }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
      {ADDRESS_FORM_FIELDS.map(([name, label, className]) => (
        <FormField
          key={name}
          control={form.control}
          name={name}
          render={({ field }) => (
            <FormItem className={className}>
              <FormLabel>{label}</FormLabel>
              <FormControl>
                <Input {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      ))}
    </div>
  );
}

function EmergencyContactSection({ form, isEditing, patient }) {
  return (
    <section>
      <h2 className="font-display text-lg sm:text-xl text-foreground mb-4 flex items-center gap-2">
        <AlertCircle className="size-5 text-muted-foreground" />
        Emergency Contact
      </h2>
      <div className="p-4 sm:p-6 rounded-xl sm:rounded-2xl bg-card/50 border border-border">
        {isEditing ? (
          <EmergencyContactFormFields form={form} />
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 sm:gap-6">
            <InfoItem label="Contact Name" value={patient?.emergency_contact_name} icon={User} />
            <InfoItem label="Contact Phone" value={patient?.emergency_contact_phone} icon={Phone} />
            <InfoItem label="Relationship" value={patient?.emergency_contact_relationship} />
          </div>
        )}
      </div>
    </section>
  );
}

function EmergencyContactFormFields({ form }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
      {EMERGENCY_CONTACT_FORM_FIELDS.map(([name, label, placeholder]) => (
        <FormField
          key={name}
          control={form.control}
          name={name}
          render={({ field }) => (
            <FormItem>
              <FormLabel>{label}</FormLabel>
              <FormControl>
                <Input {...field} placeholder={placeholder} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      ))}
    </div>
  );
}

function LegacyInsuranceSection({ id }) {
  const { data } = usePatientInsurance(id);
  const insurance = data?.results?.[0] || data?.[0];
  return (
    <section className="space-y-2 rounded-xl border border-border bg-card p-4">
      <h2 className="font-display text-lg text-foreground">Insurance</h2>
      <div>
        {insurance ? (
          <div className="grid grid-cols-2 @xl:grid-cols-4 gap-4">
            <InfoItem label="Provider" value={insurance.plan_details?.provider_name || insurance.provider_name} icon={Shield} />
            <InfoItem label="Plan" value={insurance.plan_details?.name || insurance.plan_name} />
            <InfoItem label="Policy Number" value={insurance.policy_number} />
            <InfoItem
              label="Valid Until"
              value={insurance.valid_until ? format(new Date(insurance.valid_until), 'MMM d, yyyy') : 'Ongoing'}
              icon={Calendar}
            />
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">No insurance information on file</p>
        )}
      </div>
    </section>
  );
}

function RegistrationInsurance({ id, scope }) {
  const query = usePatientInsurance(id, { limit: 3, authorization_scope: scope });
  if (query.isPending) return <p role="status">Loading insurance…</p>;
  const rows = query.data?.results;
  if (query.isError || !Array.isArray(rows) || rows.some(row => row?.patient_id !== id)) {
    return <p role="alert">Insurance unavailable</p>;
  }
  return (
    <section className="space-y-2 rounded-xl border border-border bg-card p-4 text-sm">
      <h2 className="font-heading font-semibold">Insurance</h2>
      {rows.length ? <ul className="divide-y divide-border">
        {rows.map(row => (
          <li key={row.id} className="flex flex-wrap gap-x-4 gap-y-1 py-1 wrap-anywhere">
            <span>{row.provider_name} · {row.plan_name}</span>
            <span className="font-mono">Policy {row.policy_number}</span>
            {row.member_id && <span className="font-mono">Member {row.member_id}</span>}
            {row.is_active === false && <span>Inactive</span>}
          </li>
        ))}
      </ul> : <p>No insurance on file.</p>}
    </section>
  );
}

const PROFILE_TABS = ['profile', 'billing'];

function PatientDemographicsPage() {
  const { id } = useParams();
  const { user } = useAuth();
  const scope = useAuthScope(user);
  if (!canAccessPath(user, '/patients/:id/profile')) return <Navigate replace to="/unauthorized" />;
  return <PatientProfile key={`${scope}:${user.role || user.user_type}:${id}`} id={id} user={user} scope={scope} />;
}

function PatientProfile({ id, user, scope }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [editingRequested, setEditingRequested] = useState(false);
  const [walkInOpen, setWalkInOpen] = useState(false);
  const rustV2 = isRustV2ApiMode();
  const network = useReadOnlyMode({ optional: true });
  const role = user.role || user.user_type;
  const billing = rustV2 && role === 'billing';
  const reception = rustV2 && ['receptionist', 'front_desk'].includes(role);
  const showRegistrationInsurance = reception && userHasCapability(user, 'billing.view')
    && user.accessContext.features.includes('billing') && user.accessContext.patient_visibility.includes('billing');
  const [tab, setTab] = useUrlEnumParam({ param: 'tab', values: PROFILE_TABS, defaultValue: 'billing' });
  const canEdit = !rustV2 || (!billing && userHasCapability(user, 'patient.update') && network?.canWrite() === true);
  const canSchedule = !rustV2 || (!billing && canManageAppointments(user) && network?.canWrite() === true);
  const editing = canEdit && editingRequested;

  // Fetch patient demographics
  const {
    data: patient,
    isLoading,
    isError,
    error,
  } = usePatientDemographics(id);

  // Update mutation
  const updateMutation = useUpdatePatient();

  // Form setup
  const form = useForm({
    resolver: zodResolver(demographicsSchema),
    defaultValues: DEMOGRAPHICS_FORM_DEFAULTS,
  });
  const profile = useRef(null);
  const { setFocus } = form;
  useLayoutEffect(() => {
    if (isLoading || isError) return;
    // The shell retains its scroll position when navigating from a registration result.
    profile.current?.scrollIntoView?.({ block: 'start' });
    if (editing) setFocus('first_name');
  }, [id, isLoading, isError, editing, setFocus]);

  const identity = rustV2 ? (patient ?? {}) : {
    first_name: patient?.user_details?.first_name || patient?.user?.first_name,
    last_name: patient?.user_details?.last_name || patient?.user?.last_name,
    date_of_birth: patient?.user_details?.date_of_birth || patient?.user?.date_of_birth,
  };
  const canWalkInCheckIn = (reception || (!rustV2 && ['receptionist', 'admin'].includes(user?.role)))
    && (!rustV2 || (canStartIntake(user, 'outpatient') && network?.canWrite() === true
      && patient?.id === id && patient.record_status === 'registered' && patient.vital_status !== 'deceased'));

  const handleEdit = () => {
    form.reset(getDemographicsFormValues(patient, identity));
    setEditingRequested(true);
  };

  // Handle save
  const onSubmit = async (data) => {
    if (!canEdit) return;
    try {
      const payload = getDemographicsUpdatePayload(data, rustV2, form.getFieldState('sex').isDirty);
      await updateMutation.mutateAsync({ id, data: payload });
      toast.success('Patient information updated');
      setEditingRequested(false);
    } catch {
      toast.error('Failed to update patient');
    }
  };

  // Cancel edit
  const handleCancelEdit = () => {
    form.reset();
    setEditingRequested(false);
  };

  // Extract display data
  const fullName = isError || isLoading ? null : resolvePatientDisplayName(patient);
  const pageMeta = useDemographicsPageMeta();
  const mrn = patient?.medical_record_number || 'N/A';
  const email = patient?.user_details?.email || patient?.user?.email;
  const phone = patient?.user_details?.phone_number || patient?.user?.phone_number;
  const nhisId = patient?.nhis_id;

  // Loading state
  if (isLoading) {
    return <PatientDemographicsLoadingState pageMeta={pageMeta} />;
  }

  // Error state
  if (isError || (rustV2 && patient?.id?.toLowerCase() !== id.toLowerCase())) {
    return (
      <PatientDemographicsErrorState
        error={rustV2 ? null : error}
        pageMeta={pageMeta}
        onBack={() => navigateToReturnTo(navigate, location, '/patients')}
      />
    );
  }

  const personalDetails = (
    <Form {...form}>
      <PersonalInformationSection
        canEdit={canEdit}
        form={form}
        identity={identity}
        isEditing={editing}
        isSaving={updateMutation.isPending}
        nhisId={nhisId}
        onCancelEdit={handleCancelEdit}
        onEdit={handleEdit}
        onSave={form.handleSubmit(onSubmit)}
        rustV2={rustV2}
      />

      {!rustV2 && (
        <>
          <ContactInformationSection email={email} form={form} isEditing={editing} phone={phone} />
          <AddressSection form={form} isEditing={editing} patient={patient} />
          <EmergencyContactSection form={form} isEditing={editing} patient={patient} />
        </>
      )}
    </Form>
  );

  return (
    <>
      {pageMeta}
      <div ref={profile} className="@container min-h-[calc(100svh-10rem)] bg-transparent">
        <DemographicsHeader
          dob={identity.date_of_birth}
          fullName={fullName}
          mrn={mrn}
          onBack={() => navigateToReturnTo(navigate, location, '/patients')}
        >
          <div className="flex shrink-0 flex-wrap gap-2">
            {canSchedule && <Button
              variant="outline"
              size="sm"
              onClick={() => navigate('/appointments/create', { state: { patientId: id, fromPatientProfile: true } })}
            >
              <CalendarPlus className="size-4" />
              Schedule Appointment
            </Button>}
            {canWalkInCheckIn && (
              <Button size="sm" onClick={() => setWalkInOpen(true)}>
                <Stethoscope className="size-4" />
                Arrived Now
              </Button>
            )}
          </div>
        </DemographicsHeader>

        <div className="mx-auto max-w-5xl space-y-4 p-4 @2xl:px-6">
          {reception && <PatientProfileContext id={id} scope={scope} user={user} code={patient.medical_record_number} />}
          {billing ? (
            <Tabs value={tab} onValueChange={value => setTab(value, () => ({ state: location.state }))}>
              <TabsList aria-label="Patient profile">
                <TabsTrigger value="profile">Identity</TabsTrigger>
                <TabsTrigger value="billing">Billing &amp; insurance</TabsTrigger>
              </TabsList>
              <TabsContent value="profile">{personalDetails}</TabsContent>
              <TabsContent value="billing" className="space-y-4">
                <PatientProfileContext id={id} scope={scope} user={user} billing />
                <div className="grid gap-4 rounded-xl border border-border bg-card p-4 text-sm wrap-anywhere @xl:grid-cols-2">
                  <BillingPatientRecords patientId={id} />
                </div>
              </TabsContent>
            </Tabs>
          ) : (
            <>
              {personalDetails}
              {showRegistrationInsurance && <RegistrationInsurance id={id} scope={scope} />}
              {rustV2 ? <PatientContactDetails patientId={id} /> : <LegacyInsuranceSection id={id} />}
            </>
          )}

          {canEdit && !editing && (
            <Button variant="ghost" size="sm" onClick={handleEdit}>
              <Edit className="size-4" />
              Edit Information
            </Button>
          )}
        </div>

        {rustV2 && canWalkInCheckIn && walkInOpen && (
          <PatientArrivalDialog
            patientId={id}
            name={fullName}
            mrn={mrn}
            scope={scope}
            onClose={() => setWalkInOpen(false)}
            onArrival={clinicId => navigate(`/clinics/${clinicId}/waiting-room`)}
          />
        )}
        {!rustV2 && <WalkInCheckInDialog
          open={walkInOpen}
          onOpenChange={setWalkInOpen}
          patientId={id}
          onSuccess={(_result, context) => {
            if (context?.clinicId) {
              navigate(`/clinics/${context.clinicId}/waiting-room`);
            }
          }}
        />}
      </div>
    </>
  );
};

/**
 * InfoItem - Reusable info display component
 */
const InfoItem = ({ label, value, icon: Icon, className }) => {
  return (
    <div className={cn("min-w-0", className)}>
      <div className="flex items-center gap-1.5 mb-1">
        {Icon && <Icon className="size-3.5 text-muted-foreground" />}
        <p className="text-xs font-medium text-muted-foreground">
          {label}
        </p>
      </div>
      <p className="text-sm text-foreground wrap-anywhere">
        {value || <span className="text-muted-foreground">-</span>}
      </p>
    </div>
  );
};

export default PatientDemographicsPage;
