import Search from 'lucide-react/dist/esm/icons/search.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import X from 'lucide-react/dist/esm/icons/x.js';
import Pin from 'lucide-react/dist/esm/icons/pin.js';
import { memo, useState, useMemo, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import {
  useMyPatients,
  useRemoveFromMyPatients,
  useToggleMyPatientPin,
} from "@/features/patients/hooks/useMyPatientsQueries";
import { cn, normalizeApiResults } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { PageState } from "@/shared/components/page/PageState";
import VirtualizedTable from '@/components/ui/VirtualizedTable';
import { useDebounce } from '@/hooks/use-debounce';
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

const MyPatientsPage = ({ onBrowseDirectory }) => {
  const navigate = useNavigate();
  const [searchQuery, setSearchQuery] = useState("");
  const rustV2Mode = isRustV2ApiMode();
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

  const myPatientColumns = useMyPatientColumns({
    handleRemoveFromMyPatients,
    handleStartConsultation,
    handleTogglePin,
    isFiltering,
    rustV2Mode,
  });

  return (
    <>
      <MyPatientsHeader
        rustV2Mode={rustV2Mode}
        searchQuery={searchQuery}
        stats={isLoading || isError ? null : stats}
        onClearSearch={handleClearSearch}
        onRefresh={refetch}
        onSearchChange={handleSearchChange}
      />

      {/* Patient List */}
      <div className="@container/patients p-4 sm:px-6">
        {isError ? (
          <PageState variant="error" fullHeight={false} title="Your patient list could not load" description="Refresh to try again." />
        ) : isLoading ? (
          <PageState variant="loading" title="Loading patients" fullHeight={false} />
        ) : patients.length === 0 && isFiltering ? (
          <p role="status" className="text-sm text-muted-foreground">Filtering patients…</p>
        ) : patients.length === 0 ? (
          <PageState
            variant="empty"
            fullHeight={false}
            title={appliedQuery ? 'No matching patients' : 'No patients in your list'}
            action={appliedQuery
              ? <Button variant="outline" onClick={handleClearSearch}>Clear Filter</Button>
              : <Button onClick={onBrowseDirectory}>Browse Patient Directory</Button>}
          />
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
    </>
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
            <Pin aria-hidden="true" className={cn("size-4", patient._isPinned && "fill-current text-primary")} />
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
        className="h-10 px-2"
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
          className="h-10 px-2 text-destructive"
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
  onClearSearch,
  onRefresh,
  onSearchChange,
}) {
  return (
    <div className="border-b border-border bg-card px-4 pb-3 sm:px-6">
      <MyPatientsSearch
        searchQuery={searchQuery}
        onClearSearch={onClearSearch}
        onRefresh={onRefresh}
        onSearchChange={onSearchChange}
      />
      {stats && (
        <p className="mt-2 text-sm text-muted-foreground">
          {rustV2Mode
            ? `${stats.total} ${stats.total === 1 ? 'context' : 'contexts'} in this list`
            : `${stats.total} patients${stats.pinned > 0 ? ` · ${stats.pinned} pinned` : ''}`}
        </p>
      )}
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
        <Search aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
        <Input
          aria-label="Filter this list by name or MRN"
          placeholder="Filter your patients..."
          value={searchQuery}
          onChange={onSearchChange}
          autoComplete="off"
          className="pl-9 pr-10"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={onClearSearch}
            aria-label="Clear patient filter"
            className="absolute right-0 top-0 grid size-10 place-items-center rounded-md text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        )}
      </div>

      <div className="flex items-center justify-end gap-2">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Refresh my patients"
          onClick={() => onRefresh()}
          className="shrink-0 size-10"
        >
          <RefreshCw aria-hidden="true" className="size-4" />
        </Button>
      </div>
    </div>
  );
}

// Helper function
const getDisplayName = (patient) => {
  if (patient?.user_details) {
    const { first_name, last_name } = patient.user_details;
    return `${first_name || ''} ${last_name || ''}`.trim() || patient.name || "Unknown";
  }
  return patient?.name || "Unknown";
};

export default MyPatientsPage;
