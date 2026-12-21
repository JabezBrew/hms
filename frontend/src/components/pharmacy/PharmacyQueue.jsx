/* oxlint-disable react-doctor/prefer-useReducer -- These components keep independent UI states; a reducer would add dispatch indirection without a shared transition invariant. */
import Search from 'lucide-react/dist/esm/icons/search.js';
import Package from 'lucide-react/dist/esm/icons/package.js';
import CheckCircle from 'lucide-react/dist/esm/icons/circle-check-big.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import User from 'lucide-react/dist/esm/icons/user.js';
import Pill from 'lucide-react/dist/esm/icons/pill.js';
import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
import Clock from 'lucide-react/dist/esm/icons/clock.js';
import { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useDebounce } from '@/hooks/use-debounce';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { VirtualizedList } from '@/components/ui/VirtualizedList';
import { cn } from '@/lib/utils';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/client';
import { getWriteUncertaintySnapshot, subscribeWriteUncertainty } from '@/lib/api/v2/writeUncertainty';
import { useAuth } from '@/lib/auth';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { canReadDispensing } from '@/features/pharmacy/api/dispensingSafety';
import { dispensingScope } from '@/features/pharmacy/api/dispensingLocations';
import { DispensingConfirmationDialog } from '@/features/pharmacy/components/DispensingConfirmationDialog';
import { DispensingIssueRecovery } from '@/features/pharmacy/components/DispensingIssueRecovery';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { PageState } from '@/shared/components/page/PageState';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import format from 'date-fns/format';

import { toast } from 'sonner';
import { DispensingPatientDetails } from '@/features/pharmacy/components/DispensingPatientDetails';
import {
  usePendingDispensingGrouped,
  useBulkDispense
} from '@/features/nursing/hooks';

const MAX_UNVIRTUALIZED_MEDICATIONS = 40;
const MEDICATIONS_PER_SECTION = 6;

function formatQueueTime(timestamp) {
  if (!timestamp) return '-';
  try {
    return format(new Date(timestamp), 'h:mm a');
  } catch {
    return timestamp;
  }
}

function formatQueueDateTime(timestamp) {
  if (!timestamp) return '-';
  try {
    return format(new Date(timestamp), 'MMM d, h:mm a');
  } catch {
    return timestamp;
  }
}

function getQueuePatientName(med) {
  if (med.patient_name) return med.patient_name;
  if (med.patient_details?.user_details) {
    const { first_name: firstName, last_name: lastName } = med.patient_details.user_details;
    if (firstName || lastName) {
      return `${firstName || ''} ${lastName || ''}`.trim();
    }
  }
  return 'Unknown Patient';
}

function getQueuePatientMRN(med) {
  return med.patient_mrn || med.patient_details?.medical_record_number || '-';
}

function getQueuePatientWard(med) {
  return med.patient_ward || med.patient_details?.current_ward || 'Ward not recorded';
}

function getQueuePrescriberName(med) {
  if (med.prescriber_name) return med.prescriber_name;
  if (med.prescribed_by_details?.staff_details?.user_details) {
    const { first_name: firstName, last_name: lastName } = med.prescribed_by_details.staff_details.user_details;
    if (firstName || lastName) {
      return `Dr. ${firstName || ''} ${lastName || ''}`.trim();
    }
  }
  return '-';
}

function filterPendingMedications(pendingMeds, searchTerm) {
  const normalizedSearch = searchTerm.toLowerCase();
  return (pendingMeds || []).filter((med) => (
    med.medication_name?.toLowerCase().includes(normalizedSearch) ||
    getQueuePatientName(med).toLowerCase().includes(normalizedSearch) ||
    med.dosage?.toLowerCase().includes(normalizedSearch)
  ));
}

function groupMedicationsByPatient(medications) {
  return medications.reduce((acc, med) => {
    const patientId = med.patient;
    if (!acc[patientId]) {
      acc[patientId] = {
        firstMed: med,
        medications: []
      };
    }
    acc[patientId].medications.push(med);
    return acc;
  }, {});
}

