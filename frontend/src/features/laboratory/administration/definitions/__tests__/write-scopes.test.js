import { expect, it } from 'vitest';
import { classifyWriteScope } from '@/lib/api/v2/writeScopeRouter';
import { classifyLaboratoryDefinitionWriteScope } from '@/lib/api/v2/laboratoryDefinitionWriteScopes';
import { actorId, requestId, subjectId } from './fixtures';
it('recognizes only the reviewed create/correction templates as definition replay intents', async () => {
  expect(await classifyWriteScope({ method: 'POST', resolvedPath: '/api/v2/laboratory/test-catalog' })).toEqual({ family: 'api/v2/laboratory/test-definitions', retryTemplate: 'POST /api/v2/laboratory/test-catalog', excludeRead: true });
  expect(await classifyWriteScope({ method: 'POST', resolvedPath: `/api/v2/laboratory/test-catalog/${subjectId}/definition-corrections` })).toEqual({ family: 'api/v2/laboratory/test-definitions', retryTemplate: 'POST /api/v2/laboratory/test-catalog/:id/definition-corrections', excludeRead: true });
  expect(classifyLaboratoryDefinitionWriteScope(`/api/v2/laboratory/test-catalog/${subjectId}/definition-corrections`, 'GET')).toEqual({ excludeRead: true });
});
it.each(['definition', 'definition-history', `definition-revisions/${actorId}`])('excludes %s observations from unknown-result acknowledgment', async suffix => {
  const result = await classifyWriteScope({ resolvedPath: `/api/v2/laboratory/test-catalog/${subjectId}/${suffix}`, method: 'GET' });
  expect(result).toEqual({ excludeRead: true });
});
it('preserves the old availability replay family and own receipt path independently', async () => {
  expect(await classifyWriteScope({ method: 'POST', resolvedPath: `/api/v2/laboratory/test-catalog/${subjectId}/availability` })).toEqual({ family: 'api/v2/laboratory/catalog', retryTemplate: 'POST /api/v2/laboratory/test-catalog/:id/availability', excludeRead: true });
  const previous = await classifyWriteScope({ method: 'GET', resolvedPath: `/api/v2/laboratory/catalog-commands/${requestId}` });
  expect(previous.family).toBe('api/v2/laboratory/catalog'); expect(previous.receiptRequestId).toBe(requestId);
});
it('binds original definition lookup to its own exact request and current actor decoder', async () => {
  const result = await classifyWriteScope({ method: 'GET', resolvedPath: `/api/v2/laboratory/test-definition-commands/${requestId}` });
  expect(result.family).toBe('api/v2/laboratory/test-definitions'); expect(result.receiptRequestId).toBe(requestId);
  expect(await result.receiptMatches({ data: {} }, null)).toBe(false);
  expect(await result.receiptMatches({ data: {} }, { id: actorId })).toBe(false);
  expect(classifyLaboratoryDefinitionWriteScope(`/api/v2/laboratory/test-definition-commands/${requestId}`, 'POST')).toEqual({ excludeRead: true });
});
it('does not accept a nil request UUID as a recoverable original', () => {
  expect(classifyLaboratoryDefinitionWriteScope('/api/v2/laboratory/test-definition-commands/00000000-0000-0000-0000-000000000000', 'GET')).toEqual({ excludeRead: true });
});
