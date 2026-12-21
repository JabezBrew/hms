import Search from 'lucide-react/dist/esm/icons/search.js';
import Plus from 'lucide-react/dist/esm/icons/plus.js';
import Users from 'lucide-react/dist/esm/icons/users.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import X from 'lucide-react/dist/esm/icons/x.js';
import Star from 'lucide-react/dist/esm/icons/star.js';
import Pin from 'lucide-react/dist/esm/icons/pin.js';
import { memo, useState, useMemo, useCallback } from "react";
import { useNavigate, NavLink } from "react-router-dom";
import {
  useMyPatients,
  useRemoveFromMyPatients,
  useToggleMyPatientPin,
} from "@/features/patients/hooks/useMyPatientsQueries";
import { cn, normalizeApiResults } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import VirtualizedTable from '@/components/ui/VirtualizedTable';
import { useDebounce } from '@/hooks/use-debounce';
import { PageShell } from "@/shared/components/page/PageShell";
import { PageHeader } from "@/shared/components/page/PageHeader";
import { usePageMeta } from "@/shared/hooks/usePageMeta";
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';

const PatientTable = memo(VirtualizedTable);

function patientRowKey(patient, index) {
  return patient._contextKey ?? patient._listEntryId ?? patient.id ?? index;
}

function buildMyPatientRows(myPatientsData, rustV2Mode) {
  const entries = normalizeApiResults(myPatientsData);
  if (!entries.length) return [];

  const patientList = entries.map(entry => ({
    ...entry.patient_details,
    // A patient can appear in both the assigned and recent contexts.
    _contextKey: rustV2Mode ? `${entry.id}:${entry.notes}` : undefined,
    _listEntryId: entry.id,
    _isPinned: entry.is_pinned,
    _listNotes: entry.notes,
    _addedAt: entry.added_at,
  }));

  patientList.sort((a, b) => {
    if (a._isPinned && !b._isPinned) return -1;
    if (!a._isPinned && b._isPinned) return 1;
    return new Date(b._addedAt) - new Date(a._addedAt);
  });

  return patientList;
}

function filterMyPatientRows(rows, query) {
  if (!query) return rows;
  return rows.filter((patient) => {
    const name = getDisplayName(patient).toLowerCase();
    const mrn = (patient.medical_record_number || '').toLowerCase();
    return name.includes(query) || mrn.includes(query);
  });
}

function buildMyPatientStats(myPatientsData) {
  const entries = normalizeApiResults(myPatientsData);
  return {
    total: entries.length,
    pinned: entries.filter(entry => entry.is_pinned).length,
  };
}

/**
 * MyPatientsPage - Dedicated page for user's personal patient list
 *
 * Features:
 * - View manually curated patient list
 * - Pin/unpin patients
 * - Remove patients from list
 * - Filter by search query
 * - Sort by pinned first
 */
