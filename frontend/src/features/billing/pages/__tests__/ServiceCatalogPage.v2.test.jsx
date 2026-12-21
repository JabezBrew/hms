import { fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthContext } from '@/lib/auth/AuthContext';
import { dismissFactorRequirement, getFactorRequirement } from '@/shared/lib/factorRequiredSignal';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ServiceCatalogPage from '../ServiceCatalogPage';

const priceApi = vi.hoisted(() => ({ baseline: vi.fn(), history: vi.fn(), publish: vi.fn() }));
vi.mock('@/features/billing/api/priceVersions', async (load) => ({ ...(await load()), priceVersionsApi: priceApi }));

const catalogAccess = vi.hoisted(() => ({
  scope: 'billing-fixture', actorId: '00000000-0000-0000-0000-000000001011',
  canRead: true, canWrite: false, canManage: false, assertCurrent: vi.fn(),
}));
const metadataApi = vi.hoisted(() => ({ categories: vi.fn(), detail: vi.fn(), publish: vi.fn() }));
vi.mock('@/features/billing/hooks/useInsuranceLifecycleAccess', () => ({ useBillingConfigurationAccess: () => catalogAccess }));
vi.mock('@/features/billing/api/billingCatalogMetadata', async (load) => ({ ...(await load()), billingCatalogMetadataApi: metadataApi }));

