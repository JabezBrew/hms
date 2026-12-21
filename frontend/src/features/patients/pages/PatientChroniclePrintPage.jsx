import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
import ArrowLeft from 'lucide-react/dist/esm/icons/arrow-left.js';
import Printer from 'lucide-react/dist/esm/icons/printer.js';
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { OfflineIndicator } from '@/components/OfflineIndicator';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { usePatient } from '@/features/patients/hooks/usePatientQueries';
import { usePatientEncounters } from '@/features/encounters/hooks/useEncounterQueries';
import { useChronicleContext } from '@/hooks/useChronicleContext';
import { fetchAllTimelineEntries, timelineKeys } from '@/hooks/useTimelineQueries';
import { useAuth } from '@/lib/auth';
import { usePageMeta } from '@/shared/hooks/usePageMeta';
import { PageState } from '@/shared/components/page/PageState';
import { CHRONICLE_TYPE_MAPPING } from '@/features/patients/chronicle/timelineFilters';
import { normalizeScalarVitals, scalarVital } from '@/features/patients/chronicle/scalarVitals';
import { resolvePatientDisplayName } from '@/features/patients/utils/resolvePatientDisplayName';
import {
  CHRONICLE_ALL_VISITS,
  CHRONICLE_VISIT_PARAM,
  resolveChronicleVisitScope,
} from '@/features/patients/chronicle/visitScopeUtils';

const PRINT_PAGE_SIZE = 100;
const EMPTY_VALUE = 'Not recorded';
const NOTE_ENTRY_TYPES = new Set([
  'doctor_note',
  'progress_note',
  'soap_note',
  'nursing_note',
  'allied_health_note',
  'admission_note',
  'discharge_note',
  'consult_note',
  'consult',
  'procedure',
]);
const NOTE_SECTION_ORDER = [
  'chief_complaint',
  'chiefComplaint',
  'subjective',
  'history_of_present_illness',
  'historyOfPresentIllness',
  'history',
  'objective',
  'physical_exam',
  'physicalExam',
  'examination',
  'assessment',
  'diagnosis',
  'plan',
  'treatment',
  'medications',
  'investigations',
  'results',
  'notes',
  'findings',
  'recommendations',
  'follow_up',
  'followUp',
];

