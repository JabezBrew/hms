import { afterEach, expect, it, vi } from 'vitest';
import { inventoryRoutes } from '../../routes';
import { canManageCategories, canReadCategories } from '../access';
import { categoryKeys } from '../keys';
import { actorId, categoryId } from './fixtures';
const runtime = window.__HMS_RUNTIME_CONFIG__;
afterEach(() => { window.__HMS_RUNTIME_CONFIG__ = runtime; });
const reader = { id: actorId, role: 'ordinary', adminAccess: { capabilities: ['system.deployment_capabilities.view', 'inventory.view', 'patient.demographics.view'] }, accessContext: { facility_id: categoryId, active_profile: 'hospital', patient_visibility: ['demographics'], features: ['inventory'] } };
it('requires every actual read fact and separate manage authority without deriving permissions from role', () => {
  expect(canReadCategories(reader)).toBe(true); expect(canManageCategories(reader)).toBe(false);
  for (const capability of reader.adminAccess.capabilities) expect(canReadCategories({ ...reader, role: 'admin', adminAccess: { capabilities: reader.adminAccess.capabilities.filter(value => value !== capability) } })).toBe(false);
  expect(canReadCategories({ ...reader, accessContext: { ...reader.accessContext, features: [] } })).toBe(false);
  expect(canReadCategories({ ...reader, accessContext: { ...reader.accessContext, patient_visibility: [] } })).toBe(false);
  expect(canManageCategories({ ...reader, adminAccess: { capabilities: [...reader.adminAccess.capabilities, 'inventory.manage'] } })).toBe(true);
});
it('exposes the category workspace to a view-only inventory reader with the service enabled', async () => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  vi.resetModules();
  const { canOpenWorkspace } = await import('@/shared/lib/workspaceAccess');
  const path = '/inventory/categories';
  expect(inventoryRoutes.find(route => route.path === path + '/*')).toMatchObject({ roles: [], capabilities: ['inventory.view'], features: ['inventory'] });
  expect(canOpenWorkspace(reader, path, { inventory: true })).toBe(true);
  expect(canOpenWorkspace(reader, path, { inventory: false })).toBe(false);
  expect(canOpenWorkspace(reader, '/inventory/transfers', { inventory: true })).toBe(true);
});
it('keeps category maintenance out of legacy navigation and private free text/cursors/IDs out of query keys', async () => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' };
  vi.resetModules();
  const { workspaceLinks } = await import('@/shared/lib/workspaceNavigation');
  expect(workspaceLinks(reader, { inventory: true }).some(item => item.href === '/inventory/categories')).toBe(false);
  const values = [categoryKeys.page('scope', { limit: 25, search: 'Private search sentinel', cursor: 'private-cursor-sentinel' }), categoryKeys.detail('scope', categoryId), categoryKeys.parents('scope', { limit: 25, search: 'Private search sentinel' })];
  expect(JSON.stringify(values)).not.toContain('Private search sentinel'); expect(JSON.stringify(values)).not.toContain('private-cursor-sentinel'); expect(JSON.stringify(values)).not.toContain(categoryId);
  expect(categoryKeys.page('scope-B', { limit: 25 })).not.toEqual(categoryKeys.page('scope', { limit: 25 }));
});