// Window by medication count, even if a single patient fills the queue.
// Each section repeats the identity header and retains the complete patient
// group for overdue status and patient-wide selection.
function patientSections(groups, virtualize) {
  const sections = [];
  for (const [patientId, data] of Object.entries(groups)) {
    const count = data.medications.length;
    const size = virtualize ? MEDICATIONS_PER_SECTION : count;
    const hasOverdue = data.medications.some((med) => med.is_overdue);
    for (let start = 0; start < count; start += size) {
      sections.push({
        id: data.medications[start].id,
        patientId,
        data,
        hasOverdue,
        start,
        medications: count > size ? data.medications.slice(start, start + size) : data.medications,
      });
    }
  }
  return sections;
}

function QueueWindow({ items, grouped = false, virtualize, renderItem }) {
  if (!virtualize) {
    return (
      <div className={grouped ? 'space-y-4' : 'divide-y divide-border'}>
        {items.map(renderItem)}
      </div>
    );
  }

  return (
    <VirtualizedList
      items={items}
      threshold={1}
      height={grouped ? 600 : 550}
      useWindow={false}
      estimateSize={grouped ? 152 : 80}
      overscan={2}
      gap={grouped ? 16 : 0}
      className={grouped ? undefined : 'divide-y divide-border'}
      getItemKey={(item) => item.id}
      renderItem={renderItem}
    />
  );
}

function getMedicationDispenseIds(medication) {
  return medication.mar_entry_ids?.length
    ? medication.mar_entry_ids
    : [medication.mar_entry_id || medication.id];
}

function expandSelectedDispenseIds(pendingMeds, selectedMeds) {
  const groupsById = new Map((pendingMeds || []).map((med) => [med.id, med]));
  return selectedMeds.flatMap((groupId) => {
    const group = groupsById.get(groupId);
    if (!group) return [];
    if (group.mar_entry_ids?.length) return group.mar_entry_ids;
    return group.mar_entry_id ? [group.mar_entry_id] : [];
  });
}

function PharmacyQueueControls({
  bulkActionsAvailable,
  bulkDispensePending,
  onBulkDispense,
  onRefresh,
  onSearchChange,
  onViewModeChange,
  searchTerm,
  selectedCount,
  totalPatients,
  totalPending,
  updating,
  viewMode,
}) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-[1_1_18rem]">
          <Search aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
          <Input
            aria-label="Search by patient name or medication"
            placeholder="Search patient or medication"
            value={searchTerm}
            onChange={(event) => onSearchChange(event.target.value)}
            className="pl-10"
          />
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-1">
          <div className="flex min-w-0 rounded-lg bg-muted p-0.5">
            <button
              type="button"
              aria-pressed={viewMode === 'by-patient'}
              onClick={() => onViewModeChange('by-patient')}
              className={cn(
                "min-h-10 px-2 py-1.5 rounded-md text-sm font-medium transition-colors flex items-center gap-1.5 focus-visible:outline-2 focus-visible:outline-ring",
                viewMode === 'by-patient'
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <User aria-hidden="true" className="size-3.5" />
              By Patient
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'all'}
              onClick={() => onViewModeChange('all')}
              className={cn(
                "min-h-10 px-2 py-1.5 rounded-md text-sm font-medium transition-colors flex items-center gap-1.5 focus-visible:outline-2 focus-visible:outline-ring",
                viewMode === 'all'
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <Pill aria-hidden="true" className="size-3.5" />
              All Medications
            </button>
          </div>
          <Button variant="ghost" size="icon" aria-label="Refresh dispensing queue" onClick={onRefresh} className="size-10 shrink-0">
            <RefreshCw aria-hidden="true" className="size-4" />
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm text-muted-foreground">
        <p className="font-medium tabular-nums text-foreground" aria-live="polite">
          {updating ? 'Updating queue…' : (
            <>{totalPending} pending medication{totalPending === 1 ? '' : 's'} · {totalPatients} patient{totalPatients === 1 ? '' : 's'}</>
          )}
        </p>
        {!bulkActionsAvailable && <p>Dispense one medication at a time. Verify stock and location before issuing supply.</p>}
      </div>

      {bulkActionsAvailable && selectedCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-y border-border py-2">
          <span className="font-mono text-sm text-primary">
            {selectedCount} medication{selectedCount !== 1 ? 's' : ''} selected
          </span>
          <Button onClick={onBulkDispense} disabled={bulkDispensePending}>
            <Package className="size-4 mr-2" aria-hidden="true" />
            Dispense Selected
          </Button>
        </div>
      )}
    </>
  );
}

