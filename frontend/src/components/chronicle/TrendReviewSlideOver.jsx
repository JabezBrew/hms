import { useChronicleClinicalPermissions } from '@/features/patients/chronicle/clinicalPermissions';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useMemo, useState } from 'react';
import { format, parseISO } from 'date-fns';

import { useFluidBalanceTrends, useVitalSignsTrends } from '@/features/nursing/hooks';
import { TrendReviewSlideOverPanel } from '@/components/chronicle/TrendReviewSlideOverSections';

function getPatientId(patient) {
  return patient?.local_data?.id || patient?.id || null;
}

function getPatientName(patient) {
  const firstName = patient?.local_data?.user_details?.first_name || patient?.user_details?.first_name || '';
  const lastName = patient?.local_data?.user_details?.last_name || patient?.user_details?.last_name || '';
  const fullName = `${firstName} ${lastName}`.trim();
  const code = patient?.local_data?.medical_record_number || patient?.local_data?.patient_code || patient?.medical_record_number || patient?.patient_code;
  return [fullName || patient?.name || patient?.display_name || 'Patient', code].filter(Boolean).join(' · ');
}

function formatScopeLabel({ allHistory, encounterId, admissionId }) {
  if (isRustV2ApiMode()) {
    if (allHistory) return 'All authorized patient history';
    if (admissionId) return 'Admission scoped';
    if (encounterId) return 'Visit scope unavailable';
    return 'Authorized patient history';
  }
  if (allHistory) {
    return 'All history';
  }
  if (encounterId) {
    return 'Visit scoped';
  }
  if (admissionId) {
    return 'Admission scoped';
  }
  return 'Patient scoped';
}

export default function TrendReviewSlideOver({
  open,
  onClose,
  renderMobileContextDock,
  patient,
  encounterId = null,
  admissionId = null,
  allHistory = false,
  initialTab = 'vitals',
  clinicalPermissions,
}) {
  const permissions = useChronicleClinicalPermissions();
  if (!open) {
    return null;
  }

  const patientId = getPatientId(patient);
  const showFluidTab = permissions.can_view_full_clinical && (!clinicalPermissions || clinicalPermissions.can_view_full_clinical === true) && (allHistory || Boolean(admissionId));
  const resolvedInitialTab = showFluidTab ? initialTab : 'vitals';
  const scopeKey = [
    patientId || 'patient',
    encounterId || 'no-encounter',
    admissionId || 'no-admission',
    allHistory ? 'all-history' : 'scoped',
    resolvedInitialTab,
    showFluidTab,
  ].join(':');

  return (
    <TrendReviewSlideOverContent
      key={scopeKey}
      admissionId={admissionId}
      allHistory={allHistory}
      encounterId={encounterId}
      initialTab={resolvedInitialTab}
      onClose={onClose}
      renderMobileContextDock={renderMobileContextDock}
      patient={patient}
      patientId={patientId}
      showFluidTab={showFluidTab}
    />
  );
}

