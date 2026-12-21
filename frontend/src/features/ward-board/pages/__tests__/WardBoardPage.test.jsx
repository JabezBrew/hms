import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useEffect } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import WardBoardPage from '../WardBoardPage';
import { AuthContext } from '@/lib/auth/AuthContext';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
const testActor = { id: 'synthetic-test-actor', accessContext: { facility_id: 'synthetic-facility', active_profile: 'hospital', patient_visibility: ['full_clinical'], features: ['nursing'] }, adminAccess: { capabilities: ['nursing.task.manage'] } };
import {
  useWardBoard,
  useWardBoardContext,
  useWardBoardLiveUpdates,
  useWardBoardTaskAction,
  useWardBoardPatient,
} from '@/features/ward-board/hooks';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';

vi.mock('@/features/ward-board/hooks', () => ({
  useWardBoard: vi.fn(),
  useWardBoardContext: vi.fn(),
  useWardBoardLiveUpdates: vi.fn(),
  useWardBoardTaskAction: vi.fn(),
  useWardBoardPatient: vi.fn(),
}));

vi.mock('@/lib/api/v2/runtime', () => ({
  isRustV2ApiMode: vi.fn(() => false),
}));
vi.mock('@/contexts/ReadOnlyModeContext', () => ({ useReadOnlyMode: vi.fn() }));