export function PharmacyQueue() {
  const { user } = useAuth();
  const network = useReadOnlyMode({ optional: true });
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
  if (isRustV2ApiMode() && (network?.canRead === false || !canReadDispensing(user))) return null;
  const scope = dispensingScope(user, transport);
  return <PharmacyQueueWorkspace key={scope} scope={scope} />;
}
function PharmacyQueueWorkspace({ scope }) {
  const issueInFlight = useRef(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedMeds, setSelectedMeds] = useState([]);
  const [showConfirmDialog, setShowConfirmDialog] = useState(false);
  const [confirmMedication, setConfirmMedication] = useState(null);
  const [unconfirmedIssues, setUnconfirmedIssues] = useState(() => new Set());
  const [unresolvedIssue, setUnresolvedIssue] = useState(null);
  const [viewMode, setViewMode] = useState('by-patient');
  const rustV2Mode = isRustV2ApiMode();
  const uncertainty = useSyncExternalStore(subscribeWriteUncertainty, getWriteUncertaintySnapshot, getWriteUncertaintySnapshot);
  const dispensingActionsAvailable = !rustV2Mode || Boolean(unresolvedIssue) || (!uncertainty.unavailable && !uncertainty.entries.length);
  const bulkActionsAvailable = !rustV2Mode;

  // Fetch pending dispensing (grouped per prescription so a "5 mg TDS x 7 days"
  // course shows as one row, not 21).
  const {
    data: pendingMeds,
    isLoading,
    isFetching,
    error,
    refetch
  } = usePendingDispensingGrouped(null, scope);

  // All dispenses (single or bulk) flow through bulk-dispense, since dispensing a
  // group means flipping every MAR entry it contains.
  const bulkDispenseMutation = useBulkDispense();
  const dispenseMutation = bulkDispenseMutation;

  // Queue searches are local. Never send patient names or medication text
  // to the queue endpoint or store them in a query key.
  const debouncedSearch = useDebounce(searchTerm, 250);
  const updating = Boolean(isFetching) || searchTerm !== debouncedSearch;
  const filteredMeds = useMemo(
    () => filterPendingMedications(pendingMeds, debouncedSearch),
    [pendingMeds, debouncedSearch],
  );
  const groupedByPatient = useMemo(() => groupMedicationsByPatient(filteredMeds), [filteredMeds]);
  const totalPatients = useMemo(() => Object.keys(groupedByPatient).length, [groupedByPatient]);
  const searchKey = useMemo(() => hashQueryValue(debouncedSearch), [debouncedSearch]);

  // Toggle medication selection
  const toggleMedSelection = (medId) => {
    if (!bulkActionsAvailable) return;
    setSelectedMeds(prev =>
      prev.includes(medId)
        ? prev.filter(id => id !== medId)
        : [...prev, medId]
    );
  };

  // Select all for a patient
  const selectAllForPatient = (patientId) => {
    if (!bulkActionsAvailable) return;
    const patientMeds = groupedByPatient[patientId]?.medications.map(m => m.id) || [];
    const allSelected = patientMeds.every(id => selectedMeds.includes(id));

    if (allSelected) {
      setSelectedMeds(prev => prev.filter(id => !patientMeds.includes(id)));
    } else {
      setSelectedMeds(prev => [...new Set([...prev, ...patientMeds])]);
    }
  };

  // Single dispense (a "row" is now a prescription group, so dispense flips every
  // MAR entry it represents — one supply issued covers all scheduled doses).
  const handleDispense = async (medication) => {
    if (issueInFlight.current || bulkDispenseMutation.isPending || unconfirmedIssues.has(medication?.id)) return;
    if (!dispensingActionsAvailable) {
      toast.error('Review the previous supply before dispensing again.');
      return;
    }
    issueInFlight.current = true;
    try {
      const ids = getMedicationDispenseIds(medication);
      await bulkDispenseMutation.mutateAsync(ids);
      toast.success(`${medication.medication_name} dispensed successfully`);
      setConfirmMedication(null);
      setShowConfirmDialog(false);
    } catch (error) {
      if (error?.name === 'PharmacyDispenseUnconfirmedError') setUnconfirmedIssues((current) => new Set([...current, medication.id]));
      toast.error(error.message || 'Failed to dispense medication');
    } finally { issueInFlight.current = false; }
  };

  // Bulk dispense — selectedMeds holds group ids; expand to the union of their
  // child MAR entry ids before posting.
  const handleBulkDispense = async () => {
    if (!bulkActionsAvailable) {
      toast.error('Dispense one medication at a time and verify the stock item, location and quantity.');
      return;
    }
    if (selectedMeds.length === 0) {
      toast.error('No medications selected');
      return;
    }

    const marIds = expandSelectedDispenseIds(pendingMeds, selectedMeds);

    try {
      const result = await bulkDispenseMutation.mutateAsync(marIds);
      toast.success(`${result.dispensed_count || marIds.length} doses dispensed`);
      setSelectedMeds([]);
    } catch (error) {
      toast.error(error.message || 'Failed to dispense medications');
    }
  };

  // Open confirm dialog
  const openConfirmDialog = (medication) => {
    if (!dispensingActionsAvailable || issueInFlight.current) return;
    if (rustV2Mode && unresolvedIssue && unresolvedIssue.medication.id !== medication.id) return;
    setConfirmMedication(unresolvedIssue?.medication || medication);
    setShowConfirmDialog(true);
  };

  const recovery = rustV2Mode && !unresolvedIssue && <DispensingIssueRecovery scope={scope} onAcknowledged={() => refetch()} />;
  if (!confirmMedication && (isLoading || error)) return <div className="space-y-4">
    {recovery}
    {error ? (
      <PageState variant="error" fullHeight={false} title="Dispensing queue unavailable" action={() => refetch()} />
    ) : (
      <PageState variant="loading" fullHeight={false} title="Loading dispensing queue" />
    )}
  </div>;

  const totalPending = filteredMeds.length;
  const totalSelected = selectedMeds.length;

  return (
    <div className="space-y-4">
      {recovery}
      {rustV2Mode && unresolvedIssue && !error && <div role="status" className="flex flex-wrap items-center gap-3 rounded-xl border border-border p-4">
        <p className="text-sm">An earlier supply issue needs review.</p>
        <Button type="button" variant="outline" onClick={() => openConfirmDialog(unresolvedIssue.medication)}>Review pending supply</Button>
      </div>}
      {!error && <>
      <PharmacyQueueControls
        bulkActionsAvailable={bulkActionsAvailable}
        bulkDispensePending={bulkDispenseMutation.isPending || updating}
        onBulkDispense={handleBulkDispense}
        onRefresh={() => refetch()}
        onSearchChange={setSearchTerm}
        onViewModeChange={setViewMode}
        searchTerm={searchTerm}
        selectedCount={totalSelected}
        totalPatients={totalPatients}
        totalPending={totalPending}
        updating={updating}
        viewMode={viewMode}
      />

      {/* Block stale row actions while filtering and reset scroll on each settled search. */}
      <fieldset
        className="min-w-0"
        key={searchKey}
        aria-label="Pending medications"
        aria-busy={updating}
        disabled={updating}
      >
        {!totalPending ? (
          <PageState
            variant="empty"
            fullHeight={false}
            title={debouncedSearch ? 'No matching medications' : 'Queue Empty'}
            description={debouncedSearch ? undefined : 'No medications pending dispensing at this time.'}
            icon={debouncedSearch ? Search : CheckCircle}
            action={debouncedSearch && <Button type="button" variant="outline" onClick={() => setSearchTerm('')}>Clear search</Button>}
          />
        ) : viewMode === 'by-patient' ? (
          <ByPatientView
            groupedByPatient={groupedByPatient}
            virtualize={totalPending > MAX_UNVIRTUALIZED_MEDICATIONS}
            selectedMeds={selectedMeds}
            toggleMedSelection={toggleMedSelection}
            selectAllForPatient={selectAllForPatient}
            openConfirmDialog={openConfirmDialog}
            dispenseMutation={dispenseMutation}
            getPatientName={getQueuePatientName}
            getPatientMRN={getQueuePatientMRN}
            getPatientWard={getQueuePatientWard}
            formatTime={formatQueueTime}
            dispensingActionsAvailable={dispensingActionsAvailable}
            selectionAvailable={bulkActionsAvailable}
          />
        ) : (
          <AllMedicationsView
            filteredMeds={filteredMeds}
            selectedMeds={selectedMeds}
            setSelectedMeds={setSelectedMeds}
            toggleMedSelection={toggleMedSelection}
            openConfirmDialog={openConfirmDialog}
            dispenseMutation={dispenseMutation}
            getPatientName={getQueuePatientName}
            getPatientMRN={getQueuePatientMRN}
            getPrescriberName={getQueuePrescriberName}
            formatDateTime={formatQueueDateTime}
            dispensingActionsAvailable={dispensingActionsAvailable}
            selectionAvailable={bulkActionsAvailable}
          />
        )}
      </fieldset>
      </>}

      {/* Confirm Dispense Dialog */}
      {rustV2Mode && showConfirmDialog && confirmMedication && <DispensingConfirmationDialog
        key={confirmMedication.id}
        medication={confirmMedication}
        unresolvedReview={unresolvedIssue?.review}
        queueAvailable={!error}
        onRefreshQueue={() => refetch()}
        onBusy={(busy) => { issueInFlight.current = busy; }}
        onUnconfirmed={(review) => setUnresolvedIssue({ medication: confirmMedication, review })}
        onConfirmed={() => setUnresolvedIssue(null)}
        onClose={() => { setShowConfirmDialog(false); setConfirmMedication(null); }}
      />}
      {!rustV2Mode && <Dialog open={showConfirmDialog} onOpenChange={(open) => { setShowConfirmDialog(open); if (!open) setConfirmMedication(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="font-display">Confirm Dispensing</DialogTitle>
            <DialogDescription>
              Please verify the medication details before dispensing.
            </DialogDescription>
          </DialogHeader>

          {confirmMedication && (
            <div className="space-y-4 py-4">
              {confirmMedication.is_overdue && (
                <div className="flex items-center gap-2 p-3 bg-destructive/10 border border-destructive/20 rounded-lg text-destructive">
                  <AlertTriangle aria-hidden="true" className="size-5 shrink-0" />
                  <span className="font-medium text-sm">This medication is overdue</span>
                </div>
              )}
              <div className="bg-muted/50 rounded-xl p-4 space-y-3">
                <DetailRow label="Patient" value={getQueuePatientName(confirmMedication)} highlight />
                <DetailRow label="MRN" value={getQueuePatientMRN(confirmMedication)} mono />
                <hr className="border-border" />
                <DetailRow label="Medication" value={confirmMedication.medication_name} highlight />
                <DetailRow label="Dosage" value={confirmMedication.dosage} />
                <DetailRow label="Route" value={confirmMedication.route} />
                <DetailRow label="Frequency" value={confirmMedication.frequency} />
                {confirmMedication.dose_count > 1 ? (
                  <>
                    <DetailRow
                      label="Doses to dispense"
                      value={`${confirmMedication.dose_count} doses (whole supply)`}
                      highlight
                    />
                    <DetailRow
                      label="Next due"
                      value={formatQueueDateTime(confirmMedication.scheduled_time)}
                      mono
                    />
                  </>
                ) : (
                  <DetailRow label="Scheduled" value={formatQueueDateTime(confirmMedication.scheduled_time)} mono />
                )}
                <hr className="border-border" />
                <DetailRow label="Prescribed by" value={getQueuePrescriberName(confirmMedication)} />
              </div>
            </div>
          )}

          {unconfirmedIssues.has(confirmMedication?.id) && <p role="alert" className="text-sm text-destructive">Supply may have been recorded. Close and review the refreshed queue and stock issue history before issuing more stock.</p>}
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowConfirmDialog(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => handleDispense(confirmMedication)}
              disabled={dispenseMutation.isPending || unconfirmedIssues.has(confirmMedication?.id) || (rustV2Mode && !confirmMedication?.inventory_item_id)}
            >
              {dispenseMutation.isPending ? 'Dispensing...' : 'Confirm Dispense'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>}
    </div>
  );
}

/**
 * DetailRow - Row for confirm dialog details
 */
const DetailRow = ({ label, value, mono, highlight }) => (
  <div className="flex justify-between items-center">
    <span className="text-muted-foreground text-sm">{label}</span>
    <span className={cn(
      "text-sm",
      mono && "font-mono",
      highlight && "font-medium text-foreground"
    )}>
      {value}
    </span>
  </div>
);

/**
 * ByPatientView - Medications grouped by patient
 */
const ByPatientView = ({
  groupedByPatient,
  virtualize,
  selectedMeds,
  toggleMedSelection,
  selectAllForPatient,
  openConfirmDialog,
  dispenseMutation,
  getPatientName,
  getPatientMRN,
  getPatientWard,
  formatTime,
  dispensingActionsAvailable,
  selectionAvailable,
}) => {
  const sections = useMemo(() => patientSections(groupedByPatient, virtualize), [groupedByPatient, virtualize]);
  const selected = useMemo(() => new Set(selectedMeds), [selectedMeds]);
  const [expanded, setExpanded] = useState(null);

  return (
    <QueueWindow
      grouped
      virtualize={virtualize}
      items={sections}
      renderItem={
        ({ id, patientId, data, medications, hasOverdue, start }) => {
          const allSelected = selectionAvailable && data.medications.every((med) => selected.has(med.id));
          const someSelected = selectionAvailable && data.medications.some((med) => selected.has(med.id));

          return (
            <article
              key={id}
              className={cn("border-y border-border", hasOverdue && "border-s-2 border-s-destructive")}
            >
              {/* Patient Header */}
              <header className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-border bg-muted/30 [overflow-wrap:anywhere]">
                <div className="flex min-w-0 items-center gap-3">
                  {selectionAvailable ? (
                    <Checkbox
                      aria-label="Select all medications for this patient"
                      checked={allSelected}
                      onCheckedChange={() => selectAllForPatient(patientId)}
                      className={someSelected && !allSelected ? 'opacity-50' : ''}
                    />
                  ) : null}
                  <div className="min-w-0">
                    <h2 className="font-display text-lg text-foreground">
                      {getPatientName(data.firstMed)}
                    </h2>
                    <p className="font-mono text-xs text-muted-foreground">
                      {getPatientMRN(data.firstMed)} · {medications.length < data.medications.length && (
                        <>{start + 1}–{start + medications.length} of </>
                      )}{data.medications.length} medication{data.medications.length !== 1 ? 's' : ''}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {hasOverdue && data.medications.length > medications.length && (
                    <span className="inline-flex items-center gap-1 text-sm font-medium text-destructive">
                      <AlertTriangle aria-hidden="true" className="size-4" />Overdue medication
                    </span>
                  )}
                  <span className="text-sm text-muted-foreground">{getPatientWard(data.firstMed)}</span>
                  <Button
                    variant="ghost"
                    aria-expanded={expanded === id}
                    onClick={() => setExpanded(expanded === id ? null : id)}
                  >
                    Patient
                  </Button>
                </div>
              </header>

              {expanded === id && (
                <div className="px-3">
                  <DispensingPatientDetails
                    medication={data.firstMed}
                    name={getPatientName(data.firstMed)}
                    mrn={getPatientMRN(data.firstMed)}
                    showOrder={false}
                  />
                </div>
              )}

              {/* Medications List */}
              <div className="divide-y divide-border">
                {medications.map(med => (
                  <div
                    key={med.id}
                    className={cn(
                      "flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-3 hover:bg-muted/30 transition-colors [overflow-wrap:anywhere]",
                      med.is_overdue && "bg-destructive/5"
                    )}
                  >
                    {selectionAvailable ? (
                      <Checkbox
                        aria-label="Select medication"
                        checked={selected.has(med.id)}
                        onCheckedChange={() => toggleMedSelection(med.id)}
                      />
                    ) : null}
                    <div className="min-w-0 flex-[1_1_15rem]">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-foreground">
                          {med.medication_name}
                        </span>
                        {med.is_overdue && (
                          <Badge variant="destructive" className="text-xs">
                            <AlertTriangle aria-hidden="true" className="size-3.5" />
                            Overdue
                          </Badge>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-0.5">
                        <span className="font-mono text-xs text-muted-foreground">
                          {med.dosage} · {med.route} · {med.frequency}
                        </span>
                        {med.dose_count > 1 && (
                          <Badge variant="outline" className="font-mono text-xs">
                            {med.dose_count} doses
                          </Badge>
                        )}
                        <span className={cn(
                          "font-mono text-xs flex items-center gap-1",
                          med.is_overdue ? "text-destructive" : "text-muted-foreground"
                        )}>
                          <Clock aria-hidden="true" className="size-3" />
                          {med.dose_count > 1 ? 'Next due ' : ''}{formatTime(med.scheduled_time)}
                        </span>
                      </div>
                    </div>
                    {dispensingActionsAvailable ? (
                      <Button
                        onClick={() => openConfirmDialog(med)}
                        disabled={dispenseMutation.isPending}
                      >
                        Dispense
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            </article>
          );
        }
      }
    />
  );
};

/**
 * AllMedicationsView - Flat list of all medications
 */
const AllMedicationsView = ({
  filteredMeds,
  selectedMeds,
  setSelectedMeds,
  toggleMedSelection,
  openConfirmDialog,
  dispenseMutation,
  getPatientName,
  getPatientMRN,
  getPrescriberName,
  formatDateTime,
  dispensingActionsAvailable,
  selectionAvailable,
}) => {
  const [expanded, setExpanded] = useState(null);
  const allSelected = selectedMeds.length === filteredMeds.length && filteredMeds.length > 0;

  return (
    <div className="border-y border-border">
      {/* Header */}
      <header className="flex items-center gap-3 px-4 py-3 border-b border-border bg-muted/30">
        {selectionAvailable ? (
          <Checkbox
            aria-label="Select all medications"
            checked={allSelected}
            onCheckedChange={(checked) => {
              if (checked) {
                setSelectedMeds(filteredMeds.map(m => m.id));
              } else {
                setSelectedMeds([]);
              }
            }}
          />
        ) : null}
        <h2 className="font-heading text-sm font-medium text-foreground">
          All Pending Medications ({filteredMeds.length})
        </h2>
      </header>

      {/* Medications List */}
      <QueueWindow
        items={filteredMeds}
        virtualize={filteredMeds.length > MAX_UNVIRTUALIZED_MEDICATIONS}
        renderItem={
          (med) => (
            <div
              key={med.id}
              className={cn(
                "flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-3 hover:bg-muted/30 transition-colors [overflow-wrap:anywhere]",
                med.is_overdue && "bg-destructive/5"
              )}
            >
              {selectionAvailable ? (
                <Checkbox
                  aria-label="Select medication"
                  checked={selectedMeds.includes(med.id)}
                  onCheckedChange={() => toggleMedSelection(med.id)}
                />
              ) : null}
              <div className="grid min-w-0 flex-[1_1_30rem] gap-x-4 gap-y-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,10rem),1fr))]">
                <div>
                  <p className="font-display text-base text-foreground">
                    {getPatientName(med)}
                  </p>
                  <p className="font-mono text-xs text-muted-foreground">
                    {getPatientMRN(med)}
                  </p>
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium text-sm text-foreground">
                      {med.medication_name}
                    </span>
                    {med.is_overdue && (
                      <Badge variant="destructive" className="text-xs">
                        <AlertTriangle aria-hidden="true" className="size-3.5" />
                        Overdue
                      </Badge>
                    )}
                    {med.dose_count > 1 && (
                      <Badge variant="outline" className="font-mono text-xs">
                        {med.dose_count} doses
                      </Badge>
                    )}
                  </div>
                  <p className="font-mono text-xs text-muted-foreground">
                    {med.dosage} · {med.route} · {med.frequency}
                  </p>
                </div>
                <div className="text-left">
                  <p className={cn(
                    "font-mono text-xs",
                    med.is_overdue ? "text-destructive" : "text-muted-foreground"
                  )}>
                    {med.dose_count > 1 ? 'Next due ' : ''}{formatDateTime(med.scheduled_time)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {getPrescriberName(med)}
                  </p>
                </div>
              </div>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                {dispensingActionsAvailable ? (
                  <Button
                    onClick={() => openConfirmDialog(med)}
                    disabled={dispenseMutation.isPending}
                  >
                    Dispense
                  </Button>
                ) : null}
                <Button
                  variant="ghost"
                  aria-expanded={expanded === med.id}
                  onClick={() => setExpanded(expanded === med.id ? null : med.id)}
                >
                  Patient
                </Button>
              </div>
              {expanded === med.id && (
                <DispensingPatientDetails
                  medication={med}
                  name={getPatientName(med)}
                  mrn={getPatientMRN(med)}
                  ward={getQueuePatientWard(med)}
                />
              )}
            </div>
          )
        }
      />
    </div>
  );
};
