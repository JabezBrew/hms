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
import { useLocation, useParams, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import { toast } from 'sonner';
import { Button as AriaButton, Label, ListBox, ListBoxItem, Popover, Select, SelectValue } from 'react-aria-components';
import format from 'date-fns/format';
import parseISO from 'date-fns/parseISO';
import { cn } from '@/lib/utils';
import { usePatientDemographics, useUpdatePatient } from '@/features/patients/hooks/usePatientQueries';
import { usePatientInsurance } from '@/features/billing/hooks';
import { navigateToReturnTo } from '@/shared/lib/returnTo';
import { userHasCapability } from '@/shared/lib/access';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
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

function useDemographicsPageMeta({ fullName, id }) {
  const patientPath = id ? `/patients/${id}/profile` : '/patients';
  return usePageMeta({
    title: fullName
      ? `${fullName} Profile | Hospital Management System`
      : 'Patient Profile | Hospital Management System',
    breadcrumbs: [
      { label: 'Patients', path: '/patients' },
      { label: fullName || 'Patient Profile', path: patientPath },
    ],
  });
}

function PatientDemographicsLoadingState({ pageMeta }) {
  return (
    <>
      {pageMeta}
      <div className="min-h-[calc(100svh-10rem)] bg-transparent">
        <header className="bg-card border-b border-border">
          <div className="max-w-4xl mx-auto p-4 sm:p-6">
            <Skeleton className="h-8 w-32 mb-4" />
            <div className="flex items-start gap-4">
              <Skeleton className="size-16 rounded-xl" />
              <div>
                <Skeleton className="h-8 w-48 mb-2" />
                <Skeleton className="h-4 w-32" />
              </div>
            </div>
          </div>
        </header>
        <div className="max-w-4xl mx-auto px-4 sm:px-6 py-6 space-y-6">
          <Skeleton className="h-48 w-full rounded-xl" />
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

function DemographicsHeader({
  canEdit,
  dob,
  fullName,
  isEditing,
  isSaving,
  mrn,
  onBack,
  onCancelEdit,
  onEdit,
  onSave,
  rustV2,
}) {
  return (
    <header className="bg-card border-b border-border">
      <div className="max-w-4xl mx-auto p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <Button
            variant="ghost"
            size="sm"
            onClick={onBack}
            className="self-start -ml-2"
          >
            <ChevronLeft className="size-4 mr-1" />
            Patient Directory
          </Button>

          <div className="flex flex-wrap gap-2">
            {isEditing ? (
              <>
                <Button variant="outline" size="sm" onClick={onCancelEdit}>
                  <X className="size-4 mr-2" />
                  Cancel
                </Button>
                <Button size="sm" onClick={onSave} disabled={isSaving}>
                  <Save className="size-4 mr-2" />
                  {isSaving ? 'Saving...' : rustV2 ? 'Save personal information' : 'Save'}
                </Button>
              </>
            ) : canEdit ? (
              <Button variant="outline" size="sm" onClick={onEdit}>
                <Edit className="size-4 mr-2" />
                {rustV2 ? 'Edit personal information' : 'Edit'}
              </Button>
            ) : null}
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-start gap-4">
          <div className="size-16 sm:w-20 sm:h-20 rounded-xl sm:rounded-2xl bg-sky-500/20 flex items-center justify-center shrink-0">
            <User className="size-8 sm:h-10 sm:w-10 text-sky-600" />
          </div>

          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2 mb-1">
              <h1 className="font-display text-2xl sm:text-3xl text-foreground tracking-tight">
                {fullName || 'Unknown Patient'}
              </h1>
            </div>
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-xs font-medium bg-sky-500/10 text-sky-600 border-sky-500/30">
                <User className="size-3" />
                Patient
              </span>
              <span className="font-mono text-xs text-muted-foreground">
                {mrn}
              </span>
            </div>
            {dob && (
              <p className="text-sm text-muted-foreground">
                Born {format(parseISO(dob), 'MMMM d, yyyy')}
              </p>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}

function PersonalInformationSection({ form, identity, isEditing, nhisId, rustV2 }) {
  return (
    <section>
      <h2 className="font-display text-lg sm:text-xl text-foreground mb-4 flex items-center gap-2">
        <User className="size-5 text-muted-foreground" />
        Personal Information
      </h2>
      <div className="p-4 sm:p-6 rounded-xl sm:rounded-2xl bg-card/50 border border-border">
        {isEditing ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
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
                <Select name={field.name} selectedKey={field.value ?? null} onSelectionChange={field.onChange}>
                  <Label className="text-sm font-medium">Sex</Label>
                  <AriaButton ref={field.ref} onBlur={field.onBlur}
                    className="mt-2 flex h-9 w-full items-center justify-between rounded-md border border-input px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring">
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
          <div className="grid grid-cols-2 @2xl:grid-cols-4 gap-4">
            <InfoItem label="First Name" value={identity.first_name} icon={User} />
            <InfoItem label="Last Name" value={identity.last_name} icon={User} />
            <InfoItem label="Date of Birth" value={identity.date_of_birth ? format(parseISO(identity.date_of_birth), 'MMM d, yyyy') : null} icon={Calendar} />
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

function InsuranceSection({ insurance }) {
  return (
    <section>
      <h2 className="font-display text-lg sm:text-xl text-foreground mb-4 flex items-center gap-2">
        <Shield className="size-5 text-muted-foreground" />
        Insurance
      </h2>
      <div className="p-4 sm:p-6 rounded-xl sm:rounded-2xl bg-card/50 border border-border">
        {insurance ? (
          <div className="grid grid-cols-2 @2xl:grid-cols-4 gap-4">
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

function DemographicsQuickActions({
  canEdit,
  canWalkInCheckIn,
  isEditing,
  onEdit,
  onScheduleAppointment,
  onWalkInCheckIn,
}) {
  return (
    <section className="pt-4 border-t border-border">
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={onScheduleAppointment}>
          <CalendarPlus className="size-4 mr-2" />
          Schedule Appointment
        </Button>
        {canWalkInCheckIn && (
          <Button variant="default" size="sm" onClick={onWalkInCheckIn}>
            <Stethoscope className="size-4 mr-2" />
            Arrived Now
          </Button>
        )}
        {canEdit && !isEditing && (
          <Button variant="outline" size="sm" onClick={onEdit}>
            <Edit className="size-4 mr-2" />
            Edit Information
          </Button>
        )}
      </div>
    </section>
  );
}

/**
 * PatientDemographicsPage - Administrative patient detail view
 *
 * A demographics-focused patient detail page for non-clinical staff
 * (receptionists, billing, admin) to view and edit patient information
 * without accessing clinical data.
 *
 * Features:
 * - View patient demographics
 * - Edit patient demographics inline
 * - View insurance information
 * - Quick actions (schedule appointment)
 */
const PatientDemographicsPage = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [editingOwner, setEditingOwner] = useState(null);
  const [walkInOwner, setWalkInOwner] = useState(null);
  const { user } = useAuth();
  const scope = useAuthScope(user);
  const owner = `${scope}:${id}`;
  const walkInOpen = walkInOwner === owner;
  const rustV2 = isRustV2ApiMode();
  const network = useReadOnlyMode({ optional: true });
  const canEdit = !rustV2 || (userHasCapability(user, 'patient.update') && network?.canWrite() === true);
  const editing = canEdit && editingOwner === owner;

  // Fetch patient demographics
  const {
    data: patient,
    isLoading,
    isError,
    error,
  } = usePatientDemographics(id);

  // Fetch patient insurance
  const { data: insuranceData } = usePatientInsurance(id);
  const insurance = insuranceData?.results?.[0] || insuranceData?.[0];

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
  const canWalkInCheckIn = (user?.role === 'receptionist' || user?.role === 'admin')
    && (!rustV2 || (canStartIntake(user, 'outpatient') && network?.canWrite() === true
      && patient?.id === id && patient.record_status === 'registered' && patient.vital_status !== 'deceased'));

  const handleEdit = () => {
    form.reset(getDemographicsFormValues(patient, identity));
    setEditingOwner(owner);
  };

  // Handle save
  const onSubmit = async (data) => {
    if (!canEdit) return;
    try {
      const payload = getDemographicsUpdatePayload(data, rustV2, form.getFieldState('sex').isDirty);
      await updateMutation.mutateAsync({ id, data: payload });
      toast.success('Patient information updated');
      setEditingOwner(null);
    } catch (err) {
      toast.error(err.message || 'Failed to update patient');
    }
  };

  // Cancel edit
  const handleCancelEdit = () => {
    form.reset();
    setEditingOwner(null);
  };

  // Extract display data
  const fullName = isError || isLoading ? null : resolvePatientDisplayName(patient);
  const pageMeta = useDemographicsPageMeta({ fullName, id });
  const mrn = patient?.medical_record_number || 'N/A';
  const email = patient?.user_details?.email || patient?.user?.email;
  const phone = patient?.user_details?.phone_number || patient?.user?.phone_number;
  const nhisId = patient?.nhis_id;

  // Loading state
  if (isLoading) {
    return <PatientDemographicsLoadingState pageMeta={pageMeta} />;
  }

  // Error state
  if (isError) {
    return (
      <PatientDemographicsErrorState
        error={error}
        pageMeta={pageMeta}
        onBack={() => navigateToReturnTo(navigate, location, '/patients')}
      />
    );
  }

  return (
    <>
      {pageMeta}
      <div ref={profile} className="@container min-h-[calc(100svh-10rem)] bg-transparent">
        <DemographicsHeader
          canEdit={canEdit}
          dob={identity.date_of_birth}
          fullName={fullName}
          isEditing={editing}
          isSaving={updateMutation.isPending}
          mrn={mrn}
          onBack={() => navigateToReturnTo(navigate, location, '/patients')}
          onCancelEdit={handleCancelEdit}
          onEdit={handleEdit}
          onSave={form.handleSubmit(onSubmit)}
          rustV2={rustV2}
        />

      {/* Content */}
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6 sm:space-y-8">
        <Form {...form}>
          <PersonalInformationSection
            form={form}
            identity={identity}
            isEditing={editing}
            nhisId={nhisId}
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

        {rustV2 && id && patient?.id?.toLowerCase() === id.toLowerCase() && <PatientContactDetails patientId={id} />}

        <InsuranceSection insurance={insurance} />

        <DemographicsQuickActions
          canEdit={canEdit}
          canWalkInCheckIn={canWalkInCheckIn}
          isEditing={editing}
          onEdit={handleEdit}
          onScheduleAppointment={() => navigate('/appointments/create', { state: { patientId: id, fromPatientProfile: true } })}
          onWalkInCheckIn={() => setWalkInOwner(owner)}
        />
      </div>

        {rustV2 && canWalkInCheckIn && walkInOpen && (
          <PatientArrivalDialog
            patientId={id}
            name={fullName}
            mrn={mrn}
            scope={scope}
            onClose={() => setWalkInOwner(null)}
            onArrival={clinicId => navigate(`/clinics/${clinicId}/waiting-room`)}
          />
        )}
        {!rustV2 && <WalkInCheckInDialog
          open={walkInOpen}
          onOpenChange={open => setWalkInOwner(open ? owner : null)}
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
        <p className="font-mono text-[9px] sm:text-[10px] uppercase tracking-wider text-muted-foreground">
          {label}
        </p>
      </div>
      <p className="text-sm sm:text-base text-foreground break-words">
        {value || <span className="text-muted-foreground">-</span>}
      </p>
    </div>
  );
};

export default PatientDemographicsPage;
