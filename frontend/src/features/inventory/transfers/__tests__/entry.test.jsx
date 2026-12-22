import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { adaptV2AuthTokenResponse } from '@/lib/api/auth';
import { providerUser } from '@/features/auth/providerUser';
import { token } from '@/features/auth/__tests__/fixtures';
import { AuthContext } from '@/lib/auth/AuthContext';
import { RoleBasedRoute } from '@/components/auth/RoleBasedRoute';
import { userCanAccess } from '@/shared/lib/access';
import { canReadTransferList } from '../access';
const runtime=window.__HMS_RUNTIME_CONFIG__;
let user;
beforeEach(()=>{ window.__HMS_RUNTIME_CONFIG__={apiMode:'rust-v2'}; user=providerUser(adaptV2AuthTokenResponse({data:token(null,{permissions:['inventory.view','inventory.manage','system.deployment_capabilities.view'],features:['inventory'],patient_visibility:[]})})); });
afterEach(()=>{cleanup();window.__HMS_RUNTIME_CONFIG__=runtime;});
async function routes(){ vi.resetModules();return(await import('@/features/inventory/routes')).inventoryRoutes; }
it('actual ordinary adapted manager reaches the configured transfer route without Admin inflation',async()=>{expect(user.role).toBe('store_keeper');expect(user.accessContext.auth_security.privileged_user).toBe(false);const route=(await routes()).find(row=>row.path==='/inventory/transfers');expect(userCanAccess(user,route)).toBe(true);});
it.each(['inventory', 'pharmacy'])('admits the transfer list with just the %s service and rejects a revoked service', async feature => {
  const route = (await routes()).find(row => row.path === '/inventory/transfers');
  const reader = providerUser(adaptV2AuthTokenResponse({
    data: token(null, {
      permissions: [feature === 'pharmacy' ? 'pharmacy.dispense' : 'inventory.view'],
      features: [feature],
      patient_visibility: feature === 'inventory' ? [] : ['demographics'],
    }),
  }));
  const tree = current => (
    <AuthContext.Provider value={{ user: current, isAuthenticated: true }}>
      <MemoryRouter initialEntries={[route.path]}>
        <Routes>
          <Route path={route.path} element={
            <RoleBasedRoute routePath={route.path} allowedRoles={route.roles} allowedCapabilities={route.capabilities}>
              <h1>Transfer list</h1>
            </RoleBasedRoute>
          } />
          <Route path="/unauthorized" element={<h1>Transfer destination denied</h1>} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>
  );
  const view = render(tree(reader));
  expect(screen.getByRole('heading', { name: 'Transfer list' })).toBeInTheDocument();
  view.rerender(tree({ ...reader, role: 'admin', accessContext: { ...reader.accessContext, features: [] } }));
  expect(screen.getByRole('heading', { name: 'Transfer destination denied' })).toBeInTheDocument();
});
it('permits the transfer workspace for the adapted stock manager', async () => {
  vi.resetModules();
  const { canOpenWorkspace } = await import('@/shared/lib/workspaceAccess');
  expect(canOpenWorkspace(user, '/inventory/transfers', { inventory: true })).toBe(true);
});
it('independent positive: the same actual adapted manager already reaches the catalog route',async()=>{const route=(await routes()).find(row=>row.path==='/inventory/catalog/*');expect(userCanAccess(user,route)).toBe(true);});
it('independent positive: Django pharmacist role keeps its existing transfer route',async()=>{window.__HMS_RUNTIME_CONFIG__={apiMode:'django'};const route=(await routes()).find(row=>row.path==='/inventory/transfers');expect(userCanAccess({role:'pharmacist'},route)).toBe(true);});
it('independent denial: an unrelated ordinary account has no transfer authority',async()=>{const route=(await routes()).find(row=>row.path==='/inventory/transfers');expect(userCanAccess({...user,adminAccess:{capabilities:[]}},route)).toBe(false);});

it.each(['inventory.view','inventory.manage','pharmacy.dispense','controlled_substance.manage'])('preserves existing %s list audience without inventing DemographicsView or management authority',async permission=>{
 for(const feature of ['inventory','pharmacy']){
  const reader=providerUser(adaptV2AuthTokenResponse({data:token(null,{permissions:[permission,'system.deployment_capabilities.view'],features:[feature],patient_visibility:['demographics']})}));
  expect(reader.role).not.toBe('admin');expect(canReadTransferList(reader)).toBe(true);const route=(await routes()).find(row=>row.path==='/inventory/transfers');expect(userCanAccess(reader,route)).toBe(true);expect(route.features).toBeUndefined();
  const { canOpenWorkspace } = await import('@/shared/lib/workspaceAccess');
  expect(canOpenWorkspace(reader, '/inventory/transfers', { [feature]: true })).toBe(true);
  expect(canOpenWorkspace(reader, '/inventory/transfers', { [feature]: false })).toBe(false);
  if (feature === 'pharmacy') {
    expect(canOpenWorkspace(reader, '/inventory/items', { pharmacy: true })).toBe(false);
  }
 }
});
it.each(['permission','feature','facility'])('rejects missing real list %s even with an Admin label',missing=>{const denied=structuredClone(user);denied.role='admin';if(missing==='permission')denied.adminAccess.capabilities=[];if(missing==='feature')denied.accessContext.features=[];if(missing==='facility')denied.accessContext.facility_id=null;expect(canReadTransferList(denied)).toBe(false);});
it('Django role restrictions still deny a Doctor with InventoryView alone',async()=>{window.__HMS_RUNTIME_CONFIG__={apiMode:'django'};const route=(await routes()).find(row=>row.path==='/inventory/transfers');expect(userCanAccess({...user,role:'doctor'},route)).toBe(false);});

it.each(['pharmacy.dispense', 'controlled_substance.manage'])('preserves the visibility requirement for %s alone', permission => {
  const reader = { ...user, adminAccess: { capabilities: [permission] } };
  expect(canReadTransferList(reader)).toBe(false);
  expect(canReadTransferList({ ...reader, accessContext: { ...reader.accessContext, features: ['pharmacy'] } })).toBe(false);
});
