// Command-family selection is deferred until an actual write or recovery read.
// Classifiers keep their own exact route predicates and recovery semantics.
const appointmentAutomationPath = '/api/v2/scheduling/appointment-series/automation';
const appointmentSchedulesPath = '/api/v2/scheduling/appointment-series/schedules';
const appointmentScheduleRevocation = /^\/api\/v2\/scheduling\/appointment-series\/schedules\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\/revoke$/;
const appointmentScheduleReceipt = /^\/api\/v2\/scheduling\/appointment-series\/schedules\/requests\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const paymentReceiptPath = /^\/api\/v2\/billing\/invoices\/[^/]+\/payment-requests\/[^/]+$/;

export async function classifyWriteScope(request) {
  const path = String(request.resolvedPath).split('?')[0];

  if ((request.method === 'POST' && path === '/api/v2/billing/payments' && request.body?.client_request_id)
    || paymentReceiptPath.test(path)) {
    return (await import('./paymentRecordWriteScope')).classifyPaymentRecordScope(request);
  }

  if (/^\/api\/v2\/patients\/[^/]+\/chronicle\/consents(?:\/|$)/.test(path)) {
    return (await import('./patientConsentWriteScope')).classifyPatientConsentWriteScope(path, request);
  }

  if (/^\/api\/v2\/patients\/[^/]+\/contact-details$/.test(path)) {
    return (await import('./patientContactDetailsWriteScope')).classifyContactDetailsWriteScope(path, request.method ?? 'GET');
  }
  if (/^\/api\/v2\/billing\/catalog-administration(?:\/|$)/.test(path)) {
    return (await import('./billingCatalogMetadataWriteScope')).classifyBillingCatalogMetadataScope(path, request.method ?? 'GET');
  }
  if (/^\/api\/v2\/admin\/audit-exports(?:\/|$)/.test(path)) {
    return (await import('./auditExportWriteScope')).classifyAuditExportWriteScope(path, request);
  }
  if (/^\/api\/v2\/billing\/insurance-administration(?:\/|$)/.test(path)) {
    return (await import('./insuranceWriteScope')).classifyInsuranceWriteScope(path, request.method ?? 'GET');
  }
  if (/^\/api\/v2\/billing\/service-catalog\/[^/]+\/price-(?:baseline|versions(?:\/receipts\/[^/]+)?)$/.test(path)) {
    return (await import('./priceVersionWriteScope')).classifyPriceVersionScope(path, request);
  }
  if (path === '/api/v2/clinical/configured-chart-templates' || path.startsWith('/api/v2/clinical/configured-chart-templates/')) {
    return (await import('./configuredChartPublicationWriteScope')).classifyChartPublicationWriteScope(path, request);
  }
  if (/^\/api\/v2\/discharges\/[^/]+\/medical-summary(?:\/|$)/.test(path)) {
    return (await import('./medicalDischargeSummaryWriteScope')).classifyMedicalSummaryScope(path, request.method ?? 'GET');
  }
  if (/^\/api\/v2\/(?:discharges|admissions\/cases)\/[^/]+\/nursing-release$/.test(path)) {
    return (await import('./nursingReleaseWriteScope')).classifyNursingReleaseScope(path, request.method ?? 'GET');
  }
  if (/^\/api\/v2\/discharges\/[^/]+\/(cancel|cancellation)$/.test(path)) {
    return (await import('./dischargeCancellationWriteScope')).classifyDischargeCancellationScope(path, request);
  }
  if (/^\/api\/v2\/patients\/[^/]+\/clinical\/configured-charts(?:\/|$)/.test(path)) {
    return (await import('./configuredChartCommandWriteScope')).classifyChartCommandWriteScope(path, request);
  }
  if (/^\/api\/v2\/triage\/[^/]+\/clinic-handoff(?:\/receipts\/[^/]+)?$/.test(path)) {
    return (await import('./triageHandoffWriteScope')).classifyTriageHandoffWriteScope(path, request.method);
  }
  if (/^\/api\/v2\/pharmacy\/controlled-substances\/reconciliations(?:\/|$)/.test(path)) {
    return (await import('./controlledReconciliationWriteScopes')).classifyControlledReconciliation(path, request);
  }
  if (/^\/api\/v2\/billing\/cash-sessions\/[^/]+\/review$/.test(path)) {
    return (await import('./cashSessionReviewWriteScope')).classifyCashSessionReviewScope(path, request);
  }
  if (/^\/api\/v2\/billing\/cash-sessions\/[^/]+\/movements(?:\/receipts\/[^/]+)?$/.test(path)) {
    return (await import('./cashMovementWriteScope')).classifyCashMovementScope(path, request);
  }
  if (request.method === 'POST' && /^\/api\/v2\/discharges\/[^/]+\/take-home\/[^/]+\/review$/.test(path)) {
    return { family: 'api/v2/discharges/take-home-review', retryTemplate: 'POST /api/v2/discharges/:id/take-home/:id/review' };
  }
  if (path === '/api/v2/pharmacy/discharge-supply' || path.startsWith('/api/v2/pharmacy/discharge-supply/')) {
    return (await import('./dischargeSupplyIssueWriteScope')).classifyDischargeSupplyIssueScope(path, request.method ?? 'GET');
  }
  if ((request.method === 'POST' && /^\/api\/v2\/pharmacy\/dispensing-queue\/[^/]+\/dispense$/.test(path)
    && Object.hasOwn(request.body ?? {}, 'client_request_id'))
    || /^\/api\/v2\/pharmacy\/dispensing-issue-requests(?:\/|$)/.test(path)) {
    return (await import('./pharmacyIssueWriteScopes')).classifyPharmacyIssueWriteScope(path, request);
  }
  if (/^\/api\/v2\/admin\/department-rosters(?:\/|$)/.test(path)) return (await import('./rosterWriteScopes')).classifyRosterWriteScope(path, request.method);
  if (/^\/api\/v2\/nhis\/(?:batches\/[^/]+\/(?:record-submission|settlement-review)|submission-receipts\/[^/]+|remittance-imports(?:\/[^/]+\/receipt)?)$/.test(path)) {
    // Preserve any prior unkeyed import marker; the retired summary writer and
    // a current reviewed settlement have different recovery criteria.
    if (path !== '/api/v2/nhis/remittance-imports' || (request.method === 'POST' && Object.hasOwn(request.body ?? {}, 'client_request_id'))) {
      return (await import('./nhisSettlementWriteScopes')).classifyNhisSettlementScope(path, request.method ?? 'GET');
    }
  }
  if (/^\/api\/v2\/patients\/[^/]+\/clinical\/note-requests(?:\/|$)/.test(path)) return (await import('./clinicalNoteWriteScopes')).classifyClinicalNoteReceipt(path);
  if (/^\/api\/v2\/admin\/org-units(?:\/|$)/.test(path)) return (await import('./organizationWriteScopes')).classifyOrganizationWriteScope(path);
  if ((request.method === 'POST' && path === '/api/v2/laboratory/test-catalog')
    || /^\/api\/v2\/laboratory\/test-catalog\/[^/]+\/definition(?:-corrections|-history|-revisions\/[^/]+)?$/.test(path)
    || /^\/api\/v2\/laboratory\/test-definition-commands(?:\/|$)/.test(path)) return (await import('./laboratoryDefinitionWriteScopes')).classifyLaboratoryDefinitionWriteScope(path, request.method);
  if (/^\/api\/v2\/laboratory\/(?:catalog-values\/(?:test|panel)\/[^/]+|catalog-value-commands\/[^/]+)$/.test(path)) {
    return (await import('./laboratoryCatalogValuesWriteScope')).classifyLaboratoryValuesWriteScope(path, request.method);
  }
  if ((request.method === 'POST' && path === '/api/v2/laboratory/panels')
    || /^\/api\/v2\/laboratory\/(?:panels\/[^/]+\/definition(?:-corrections)?|test-catalog\/[^/]+\/turnaround(?:-corrections)?|catalog-configuration-commands\/[^/]+)$/.test(path)) {
    return (await import('./laboratoryConfigurationWriteScope')).classifyLaboratoryConfigurationWriteScope(path, request.method);
  }
  if (/^\/api\/v2\/laboratory\/(?:panels\/[^/]+\/membership(?:-previews|-history|-revisions\/[^/]+)?|panel-membership-commands\/[^/]+)$/.test(path)) {
    return (await import('./laboratoryPanelMembershipWriteScope')).classifyLaboratoryPanelMembershipWriteScope(path, request.method);
  }
  if (/^\/api\/v2\/laboratory\/(?:test-administration|panel-administration|test-catalog|panels|catalog-commands)(?:\/|$)/.test(path)) return (await import('./laboratoryCatalogWriteScopes')).classifyLaboratoryCatalogWriteScope(path);
  if (/^\/api\/v2\/inventory\/(?:suppliers|supplier-administration|supplier-commands)(?:\/|$)/.test(path)) return (await import('./inventorySupplierWriteScopes')).classifyInventorySupplierWriteScope(path);
  if (/^\/api\/v2\/inventory\/(?:categories|category-administration|category-commands)(?:\/|$)/.test(path)) return (await import('./inventoryCategoryWriteScopes')).classifyInventoryCategoryWriteScope(path);
  if (/^\/api\/v2\/inventory\/(?:items|catalog-edits|item-commands)(?:\/|$)/.test(path)) return (await import('./inventoryItemWriteScopes')).classifyInventoryItemWriteScope(path);
  if (/^\/api\/v2\/inventory\/(?:transfer-exception-commands(?:\/|$)|transfers\/[^/]+\/(?:exception-review|isolation-commands|return-release-commands)$)/.test(path)) return (await import('./stockTransferExceptionWriteScopes')).classifyStockTransferExceptionWriteScope(path);
  if (/^\/api\/v2\/inventory\/(?:transfer-commands(?:\/|$)|transfers\/[^/]+\/commands$)/.test(path)) return (await import('./stockTransferWriteScopes')).classifyStockTransferWriteScope(path);
  if (/^\/api\/v2\/inventory\/(?:procurement|procurement-commands)(?:\/|$)/.test(path)) return (await import('./inventoryProcurementWriteScopes')).classifyInventoryProcurementWriteScope(path, request.method);
  if (/^\/api\/v2\/inventory\/storage-locations(?:\/|$)/.test(path)) return (await import('./storageLocationWriteScopes')).classifyStorageLocationWriteScope(path);
  if (/^\/api\/v2\/scheduling\/services(?:\/|$)/.test(path)) return (await import('./bookableServiceWriteScopes')).classifyBookableServiceWriteScope(path);
  // Current settings, lists and revocations do not identify the original command.
  if (path === appointmentAutomationPath) return { family: appointmentAutomationPath, excludeRead: true };
  if (path === appointmentSchedulesPath || appointmentScheduleReceipt.test(path))
    return (await import('./appointmentScheduleWriteScope')).classifyAppointmentScheduleScope(path, request);
  if (appointmentScheduleRevocation.test(path)) return { family: appointmentSchedulesPath, excludeRead: true, retryTemplate: undefined };
  if (/^\/api\/v2\/wards\/[^/]+\/primary-team-allocations(?:\/requests\/[^/]+)?$/.test(path)) {
    return (await import('./wardPrimaryTeamAllocationWriteScope')).classifyWardPrimaryTeamAllocationWriteScope(path, request.method);
  }
  if (path.includes('/referrals/')) return (await import('./referralWriteScopes')).classifyReferralWriteScope(path);
  if (!path.includes('/chronicle/admissions/') && !path.endsWith('/chronicle/admission-advisory-cases')) return null;
  return (await import('./admissionWriteScopes')).classifyAdmissionWriteScope(path, request.pathParams);
}

