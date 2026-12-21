import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import ChartBuilderPage from '../ChartBuilderPage';
import ChartTemplateListPage from '../ChartTemplateListPage';
import { chartApi } from '../../configured/api';

vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { adminAccess: { capabilities: ['clinical_documentation.manage'] } } }) }));
vi.mock('@/contexts/ReadOnlyModeContext', () => ({ useReadOnlyMode: () => ({ canWrite: () => true }) }));
vi.mock('@/lib/api/v2/client', () => ({ getV2ClientScopeKey: () => 'synthetic-scope' }));
vi.mock('../../configured/api', () => ({
  useConfiguredChartScope: () => 'synthetic-scope',
  configuredChartKeys: (...parts) => ['configured-charts', ...parts],
  chartApi: { templates: vi.fn(), publish: vi.fn() },
}));

vi.mock('@/features/charts/hooks', () => ({
  useChartTemplates: () => ({
    data: {
      results: [
        {
          id: 'template-1',
          name: 'Vital Signs Sheet',
          description: 'Routine observation chart',
          category: 'nursing',
          scope_type: 'patient',
          visibility: 'facility',
          is_active: true,
        },
      ],
    },
    isLoading: false,
  }),
  useChartCategories: () => ({
    data: [{ value: 'nursing', label: 'Nursing' }],
  }),
  useDeleteChartTemplate: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCloneChartTemplate: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateChartTemplate: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@/components/ui/VirtualizedTable', () => ({
  default: ({ rows = [], columns = [] }) => (
    <div>
      {rows.map((row) => (
        <div key={row.id}>
          {columns.map((column) => (
            <div key={column.key}>{column.render ? column.render(row) : row[column.key]}</div>
          ))}
        </div>
      ))}
    </div>
  ),
}));

vi.mock('@/components/charts', () => ({
  ChartTemplateBuilder: () => <div>Chart Template Builder</div>,
}));

function renderWithRouter(ui) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>);
}

describe('Chart pages Rust V2 guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    delete window.__HMS_RUNTIME_CONFIG__;
  });

  it('loads the Rust template directory without using the legacy chart rows', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    chartApi.templates.mockResolvedValue({ data: [{ id: 'synthetic', version: 2, title: 'Published monitoring', scope: 'patient', active: true }], page: { has_next: false } });

    renderWithRouter(<ChartTemplateListPage />);

    expect(await screen.findByRole('link', { name: 'Published monitoring' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /new template/i })).toBeInTheDocument();
    expect(screen.queryByText('Vital Signs Sheet')).not.toBeInTheDocument();
  });

  it('keeps chart template management available outside Rust V2 mode', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' };

    renderWithRouter(<ChartTemplateListPage />);

    expect(screen.getByRole('button', { name: /new template/i })).toBeInTheDocument();
    expect(screen.getByText('Vital Signs Sheet')).toBeInTheDocument();
  });

  it('publishes a reviewed Rust schema version using an existing starter definition', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    chartApi.publish.mockResolvedValue({ version: 1 });
    const user = userEvent.setup();

    renderWithRouter(<ChartBuilderPage />);

    expect(screen.queryByText('Chart Template Builder')).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Starter template'), '2');
    expect(screen.getByLabelText('Template name')).toHaveValue('Fluid Balance Chart');
    await user.click(screen.getByRole('button', { name: 'Review publication' }));
    expect(chartApi.publish).not.toHaveBeenCalled();
    expect(screen.getByRole('region', { name: 'Review chart publication' })).toHaveFocus();
    expect(screen.getByText('Admission · 5 fields · Available for new assignments')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Publish version' }));
    expect(chartApi.publish).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      client_request_id: expect.any(String), expected_version: 0, active: true,
      schema: expect.objectContaining({ title: 'Fluid Balance Chart', scope: 'admission', fields: expect.arrayContaining([expect.objectContaining({ rule: expect.objectContaining({ kind: 'calculated' }) })]) }),
    }));
  });

  it('returns focus to invalid JSON and shows the reviewed scope and retirement state after correction', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    const user = userEvent.setup();
    renderWithRouter(<ChartBuilderPage />);
    await user.type(screen.getByLabelText('Template name'), 'Synthetic review');
    const editor = screen.getByLabelText('Field definitions (JSON)');
    await user.clear(editor);
    await user.click(screen.getByRole('button', { name: 'Review publication' }));
    expect(editor).toHaveFocus();
    expect(editor).toHaveAccessibleDescription('Enter a valid JSON array of chart fields.');
    await user.selectOptions(screen.getByLabelText('Starter template'), '1');
    expect(editor).toHaveAttribute('aria-invalid', 'false');
    await user.click(screen.getByLabelText('Available for new assignments'));
    await user.click(screen.getByRole('button', { name: 'Review publication' }));
    expect(screen.getByText('Visit · 6 fields · Retired for new assignments')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Edit definition' }));
    expect(editor).toHaveFocus();
    expect(chartApi.publish).not.toHaveBeenCalled();
  });

  it('keeps the chart builder form available outside Rust V2 mode', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' };

    renderWithRouter(<ChartBuilderPage />);

    expect(screen.getByText('Chart Template Builder')).toBeInTheDocument();
  });
});
