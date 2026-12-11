const panelPath = '/api/v2/laboratory/panels/{panel_id}';
export const membershipDescriptors = Object.freeze({
  previewLaboratoryPanelMembership: ['POST', `${panelPath}/membership-previews`, ['panel_id']],
  correctLaboratoryPanelMembership: ['POST', `${panelPath}/membership`, ['panel_id']],
  getLaboratoryPanelMembershipReceipt: ['GET', '/api/v2/laboratory/panel-membership-commands/{client_request_id}', ['client_request_id']],
  listLaboratoryPanelMembershipHistory: ['GET', `${panelPath}/membership-history`, ['panel_id']],
  getLaboratoryPanelMembershipRevision: ['GET', `${panelPath}/membership-revisions/{revision_id}`, ['panel_id', 'revision_id']],
});

export async function membershipGenerated() {
  const { createGeneratedClient, operations } = await import('@/lib/api/v2/generated/client');
  if (typeof createGeneratedClient !== 'function' || !Object.entries(membershipDescriptors).every(([name, [method, path, params]]) => {
    const actual = operations[name];
    return actual?.operationId === name && actual.method === method && actual.path === path && actual.hasBody === (method === 'POST')
      && JSON.stringify(actual.pathParamNames) === JSON.stringify(params);
  })) throw new Error('Panel membership is unavailable in this client release.');
  return { createGeneratedClient, operations };
}

export async function membershipWriteIntent(panelId, body) {
  const { operations } = await membershipGenerated();
  const operation = operations.correctLaboratoryPanelMembership;
  return { path: operation.path, resolvedPath: operation.path.replace('{panel_id}', encodeURIComponent(panelId)), query: {}, body };
}