const MyPatientsPage = () => {
  const navigate = useNavigate();
  const [searchQuery, setSearchQuery] = useState("");
  const rustV2Mode = isRustV2ApiMode();
  const pageMeta = usePageMeta({
    title: 'My Patients | Hospital Management System',
    breadcrumbs: [
      { label: 'Patients', path: '/patients' },
      { label: 'My Patients', path: '/patients/my-patients' },
    ],
  });

  // Fetch My Patients data
  const {
    data: myPatientsData,
    isLoading,
    isError,
    refetch,
  } = useMyPatients();

  // Mutations
  const { mutate: removeFromMyPatients } = useRemoveFromMyPatients();
  const { mutate: togglePin } = useToggleMyPatientPin();

  const query = searchQuery.trim().toLowerCase();
  const debouncedQuery = useDebounce(query, 250);
  const appliedQuery = query ? debouncedQuery : '';
  const isFiltering = query !== appliedQuery;
  const rows = useMemo(() => buildMyPatientRows(myPatientsData, rustV2Mode), [myPatientsData, rustV2Mode]);
  const patients = useMemo(() => filterMyPatientRows(rows, appliedQuery), [rows, appliedQuery]);
  const stats = useMemo(() => buildMyPatientStats(myPatientsData), [myPatientsData]);

  // Event handlers
  const handleSearchChange = (e) => {
    setSearchQuery(e.target.value);
  };

  const handleClearSearch = () => {
    setSearchQuery("");
  };

  const handleRemoveFromMyPatients = useCallback((patientId) => {
    removeFromMyPatients(patientId);
  }, [removeFromMyPatients]);

  const handleTogglePin = useCallback((entryId) => {
    togglePin(entryId);
  }, [togglePin]);

  const handleStartConsultation = useCallback((patient) => {
    const patientId = patient?.id || patient?.patient_profile;
    if (patientId) {
      navigate(`/patients/${patientId}/chronicle?consultation=true`);
    }
  }, [navigate]);

  const handleOpenPatient = useCallback((patient) => {
    const patientId = patient?.id || patient?.patient_profile || patient?.local_data?.id;
    if (patientId) navigate(`/patients/${patientId}`);
  }, [navigate]);

  const handleAddPatient = () => {
    navigate('/patients');
  };

  const myPatientColumns = useMyPatientColumns({
    handleRemoveFromMyPatients,
    handleStartConsultation,
    handleTogglePin,
    isFiltering,
    rustV2Mode,
  });

  return (
    <PageShell>
      {pageMeta}
      <MyPatientsHeader
        rustV2Mode={rustV2Mode}
        searchQuery={searchQuery}
        stats={isLoading || isError ? null : stats}
        onAddPatient={handleAddPatient}
        onClearSearch={handleClearSearch}
        onRefresh={refetch}
        onSearchChange={handleSearchChange}
      />

      {/* Patient List */}
      <div className="@container/patients p-4 sm:px-6">
        {isError ? (
          <p role="alert" className="text-sm text-destructive">Your patient list could not load. Refresh to try again.</p>
        ) : isLoading ? (
          <LoadingSkeleton />
        ) : patients.length === 0 && isFiltering ? (
          <p role="status" className="text-sm text-muted-foreground">Filtering patients…</p>
        ) : patients.length === 0 ? (
          <EmptyState hasSearch={!!appliedQuery} rustV2Mode={rustV2Mode} onClear={handleClearSearch} />
        ) : (
          <div
            className={cn("min-w-0", isFiltering && "opacity-60")}
            aria-busy={isFiltering}
            inert={isFiltering ? '' : undefined}
          >
            <PatientTable
              rows={patients}
              rowKey={patientRowKey}
              rowHeight={68}
              columns={myPatientColumns}
              onRowClick={isFiltering ? undefined : handleOpenPatient}
              rowClassName="hover:bg-muted/30"
              stickyColumn={rustV2Mode ? 1 : 2}
              headerClassName="bg-muted/50 border-b border-border"
            />
          </div>
        )}
      </div>
    </PageShell>
  );
};