function formatDateTime(value) {
  if (!value) return EMPTY_VALUE;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return EMPTY_VALUE;
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDate(value) {
  if (!value) return EMPTY_VALUE;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return EMPTY_VALUE;
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatDateTimeRange(start, end) {
  const formattedStart = formatDateTime(start);
  if (formattedStart === EMPTY_VALUE) return EMPTY_VALUE;

  const formattedEnd = formatDateTime(end);
  if (formattedEnd === EMPTY_VALUE) return formattedStart;

  return `${formattedStart} - ${formattedEnd}`;
}

function titleize(value) {
  return String(value || '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function getPatientDetails(patient) {
  const local = patient?.local_data || patient || {};
  const user = local.user_details || patient?.user_details || patient?.patient_profile_details?.user_details || {};
  const mrn = local.medical_record_number || patient?.medical_record_number || patient?.mrn;
  const dob = user.date_of_birth || patient?.date_of_birth || patient?.fhir_data?.birthDate;
  const ward = local.current_ward || patient?.current_ward;
  const bed = local.current_bed || patient?.current_bed;

  return {
    name: resolvePatientDisplayName(patient) || 'Unknown Patient',
    mrn: mrn || EMPTY_VALUE,
    dateOfBirth: dob,
    gender: user.gender || patient?.gender || patient?.fhir_data?.gender || EMPTY_VALUE,
    phone: user.phone_number || user.phone || patient?.phone || EMPTY_VALUE,
    location: ward ? `${ward}${bed ? `, Bed ${bed}` : ''}` : EMPTY_VALUE,
  };
}

function normalizeTimelineEntryForPrint(entry) {
  if (entry?.entry_type === 'prescription') {
    return {
      ...entry,
      type: 'medication',
      data: {
        ...entry.data,
        name: entry.data?.medication_name || entry.data?.name,
        dose: entry.data?.dosage || entry.data?.dose,
        route: entry.data?.route_display || entry.data?.route,
        frequency: entry.data?.frequency_display || entry.data?.frequency,
        notes: entry.data?.instructions || entry.data?.notes,
      },
    };
  }

  if (entry?.entry_type === 'vitals' && entry.data) {
    const vital = scalarVital(entry.data);
    if (vital) {
      const generatedSummary = [entry.data.entry_type, entry.data.value, entry.data.unit].filter(Boolean).join(' ');
      return {
        ...entry,
        title: entry.title && entry.title !== 'Vital sign' ? entry.title : vital.name,
        content: entry.content === generatedSummary ? '' : entry.content,
        data: { measurement: [vital.value, vital.unit].map(compactValue).filter(Boolean).join(' '), notes: entry.data.notes },
      };
    }
    return {
      ...entry,
      type: 'vitals',
      data: {
        temperature: entry.data.temperature,
        blood_pressure: entry.data.blood_pressure,
        heart_rate: entry.data.heart_rate,
        oxygen_saturation: entry.data.oxygen_saturation,
        respiratory_rate: entry.data.respiratory_rate,
        pain_level: entry.data.pain_level,
        notes: entry.data.notes,
      },
    };
  }

  return entry;
}

function formatValue(value) {
  if (value === null || value === undefined || value === '') return EMPTY_VALUE;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) {
    if (value.length === 0) return EMPTY_VALUE;
    return value.map(formatValue).join(', ');
  }
  if (typeof value === 'object') {
    const name = value.name || value.title || value.label || value.value || value.display;
    if (name) return String(name);
    const displayEntries = Object.entries(value).reduce((entries, [key, nestedValue]) => {
      if (nestedValue !== null && nestedValue !== undefined && nestedValue !== '') {
        entries.push(`${titleize(key)}: ${formatValue(nestedValue)}`);
      }
      return entries;
    }, []);
    return displayEntries.join('; ') || EMPTY_VALUE;
  }
  return String(value);
}

function shouldPrintDataKey(key) {
  const normalizedKey = String(key || '')
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase();

  return ![
    'id',
    'uuid',
    'patient',
    'patient_id',
    'encounter',
    'encounter_id',
    'template',
    'template_id',
    'created_at',
    'updated_at',
    'author',
    'author_id',
    'patient_name',
    'template_name',
    'template_title',
    'template_system_key',
  ].includes(normalizedKey);
}

function getEntryTitle(entry) {
  if (entry.title) return entry.title;
  if (entry.data?.name) return entry.data.name;
  if (entry.data?.test_name) return entry.data.test_name;
  if (entry.data?.template_name) return entry.data.template_name;
  return titleize(entry.type || entry.entry_type || 'Chronicle entry');
}

function getEntrySummary(entry) {
  if (entry.content) return entry.content;
  if (entry.content_summary) return entry.content_summary;
  if (entry.data?.notes) return entry.data.notes;
  if (entry.data?.clinical_notes) return entry.data.clinical_notes;
  if (entry.data?.instructions) return entry.data.instructions;
  return '';
}

function compactValue(value) {
  const formatted = formatValue(value);
  return formatted === EMPTY_VALUE ? '' : formatted.trim();
}

function uniqueValues(values) {
  const seen = new Set();
  return values.reduce((unique, value) => {
    const compacted = compactValue(value);
    if (!compacted) return unique;
    const normalized = compacted.toLowerCase();
    if (seen.has(normalized)) return unique;
    seen.add(normalized);
    unique.push(compacted);
    return unique;
  }, []);
}

function isNoteEntry(entry) {
  return entry?.entry_type === 'note' || NOTE_ENTRY_TYPES.has(entry?.type);
}

function sortNoteSections(entries) {
  return entries.toSorted(([keyA], [keyB]) => {
    const indexA = NOTE_SECTION_ORDER.indexOf(keyA);
    const indexB = NOTE_SECTION_ORDER.indexOf(keyB);
    if (indexA !== -1 && indexB !== -1) return indexA - indexB;
    if (indexA !== -1) return -1;
    if (indexB !== -1) return 1;
    return 0;
  });
}

function shouldPrintNoteSection(key, value, summary) {
  if (!shouldPrintDataKey(key)) return false;
  const formatted = compactValue(value);
  if (!formatted) return false;
  if (summary && formatted.toLowerCase() === summary.trim().toLowerCase()) return false;
  return true;
}

function getMedicationLine(entry) {
  const data = entry.data || {};
  return uniqueValues([
    data.dose || data.dosage,
    data.route_display || data.route,
    data.frequency_display || data.frequency,
    data.duration_days ? `for ${data.duration_days} days` : '',
    data.status_display || data.status,
  ]).join(' | ');
}

function getAllergyLabel(item) {
  if (!item || typeof item !== 'object') return formatValue(item);
  return [
    item.substance || item.allergen || item.name || item.label || 'Unspecified allergen',
    item.severity && titleize(item.severity),
    item.reaction,
    item.status && titleize(item.status),
  ].filter(Boolean).join(' · ');
}

function getVitalsLine(entry) {
  const data = entry.data || {};
  if (data.measurement) return data.measurement;
  return [
    ['BP', data.blood_pressure],
    ['HR', data.heart_rate],
    ['Temp', data.temperature],
    ['SpO2', data.oxygen_saturation],
    ['RR', data.respiratory_rate],
    ['Weight', data.weight],
    ['Pain', data.pain_level],
  ].flatMap(([label, value]) => {
    const measurement = compactValue(value);
    return measurement ? [`${label} ${measurement}`] : [];
  }).join(' | ');
}

function getLabLine(entry) {
  const data = entry.data || {};
  const resultCount = Array.isArray(data.results) ? data.results.length : 0;
  const testCount = Array.isArray(data.tests_ordered) ? data.tests_ordered.length : 0;
  return uniqueValues([
    data.order_number,
    data.priority_display || data.priority,
    data.status_display || data.status,
    resultCount ? `${resultCount} result${resultCount === 1 ? '' : 's'}` : '',
    !resultCount && testCount ? `${testCount} test${testCount === 1 ? '' : 's'} ordered` : '',
  ]).join(' | ');
}

function getSupportingFields(entry, summary) {
  const data = entry.data || {};
  const summaryText = summary || '';

  if (isNoteEntry(entry)) {
    return sortNoteSections(
      Object.entries(data).filter(([key, value]) => shouldPrintNoteSection(key, value, summaryText))
    );
  }

  if (entry.entry_type === 'prescription' || entry.type === 'medication' || entry.type === 'prescription') {
    return [
      ['Reason', data.reason],
      ['Instructions', data.instructions || data.notes],
      ['Discontinue reason', data.discontinue_reason],
    ].filter(([, value]) => {
      const formatted = compactValue(value);
      return formatted && formatted.toLowerCase() !== summaryText.trim().toLowerCase();
    });
  }

  if (entry.entry_type === 'vitals' || entry.type === 'vitals') {
    return [
      ['Notes', data.notes],
    ].filter(([, value]) => compactValue(value));
  }

  if (entry.entry_type === 'lab_result' || entry.type === 'lab_result') {
    return [
      ['Clinical notes', data.clinical_notes],
      ['Results summary', data.results_summary],
      ['Results', data.results],
    ].filter(([, value]) => compactValue(value));
  }

  if (entry.entry_type === 'referral' || entry.type === 'referral') {
    return [
      ['Reason', data.reason],
      ['Clinical summary', data.clinical_summary],
      ['Question', data.questions_for_specialist],
      ['Specialist notes', data.specialist_notes],
      ['Recommendations', data.recommendations],
    ].filter(([, value]) => compactValue(value));
  }

  if (entry.entry_type === 'chart' || entry.type === 'chart') {
    return [
      ['Notes', data.notes],
    ].filter(([, value]) => compactValue(value));
  }

  return Object.entries(data)
    .filter(([key, value]) => shouldPrintDataKey(key) && compactValue(value));
}

function getEntryLeadLine(entry) {
  if (entry.entry_type === 'prescription' || entry.type === 'medication' || entry.type === 'prescription') {
    return getMedicationLine(entry);
  }
  if (entry.entry_type === 'vitals' || entry.type === 'vitals') {
    return getVitalsLine(entry);
  }
  if (entry.entry_type === 'lab_result' || entry.type === 'lab_result') {
    return getLabLine(entry);
  }
  return '';
}

function groupEntriesByEncounter(entries, encounters) {
  const encounterMap = new Map((encounters || []).map((encounter) => [String(encounter.id), encounter]));
  const grouped = [];
  const unlinked = [];
  const groupedMap = new Map();

  entries.forEach((entry) => {
    const encounterId = entry.encounter_id || entry.encounter?.id;
    if (!encounterId) {
      unlinked.push(entry);
      return;
    }

    const key = String(encounterId);
    if (!groupedMap.has(key)) {
      groupedMap.set(key, []);
    }
    groupedMap.get(key).push(entry);
  });

  groupedMap.forEach((groupEntries, encounterId) => {
    const encounter = encounterMap.get(encounterId) || groupEntries[0]?.encounter || { id: encounterId };
    grouped.push({
      encounter,
      entries: groupEntries.toSorted((a, b) => new Date(b.timestamp) - new Date(a.timestamp)),
    });
  });

  grouped.sort((a, b) => {
    const dateA = new Date(a.encounter?.start_time || a.entries[0]?.timestamp || 0);
    const dateB = new Date(b.encounter?.start_time || b.entries[0]?.timestamp || 0);
    return dateB - dateA;
  });

  return { grouped, unlinked };
}

function SupportingFields({ fields, isNote }) {
  if (fields.length === 0) return null;

  return (
    <dl className="print-entry-data mt-2 space-y-1.5">
      {fields.map(([key, value]) => (
        <div
          key={key}
          className={isNote ? 'border-l-2 border-neutral-300 pl-3' : 'grid gap-x-2 border-t border-neutral-200 pt-1.5 sm:grid-cols-[7rem_minmax(0,1fr)]'}
        >
          <dt className="font-mono text-[11px] uppercase tracking-[0.08em] text-neutral-600">
            {titleize(key)}
          </dt>
          <dd className="whitespace-pre-wrap text-[12px] leading-5 text-neutral-900">
            {key === 'Results' && Array.isArray(value) ? (
              <LabResults results={value} />
            ) : (
              formatValue(value)
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function LabResults({ results }) {
  const printableResults = (results || []).filter((result) => result && typeof result === 'object');

  if (printableResults.length === 0) {
    return null;
  }

  return (
    <table className="mt-1 w-full border-collapse text-left text-[11px] leading-4">
      <thead>
        <tr className="border-b border-neutral-300 font-mono text-[11px] uppercase tracking-[0.1em] text-neutral-600">
          <th className="py-1 pr-2 font-normal">Test</th>
          <th className="py-1 pr-2 font-normal">Result</th>
          <th className="py-1 pr-2 font-normal">Reference</th>
          <th className="py-1 font-normal">Flag</th>
        </tr>
      </thead>
      <tbody>
        {printableResults.map((result, index) => {
          const resultValue = [
            result.value ?? result.result_value ?? result.numeric_value,
            result.unit,
          ].map(compactValue).filter(Boolean).join(' ');
          const flag = result.abnormal_flag || result.flag || result.status_display || result.status;

          return (
            <tr key={result.id || `${result.test_name || result.name || 'result'}-${index}`} className="border-b border-neutral-200 last:border-b-0">
              <td className="py-1 pr-2 align-top text-neutral-950">
                {result.test_name || result.name || result.test || result.analyte || EMPTY_VALUE}
              </td>
              <td className="py-1 pr-2 align-top font-mono text-neutral-900">
                {resultValue || result.result || result.display || EMPTY_VALUE}
              </td>
              <td className="py-1 pr-2 align-top font-mono text-neutral-700">
                {result.reference_range || result.reference || EMPTY_VALUE}
              </td>
              <td className="py-1 align-top font-mono text-neutral-700">
                {flag || EMPTY_VALUE}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function PrintEntry({ entry }) {
  const summary = getEntrySummary(entry);
  const leadLine = getEntryLeadLine(entry);
  const isNote = isNoteEntry(entry);
  const supportingFields = getSupportingFields(entry, summary);

  return (
    <article className="print-entry border-t border-neutral-200 py-3 first:border-t-0">
      <div className="grid gap-2 sm:grid-cols-[10rem_minmax(0,1fr)_6.5rem]">
        <div className="font-mono text-[11px] leading-5 text-neutral-600">
          <time>{formatDateTime(entry.timestamp)}</time>
          {entry.author && <div className="text-neutral-600">{entry.author}</div>}
        </div>
        <div>
          <h4 className="text-[14px] font-semibold leading-5 text-neutral-950">
            {getEntryTitle(entry)}
          </h4>
          {leadLine && (
            <p className="mt-1 font-mono text-[11px] leading-5 text-neutral-700">
              {leadLine}
            </p>
          )}
          {summary && (
            <p className="mt-1 whitespace-pre-wrap text-[12px] leading-5 text-neutral-800">
              {summary}
            </p>
          )}
          <SupportingFields fields={supportingFields} isNote={isNote} />
        </div>
        <div className="font-mono text-[11px] uppercase tracking-[0.08em] text-neutral-600 sm:text-right">
          {titleize(entry.type || entry.entry_type)}
        </div>
      </div>
    </article>
  );
}

function EncounterSection({ encounter, entries }) {
  const encounterType = encounter?.encounter_type || encounter?.type || 'Encounter';
  const practitioner = encounter?.practitioner_name || encounter?.provider_name;
  const location = encounter?.location || encounter?.department_name || encounter?.ward_name;

  return (
    <section className="print-section border-t-2 border-neutral-900">
      <header className="print-section-header border-b border-neutral-300 py-2">
        <div className="grid gap-3 sm:grid-cols-[1fr_14rem]">
          <div>
            <h3 className="text-[14px] font-semibold leading-5 text-neutral-950">{titleize(encounterType)}</h3>
            <p className="font-mono text-[11px] text-neutral-600">
              {formatDate(encounter?.start_time)}
              {encounter?.end_time ? ` to ${formatDate(encounter.end_time)}` : ''}
            </p>
          </div>
          <div className="font-mono text-[11px] leading-5 text-neutral-600 sm:text-right">
            {encounter?.status && <div>{titleize(encounter.status)}</div>}
            {practitioner && <div>{practitioner}</div>}
            {location && <div>{location}</div>}
          </div>
        </div>
      </header>
      <div>
        {entries.map((entry) => (
          <PrintEntry key={`${entry.type}-${entry.id || entry.timestamp}`} entry={entry} />
        ))}
      </div>
    </section>
  );
}

function SummaryList({ title, items, getLabel, measuredAt }) {
  return (
    <section className="break-inside-avoid border border-neutral-300">
      <h3 className="border-b border-neutral-300 bg-neutral-50 px-3 py-2 font-mono text-[11px] uppercase tracking-[0.14em] text-neutral-600">
        {title}
      </h3>
      {measuredAt && <p className="px-3 pt-2 font-mono text-[11px] text-neutral-600">{formatDateTime(measuredAt)}</p>}
      {items.length > 0 ? (
        <ul className="flex flex-wrap gap-x-3 gap-y-1 px-3 py-2 text-[12px] leading-5 text-neutral-900">
          {items.map((item, index) => (
            <li key={item.id || index} className={measuredAt ? undefined : 'w-full'}>{getLabel(item)}</li>
          ))}
        </ul>
      ) : (
        <p className="px-3 py-2 text-[12px] text-neutral-600">{EMPTY_VALUE}</p>
      )}
    </section>
  );
}

export default function PatientChroniclePrintPage() {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const requestedType = params.get('type') || 'all';
  // Discard legacy links before any query can use their text as a cache key.
  // Keep the refusal on refresh instead of falling back to an unfiltered print.
  if (params.has('search') || !Object.values(CHRONICLE_TYPE_MAPPING).includes(requestedType)) {
    return <Navigate replace to="?filter=unsupported" />;
  }
  if (params.get('filter') === 'unsupported') {
    return <PageState variant="error" title="This print filter is unavailable"
      description="Open Patient Chronicle and clear the timeline search before printing." />;
  }
  return <ChroniclePrintDocument requestedType={requestedType} requestedVisit={params.get(CHRONICLE_VISIT_PARAM)} />;
}

function ChroniclePrintDocument({ requestedType, requestedVisit }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const hasPrintedRef = useRef(false);
  const [printedAt] = useState(() => new Date());

  const { data: patient, isLoading: isPatientLoading, error: patientError } = usePatient(id);
  const patientLocalId = patient?.local_data?.id || patient?.id || id;
  const { data: chronicleContext, isLoading: isContextLoading, error: contextError } = useChronicleContext(id, {
    enabled: !!id && !isPatientLoading,
  });
  const { data: encounters = [], isLoading: areEncountersLoading, error: encounterError } = usePatientEncounters(patientLocalId, {
    enabled: !!patientLocalId && !isPatientLoading,
  });
  const activeEncounter = chronicleContext?.active_encounter;
  const resolvedVisitScope = resolveChronicleVisitScope({
    requestedVisit,
    activeEncounterId: activeEncounter?.id,
    encounters,
    areEncountersLoading,
  });
  // While visits load, the resolver temporarily holds the raw URL value.
  // Only place an authorized encounter selection in a query key.
  const encounterId = !areEncountersLoading && resolvedVisitScope && resolvedVisitScope !== CHRONICLE_ALL_VISITS
    ? resolvedVisitScope
    : undefined;

  // A stale visit link must never fall back to a different visit or all history.
  const unavailableVisit = !areEncountersLoading && !isContextLoading && (
    !!encounterError || (requestedVisit !== null && requestedVisit !== resolvedVisitScope)
  );
  const timelineQuery = useQuery({
    queryKey: [
      ...timelineKeys.listParams(id, requestedType, '', PRINT_PAGE_SIZE, undefined, undefined, encounterId),
      'print',
    ],
    queryFn: ({ signal }) => fetchAllTimelineEntries(id, {
      type: requestedType,
      encounter_id: encounterId,
      page_size: PRINT_PAGE_SIZE,
    }, { signal }),
    enabled: !!id && !!resolvedVisitScope && !areEncountersLoading && !isPatientLoading && !isContextLoading
      && !unavailableVisit && !patientError && !contextError,
    staleTime: 30 * 1000,
    refetchOnWindowFocus: false,
  });

  const patientDetails = useMemo(() => getPatientDetails(patient), [patient]);
  const pageMeta = usePageMeta({
    title: 'Print Chronicle',
  });
  const entries = useMemo(() => {
    // V2 assembles this page from patient-wide context. Only print rows
    // explicitly linked to the selected encounter, even with cached data.
    const rows = timelineQuery.data?.results || [];
    const scoped = encounterId ? rows.filter(row => {
      const links = [row.encounter_id, row.encounter?.id].filter(value => value != null);
      return links.length > 0 && links.every(value => String(value) === encounterId);
    }) : rows;
    return scoped.map(normalizeTimelineEntryForPrint);
  }, [timelineQuery.data, encounterId]);
  const groupedEntries = useMemo(() => groupEntriesByEncounter(entries, encounters), [entries, encounters]);
  const visitScopeLabel = useMemo(() => {
    if (resolvedVisitScope === CHRONICLE_ALL_VISITS) {
      return 'All history';
    }

    const selectedEncounter = encounters.find((encounter) => String(encounter.id) === String(resolvedVisitScope))
      || activeEncounter;
    const range = formatDateTimeRange(selectedEncounter?.start_time, selectedEncounter?.end_time);

    return range === EMPTY_VALUE ? 'Selected Visit' : `Selected Visit: ${range}`;
  }, [activeEncounter, encounters, resolvedVisitScope]);
  const allergies = chronicleContext?.allergies || [];
  const medications = chronicleContext?.active_medications || [];
  const measurements = chronicleContext?.summaries?.vitals;
  const scalarVitals = Array.isArray(measurements) ? normalizeScalarVitals(measurements) : [];
  const measuredAt = scalarVitals.every(item => item.timestamp === scalarVitals[0].timestamp)
    ? scalarVitals[0]?.timestamp : null;
  const latestVitals = Array.isArray(measurements) ? scalarVitals
    : chronicleContext?.latest_vitals ? [chronicleContext.latest_vitals] : [];
  const isLoading = isPatientLoading || isContextLoading || areEncountersLoading || timelineQuery.isLoading;
  const error = patientError || contextError || timelineQuery.error;

  useEffect(() => {
    if (hasPrintedRef.current || isLoading || error || unavailableVisit) {
      return;
    }

    hasPrintedRef.current = true;
    const timer = window.setTimeout(() => window.print(), 250);
    return () => window.clearTimeout(timer);
  }, [error, isLoading, unavailableVisit]);

  if (unavailableVisit) {
    return <PageState variant="error" title="Unable to verify the visit"
      description="Return to Patient Chronicle and select the visit again before printing." />;
  }

  return (
    <>
      {pageMeta}
      <style>{`
        @page {
          margin: 11mm 12mm;
          size: A4;
        }
        .print-document {
          font-size: 12px;
          line-height: 1.45;
        }
        @media print {
          html {
            background: white !important;
          }
          body {
            background: white !important;
          }
          .no-print {
            display: none !important;
          }
          .print-document {
            margin: 0 !important;
            max-width: none !important;
            box-shadow: none !important;
          }
          .print-entry tr,
          .print-entry-data,
          .print-section-header {
            break-inside: avoid;
            page-break-inside: avoid;
          }
        }
      `}</style>
      <div className="min-h-screen bg-background py-3 text-foreground sm:py-6 print:bg-white print:py-0">
        <div className="no-print @container mx-auto mb-3 flex max-w-5xl flex-wrap items-center justify-between gap-2 px-3 sm:px-4">
          <Button variant="ghost" size="sm" onClick={() => navigate(-1)} className="font-mono text-xs">
            <ArrowLeft className="mr-2 size-4" />
            Back
          </Button>
          <OfflineIndicator />
          <Button size="sm" onClick={() => window.print()} disabled={isLoading || !!error} className="font-mono text-xs">
            <Printer className="mr-2 size-4" />
            Print
          </Button>
        </div>

        <main className="print-document mx-auto max-w-5xl bg-white p-4 text-neutral-950 shadow-sm [overflow-wrap:anywhere] sm:p-7 print:p-0">
          {isLoading ? (
            <div className="space-y-6">
              <Skeleton className="h-16 w-2/3" />
              <Skeleton className="h-40 w-full" />
              <Skeleton className="h-64 w-full" />
            </div>
          ) : error ? (
            <section className="rounded border border-rose-300 bg-rose-50 p-6 text-rose-900">
              <div className="flex items-start gap-3">
                <AlertTriangle className="mt-0.5 size-5" />
                <div>
                  <h1 className="text-lg font-semibold">Unable to prepare Chronicle printout</h1>
                  <p className="mt-2 text-sm">{error.message || 'Please refresh and try again.'}</p>
                  <Button variant="outline" size="sm" className="mt-4 font-mono text-xs" onClick={() => timelineQuery.refetch()}>
                    <RefreshCw className="mr-2 size-4" />
                    Retry
                  </Button>
                </div>
              </div>
            </section>
          ) : (
            <article className="space-y-5">
              <header className="border-b-2 border-neutral-950 pb-4">
                <div className="grid gap-2 sm:grid-cols-[1fr_18rem] sm:gap-5">
                  <div>
                    <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-neutral-600">
                      Patient Chronicle
                    </p>
                    <h1 className="mt-1 font-display text-3xl leading-tight tracking-tight text-neutral-950">
                      {patientDetails.name}
                    </h1>
                  </div>
                  <div className="font-mono text-[11px] leading-5 text-neutral-600 sm:text-right">
                    <div>Printed {formatDateTime(printedAt)}</div>
                    <div>Printed by {user?.full_name || user?.username || user?.email || EMPTY_VALUE}</div>
                    <div>{visitScopeLabel}</div>
                  </div>
                </div>

                <dl className="mt-4 grid grid-cols-2 border border-neutral-300 text-[12px] sm:grid-cols-4">
                  <div>
                    <dt className="border-b border-neutral-200 bg-neutral-50 px-3 py-1.5 font-mono text-[11px] uppercase tracking-[0.08em] text-neutral-600">MRN</dt>
                    <dd className="px-3 py-2 font-mono">{patientDetails.mrn}</dd>
                  </div>
                  <div className="border-l border-neutral-200">
                    <dt className="border-b border-neutral-200 bg-neutral-50 px-3 py-1.5 font-mono text-[11px] uppercase tracking-[0.08em] text-neutral-600">DOB</dt>
                    <dd className="px-3 py-2">{formatDate(patientDetails.dateOfBirth)}</dd>
                  </div>
                  <div className="border-l border-neutral-200">
                    <dt className="border-b border-neutral-200 bg-neutral-50 px-3 py-1.5 font-mono text-[11px] uppercase tracking-[0.08em] text-neutral-600">Sex</dt>
                    <dd className="px-3 py-2">{titleize(patientDetails.gender)}</dd>
                  </div>
                  <div className="border-l border-neutral-200">
                    <dt className="border-b border-neutral-200 bg-neutral-50 px-3 py-1.5 font-mono text-[11px] uppercase tracking-[0.08em] text-neutral-600">Location</dt>
                    <dd className="px-3 py-2">{patientDetails.location}</dd>
                  </div>
                </dl>
              </header>

              {encounterId && <h2 className="font-semibold">Current patient summary across visits</h2>}
              <section className="grid gap-3 md:grid-cols-3">
                <SummaryList
                  title="Allergies"
                  items={allergies}
                  getLabel={getAllergyLabel}
                />
                <SummaryList
                  title="Active Medications"
                  items={medications}
                  getLabel={(item) => [
                    item.name || item.medication_name,
                    item.dose || item.dosage,
                    item.frequency || item.frequency_display,
                  ].filter(Boolean).join(' ') || EMPTY_VALUE}
                />
                <SummaryList
                  title="Recent Vitals"
                  items={latestVitals}
                  measuredAt={measuredAt}
                  getLabel={(item) => scalarVitals.length
                    ? <><span className="font-mono">{item.name} {item.value} {item.unit}</span>{' '}
                      {!measuredAt && <span className="text-[11px] text-neutral-600">{formatDateTime(item.timestamp)}</span>}</>
                    : getVitalsLine({ data: item }) || EMPTY_VALUE}
                />
              </section>

              <section className="space-y-3">
                <div className="flex flex-wrap items-end justify-between gap-3 border-b border-neutral-300 pb-2">
                  <div>
                    <h2 className="text-lg font-semibold leading-tight text-neutral-950">
                      {encounterId ? 'Timeline for the selected visit' : 'Timeline'}
                    </h2>
                    <p className="mt-0.5 font-mono text-[11px] text-neutral-600">
                      {entries.length} {entries.length === 1 ? 'entry' : 'entries'}
                      {requestedType !== 'all' ? ` | ${titleize(requestedType)}` : ''}
                    </p>
                    {encounterId && <p className="text-sm text-neutral-600">Only entries linked to this visit are shown.</p>}
                  </div>
                </div>

                {groupedEntries.grouped.length === 0 && groupedEntries.unlinked.length === 0 ? (
                  <p className="text-sm text-neutral-600">No chronicle entries found for this print scope.</p>
                ) : (
                  <div className="space-y-4">
                    {groupedEntries.grouped.map(({ encounter, entries: encounterEntries }) => (
                      <EncounterSection
                        key={encounter.id || encounterEntries[0]?.timestamp}
                        encounter={encounter}
                        entries={encounterEntries}
                      />
                    ))}
                    {groupedEntries.unlinked.length > 0 && (
                      <EncounterSection
                        encounter={{ id: 'unlinked', encounter_type: 'Unlinked entries' }}
                        entries={groupedEntries.unlinked}
                      />
                    )}
                  </div>
                )}
              </section>
            </article>
          )}
        </main>
      </div>
    </>
  );
}