function TrendReviewSlideOverContent({
  admissionId,
  allHistory,
  encounterId,
  initialTab,
  onClose,
  renderMobileContextDock,
  patient,
  patientId,
  showFluidTab,
}) {
  const patientName = getPatientName(patient);
  const [activeTab, setActiveTab] = useState(initialTab);
  const visitUnavailable = isRustV2ApiMode() && !allHistory && !admissionId && Boolean(encounterId);

  const vitalsFilters = useMemo(() => {
    if (allHistory) {
      return {};
    }
    if (admissionId && isRustV2ApiMode()) {
      return { admission_id: admissionId };
    }
    if (encounterId) {
      return { encounter_id: encounterId };
    }
    if (admissionId) {
      return { admission_id: admissionId };
    }
    return {};
  }, [admissionId, allHistory, encounterId]);

  const fluidFilters = useMemo(() => {
    if (allHistory || !admissionId) {
      return {};
    }
    return { admission_id: admissionId };
  }, [admissionId, allHistory]);

  const {
    data: vitalsData = [],
    isLoading: vitalsLoading,
    isPlaceholderData: vitalsPlaceholder,
    error: vitalsError,
  } = useVitalSignsTrends(patientId, vitalsFilters, {
    enabled: !!patientId && !visitUnavailable,
  });

  const {
    data: fluidTrendData = [],
    isLoading: fluidLoading,
    isPlaceholderData: fluidPlaceholder,
    error: fluidError,
  } = useFluidBalanceTrends(patientId, fluidFilters, {
    enabled: showFluidTab && !!patientId && (allHistory || !!admissionId),
  });

  const formattedVitals = useMemo(() => (
    vitalsData
      .flatMap((entry) => {
        const recordedAt = entry.recorded_at ? new Date(entry.recorded_at) : null;
        const timestamp = recordedAt ? recordedAt.getTime() : Number.NaN;

        if (!Number.isFinite(timestamp)) {
          return [];
        }

        return [{
          timestamp,
          time: format(recordedAt, 'HH:mm'),
          date: format(recordedAt, 'MMM d'),
          temperature: entry.temperature == null ? null : Number(entry.temperature),
          heartRate: entry.heart_rate == null ? null : Number(entry.heart_rate),
          systolic: entry.blood_pressure_systolic == null ? null : Number(entry.blood_pressure_systolic),
          diastolic: entry.blood_pressure_diastolic == null ? null : Number(entry.blood_pressure_diastolic),
          respiratoryRate: entry.respiratory_rate == null ? null : Number(entry.respiratory_rate),
          oxygenSaturation: entry.oxygen_saturation == null ? null : Number(entry.oxygen_saturation),
          painLevel: entry.pain_level == null ? null : Number(entry.pain_level),
        }];
      })
      .sort((left, right) => left.timestamp - right.timestamp)
  ), [vitalsData]);

  const latestVitals = formattedVitals[formattedVitals.length - 1] || null;

  const formattedFluidTrendData = useMemo(() => (
    fluidTrendData
      .flatMap((point) => {
        const parsedDate = typeof point.date === 'string' ? parseISO(point.date) : new Date(point.date);
        const timestamp = parsedDate?.getTime?.() ?? Number.NaN;

        if (!Number.isFinite(timestamp)) {
          return [];
        }

        return [{
          ...point,
          timestamp,
          dateLabel: format(parsedDate, 'MMM d'),
          fullDateLabel: format(parsedDate, 'MMM d, yyyy'),
        }];
      })
      .sort((left, right) => left.timestamp - right.timestamp)
  ), [fluidTrendData]);

  const fluidSummary = useMemo(() => (
    formattedFluidTrendData.reduce((acc, point) => ({
      totalIntake: acc.totalIntake + Number(point.intake || 0),
      totalOutput: acc.totalOutput + Number(point.output || 0),
      totalBalance: acc.totalBalance + Number(point.balance || 0),
    }), { totalIntake: 0, totalOutput: 0, totalBalance: 0 })
  ), [formattedFluidTrendData]);

  const latestFluidPoint = formattedFluidTrendData[formattedFluidTrendData.length - 1] || null;
  const scopeLabel = formatScopeLabel({ allHistory, encounterId, admissionId });

  return (
    <TrendReviewSlideOverPanel
      activeTab={activeTab}
      admissionId={admissionId}
      allHistory={allHistory}
      encounterId={isRustV2ApiMode() ? null : encounterId}
      fluidLoading={fluidLoading || fluidPlaceholder}
      fluidError={fluidError}
      fluidSummary={fluidSummary}
      formattedFluidTrendData={formattedFluidTrendData}
      formattedVitals={formattedVitals}
      latestFluidPoint={latestFluidPoint}
      latestVitals={latestVitals}
      onClose={onClose}
      renderMobileContextDock={renderMobileContextDock}
      onTabChange={setActiveTab}
      patientName={patientName}
      scopeLabel={scopeLabel}
      showFluidTab={showFluidTab}
      vitalsLoading={vitalsLoading || vitalsPlaceholder}
      visitUnavailable={visitUnavailable}
      vitalsError={vitalsError}
    />
  );
}