export async function organizationRecoveryCandidate(store, origin) {
  return (await import('./organizationWriteScopes')).organizationRecoveryCandidate(store, origin);
}

export async function storageLocationRecoveryCandidate(store, origin) {
  return (await import('./storageLocationWriteScopes')).storageLocationRecoveryCandidate(store, origin);
}

export async function bookableServiceRecoveryCandidate(store, origin) {
  return (await import('./bookableServiceWriteScopes')).bookableServiceRecoveryCandidate(store, origin);
}

export async function inventoryItemRecoveryCandidate(store, origin) {
  return (await import('./inventoryItemWriteScopes')).inventoryItemRecoveryCandidate(store, origin);
}

export async function inventoryCategoryRecoveryCandidate(store, origin) {
  return (await import('./inventoryCategoryWriteScopes')).inventoryCategoryRecoveryCandidate(store, origin);
}

export async function inventorySupplierRecoveryCandidate(store, origin) {
  return (await import('./inventorySupplierWriteScopes')).inventorySupplierRecoveryCandidate(store, origin);
}

export async function stockTransferExceptionRecoveryCandidate(store, origin) {
  return (await import('./stockTransferExceptionWriteScopes')).stockTransferExceptionRecoveryCandidate(store, origin);
}

export async function stockTransferRecoveryCandidate(store, origin) {
  return (await import('./stockTransferWriteScopes')).stockTransferRecoveryCandidate(store, origin);
}

export async function inventoryProcurementRecoveryCandidate(store, origin) {
  return (await import('./inventoryProcurementWriteScopes')).inventoryProcurementRecoveryCandidate(store, origin);
}

export async function laboratoryCatalogRecoveryCandidate(store, origin) {
  return (await import('./laboratoryCatalogWriteScopes')).laboratoryCatalogRecoveryCandidate(store, origin);
}

export async function laboratoryDefinitionRecoveryCandidate(store, origin) {
  return (await import('./laboratoryDefinitionWriteScopes')).laboratoryDefinitionRecoveryCandidate(store, origin);
}

export async function laboratoryPanelMembershipRecoveryCandidate(store, origin) {
  return (await import('./laboratoryPanelMembershipWriteScope')).laboratoryPanelMembershipRecoveryCandidate(store, origin);
}

export async function nhisSettlementRecoveryCandidate(store, origin) {
  return (await import('./nhisSettlementWriteScopes')).nhisSettlementRecoveryCandidate(store, origin);
}
