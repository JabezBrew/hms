import { useEffect, useMemo, useRef } from "react";
import { observationAdmitted, observationAdmissionIdentity } from "@/features/laboratory/ordered-definition/readScope";
import { useQueryClient } from "@tanstack/react-query";

import {
  patientKeys,
  usePatientChronicleTimeline,
} from "@/features/patients/hooks/usePatientQueries";
import {
  useInvalidateTimeline,
  usePatientTimeline,
} from "@/hooks/useTimelineQueries";

import { timelineParams } from './timelineFilters';

function hasSeedableTimelinePage(page) {
  return Array.isArray(page?.results) && page.results.length > 0;
}

function hasTimelinePageResults(data) {
  return Array.isArray(data?.pages) && data.pages.some(hasSeedableTimelinePage);
}

function buildTimelineDataFromInitialPage(page) {
  if (!hasSeedableTimelinePage(page)) {
    return null;
  }

  return {
    pageParams: [null],
    pages: [page],
  };
}

export function useChronicleTimelineData({
  activeFilter,
  canFetchClinical,
  chronicleContext,
  debouncedSearch,
  patientId,
  resolvedVisitScope,
  rustV2Mode,
  selectedEncounterId,
}) {
  const queryClient = useQueryClient();
  const invalidateTimeline = useInvalidateTimeline();
  const loadMoreRef = useRef(null);
  const appliedTimelineSeedRef = useRef(null);

  const fullClinical = chronicleContext?.permissions?.can_view_full_clinical === true;
  const chronicleTimelineParams = useMemo(
    () => timelineParams(activeFilter, debouncedSearch, selectedEncounterId, fullClinical),
    [activeFilter, debouncedSearch, selectedEncounterId, fullClinical],
  );

  const canDisplayRustTimeline = Boolean(rustV2Mode && canFetchClinical && resolvedVisitScope && chronicleContext && patientId);
  const canSeedRustTimeline = canDisplayRustTimeline
    && chronicleTimelineParams.type === 'all'
    && !chronicleTimelineParams.search
    && !chronicleTimelineParams.encounterId
    && hasSeedableTimelinePage(chronicleContext?.timeline)
    && chronicleContext.timeline.fullClinical === fullClinical
    && observationAdmitted(chronicleContext.timeline);

  const rustTimelineQuery = usePatientChronicleTimeline(patientId, chronicleTimelineParams, {
    enabled: canDisplayRustTimeline,
    suppressInitialFetch: canSeedRustTimeline,
    initialPage: canSeedRustTimeline ? chronicleContext.timeline : undefined,
  });
  const legacyTimelineQuery = usePatientTimeline(patientId, {
    type: chronicleTimelineParams.type,
    search: rustV2Mode ? undefined : chronicleTimelineParams.search,
    pageSize: chronicleTimelineParams.limit,
    encounterId: chronicleTimelineParams.encounterId,
    enabled: !rustV2Mode && canFetchClinical && !!resolvedVisitScope,
  });
  const activeTimelineQuery = rustV2Mode ? rustTimelineQuery : legacyTimelineQuery;
  const {
    data: timelineData,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isLoading: isTimelineLoading,
    refetch: refetchTimeline,
  } = activeTimelineQuery;

  const seededRustTimelineData = useMemo(
    () => buildTimelineDataFromInitialPage(canSeedRustTimeline ? chronicleContext?.timeline : null),
    [canSeedRustTimeline, chronicleContext?.timeline],
  );
  const timelineDisplayData = useMemo(() => {
    if (activeTimelineQuery.error || (rustV2Mode && !canDisplayRustTimeline)) return undefined;
    if (seededRustTimelineData && !hasTimelinePageResults(timelineData)) {
      return seededRustTimelineData;
    }

    return timelineData;
  }, [activeTimelineQuery.error, canDisplayRustTimeline, rustV2Mode, seededRustTimelineData, timelineData]);
  const timelineSeedGeneration = chronicleContext?.generated_at ?? chronicleContext?.timeline;
  const timelineSeedAdmission = canSeedRustTimeline ? observationAdmissionIdentity(chronicleContext.timeline) : null;

  useEffect(() => {
    // Startup can arrive before this consumer's local generation commits. Do
    // not stamp, copy or refetch until its exact patient/filter seed is live.
    if (!patientId || !seededRustTimelineData || !timelineSeedAdmission || !rustTimelineQuery.initialPageAdmitted) {
      return;
    }
    if (appliedTimelineSeedRef.current?.patientId === patientId
      && appliedTimelineSeedRef.current.generation === timelineSeedGeneration
      && appliedTimelineSeedRef.current.admission === timelineSeedAdmission) {
      return;
    }
    appliedTimelineSeedRef.current = { patientId, generation: timelineSeedGeneration, admission: timelineSeedAdmission };

    const queryKey = rustTimelineQuery.observationQueryKey || patientKeys.chronicleTimeline(patientId, chronicleTimelineParams);
    const current = queryClient.getQueryData(queryKey);
    const queryState = queryClient.getQueryState(queryKey);
    const hasLoadedHistory = Array.isArray(current?.pages) && current.pages.length > 1;
    // A fresh admitted startup lease refreshes retained history even when the
    // server startup cache returns the same generated_at. Pagination can
    // clear isInvalidated before startup returns, so that flag is not durable.
    if (hasLoadedHistory || queryState?.fetchStatus === 'fetching') {
      void refetchTimeline({ cancelRefetch: true });
      return;
    }
    queryClient.setQueryData(
      queryKey,
      seededRustTimelineData,
    );
  }, [chronicleTimelineParams, patientId, queryClient, refetchTimeline, seededRustTimelineData, timelineSeedGeneration, timelineSeedAdmission, rustTimelineQuery.observationQueryKey, rustTimelineQuery.initialPageAdmitted]);

  useEffect(() => {
    // Do not push collapsed visits out of reach as the reader scrolls to them.
    if (selectedEncounterId || !hasNextPage || isFetchingNextPage) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && hasNextPage && !isFetchingNextPage) {
          fetchNextPage();
        }
      },
      { threshold: 0.1 },
    );

    if (loadMoreRef.current) {
      // react-doctor-disable-next-line react-doctor/no-pass-live-state-to-parent -- IntersectionObserver observes a DOM sentinel; no React parent callback or lifted state is involved.
      observer.observe(loadMoreRef.current);
    }

    return () => observer.disconnect();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage, selectedEncounterId]);

  return {
    fetchNextPage,
    hasNextPage,
    invalidateTimeline,
    isFetchingNextPage,
    isTimelineLoading,
    loadMoreRef,
    refetchTimeline,
    timelineDisplayData,
    timelineError: activeTimelineQuery.error,
  };
}