function useMyPatientColumns({
  handleRemoveFromMyPatients,
  handleStartConsultation,
  handleTogglePin,
  isFiltering,
  rustV2Mode,
}) {
  return useMemo(() => {
    const columns = [];

    if (!rustV2Mode) {
      columns.push({
        key: "pinned",
        header: "",
        width: "56px",
        render: (patient) => (
          <button
            type="button"
            disabled={isFiltering}
            aria-label={patient._isPinned ? 'Unpin patient' : 'Pin patient'}
            className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted"
            onClick={(event) => {
              event.stopPropagation();
              handleTogglePin(patient._listEntryId);
            }}
          >
            <Pin className={cn("size-4", patient._isPinned && "fill-current text-primary")} />
          </button>
        ),
      });
    }

    columns.push({
      key: "patient",
      header: "Patient",
      width: rustV2Mode ? "144px" : "240px",
      render: (patient) => (
        <div className="min-w-0">
          <p className="font-medium text-foreground">{getDisplayName(patient)}</p>
          <p className="font-mono text-xs text-muted-foreground">
            MRN: {patient.medical_record_number || "—"}
          </p>
        </div>
      ),
    });

    if (rustV2Mode) {
      columns.push({
        key: "context",
        header: <ContextColumns kind={<span>Context</span>} date={<span>Updated</span>} />,
        width: "116px",
        render: (patient) => (
          <ContextColumns
            kind={<span className="capitalize">{patient._listNotes || 'Unknown'}</span>}
            date={<span className="text-xs text-muted-foreground">{formatUpdateDate(patient._addedAt)}</span>}
          />
        ),
      });
    } else {
      columns.push({
        key: "notes",
        header: "Notes",
        width: "260px",
        render: (patient) => (
          <span className="truncate text-sm text-muted-foreground">
            {patient._listNotes || "No notes"}
          </span>
        ),
      });

      columns.push({
        key: "added",
        header: "Added",
        width: "180px",
        render: (patient) => (
          <span className="font-mono text-sm text-muted-foreground">
            {formatUpdateDate(patient._addedAt)}
          </span>
        ),
      });

      columns.push({
        key: "status",
        header: "Status",
        width: "120px",
        render: (patient) => (
          <Badge variant="outline" className="text-xs">
            {patient._isPinned ? "Pinned" : "Tracked"}
          </Badge>
        ),
      });
    }

    columns.push({
      key: "actions",
      header: "Actions",
      width: rustV2Mode ? "92px" : "240px",
      headerClassName: "text-right",
      render: (patient) => (
        <MyPatientRowActions
          patient={patient}
          disabled={isFiltering}
          rustV2Mode={rustV2Mode}
          onRemove={handleRemoveFromMyPatients}
          onStartConsultation={handleStartConsultation}
        />
      ),
    });

    return columns;
  }, [
    handleRemoveFromMyPatients,
    handleStartConsultation,
    handleTogglePin,
    isFiltering,
    rustV2Mode,
  ]);
}

const updateDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

function formatUpdateDate(value) {
  const date = value && new Date(value);
  return date && Number.isFinite(date.getTime()) ? updateDate.format(date) : '—';
}

function ContextColumns({ kind, date }) {
  return (
    <div className="grid items-center @min-[35rem]/patients:grid-cols-2">
      {kind}
      {date}
    </div>
  );
}

function MyPatientRowActions({
  patient,
  disabled,
  rustV2Mode,
  onRemove,
  onStartConsultation,
}) {
  return (
    <div className="flex items-center justify-end gap-2">
      <Button
        variant="ghost"
        size="sm"
        disabled={disabled}
        className="h-8 px-2 text-xs"
        onClick={(event) => {
          event.stopPropagation();
          onStartConsultation(patient);
        }}
      >
        Consult
      </Button>
      {!rustV2Mode && (
        <Button
          variant="ghost"
          size="sm"
          disabled={disabled}
          className="h-8 px-2 text-xs text-destructive"
          onClick={(event) => {
            event.stopPropagation();
            const patientId = patient?.id || patient?.patient_profile;
            onRemove(patientId);
          }}
        >
          Remove
        </Button>
      )}
    </div>
  );
}

function MyPatientsHeader({
  rustV2Mode,
  searchQuery,
  stats,
  onAddPatient,
  onClearSearch,
  onRefresh,
  onSearchChange,
}) {
  return (
    <PageHeader
      title="My Patients"
      description={stats && (rustV2Mode
        ? `${stats.total} ${stats.total === 1 ? 'context' : 'contexts'} in this list`
        : `${stats.total} patients${stats.pinned > 0 ? ` · ${stats.pinned} pinned` : ''}`)}
      size="md"
      actions={(
        <Button
          onClick={onAddPatient}
          variant="outline"
          size="sm"
          className="text-sm"
        >
          {rustV2Mode ? <Users className="size-4" /> : <Plus className="size-4" />}
          {rustV2Mode ? 'Open Registry' : 'Add from Registry'}
        </Button>
      )}
    >
      {!rustV2Mode && <MyPatientsTabs />}
      <MyPatientsSearch
        searchQuery={searchQuery}
        onClearSearch={onClearSearch}
        onRefresh={onRefresh}
        onSearchChange={onSearchChange}
      />
    </PageHeader>
  );
}

