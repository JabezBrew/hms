import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureV2ApiClient, __resetV2ApiClientForTests } from '@/lib/api/v2/client';
import { TreatmentSheetContent } from './TreatmentSheetContent';
import MedicationHistorySlideOver from '@/components/chronicle/MedicationHistorySlideOver';
import TreatmentSheetSlideOver from '@/components/chronicle/TreatmentSheetSlideOver';
import { nursingKeys } from '@/hooks/nursing/nursingQueryKeys';

const originalFetch=globalThis.fetch;const originalConfig=window.__HMS_RUNTIME_CONFIG__;
// jsdom lacks pointer capture used by the real shadcn/Radix select.
if (!HTMLElement.prototype.hasPointerCapture) HTMLElement.prototype.hasPointerCapture=()=>false;
if (!HTMLElement.prototype.setPointerCapture) HTMLElement.prototype.setPointerCapture=()=>{};
if (!HTMLElement.prototype.releasePointerCapture) HTMLElement.prototype.releasePointerCapture=()=>{};
if (!HTMLElement.prototype.scrollIntoView) HTMLElement.prototype.scrollIntoView=()=>{};
const response=(data,page)=>new Response(JSON.stringify({data,page}),{status:200,headers:{'content-type':'application/json'}});
const initialDose=()=>({id:'dose-one',prescription_id:'source-one',patient_id:'selected-patient',admission_case_id:'selected-admission',medication_name:'Synthetic medication',dose:'1 tablet',route:'oral',frequency:'daily',scheduled_at:`${new Date().toISOString().slice(0,10)}T00:00:00Z`,status:'scheduled',prescription_held:false,is_dispensed:true,scheduled_stock_policy:{stock_unit:'tablet',stock_units_per_dose:2},dispensed_stock_quantity:2,dispensed_stock_unit:'tablet'});
function renderGrid(client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:1,retryDelay:0}}})) {
  return {client,...render(<QueryClientProvider client={client}><MemoryRouter><TreatmentSheetContent admissionId="selected-admission" /></MemoryRouter></QueryClientProvider>)};
}
async function choose(user,label) { await user.click(screen.getByRole('combobox',{name:'Dose outcome'}));await user.click(screen.getByRole('option',{name:label})); }
describe('reachable Chronicle grid dose decisions',()=>{
  beforeEach(()=>{window.__HMS_RUNTIME_CONFIG__={apiMode:'rust-v2',v2ApiBaseUrl:'http://localhost:8080/api/v2'};globalThis.fetch=vi.fn();__resetV2ApiClientForTests();configureV2ApiClient({getAccessToken:()=> 'synthetic-token',getFacilityCode:()=> 'HMS'});});
  afterEach(()=>{globalThis.fetch=originalFetch;window.__HMS_RUNTIME_CONFIG__=originalConfig;__resetV2ApiClientForTests();});

  it('dismisses the dose selector and confirmation separately without closing the MAR or recording a dose', async () => {
    globalThis.fetch.mockImplementation(async url => response(
      new URL(url).pathname.endsWith('/prn-orders') ? [] : [initialDose()],
      { has_next: false },
    ));
    const user = userEvent.setup();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const close = vi.fn();
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <TreatmentSheetSlideOver open patient={{ id: 'selected-patient' }} admission={{ id: 'selected-admission' }} onClose={close} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const dose = await screen.findByRole('button', { name: /Record outcome: Synthetic medication/ });
    await user.click(dose);
    const select = screen.getByRole('combobox', { name: 'Dose outcome' });
    await user.click(select);
    expect(screen.getByRole('listbox')).toBeVisible();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(select).toHaveFocus());
    expect(screen.queryByRole('listbox')).toBeNull();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(dose).toHaveFocus());
    expect(screen.getByRole('dialog', { name: 'Medication Administration Record' })).toBeVisible();
    expect(close).not.toHaveBeenCalled();
    expect(globalThis.fetch.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(0);
    client.clear();
  });

  it('requires a reason and records Refused from the active grid without an administered claim',async()=>{
    let saved=initialDose();let writes=0;
    globalThis.fetch.mockImplementation(async(url,options)=>{
      if(options.method==='POST') { expect(url.endsWith('/dose-one/outcome')).toBe(true);writes+=1;const body=JSON.parse(options.body);expect(body.status).toBe('refused');expect(body.reason_not_given).toBe('Synthetic refusal');saved={...saved,...body,outcome_recorded_by_user_id:'synthetic-clinician',outcome_recorded_at:new Date().toISOString(),outcome_recorded_by_display_name:'Synthetic clinician'};return response(saved); }
      expect(new URL(url).searchParams.get('admission_case_id')).toBe('selected-admission');return response([saved],{has_next:false,next_cursor:null});
    });
    const user=userEvent.setup();const {client}=renderGrid();
    await user.click(await screen.findByRole('button',{name:/Record outcome: Synthetic medication/}));
    expect(writes).toBe(0);await choose(user,'Patient refused');expect(screen.getByRole('button',{name:'Record outcome'})).toBeDisabled();
    await user.type(screen.getByLabelText('Reason the dose was not given'),'Synthetic refusal');await user.click(screen.getByRole('button',{name:'Record outcome'}));
    await waitFor(()=>expect(screen.queryByRole('dialog')).not.toBeInTheDocument());expect(writes).toBe(1);
    expect(await screen.findByRole('button',{name:/Refused: Synthetic medication/})).toBeDisabled();expect(screen.queryByText('Course progress')).not.toBeInTheDocument();expect(screen.getByText('Given in selected period')).toBeInTheDocument();expect(screen.getByText('All shown doses recorded')).toBeInTheDocument();client.clear();
  });

  it('offers a truthful nonadministration outcome when the source dose has no supply',async()=>{
    let saved={...initialDose(),is_dispensed:false};
    globalThis.fetch.mockImplementation(async(_url,options)=>{if(options.method==='POST'){saved={...saved,...JSON.parse(options.body),outcome_recorded_by_user_id:'synthetic-clinician',outcome_recorded_at:new Date().toISOString()};return response(saved);}return response([saved],{has_next:false,next_cursor:null});});
    const user=userEvent.setup();const {client}=renderGrid();await user.click(await screen.findByRole('button',{name:/Record outcome: Synthetic medication/}));expect(screen.getByText(/awaiting pharmacy supply/)).toBeInTheDocument();
    await user.click(screen.getByRole('combobox',{name:'Dose outcome'}));expect(screen.getByRole('option',{name:'Administered'})).toHaveAttribute('data-disabled');await user.click(screen.getByRole('option',{name:'Held'}));await user.type(screen.getByLabelText('Reason the dose was not given'),'Synthetic hold');await user.click(screen.getByRole('button',{name:'Record outcome'}));await waitFor(()=>expect(screen.queryByRole('dialog')).not.toBeInTheDocument());expect(saved.status).toBe('held');expect(saved.is_dispensed).toBe(false);expect(saved.administered_at).toBeUndefined();client.clear();
  });

  it.each(['network','generic409','patient_id','admission_case_id'])('blocks another decision after a saved outcome followed by %s',async(kind)=>{
    let saved=initialDose();let writes=0;
    globalThis.fetch.mockImplementation(async(_url,options)=>{
      if(options.method==='POST'){writes+=1;saved={...saved,...JSON.parse(options.body),outcome_recorded_by_user_id:'synthetic-clinician',outcome_recorded_at:new Date().toISOString()};if(kind==='network')throw new TypeError('Synthetic lost response');if(kind==='patient_id'||kind==='admission_case_id')return response({...saved,[kind]:'unrelated'});return new Response(JSON.stringify({error:{code:'medication_outcome_unconfirmed',message:'Could not confirm'}}),{status:409,headers:{'content-type':'application/json'}});}
      return response([saved],{has_next:false,next_cursor:null});
    });
    const user=userEvent.setup();const {client}=renderGrid();await user.click(await screen.findByRole('button',{name:/Record outcome: Synthetic medication/}));await choose(user,'Patient refused');await user.type(screen.getByLabelText('Reason the dose was not given'),'Synthetic refusal');await user.click(screen.getByRole('button',{name:'Record outcome'}));expect(await screen.findByRole('alert')).toHaveTextContent('may have been saved');expect(screen.getByRole('button',{name:'Record outcome'})).toBeDisabled();expect(screen.getByRole('combobox',{name:'Dose outcome'})).toBeDisabled();await user.click(screen.getAllByRole('button',{name:'Close'}).at(-1));expect(await screen.findByRole('button',{name:/Refused: Synthetic medication/})).toBeDisabled();expect(writes).toBe(1);client.clear();
  });

  it('shows saved nonadministration reasons and recording evidence in history without a given timestamp',async()=>{
    globalThis.fetch.mockResolvedValue(response([{...initialDose(),status:'refused',reason_not_given:'Synthetic refusal',administration_notes:'Synthetic observation',outcome_recorded_at:'2026-10-15T08:00:00Z',outcome_recorded_by_display_name:'Synthetic clinician',administered_at:null}],{has_next:false,next_cursor:null}));
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}});render(<QueryClientProvider client={client}><MedicationHistorySlideOver open patient={{id:'selected-patient',name:'Synthetic fixture'}} onClose={vi.fn()} /></QueryClientProvider>);
    expect(await screen.findByText('Reason: Synthetic refusal')).toBeInTheDocument();expect(screen.getByText('Notes: Synthetic observation')).toBeInTheDocument();expect(screen.getByText(/Recorded.*by Synthetic clinician/)).toBeInTheDocument();expect(screen.getByText('Refused')).toBeInTheDocument();client.clear();
  });

  it('drops the old dose decision when the active admission changes',async()=>{
    let writes=0;
    globalThis.fetch.mockImplementation(async(url,options)=>{
      if(options.method==='POST'){writes+=1;throw new Error('No old-context write is allowed');}
      const admission=new URL(url).searchParams.get('admission_case_id');
      return response([{...initialDose(),id:`dose-${admission}`,admission_case_id:admission,patient_id:`patient-${admission}`,medication_name:`Synthetic ${admission}`}],{has_next:false,next_cursor:null});
    });
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
    const tree=(admission)=><QueryClientProvider client={client}><MemoryRouter><TreatmentSheetContent admissionId={admission} /></MemoryRouter></QueryClientProvider>;
    const view=render(tree('admission-A'));const user=userEvent.setup();
    await user.click(await screen.findByRole('button',{name:/Record outcome: Synthetic admission-A/}));
    await choose(user,'Patient refused');await user.type(screen.getByLabelText('Reason the dose was not given'),'Synthetic reason');
    view.rerender(tree('admission-B'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await screen.findByRole('button',{name:/Record outcome: Synthetic admission-B/})).toBeEnabled();
    expect(screen.queryByRole('button',{name:'Record outcome'})).not.toBeInTheDocument();expect(writes).toBe(0);client.clear();
  });
  it.each(['missing-policy','missing-evidence','different-quantity','different-unit'])('keeps scheduled Given unavailable for %s but permits a reasoned non-Given outcome',async(fault)=>{
    let saved=initialDose();if(fault==='missing-policy')saved.scheduled_stock_policy=null;if(fault==='missing-evidence'){saved.dispensed_stock_quantity=null;saved.dispensed_stock_unit=null;}if(fault==='different-quantity')saved.dispensed_stock_quantity=1;if(fault==='different-unit')saved.dispensed_stock_unit='pack';let writes=0;
    globalThis.fetch.mockImplementation(async(_url,options)=>{if(options.method==='POST'){writes+=1;saved={...saved,...JSON.parse(options.body),outcome_recorded_by_user_id:'synthetic-clinician',outcome_recorded_at:new Date().toISOString()};return response(saved);}return response([saved],{has_next:false,next_cursor:null});});
    const user=userEvent.setup();const {client}=renderGrid();await user.click(await screen.findByRole('button',{name:/Record outcome: Synthetic medication/}));expect(screen.getByRole('alert')).toHaveTextContent(/review|Review/);await user.click(screen.getByRole('combobox',{name:'Dose outcome'}));expect(screen.getByRole('option',{name:'Administered'})).toHaveAttribute('data-disabled');await user.click(screen.getByRole('option',{name:'Patient refused'}));await user.type(screen.getByLabelText('Reason the dose was not given'),'Synthetic refusal');await user.click(screen.getByRole('button',{name:'Record outcome'}));await waitFor(()=>expect(screen.queryByRole('dialog')).not.toBeInTheDocument());expect(writes).toBe(1);expect(saved.status).toBe('refused');expect(saved.administered_at).toBeUndefined();client.clear();
  });
  it.each(['scheduled','prior-configured-prn'])('allows Given with %s evidence without fabricating prior PRN stock fields',async(kind)=>{
    let saved=initialDose();if(kind==='prior-configured-prn'){saved={...saved,frequency:'prn',prn_request_id:'request-one',scheduled_stock_policy:null,dispensed_stock_quantity:null,dispensed_stock_unit:null};}let writes=0;
    globalThis.fetch.mockImplementation(async(_url,options)=>{if(options.method==='POST'){writes+=1;saved={...saved,...JSON.parse(options.body),outcome_recorded_by_user_id:'synthetic-clinician',outcome_recorded_at:new Date().toISOString(),administered_at:new Date().toISOString()};return response(saved);}return response([saved],{has_next:false,next_cursor:null});});
    const user=userEvent.setup();const {client}=renderGrid();await user.click(await screen.findByRole('button',{name:/Record outcome: Synthetic medication/}));await choose(user,'Administered');await user.click(screen.getByRole('button',{name:'Record outcome'}));await waitFor(()=>expect(screen.queryByRole('dialog')).not.toBeInTheDocument());expect(writes).toBe(1);expect(saved.status).toBe('administered');client.clear();
  });

  it('labels the UTC week, scopes the request to the selected Chronicle patient and distinguishes prescription holds', async () => {
    const day = new Date().toISOString().slice(0, 10);
    globalThis.fetch.mockImplementation(async (url) => {
      const request = new URL(url);
      if (request.pathname.endsWith('/prn-orders')) return response([], { has_next: false });
      expect(request.searchParams.get('patient_id')).toBe('selected-patient');
      expect(request.searchParams.get('admission_case_id')).toBe('selected-admission');
      expect(request.searchParams.get('scheduled_from')).toBe(`${day}T00:00:00.000Z`);
      return response([{ ...initialDose(), status: 'held', prescription_held: true }], { has_next: false });
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(<QueryClientProvider client={client}><MemoryRouter><TreatmentSheetSlideOver
      open patient={{ id: 'selected-patient' }} admission={{ id: 'selected-admission' }} onClose={vi.fn()}
    /></MemoryRouter></QueryClientProvider>);
    expect(await screen.findByRole('button', { name: /Prescription on hold: Synthetic medication.*00:00 UTC/ })).toBeDisabled();
    const dates = [...container.querySelectorAll('time[datetime]')];
    expect(dates).toHaveLength(7);
    expect(dates[0]).toHaveAttribute('datetime', day);
    expect(dates[0]).toHaveTextContent(/[A-Za-z]{3}\d{1,2}[A-Za-z]{3}/);
    expect(screen.queryByText('All shown doses recorded')).not.toBeInTheDocument();
    client.clear();
  });

  it('uses the selected dose evidence when same-name manual entries have different doses and routes', async () => {
    const first = { ...initialDose(), prescription_id: null };
    const second = { ...first, id: 'dose-two', dose: '3 mL', route: 'intramuscular', scheduled_at: first.scheduled_at.replace('T00:', 'T02:') };
    globalThis.fetch.mockImplementation(async (url) => response(
      new URL(url).pathname.endsWith('/prn-orders') ? [] : [first, second],
      { has_next: false },
    ));
    const { client } = renderGrid();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Record outcome: Synthetic medication.*02:00 UTC/ }));
    expect(within(screen.getByRole('dialog')).getByText('Synthetic medication · 3 mL · intramuscular')).toBeInTheDocument();
    client.clear();
  });

  it('discards an open clinical draft and hides the previously loaded schedule after a denied refresh', async () => {
    let denied = false;
    globalThis.fetch.mockImplementation(async (url) => {
      if (new URL(url).pathname.endsWith('/prn-orders')) return response([], { has_next: false });
      if (denied) return new Response(JSON.stringify({ error: { message: 'Unavailable' } }), { status: 403 });
      return response([initialDose()], { has_next: false });
    });
    const { client } = renderGrid();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Record outcome: Synthetic medication/ }));
    await choose(user, 'Patient refused');
    await user.type(screen.getByLabelText('Reason the dose was not given'), 'Synthetic draft');
    denied = true;
    await act(async () => client.invalidateQueries({ queryKey: nursingKeys.marGridAll() }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The medication schedule could not be loaded');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('Synthetic medication')).not.toBeInTheDocument();
    denied = false;
    await user.click(screen.getByRole('button', { name: 'Reload schedule' }));
    await screen.findByRole('button', { name: /Record outcome: Synthetic medication/ });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    client.clear();
  });

});