vi.mock('@/features/billing/hooks', () => ({
  useServiceCategories: (_, { enabled }) => !enabled ? {} : ({
    data: {
      count: 1,
      results: [
        {
          id: 'category-1',
          name: 'Consultation',
          description: 'Clinic services',
          is_active: true,
        },
      ],
    },
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
  useServices: ({ page = 1, service_id: serviceId, search } = {}) => {
    if (search === 'loading') return { isLoading: true };
    if (search === 'loadingmore') return { data: { results: [] } };
    const targeted = serviceId === 'service-target';
    const followUp = targeted || page === 2;
    return {
      data: {
        page,
        page_size: targeted ? 1 : 25,
        count: targeted ? 1 : 26,
        next: targeted || page === 2 ? null : 'next',
        results: [{
          id: followUp ? 'service-target' : 'service-1',
          code: followUp ? 'CARD-FUP' : 'CONS-GEN',
          name: followUp ? 'Cardiology Follow Up' : 'General Consultation',
          category: 'category-1',
          category_name: 'Consultation',
          base_price: followUp ? '120.00' : '75.00',
          tax_rate: '0.00',
          is_active: true,
        }],
      },
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    };
  },
  useCreateServiceCategory: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateServiceCategory: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCreateService: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateService: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

function renderPage(route = '/billing/catalog', actor = {}) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthContext.Provider value={{ user: actor }}>
        <MemoryRouter initialEntries={[route]}>
          <ServiceCatalogPage />
        </MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>,
  );
}

describe('ServiceCatalogPage Rust V2 guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    catalogAccess.canManage = false;
    catalogAccess.canWrite = false;
    metadataApi.categories.mockResolvedValue({
      data: [{ id: 'category-1', name: 'Consultation', description: 'Clinic services', active: true }],
      page: { has_next: false },
    });
  });

  afterEach(() => {
    dismissFactorRequirement();
    delete window.__HMS_RUNTIME_CONFIG__;
  });

  it('renders the Rust V2 catalog tabs as read-only grids', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    const user = userEvent.setup();

    renderPage();

    expect(screen.queryByRole('button', { name: /new service/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /edit/i })).not.toBeInTheDocument();
    const services = within(screen.getByRole('grid', { name: 'Services' }));
    expect(services.getByRole('rowheader', { name: /General Consultation/i })).toBeInTheDocument();
    expect(services.queryByRole('columnheader', { name: 'Actions' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Categories' }));
    const categories = within(await screen.findByRole('grid', { name: 'Service categories' }));
    expect(categories.getByRole('rowheader', { name: /Consultation/i })).toBeInTheDocument();
    expect(categories.queryByRole('columnheader', { name: 'Actions' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New Category' })).not.toBeInTheDocument();
  });

  it('keeps the search field focused while service results load and identifies an empty search', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    const user = userEvent.setup();
    renderPage();

    const search = screen.getByLabelText('Search services');
    await user.type(search, 'loading');
    expect(await screen.findByText('Loading services…')).toBeVisible();
    expect(search).toHaveFocus();
    expect(screen.queryByText('General Consultation')).not.toBeInTheDocument();
    await user.keyboard('more');
    expect(await screen.findByText('No services match these filters.')).toBeVisible();
    expect(search).toHaveFocus();
    await user.clear(search);
    const identity = await screen.findByRole('rowheader', { name: /General Consultation/i });
    expect(identity).toHaveTextContent('CONS-GEN');
  });

  it('loads the exact service record and reviews metadata before saving', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    catalogAccess.canManage = true;
    catalogAccess.canWrite = true;
    metadataApi.detail.mockResolvedValue({
      id: 'service-1', name: 'Current name', code: 'CONS-GEN', version: 2, active: true,
      service_kind: 'consultation', description: null, category_id: null,
    });
    const user = userEvent.setup();

    renderPage();
    await user.click(screen.getByRole('button', { name: 'Edit General Consultation' }));
    const field = await screen.findByRole('textbox', { name: 'Name' });
    expect(field).toHaveValue('Current name');
    await user.clear(field);
    await user.type(field, 'Reviewed consultation');
    await user.click(screen.getByRole('button', { name: 'Review changes' }));
    expect(screen.getByText('Reviewed consultation')).toBeVisible();
    expect(metadataApi.publish).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /new service/i })).not.toBeInTheDocument();
  });

  it.each([
    ['/billing/catalog', 'New Service', 'Edit General Consultation', 'Edit Service'],
    ['/billing/catalog?tab=categories', 'New Category', 'Edit Consultation', 'Edit Category'],
  ])('keeps catalog row actions keyboard accessible at %s outside Rust V2 mode', async (route, newLabel, actionLabel, dialogTitle) => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' };
    const user = userEvent.setup();

    renderPage(route);

    expect(screen.getByRole('button', { name: newLabel })).toBeInTheDocument();
    const edit = screen.getByRole('button', { name: actionLabel });
    for (let attempt = 0; attempt < 14 && document.activeElement !== edit; attempt++) await user.tab();
    expect(edit).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('dialog', { name: dialogTitle })).toBeInTheDocument();
  });

  it('requires reviewed amount and dates before publishing a new service price period', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    priceApi.baseline.mockResolvedValue({ id: 'base-id', service_name: 'General Consultation', amount_minor: 7500, currency: 'GHS', utc_day: '2026-12-10' });
    priceApi.history.mockResolvedValue({ data: [], page: { has_next: false } });
    priceApi.publish.mockImplementation(async (_id, request) => ({ version: request }));
    const user = userEvent.setup();
    renderPage('/billing/catalog', { adminAccess: { capabilities: ['billing.manage'] } });
    await user.click(screen.getByRole('button', { name: 'Price versions for General Consultation' }));
    const amount = await screen.findByLabelText('Rate (GHS)');
    await user.type(amount, '92.05');
    fireEvent.change(screen.getByLabelText('Effective from (UTC)'), { target: { value: '2026-12-10' } });
    fireEvent.change(screen.getByLabelText('Effective until, exclusive (UTC)'), { target: { value: '2026-12-12' } });
    await user.type(screen.getByLabelText('Reason'), 'Synthetic approved fee period');
    await user.click(screen.getByRole('button', { name: 'Review price period' }));
    expect(screen.getByText('Confirm price period')).toBeVisible();
    expect(priceApi.publish).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Record price version' }));
    expect(await screen.findByText('Price version saved')).toBeVisible();
    expect(priceApi.publish).toHaveBeenCalledWith('service-1', {
      client_request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      baseline_price_id: 'base-id', amount_minor: 9205,
      effective_from: '2026-12-10', effective_until: '2026-12-12', reason: 'Synthetic approved fee period',
    });
  });

  it('explains rate errors and directs price confirmation to the signed-in verification flow without replay', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    priceApi.baseline.mockResolvedValue({ id: 'base-id', service_name: 'General Consultation', amount_minor: 7500, currency: 'GHS', utc_day: '2026-12-10' });
    priceApi.history.mockResolvedValue({ data: [], page: { has_next: false } });
    priceApi.publish.mockRejectedValueOnce({ status: 403, data: { error: { code: 'reauth_required' } } });
    const user = userEvent.setup();
    renderPage('/billing/catalog', { adminAccess: { capabilities: ['billing.manage'] } });
    await user.click(screen.getByRole('button', { name: 'Price versions for General Consultation' }));
    const amount = await screen.findByLabelText('Rate (GHS)');
    fireEvent.change(amount, { target: { value: '-1' } });
    fireEvent.change(screen.getByLabelText('Effective from (UTC)'), { target: { value: '2026-12-10' } });
    fireEvent.change(screen.getByLabelText('Effective until, exclusive (UTC)'), { target: { value: '2026-12-12' } });
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Synthetic period' } });
    await user.click(screen.getByRole('button', { name: 'Review price period' }));
    expect(screen.getByText(/non-negative rate/)).toBeVisible();
    fireEvent.change(amount, { target: { value: '50' } });
    await user.click(screen.getByRole('button', { name: 'Review price period' }));
    await user.click(screen.getByRole('button', { name: 'Record price version' }));
    await user.click(await screen.findByRole('button', { name: 'Continue to identity verification' }));
    expect(getFactorRequirement()).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(priceApi.publish).toHaveBeenCalledTimes(1);
  });

  it('allows retaining the assignment when there are no active category choices', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    catalogAccess.canManage = true;
    catalogAccess.canWrite = true;
    metadataApi.detail.mockResolvedValue({
      id: 'service-1', name: 'Current name', code: 'CONS-GEN', version: 2, active: true,
      service_kind: 'consultation', description: null, category_id: 'category-1',
    });
    metadataApi.categories.mockResolvedValue({ data: [], page: { has_next: false } });
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('button', { name: 'Edit General Consultation' }));
    await user.click(await screen.findByRole('button', { name: 'Choose a category' }));
    expect(await screen.findByText(/Keep the current assignment or check the Categories tab/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Keep current assignment' }));
    expect(screen.getByRole('button', { name: 'Review changes' })).toBeEnabled();
    expect(metadataApi.publish).not.toHaveBeenCalled();
  });

  it('highlights the targeted service from Omni Search route params', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };

    renderPage('/billing/catalog?service=service-target');

    const target = screen.getByRole('rowheader', { name: /Cardiology Follow Up/i });
    expect(target.closest('tr')).toHaveClass('ring-2');
    expect(screen.queryByText('General Consultation')).not.toBeInTheDocument();
    expect(screen.getByText('Cardiology Follow Up')).toBeInTheDocument();
  });

  it('lets a user leave the targeted service by switching tabs', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    const user = userEvent.setup();
    renderPage('/billing/catalog?service=service-target');
    await user.click(screen.getByRole('tab', { name: 'Categories' }));
    expect(screen.getByRole('tab', { name: 'Categories' })).toHaveAttribute('aria-selected', 'true');
    await user.click(screen.getByRole('tab', { name: 'Services' }));
    expect(screen.getByRole('rowheader', { name: /General Consultation/i })).toBeVisible();
  });

  it('replaces service rows when navigating backend pages', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    const user = userEvent.setup();

    renderPage();

    await user.click(screen.getByRole('button', { name: 'Go to next page' }));
    expect(screen.queryByText('General Consultation')).not.toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: /Cardiology Follow Up/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go to next page' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Go to previous page' }));
    expect(screen.getByRole('rowheader', { name: /General Consultation/i })).toBeInTheDocument();
  });
});