function MyPatientsTabs() {
  return (
    <div className="flex items-center gap-1 mt-4 bg-muted rounded-lg p-1 w-fit">
      <NavLink
        to="/patients"
        end
        className={({ isActive }) => cn(
          "px-4 py-2 rounded-md text-sm font-mono transition-colors flex items-center gap-2",
          isActive
            ? "bg-background text-foreground shadow-sm"
            : "text-muted-foreground hover:text-foreground"
        )}
      >
        <Users className="size-4" />
        All Patients
      </NavLink>
      <NavLink
        to="/patients/my-patients"
        className={({ isActive }) => cn(
          "px-4 py-2 rounded-md text-sm font-mono transition-colors flex items-center gap-2",
          isActive
            ? "bg-background text-foreground shadow-sm"
            : "text-muted-foreground hover:text-foreground"
        )}
      >
        <Star className="size-4" />
        My Patients
      </NavLink>
    </div>
  );
}

function MyPatientsSearch({
  searchQuery,
  onClearSearch,
  onRefresh,
  onSearchChange,
}) {
  return (
    <div className="mt-3 flex max-w-2xl items-center gap-2">
      <div className="relative min-w-0 flex-1">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
        <Input
          aria-label="Filter this list by name or MRN"
          placeholder="Filter your patients..."
          value={searchQuery}
          onChange={onSearchChange}
          className="pl-9 pr-8 text-sm bg-background"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={onClearSearch}
            aria-label="Clear patient filter"
            className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        )}
      </div>

      <div className="flex items-center justify-end gap-2">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Refresh my patients"
          onClick={() => onRefresh()}
          className="shrink-0 size-9"
        >
          <RefreshCw className="size-4" />
        </Button>
      </div>
    </div>
  );
}

/**
 * LoadingSkeleton
 */
const LoadingSkeleton = () => {
  return (
    <div className="space-y-3 rounded-xl border border-border/60 bg-card/40 p-4">
      <Skeleton className="h-10 w-full rounded-lg" />
      {Array.from({ length: 6 }).map((_, i) => (
        <Skeleton key={i} className="h-14 w-full rounded-lg" />
      ))}
    </div>
  );
};

/**
 * EmptyState
 */
const EmptyState = ({ hasSearch, onClear, rustV2Mode }) => {
  const navigate = useNavigate();

  if (hasSearch) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-center">
        <div className="size-16 rounded-full bg-muted flex items-center justify-center mb-4">
          <Search className="size-8 text-muted-foreground" />
        </div>
        <h3 className="font-display text-xl text-foreground mb-2">
          No matching patients
        </h3>
        <p className="text-muted-foreground text-sm mb-4 max-w-md">
          No patients in your list match your search.
        </p>
        <Button variant="outline" size="sm" onClick={onClear}>
          <X className="size-4 mr-2" />
          Clear Filter
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center justify-center py-16 text-center">
      <div className="size-16 rounded-full bg-muted flex items-center justify-center mb-4">
        <Star className="size-8 text-muted-foreground" />
      </div>
      <h3 className="font-display text-xl text-foreground mb-2">
        No patients in your list
      </h3>
      <p className="text-muted-foreground text-sm mb-4 max-w-md">
        {rustV2Mode ? 'Use Patient Directory to find a record.' : 'Add patients to your personal list for quick access.'}
      </p>
      <Button onClick={() => navigate('/patients')}>
        <Plus className="size-4 mr-2" />
        Browse Patient Directory
      </Button>
    </div>
  );
};

// Helper function
const getDisplayName = (patient) => {
  if (patient?.user_details) {
    const { first_name, last_name } = patient.user_details;
    return `${first_name || ''} ${last_name || ''}`.trim() || patient.name || "Unknown";
  }
  return patient?.name || "Unknown";
};

export default MyPatientsPage;
