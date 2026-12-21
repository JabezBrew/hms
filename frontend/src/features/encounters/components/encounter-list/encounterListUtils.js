import format from 'date-fns/format';
import {
  formatEncounterDate as formatDate,
  getEncounterStatusConfig as statusConfig,
  getEncounterTypeConfig as typeConfig,
} from '@/components/encounters/encounterDetailUtils';

import { ENCOUNTER_PAGE_SIZE } from './encounterListConstants';

const TYPE_FEATURE_KEYS = {
  emergency: 'emergency',
  inpatient: 'inpatient',
  outpatient: 'outpatient',
  triage: 'triage',
};

export function canUseEncounterType(type, featureGates = {}) {
  switch (type) {
    case TYPE_FEATURE_KEYS.emergency:
    case TYPE_FEATURE_KEYS.triage:
      return featureGates.emergency === true;
    case TYPE_FEATURE_KEYS.inpatient:
      return featureGates.inpatient === true;
    case TYPE_FEATURE_KEYS.outpatient:
      return featureGates.outpatient === true;
    default:
      return false;
  }
}

export function filterEncounterTabsForFeatures(tabs, featureGates = {}) {
  const typedTabs = tabs.filter((tab) => tab.value !== 'all');
  const allTabIsSafe = typedTabs.length > 0
    && typedTabs.every((tab) => canUseEncounterType(tab.value, featureGates));

  return tabs.filter((tab) => (
    tab.value === 'all'
      ? allTabIsSafe
      : canUseEncounterType(tab.value, featureGates)
  ));
}

export function filterEncounterTypeOptionsForFeatures(options, featureGates = {}) {
  return options.filter(([value]) => (
    value === 'all' || canUseEncounterType(value, featureGates)
  ));
}

export function buildEncounterQueryParams({ activeTab, currentPage, filters }) {
  const queryParams = {
    page: currentPage,
    page_size: ENCOUNTER_PAGE_SIZE,
  };

  if (activeTab === 'inpatient') {
    queryParams.encounter_type = 'inpatient';
  } else if (activeTab === 'outpatient') {
    queryParams.encounter_type = 'outpatient';
  } else if (activeTab === 'emergency') {
    queryParams.encounter_type = 'emergency';
  } else if (activeTab === 'triage') {
    queryParams.encounter_type = 'triage';
  }

  if (filters.patient) {
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(filters.patient)) {
      queryParams.patient_id = filters.patient;
    } else {
      queryParams.patient_search = filters.patient;
    }
  }

  if (filters.practitioner) {
    queryParams.practitioner_search = filters.practitioner;
  }

  if (filters.date) {
    queryParams.date = format(filters.date, 'yyyy-MM-dd');
  }

  if (filters.status && filters.status !== 'all') {
    queryParams.status = filters.status;
  }

  return queryParams;
}

export function hasActiveEncounterFilters(filters) {
  return Boolean(
    filters.patient
    || filters.practitioner
    || filters.date
    || filters.status !== 'all'
  );
}

export function formatEncounterDate(dateString) {
  return formatDate(dateString) || (dateString ? 'Invalid date' : 'N/A');
}

export function getEncounterStatusConfig(status) {
  const { badgeClass, label } = statusConfig(status);
  return { className: badgeClass, label };
}

export function getEncounterTypeConfig(type) {
  return { label: typeConfig(type).shortLabel };
}

export function getEncounterPageNumbers({ currentPage, totalPages }) {
  return Array.from({ length: Math.min(5, totalPages) }, (_, index) => {
    if (totalPages <= 5) {
      return index + 1;
    }
    if (currentPage <= 3) {
      return index + 1;
    }
    if (currentPage >= totalPages - 2) {
      return totalPages - 4 + index;
    }
    return currentPage - 2 + index;
  });
}