vi.mock('@/shared/hooks/usePageMeta', () => ({
  usePageMeta: () => null,
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const mockUseWardBoard = vi.mocked(useWardBoard);
const mockUseWardBoardContext = vi.mocked(useWardBoardContext);
const mockUseWardBoardLiveUpdates = vi.mocked(useWardBoardLiveUpdates);
const mockUseWardBoardTaskAction = vi.mocked(useWardBoardTaskAction);
const mockUseWardBoardPatient = vi.mocked(useWardBoardPatient);
const mockIsRustV2ApiMode = vi.mocked(isRustV2ApiMode);

function boardResponse(overrides = {}) {
  return {
    count: 24,
    next: '/api/ward-board/?page=3',
    previous: '/api/ward-board/?page=1',
    summary: {
      total_patients: 24,
      open_tasks: 4,
      critical: 1,
      due_medications: 1,
      pending_results: 1,
      discharge_blockers: 0,
      due_work: 2,
    },
    results: [
      {
        id: 'row-1',
        patient_id: 'patient-1',
        patient_name: 'Ama Mensah',
        mrn: 'MRN-001',
        bed_label: 'A-01',
        ward_name: 'Ward A',
        urgency: 'critical',
        active_alert_count: 1,
        critical_alert_count: 1,
        updated_at: '2026-04-30T08:00:00Z',
        tasks: [{ id: 'task-1', title: 'Review medication chart', status: 'pending' }],
        results: [{ id: 'result-1', test_name: 'CBC', status: 'pending' }],
        discharge_tasks: [],
      },
    ],
    ...overrides,
  };
}

function renderPage(route, path = '/ward-board') {
  return render(
    <AuthContext.Provider value={{ user: testActor }}><MemoryRouter initialEntries={[route]}>
      <Routes>
        <Route path={path} element={<WardBoardPage />} />
      </Routes>
    </MemoryRouter></AuthContext.Provider>
  );
}

function LocationProbe({ onLocation }) {
  const location = useLocation();
  useEffect(() => {
    onLocation(location);
  }, [location, onLocation]);
  return null;
}

function renderPageWithLocation(route, onLocation) {
  return render(
    <AuthContext.Provider value={{ user: testActor }}><MemoryRouter initialEntries={[route]}>
      <Routes>
        <Route
          path="/ward-board"
          element={(
            <>
              <WardBoardPage />
              <LocationProbe onLocation={onLocation} />
            </>
          )}
        />
        <Route
          path="/wards/:wardId/board"
          element={(
            <>
              <WardBoardPage />
              <LocationProbe onLocation={onLocation} />
            </>
          )}
        />
        <Route path="/patients/:patientId/chronicle" element={<LocationProbe onLocation={onLocation} />} />
      </Routes>
    </MemoryRouter></AuthContext.Provider>
  );
}

describe('WardBoardPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useReadOnlyMode).mockReturnValue(undefined);
    mockIsRustV2ApiMode.mockReturnValue(false);
    mockUseWardBoard.mockReturnValue({
      data: boardResponse(),
      isLoading: false,
      isFetching: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });
    mockUseWardBoardTaskAction.mockReturnValue({ mutate: vi.fn() });
    mockUseWardBoardContext.mockReturnValue({
      data: {
        assigned_wards: [],
        default_ward_id: null,
        can_view_all_wards: true,
        default_route: '/ward-board',
      },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });
    mockUseWardBoardLiveUpdates.mockReturnValue({
      isConnected: true,
      connectionError: null,
    });
    mockUseWardBoardPatient.mockReturnValue({
      data: null,
      isLoading: false,
      isError: false,
      error: null,
    });
  });

  it('reads ward board filters from query params and renders patient rows', async () => {
    renderPage('/ward-board?ward=ward-1&view=results&search=cbc&page=2&page_size=10');

    expect(mockUseWardBoard.mock.calls.at(-1)[0]).toEqual({
      ward: 'ward-1',
      view: 'results',
      search: 'cbc',
      page: 2,
      page_size: 10,
    });
    expect(screen.getByText('Ward A')).toBeInTheDocument();
    expect(screen.getByText('Live updates')).toBeInTheDocument();
    expect(await screen.findAllByText('Ama Mensah')).not.toHaveLength(0);
    expect(await screen.findByRole('tab', { name: /Results/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('fills the space below the app header and keeps long lists scrollable', async () => {
    renderPage('/ward-board');
    const header = screen.getByText('Live updates').closest('header');
    expect(header.closest('[data-page-shell]')).toHaveClass('h-0', 'flex-auto');
    expect(header.parentElement).toHaveClass('overflow-y-auto');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect((await screen.findByRole('table')).parentElement).toHaveClass('overflow-auto');
    const identity = screen.getByRole('rowheader');
    expect(identity).toHaveClass('sticky', 'left-0');
    expect(identity).toHaveTextContent('Ama Mensah');
    expect(identity).toHaveTextContent('MRN-001');
    expect(identity).toHaveTextContent('A-01');
  });

  it('moves keyboard focus between board views without fetching until activation', async () => {
    renderPage('/ward-board');
    const patients = await screen.findByRole('tab', { name: 'Patients' });
    const due = screen.getByRole('tab', { name: /Due Work/ });
    const calls = mockUseWardBoard.mock.calls.length;
    fireEvent.keyDown(patients, { key: 'ArrowLeft' });
    expect(due).toHaveFocus();
    fireEvent.keyDown(due, { key: 'Home' });
    expect(patients).toHaveFocus();
    fireEvent.keyDown(patients, { key: 'End' });
    expect(due).toHaveFocus();
    expect(mockUseWardBoard).toHaveBeenCalledTimes(calls);
    fireEvent.click(due);
    expect(due).toHaveAttribute('aria-selected', 'true');
    expect(mockUseWardBoard.mock.calls.at(-1)[0].view).toBe('my-work');
  });

  it('toggles the urgency view within the selected ward without starting patient handover', async () => {
    mockIsRustV2ApiMode.mockReturnValue(true);
    renderPage('/wards/ward-1/board?page=2', '/wards/:wardId/board');
    const urgency = await screen.findByRole('button', { name: 'Urgency view' });
    expect(screen.queryByRole('button', { name: /handover/i })).not.toBeInTheDocument();
    expect(urgency).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(urgency);
    expect(urgency).toHaveAttribute('aria-pressed', 'true');
    expect(mockUseWardBoard.mock.calls.at(-1)[0]).toMatchObject({ ward: 'ward-1', view: 'by-urgency', page: 1 });
    fireEvent.click(urgency);
    expect(urgency).toHaveAttribute('aria-pressed', 'false');
    expect(mockUseWardBoard.mock.calls.at(-1)[0]).toMatchObject({ ward: 'ward-1', view: 'by-patient', page: 1 });
  });

  it('keeps fluid safety signals distinct and counts the whole current page before preview limits', async () => {
    const results = Array.from({ length: 8 }, (_, i) => ({
      patient_id: `patient-${i}`,
      patient_name: `Patient ${i}`,
      due_medication_count: i === 0 ? 0 : 1,
      open_task_count: i === 0 ? 1 : 0,
      unverified_result_count: 1,
      open_discharge_blocker_count: 1,
      fluid_condition_count: i === 0 ? 2 : 0,
      fluid_critical_count: i === 0 ? 1 : 0,
    }));
    mockUseWardBoard.mockReturnValue({ data: boardResponse({ results }) });
    renderPage('/ward-board');
    await screen.findByRole('table');
    const list = within(screen.getByRole('heading', { name: 'Watchlist' }).closest('aside'));
    expect(list.getByText('1 critical fluid')).toBeInTheDocument();
    expect(list.getByText('Due Work (8)')).toBeInTheDocument();
    expect(list.getByText('Results to Review (8)')).toBeInTheDocument();
    expect(list.getByText('Discharge Blockers (8)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Board summary' }));
    const tray = within(screen.getByRole('complementary', { name: 'Board summary' }));
    expect(tray.getByText('1 critical fluid')).toBeInTheDocument();
    expect(tray.queryByText(/active/)).not.toBeInTheDocument();
    expect(tray.getByText('Due Work (8)')).toBeInTheDocument();
    const collapse = tray.getByRole('button', { name: 'Collapse board summary' });
    expect(collapse).toHaveFocus();
    fireEvent.keyDown(collapse, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Board summary' })).toHaveFocus();
  });

  it.each([
    ['Safety Alerts', 'by-urgency'],
    ['Due Work', 'my-work'],
    ['Results to Review', 'results'],
    ['Discharge Blockers', 'discharge'],
  ])('opens %s from the summary, closes the tray and resets the page', async (title, view) => {
    const data = boardResponse();
    data.results[0].due_medication_count = 1;
    data.results[0].open_discharge_blocker_count = 1;
    mockUseWardBoard.mockReturnValue({ data });
    renderPage('/wards/ward-1/board?page=2', '/wards/:wardId/board');
    await screen.findByRole('table');
    const toggle = screen.getByRole('button', { name: 'Board summary' });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('button', { name: `View all ${title}` }));
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('complementary', { name: 'Board summary' })).not.toBeInTheDocument();
    expect(mockUseWardBoard.mock.calls.at(-1)[0]).toMatchObject({ ward: 'ward-1', view, page: 1 });
  });

  it('keeps a failed search editable for retry and clearing, without retaining patient rows', async () => {
    mockIsRustV2ApiMode.mockReturnValue(true);
    const refetch = vi.fn();
    mockUseWardBoard.mockImplementation((filters) => filters.search
      ? { data: boardResponse(), isError: true, error: new Error('Unavailable'), refetch }
      : { data: boardResponse(), refetch });
    renderPage('/ward-board?scope=all');
    await screen.findByRole('table');
    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'test' } });
    await screen.findByText('Unable to search the ward board');
    expect(screen.getByRole('searchbox')).toBe(search);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByText('Ama Mensah')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    await screen.findByRole('table');
    expect(search).toHaveValue('');
    expect(mockUseWardBoard.mock.calls.at(-1)[0]).toMatchObject({ scope: 'all', page: 1 });
  });

  it('hides search and patient data after a denied scoped read', () => {
    mockIsRustV2ApiMode.mockReturnValue(true);
    mockUseWardBoard.mockReturnValue({
      data: boardResponse(), isError: true, error: { status: 403 }, refetch: vi.fn(),
    });
    renderPage('/wards/ward-1/board?search=test', '/wards/:wardId/board');
    expect(screen.getByText('Unable to load ward board')).toBeInTheDocument();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(screen.queryByText('Ama Mensah')).not.toBeInTheDocument();
  });

  it('marks a partial ward census as a lower bound', () => {
    mockUseWardBoard.mockReturnValue({
      data: boardResponse({ count: 26, summary: undefined, count_exact: false }),
    });
    renderPage('/ward-board');
    expect(screen.getByText('26+')).toBeInTheDocument();
  });

  it('windows long native tables and keeps keyboard selection aligned after scrolling', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function () {
      return this.tagName === 'TR' ? 72 : 360;
    });
    const results = Array.from({ length: 50 }, (_, index) => ({
      patient_id: `row-${index}`,
      patient_name: `Test row ${index}`,
      nursing_task_count: 1,
    }));
    mockUseWardBoard.mockReturnValue({
      data: boardResponse({ count: results.length, results }),
      isLoading: false, isFetching: false, isError: false,
    });
    renderPage('/ward-board?page_size=50');
    const table = await screen.findByRole('table');
    expect(table).toHaveAttribute('aria-rowcount', '51');
    expect(table.querySelectorAll('tbody tr[tabindex]').length).toBeLessThan(20);
    expect(screen.getByLabelText('Open ward-board details for Test row 0')).toHaveAttribute('aria-rowindex', '2');
    expect(screen.queryByLabelText('Open ward-board details for Test row 49')).not.toBeInTheDocument();
    fireEvent.scroll(table.parentElement, { target: { scrollTop: 45 * 72 } });
    const finalRow = await screen.findByLabelText('Open ward-board details for Test row 49');
    expect(finalRow).toHaveAttribute('aria-rowindex', '51');
    expect(screen.queryByLabelText('Open ward-board details for Test row 0')).not.toBeInTheDocument();
    fireEvent.keyDown(finalRow, { key: 'Enter' });
    expect(await screen.findByRole('dialog', { name: 'Test row 49' })).toBeInTheDocument();
  });

  it('waits for 300 ms of quiet before submitting a changed search', async () => {
    renderPage('/ward-board');
    const input = await screen.findByRole('searchbox', { name: 'Search ward board' });
    vi.useFakeTimers();
    try {
      fireEvent.change(input, { target: { value: 'te' } });
      act(() => vi.advanceTimersByTime(100));
      fireEvent.change(input, { target: { value: 'test' } });
      act(() => vi.advanceTimersByTime(299));
      expect(mockUseWardBoard.mock.calls.every(([filters]) => !filters.search)).toBe(true);
      act(() => vi.advanceTimersByTime(1));
      expect(mockUseWardBoard.mock.calls.at(-1)[0].search).toBe('test');
    } finally {
      vi.useRealTimers();
    }
  });

  it('passes patient-scoped board query params into the ward board query', () => {
    renderPage('/ward-board?patient=patient-1');

    expect(mockUseWardBoard.mock.calls.at(-1)[0]).toEqual({
      patient: 'patient-1',
      view: 'by-patient',
      page: 1,
      page_size: 25,
    });
  });

  it('preserves patient filters when the Rust V2 resolver redirects to the default ward', async () => {
    mockIsRustV2ApiMode.mockReturnValue(true);
    mockUseWardBoardContext.mockReturnValue({
      data: {
        assigned_wards: [{
          assignment_id: 'assignment-1',
          ward_id: 'ward-default',
          ward_name: 'Default Ward',
          role_name: 'Staff Nurse',
          is_primary: true,
        }],
        default_ward_id: 'ward-default',
        can_view_all_wards: false,
        default_route: '/wards/ward-default/board',
      },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });
    const locations = [];

    renderPageWithLocation('/ward-board?patient=patient-1&view=discharge', (location) => {
      locations.push({
        pathname: location.pathname,
        search: location.search,
        state: location.state,
      });
    });

    await waitFor(() => {
      expect(locations.at(-1)?.pathname).toBe('/wards/ward-default/board');
    });
    expect(locations.at(-1)?.search).toBe('?view=discharge&page=1');
    expect(locations.at(-1)?.state?.['wardBoard:privateFilters']).toEqual({
      search: '',
      patient: 'patient-1',
    });
    await waitFor(() => {
      expect(mockUseWardBoard.mock.calls.at(-1)[0]).toEqual({
        ward: 'ward-default',
        patient: 'patient-1',
        view: 'discharge',
        page: 1,
        page_size: 25,
      });
    });
  });

  it('uses the route ward id ahead of the ward query param for ward-specific boards', () => {
    renderPage('/wards/ward-7/board?ward=ignored&view=by-urgency&page_size=30', '/wards/:wardId/board');

    expect(mockUseWardBoard.mock.calls.at(-1)[0]).toEqual({
      ward: 'ward-7',
      view: 'by-urgency',
      page: 1,
      page_size: 30,
    });
    expect(screen.getByText('Ward A')).toBeInTheDocument();
  });

  it('opens the selected nursing release in Patient Chronicle from a requested board discharge', async () => {
    mockIsRustV2ApiMode.mockReturnValue(true);
    vi.mocked(useReadOnlyMode).mockReturnValue({ canRead: true, canWrite: () => true });
    const patientId = '12000000-0000-4000-8000-000000000001';
    const admissionId = '12000000-0000-4000-8000-000000000002';
    const caseId = '12000000-0000-4000-8000-000000000003';
    const wardId = '12000000-0000-4000-8000-000000000004';
    const board = boardResponse();
    mockUseWardBoard.mockReturnValue({
      data: { ...board, results: [{ ...board.results[0], patient_id: patientId, admission_id: admissionId, ward_id: wardId, discharge_case_id: caseId, discharge_status: 'requested' }] },
      isLoading: false, isFetching: false, isError: false,
    });
    const onLocation = vi.fn();
    renderPageWithLocation(`/wards/${wardId}/board?view=discharge`, onLocation);

    const patientRows = await screen.findAllByLabelText(/Open ward-board details for Ama Mensah/);
    fireEvent.click(patientRows[0]);
    fireEvent.click(await screen.findByRole('link', { name: 'Review nursing release' }));
    expect(onLocation).toHaveBeenLastCalledWith(expect.objectContaining({
      pathname: `/patients/${patientId}/chronicle`, hash: '#nursing-release', search: '',
      state: { nursingRelease: { admissionId, wardId, caseId } },
    }));
  });

  it('shows the empty board state when no patients match', async () => {
    mockUseWardBoard.mockReturnValue({
      data: boardResponse({ count: 0, results: [] }),
      isLoading: false,
      isFetching: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });

    renderPage('/ward-board?view=my-work');

    expect(await screen.findByText('No ward board patients')).toBeInTheDocument();
    expect(mockUseWardBoard.mock.calls.at(-1)[0]).toEqual({
      view: 'my-work',
      page: 1,
      page_size: 25,
    });
  });

  it('renders lightweight backend count fields when rows do not include nested arrays', async () => {
    mockUseWardBoard.mockReturnValue({
      data: boardResponse({
        summary: undefined,
        results: [
          {
            patient_id: 'patient-counts',
            patient_name: 'Kofi Owusu',
            medical_record_number: 'MRN-002',
            bed_number: 'B-04',
            ward_name: 'Ward B',
            open_task_count: 2,
            nursing_task_count: 1,
            active_alert_count: 1,
            due_medication_count: 1,
            pending_lab_order_count: 3,
            open_discharge_blocker_count: 2,
          },
        ],
      }),
      isLoading: false,
      isFetching: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });

    renderPage('/ward-board');

    expect(await screen.findAllByText('Kofi Owusu')).not.toHaveLength(0);
    expect(await screen.findAllByText('1 active')).not.toHaveLength(0);
    expect(await screen.findByText('Open Tasks')).toBeInTheDocument();
    expect(await screen.findByText('Meds Due')).toBeInTheDocument();
    expect(screen.getAllByText('3')).not.toHaveLength(0);
  });

  it.each(['scope=all', 'scope=all&ward=ward-1'])('ignores a cached all-ward grant after a refresh error (%s)', (query) => {
    mockIsRustV2ApiMode.mockReturnValue(true);
    mockUseWardBoardContext.mockReturnValue({
      data: { can_view_all_wards: true },
      isError: true,
      refetch: vi.fn(),
    });
    renderPage(`/ward-board?${query}`);
    expect(screen.getByText('All-ward board unavailable')).toBeInTheDocument();
    expect(mockUseWardBoard).toHaveBeenLastCalledWith(expect.anything(), { enabled: false });
    expect(screen.queryByLabelText(/Open ward-board details/)).not.toBeInTheDocument();
  });

  it('keeps a previous page inert with no drawer or live updates', async () => {
    mockIsRustV2ApiMode.mockReturnValue(true);
    mockUseWardBoard.mockReturnValue({
      data: boardResponse(),
      isPlaceholderData: true,
      isFetching: true,
      refetch: vi.fn(),
    });
    renderPage('/ward-board?ward=ward-1&page=2');
    const [row] = await screen.findAllByLabelText(/Open ward-board details/);
    expect(row.closest('[aria-busy="true"]')).toHaveAttribute('inert');
    fireEvent.click(row);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mockUseWardBoardLiveUpdates).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }));
  });

  it('opens patient work in a side drawer from a stable patient row', async () => {
    renderPage('/ward-board');

    const patientRows = await screen.findAllByLabelText(/Open ward-board details for Ama Mensah/);
    fireEvent.click(patientRows[0]);

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Patient Work')).toBeInTheDocument();
    expect(screen.getAllByText('Review medication chart')).not.toHaveLength(0);
  });

  it('keeps the list interactive and returns focus after switching patients in the split panel', async () => {
    const data = boardResponse();
    data.results.push({
      patient_id: 'synthetic-second',
      patient_name: 'Second row',
      tasks: [{ id: 'task-2', title: 'Second task', status: 'pending' }],
    });
    mockUseWardBoard.mockReturnValue({ data });
    renderPage('/ward-board');
    const table = await screen.findByRole('table', { name: 'Ward patients' });
    const [firstRow, secondRow] = within(table).getAllByRole('rowheader').map(cell => cell.closest('tr'));
    firstRow.focus();
    fireEvent.keyDown(firstRow, { key: 'Enter' });
    const detail = screen.getByRole('dialog');
    expect(detail).not.toHaveAttribute('aria-modal', 'true');
    expect(detail).toHaveFocus();
    expect(within(detail).getByText('Review medication chart')).toBeInTheDocument();
    expect(table.closest('[inert], [aria-hidden="true"]')).toBeNull();
    secondRow.focus();
    fireEvent.keyDown(secondRow, { key: 'Escape' });
    expect(detail).toBeInTheDocument();
    fireEvent.keyDown(secondRow, { key: 'Enter' });
    const nextDetail = screen.getByRole('dialog', { name: 'Second row' });
    expect(within(nextDetail).getByText('Second task')).toBeInTheDocument();
    expect(within(nextDetail).queryByText('Review medication chart')).toBeNull();
    fireEvent.keyDown(nextDetail, { key: 'Escape' });
    expect(secondRow).toHaveFocus();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('table', { name: 'Ward patients' })).toBe(table);
  });

  it('keeps critical results identifiable without color and the Chronicle action visible', async () => {
    const data = boardResponse();
    data.results[0].critical_unverified_result_count = 1;
    data.results[0].unverified_result_count = 1;
    mockUseWardBoard.mockReturnValue({ data });
    renderPage('/ward-board');
    const table = await screen.findByRole('table', { name: 'Ward patients' });
    const labels = within(table).getAllByText('1 critical');
    expect(labels).toHaveLength(2);
    for (const label of labels) expect(label.querySelector('svg[aria-hidden="true"]')).toBeInTheDocument();
    expect(within(table).getByRole('link')).not.toHaveClass('opacity-0');
  });

  it('uses assigned-ward switching instead of an all-ward selector on ward boards', async () => {
    mockIsRustV2ApiMode.mockReturnValue(true);
    mockUseWardBoardContext.mockReturnValue({
      data: {
        assigned_wards: [
          {
            assignment_id: 'assignment-a',
            ward_id: 'ward-a',
            ward_name: 'Medical Ward',
            role_name: 'Staff Nurse',
            is_primary: true,
          },
          {
            assignment_id: 'assignment-b',
            ward_id: 'ward-b',
            ward_name: 'Surgical Ward',
            role_name: 'Staff Nurse',
            is_primary: false,
          },
        ],
        default_ward_id: 'ward-a',
        can_view_all_wards: false,
        default_route: '/wards/ward-a/board',
      },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });

    renderPage('/wards/ward-a/board', '/wards/:wardId/board');

    expect(await screen.findByRole('heading', { name: 'Medical Ward' })).toBeInTheDocument();
    expect(await screen.findByLabelText('Assigned ward')).toBeInTheDocument();
    expect(screen.queryByText('All Wards')).not.toBeInTheDocument();
  });
});
