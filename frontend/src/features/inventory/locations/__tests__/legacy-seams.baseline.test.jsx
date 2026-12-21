import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthContext } from '@/lib/auth/AuthContext';
import { userCanAccess } from '@/shared/lib/access';
import CurrentPage from '../StorageLocationDirectoryPage';
const hook = vi.hoisted(() => vi.fn(() => ({ data: { results: [], count: 0 }, isLoading: false, error: null, refetch: vi.fn() })));
vi.mock('@/features/inventory/hooks', () => ({ useStorageLocations: hook }));
vi.mock('@/components/inventory', async importOriginal => ({ ...await importOriginal(), LocationForm: () => null }));
const runtime=window.__HMS_RUNTIME_CONFIG__;
const user={id:'21212121-2121-4121-8121-000000000001',role:'doctor',adminAccess:{capabilities:['inventory.view','patient.demographics.view']},accessContext:{facility_id:'21212121-2121-4121-8121-000000000002',features:['inventory'],patient_visibility:['demographics']}};
beforeEach(()=>{window.__HMS_RUNTIME_CONFIG__={apiMode:'rust-v2'};hook.mockClear();});afterEach(()=>{cleanup();window.__HMS_RUNTIME_CONFIG__=runtime;});
async function route(){vi.resetModules();return (await import('@/features/inventory/routes')).inventoryRoutes.find(x=>x.path==='/inventory/locations');}
it('allows the real inventory view authority without inventing a role restriction',async()=>{expect(userCanAccess(user,await route())).toBe(true);});
it('does not let an inventory role substitute for real Rust view authority',async()=>{expect(userCanAccess({...user,role:'pharmacist',adminAccess:{capabilities:[]}},await route())).toBe(false);});
it('preserves the explicit Django inventory role route',async()=>{window.__HMS_RUNTIME_CONFIG__={apiMode:'django'};expect(userCanAccess({...user,role:'pharmacist',adminAccess:{capabilities:[]}},await route())).toBe(true);});
it('exposes the locations workspace to an authorized stock reader only while Inventory is enabled', async () => {
  vi.resetModules();
  const { canOpenWorkspace } = await import('@/shared/lib/workspaceAccess');
  const reader = {
    ...user,
    adminAccess: { capabilities: [...user.adminAccess.capabilities, 'system.deployment_capabilities.view'] },
    accessContext: { ...user.accessContext, active_profile: 'hospital' },
  };
  expect(canOpenWorkspace(reader, '/inventory/locations', { inventory: true })).toBe(true);
  expect(canOpenWorkspace(reader, '/inventory/locations', { inventory: false })).toBe(false);
});
it('guards the page before invoking any directory query when demographics authority is absent',()=>{render(<AuthContext.Provider value={{user:{...user,adminAccess:{capabilities:['inventory.view']},accessContext:{...user.accessContext,patient_visibility:[]}}}}><MemoryRouter><CurrentPage/></MemoryRouter></AuthContext.Provider>);expect(hook).not.toHaveBeenCalled();expect(screen.getByText('Storage location administration unavailable')).toBeInTheDocument();});

it('keeps legacy role-only routes distinct from inventory capability routes', async () => {
  vi.resetModules();
  const { inventoryRoutes } = await import('@/features/inventory/routes');
  const capabilityRoutes = [
    '/inventory/locations', '/inventory/catalog/*', '/inventory/categories/*',
    '/inventory/suppliers/*', '/inventory/transfers', '/inventory/procurement/*',
  ].sort();
  const directRoutes = inventoryRoutes.filter(route => userCanAccess(user, route)).map(route => route.path).sort();
  expect(directRoutes).toEqual(capabilityRoutes);
});

it('admits the new procurement route through inventory view capability without granting a management role', async () => {
  const { inventoryRoutes } = await import('@/features/inventory/routes');
  const procurement = inventoryRoutes.find(route => route.path === '/inventory/procurement/*');
  expect(procurement).toMatchObject({ capabilities: ['inventory.view'], features: ['inventory'], roles: [] });
  expect(userCanAccess(user, procurement)).toBe(true);
  expect(userCanAccess({ ...user, role: 'pharmacist', adminAccess: { capabilities: [] } }, procurement)).toBe(false);
});
