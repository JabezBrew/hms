import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const adminEmail = process.env.E2E_ADMIN_EMAIL || 'owner@hms.local';
const adminPassword = process.env.E2E_ADMIN_PASSWORD;
const assignedPatientName = process.env.E2E_SMOKE_PATIENT_NAME || 'Smoke Patient';
const patientProfileRoutePattern = /\/patients\/[0-9a-f-]{36}\/profile$/;
const appointmentDetailRoutePattern = /\/appointments\/[0-9a-f-]{36}$/;
const encounterDetailRoutePattern = /\/encounters\/[0-9a-f-]{36}$/;

// Hospital journey fixtures use an assigned synthetic operator with the
// workflow grants exercised below, including prescription visibility for dispensing.
// A production owner's title alone is insufficient.
const rustV2Routes = [
  ['/patients', 'Patient Directory'],
  ['/appointments', 'Schedule'],
  ['/wards', 'Ward Management'],
  ['/ward-board', 'Ward Board'],
  ['/admissions/requests', 'Admission Requests'],
  ['/billing', 'Billing Dashboard'],
  ['/billing/invoices', 'Invoices'],
  ['/billing/payments', 'Payment History'],
  ['/billing/catalog', 'Service Catalog'],
  ['/clinical-notes/templates', 'Clinical note templates'],
  ['/laboratory/catalog', 'Lab Catalog'],
  ['/laboratory/dashboard', 'Laboratory Worklist'],
  ['/laboratory/orders', 'Lab Orders'],
  ['/laboratory/results', 'Lab Results'],
  ['/inventory', 'Inventory Dashboard'],
  ['/inventory/items', 'Inventory Items'],
  ['/inventory/locations', 'Storage locations'],
  ['/inventory/requisitions', 'Stock requests'],
  ['/inventory/purchase-orders', 'Purchase Orders'],
  ['/inventory/grns', 'Goods Received Notes'],
  ['/inventory/internal-requisitions', 'Internal Requisitions'],
  ['/inventory/transfers', 'Transfer Requests'],
  ['/inventory/controlled', 'Controlled Substances'],
  ['/pharmacy/dispensing', 'Pharmacy Dispensing'],
  ['/triage', 'Triage Queue'],
  ['/encounters', 'Encounters'],
  ['/staff', 'Staff Directory'],
  ['/staff/create', 'Add Staff Member'],
  ['/admin/organization', 'Organization'],
  ['/admin/audit-logs', 'Audit Logs'],
  ['/settings', 'Profile'],
  ['/settings/profile', 'Profile'],
  ['/settings/security', 'Security'],
  ['/settings/preferences', 'Preferences'],
  ['/inbox', 'Inbox'],
  ['/my-work', 'My Work'],
  ['/dashboards/admin', 'Admin Dashboard'],
  ['/dashboards/reception', 'Reception Dashboard'],
  ['/referrals/inbox', 'Referral Inbox'],
  ['/referrals/sent', 'Sent Referrals'],
];

if (!adminPassword) {
  throw new Error('E2E_ADMIN_PASSWORD is required; no default admin password is provided.');
}

async function expectWorkspace(page, path, heading) {
  const main = page.getByRole('main');
  if (path === '/ward-board') {
    // A default assignment resolves to a specific ward. Wait past the
    // loading header for either an assignment picker or the actual board.
    const picker = main.getByRole('heading', { name: /^(Assigned inpatient wards|No assigned wards)$/ });
    const board = main.getByRole('tablist', { name: 'Ward board views' });
    await expect(picker.or(board)).toBeVisible();
    if (await board.isVisible()) {
      await expect(page).toHaveURL(url => /^\/wards\/[0-9a-f-]{36}\/board$/.test(url.pathname));
      return;
    }
  }
  await expect(main.getByRole('heading', { name: heading, exact: true })).toBeVisible();
  await expect(page).toHaveURL(url => url.pathname === path);
}

async function signIn(page, email, password) {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Welcome Back' })).toBeVisible();
  await page.getByLabel('Email Address').fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Sign In' }).click();
}

async function signInAsAdmin(page) {
  await signIn(page, adminEmail, adminPassword);
  await expectWorkspace(page, '/dashboards/admin', 'Admin Dashboard');
}

// These are real accounts. The isolated --roles journey also checks the
// complete identity and menu matrix in both deployment profiles.
const roleHomes = [
  ['doctor', '/my-work', 'My Work'],
  ['nurse', '/ward-board', 'Ward Board'],
  ['receptionist', '/dashboards/reception', 'Reception Dashboard'],
  ['lab_technician', '/laboratory/dashboard', 'Laboratory Worklist'],
  ['pharmacist', '/pharmacy/dispensing', 'Pharmacy Dispensing'],
  ['store_keeper', '/inventory', 'Inventory Dashboard'],
  ['billing', '/billing', 'Billing Dashboard'],
];

for (const [role, path, heading] of roleHomes) {
  test(`Rust V2 ${role} opens its workspace with an independent account`, async ({ page }) => {
    const email = process.env[`E2E_${role.toUpperCase()}_EMAIL`];
    const password = process.env[`E2E_${role.toUpperCase()}_PASSWORD`];
    if (!email || !password || email.toLowerCase() === adminEmail.toLowerCase()) {
      throw new Error(`A dedicated E2E account is required for ${role}`);
    }
    const [login] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/v2/auth/login'
        && response.request().method() === 'POST'),
      signIn(page, email, password),
    ]);
    expect((await login.json()).data?.user?.role).toBe(role);
    await expectWorkspace(page, path, heading);
    const sidebar = page.getByRole('navigation', { name: 'Main navigation' });
    await expect(sidebar.locator(`a[href="${path}"]`)).toBeVisible();
    await sidebar.getByRole('link', { name: 'Settings', exact: true }).click();
    await expectWorkspace(page, '/settings', 'Profile');
    await sidebar.locator(`a[href="${path}"]`).click();
    await expectWorkspace(page, path, heading);
  });
}

async function checkPatientIdentity(page, { firstName = 'Playwright', lastName = 'Smoke' } = {}) {
  // A distinct synthetic birth date per workflow keeps shared fixture names
  // from matching patients created by an earlier browser test.
  const dateOfBirth = new Date(Date.UTC(1970, 0, test.info().line)).toISOString().slice(0, 10);
  await page.getByRole('textbox', { name: 'First name' }).fill(firstName);
  await page.getByRole('textbox', { name: 'Last name' }).fill(lastName);
  await page.getByLabel('Date of birth').fill(dateOfBirth);
  await page.getByRole('combobox', { name: 'Sex' }).click();
  await page.getByRole('option', { name: 'Female' }).click();

  const [response] = await Promise.all([
    page.waitForResponse((result) => (
      new URL(result.url()).pathname === '/api/v2/patients/identity/lookup'
      && result.request().method() === 'POST'
    )),
    page.getByRole('button', { name: 'Check for Existing Patient' }).click(),
  ]);
  expect(response.ok()).toBe(true);
  await expect(page.getByText(/No match found/)).toBeVisible();
}

async function submitMinimumPatientRegistration(page, identity = {}) {
  await page.goto('/patients/find-or-register');
  await expect(page.getByRole('heading', { name: 'Find or Register Patient' })).toBeVisible();
  await checkPatientIdentity(page, identity);

  const [response] = await Promise.all([
    page.waitForResponse((result) => (
      new URL(result.url()).pathname === '/api/v2/patients' && result.request().method() === 'POST'
    )),
    page.getByRole('button', { name: 'Continue New Registration' }).click(),
  ]);
  expect(response.ok()).toBe(true);
  const { data: patient } = await response.json();
  await expect(page).toHaveURL(patientProfileRoutePattern);
  return patient.id;
}

async function createSmokePatient(page, identity = {}) {
  return submitMinimumPatientRegistration(page, identity);
}

async function createSmokeAppointment(page, identity = {}) {
  const patientId = await createSmokePatient(page, identity);
  expect(patientId).toBeTruthy();

  await page.goto(`/appointments/create?patientId=${patientId}`);
  await expect(page.getByRole('heading', { name: 'Schedule Appointment' })).toBeVisible();

  await page.getByRole('combobox').filter({ hasText: /Select clinic/i }).click();
  await page.getByRole('option', { name: /General Clinic/i }).click();

  await page.getByRole('combobox').filter({ hasText: /Select type/i }).click();
  const [availability] = await Promise.all([
    page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === '/api/v2/scheduling/availability' && url.searchParams.has('service_id');
    }),
    page.getByRole('option', { name: /General/i }).click(),
  ]);
  expect(availability.ok()).toBe(true);
  const { data } = await availability.json();
  const slot = data.slots.find((candidate) => candidate.capacity.remaining > 0 && Date.parse(candidate.start) > Date.now());
  expect(slot, 'General Clinic needs a future bookable session for the scheduling tests').toBeTruthy();
  const date = await page.evaluate((start) => {
    const day = new Date(start);
    return {
      dayOfMonth: String(day.getDate()),
      label: day.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }),
    };
  }, slot.start);
  if (!(await page.getByRole('heading', { name: date.label, exact: true }).isVisible())) {
    await page.getByRole('gridcell', { name: date.dayOfMonth, exact: true })
      .filter({ has: page.locator('button:not(.day-outside)') }).click();
  }

  await expect(page.getByText(/No slots for this date/i)).toHaveCount(0);
  await page.getByRole('button', { name: /\d{1,2}:\d{2} [AP]M - \d{1,2}:\d{2} [AP]M/ }).first().click();

  const createAppointmentResponse = page.waitForResponse((response) => (
    new URL(response.url()).pathname === '/api/v2/scheduling/appointments/book' &&
    response.request().method() === 'POST'
  ));

  await page.getByRole('button', { name: 'Schedule Appointment' }).click();

  const response = await createAppointmentResponse;
  expect(response.status()).toBeLessThan(300);
  await expect(page).toHaveURL(appointmentDetailRoutePattern);

  return new URL(page.url()).pathname.match(/\/appointments\/([0-9a-f-]{36})/)?.[1];
}

function uniquePatientName(label) {
  const uniqueSuffix = Date.now()
    .toString()
    .slice(-6)
    .split('')
    .map((digit) => String.fromCharCode(65 + Number(digit)))
    .join('');
  return `Playwright ${label}${uniqueSuffix}`;
}

async function postV2FromBrowser(page, path, body) {
  const result = await postV2FromBrowserRaw(page, path, body);
  if (!result.ok) {
    throw new Error(`Fixture POST failed with ${result.status}`);
  }
  return result.payload;
}

async function postV2FromBrowserRaw(page, path, body) {
  return page.evaluate(async ({ requestPath, requestBody }) => {
    const readCookie = (name) => {
      return document.cookie
        .split(';')
        .map((cookie) => cookie.trim())
        .find((cookie) => cookie.startsWith(`${name}=`))
        ?.split('=')
        .slice(1)
        .join('=') || '';
    };

    const csrfToken = readCookie('hms_v2_csrf');
    const refreshResponse = await fetch('/api/v2/auth/refresh', {
      method: 'POST',
      credentials: 'include',
      headers: csrfToken ? { 'X-HMS-CSRF': csrfToken } : {},
    });

    if (!refreshResponse.ok) {
      throw new Error(`token refresh failed with ${refreshResponse.status}`);
    }

    const refreshPayload = await refreshResponse.json();
    const accessToken = refreshPayload?.data?.access_token;
    if (!accessToken) {
      throw new Error('token refresh did not return an access token');
    }

    const nextCsrfToken = readCookie('hms_v2_csrf') || csrfToken;
    const response = await fetch(requestPath, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
        'X-Facility-Code': 'HMS',
        ...(nextCsrfToken ? { 'X-HMS-CSRF': nextCsrfToken } : {}),
      },
      body: JSON.stringify(requestBody),
    });

    const payload = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, payload };
  }, { requestPath: path, requestBody: body });
}

async function getV2FromBrowser(page, path) {
  return page.evaluate(async ({ requestPath }) => {
    const readCookie = (name) => {
      return document.cookie
        .split(';')
        .map((cookie) => cookie.trim())
        .find((cookie) => cookie.startsWith(`${name}=`))
        ?.split('=')
        .slice(1)
        .join('=') || '';
    };

    const csrfToken = readCookie('hms_v2_csrf');
    const refreshResponse = await fetch('/api/v2/auth/refresh', {
      method: 'POST',
      credentials: 'include',
      headers: csrfToken ? { 'X-HMS-CSRF': csrfToken } : {},
    });

    if (!refreshResponse.ok) {
      throw new Error(`token refresh failed with ${refreshResponse.status}`);
    }

    const refreshPayload = await refreshResponse.json();
    const accessToken = refreshPayload?.data?.access_token;
    if (!accessToken) {
      throw new Error('token refresh did not return an access token');
    }

    const response = await fetch(requestPath, {
      method: 'GET',
      credentials: 'include',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'X-Facility-Code': 'HMS',
      },
    });

    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(`Fixture GET failed with ${response.status}`);
    }
    return payload;
  }, { requestPath: path });
}

function v2DataList(payload) {
  return Array.isArray(payload?.data) ? payload.data : [];
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function selectByVisibleText(page, trigger, text) {
  await trigger.click();
  await page.getByRole('option', { name: new RegExp(escapeRegExp(text), 'i') }).first().click();
}

async function pickVisibleCalendarDay(page, fieldLabel, day) {
  await page.getByRole('button', { name: new RegExp(escapeRegExp(fieldLabel), 'i') }).click();
  const dayButton = page.locator('[role=grid] button').filter({ hasText: new RegExp(`^${escapeRegExp(day)}$`) }).first();
  await expect(dayButton).toBeVisible();
  await dayButton.click();
  await page.keyboard.press('Escape');
}

test('Rust V2 static work surfaces load without route crashes or server errors', async ({ page }) => {
  test.setTimeout(120_000);
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (!url.includes('/api/v2/')) {
      return;
    }
    if (response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);

  for (const [route, heading] of rustV2Routes) {
    await page.goto(route);
    await expectWorkspace(page, route, heading);
    await expect(page.getByText(/Something went wrong/i)).toHaveCount(0);
  }

  expect(failures).toEqual([]);
});

test('Rust V2 settings shell loads profile, security sessions, and preferences through auth endpoints', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);

  const profileResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith('/api/v2/auth/me') &&
    response.request().method() === 'GET'
  ));
  await page.goto('/settings');
  await expectWorkspace(page, '/settings', 'Profile');
  const settingsNav = page.getByRole('navigation', { name: 'Settings' });
  await expect(settingsNav.getByRole('link', { name: 'Profile', exact: true })).toHaveAttribute('aria-current', 'page');
  const profileResponse = await profileResponsePromise;
  expect(profileResponse.status()).toBeLessThan(300);
  await expect(page.getByRole('heading', { name: 'Profile', exact: true })).toBeVisible();
  await expect(page.getByLabel('Email Address')).toHaveValue(adminEmail);
  await expect(page.getByLabel('First Name')).not.toHaveValue('');
  await expect(page.getByLabel('Last Name')).not.toHaveValue('');

  const sessionsResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith('/api/v2/auth/sessions') &&
    response.request().method() === 'GET'
  ));
  await settingsNav.getByRole('link', { name: 'Security', exact: true }).click();
  await expectWorkspace(page, '/settings/security', 'Security');
  const sessionsResponse = await sessionsResponsePromise;
  expect(sessionsResponse.status()).toBeLessThan(300);
  await expect(page.getByRole('heading', { name: 'Security', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Change Password' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Active Sessions' })).toBeVisible();
  await expect(page.getByText(/passkey|recovery codes/i)).toHaveCount(0);

  await settingsNav.getByRole('link', { name: 'Preferences', exact: true }).click();
  await expectWorkspace(page, '/settings/preferences', 'Preferences');
  await expect(page.getByRole('heading', { name: 'Preferences', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Appearance' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Use device theme/ })).toBeVisible();
  const darkTheme = page.getByRole('button', { name: 'Dark Easy on the eyes in low light', exact: true });
  await darkTheme.click();
  await expect(darkTheme).toHaveAttribute('aria-pressed', 'true');

  expect(failures).toEqual([]);
});

test('Rust V2 inbox lists marks read and exposes PHI-safe realtime subscriptions', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);

  const notificationsPayload = await getV2FromBrowser(page, '/api/v2/notifications?limit=5');
  const notification = v2DataList(notificationsPayload)[0];
  expect(notification?.id).toBeTruthy();
  expect(notification?.title).toBeTruthy();

  await postV2FromBrowser(page, `/api/v2/notifications/${notification.id}/read`, { read: false });

  const realtimePayload = await getV2FromBrowser(page, '/api/v2/realtime/subscriptions');
  const subscriptions = v2DataList(realtimePayload);
  const notificationSubscription = subscriptions.find((subscription) => (
    subscription.channel_kind === 'notifications'
  ));
  expect(notificationSubscription?.channel_name).toMatch(/^facility:[A-Za-z0-9_-]+:notifications$/);
  expect(notificationSubscription.channel_name).not.toContain('HMS');
  expect(notificationSubscription.channel_name).not.toContain(notification.id);

  const inboxResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/api/v2/notifications')
      && url.searchParams.get('limit') === '50'
      && response.request().method() === 'GET';
  });
  const countsResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith('/api/v2/notifications/counts')
      && response.request().method() === 'GET'
  ));
  await page.goto('/inbox');
  const inboxResponse = await inboxResponsePromise;
  const countsResponse = await countsResponsePromise;
  expect(inboxResponse.status()).toBeLessThan(300);
  expect(countsResponse.status()).toBeLessThan(300);
  const inboxPayload = await inboxResponse.json();
  expect(v2DataList(inboxPayload).some((item) => item.id === notification.id)).toBe(true);

  await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Refresh inbox' })).toBeVisible();
  const notificationCard = page.getByRole('article').filter({ has: page.getByText(notification.title, { exact: true }) });
  await expect(notificationCard).toBeVisible();
  await expect(notificationCard.getByRole('button', { name: /Mark read/i })).toBeVisible();

  const markReadResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith(`/api/v2/notifications/${notification.id}/read`)
      && response.request().method() === 'POST'
  ));
  await notificationCard.getByRole('button', { name: /Mark read/i }).click();
  const markReadResponse = await markReadResponsePromise;
  expect(markReadResponse.status()).toBeLessThan(300);
  expect(markReadResponse.request().postDataJSON()).toEqual({ read: true });
  await expect(notificationCard.getByRole('button', { name: /Mark read/i })).toHaveCount(0);

  const unreadResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/api/v2/notifications')
      && url.searchParams.get('unread_only') === 'true'
      && response.request().method() === 'GET';
  });
  await page.getByRole('button', { name: /^Unread/i }).click();
  const unreadResponse = await unreadResponsePromise;
  expect(unreadResponse.status()).toBeLessThan(300);
  const unreadPayload = await unreadResponse.json();
  expect(v2DataList(unreadPayload).some((item) => item.id === notification.id)).toBe(false);
  await expect(notificationCard).toHaveCount(0);

  expect(failures).toEqual([]);
});

test('Rust V2 role dashboards render generated snapshot and operational lists', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);

  const suffix = Date.now().toString(36).toUpperCase();
  const firstName = 'Dashboard';
  const lastName = `Role${suffix}`;
  const patientName = `${firstName} ${lastName}`;
  const today = new Date().toISOString().slice(0, 10);
  const patientPayload = await postV2FromBrowser(page, '/api/v2/patients', {
    first_name: firstName,
    last_name: lastName,
    date_of_birth: '1991-03-14',
    sex: 'female',
  });
  const patientId = patientPayload?.data?.id;
  expect(patientId).toBeTruthy();

  const appointmentPayload = await postV2FromBrowser(page, '/api/v2/appointments', {
    patient_id: patientId,
    starts_at: `${today}T09:00:00Z`,
    ends_at: `${today}T09:30:00Z`,
  });
  const appointmentId = appointmentPayload?.data?.id;
  expect(appointmentId).toBeTruthy();

  const wardName = `Playwright Dashboard Ward ${suffix}`;
  const wardPayload = await postV2FromBrowser(page, '/api/v2/wards', {
    code: `PWD-${suffix}`,
    name: wardName,
  });
  const wardId = wardPayload?.data?.id;
  expect(wardId).toBeTruthy();

  const bedPayload = await postV2FromBrowser(page, `/api/v2/wards/${wardId}/beds`, {
    section_id: null,
    bed_code: `D-${suffix}`,
  });
  expect(bedPayload?.data?.id).toBeTruthy();

  const admissionCasePayload = await postV2FromBrowser(page, '/api/v2/admissions/cases', {
    patient_id: patientId,
    ward_id: wardId,
  });
  const admissionCaseId = admissionCasePayload?.data?.id;
  expect(admissionCaseId).toBeTruthy();

  const activatePayload = await postV2FromBrowser(page, `/api/v2/admissions/cases/${admissionCaseId}/activate`, {});
  expect(activatePayload?.data?.status).toBe('admitted');

  const taskPayload = await postV2FromBrowser(page, '/api/v2/nursing/tasks', {
    admission_case_id: admissionCaseId,
    task_type: 'observation',
    due_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    assigned_to_user_id: null,
  });
  expect(taskPayload?.data?.id).toBeTruthy();

  await page.goto('/dashboards/admin');
  await expect(page.getByRole('heading', { name: 'Admin Dashboard' })).toBeVisible();
  await expect(page.getByText('Current operational posture')).toBeVisible();
  await expect(page.getByText('Bed Occupancy', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Appointment Throughput', { exact: true })).toHaveCount(0);
  await expect(page.getByText('No critical alerts right now.', { exact: true })).toHaveCount(0);

  // The live worker may need to publish the first projection after navigation.
  const refreshDashboard = page.getByRole('button', { name: 'Refresh dashboard' });
  await expect(async () => {
    const [response] = await Promise.all([
      page.waitForResponse((candidate) => (
        candidate.url().endsWith('/api/v2/dashboards/snapshot')
          && candidate.request().method() === 'GET'
      )),
      refreshDashboard.click(),
    ]);
    expect(response.ok()).toBeTruthy();
    const payload = await response.json();
    expect(payload.meta).toMatchObject({ generated_at: expect.any(String), is_stale: false });
    expect(payload.data.metrics).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'active_patients', label: 'Active Patients' }),
      expect.objectContaining({ key: 'waiting_visits', label: 'Waiting Visits' }),
      expect.objectContaining({ key: 'open_invoices', label: 'Open Invoices' }),
    ]));
  }).toPass({ timeout: 10_000 });
  for (const label of ['Active Patients', 'Waiting Visits', 'Open Invoices']) {
    await expect(page.getByText(label, { exact: true })).toBeVisible();
  }

  const capacityResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/api/v2/dashboards/admin-v2/capacity')
      && url.searchParams.get('limit') === '8'
      && response.request().method() === 'GET';
  });
  await page.getByRole('button', { name: 'Expand capacity', exact: true }).click();
  const capacityResponse = await capacityResponsePromise;
  expect(capacityResponse.status()).toBeLessThan(300);
  const capacityPayload = await capacityResponse.json();
  expect(capacityPayload?.data?.summary?.ward_count).toBeGreaterThan(0);
  await expect(page.getByText(/High occupancy wards/i)).toBeVisible();
  await expect(page.getByText('Wait time', { exact: true })).toHaveCount(0);

  const receptionAppointmentsResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/api/v2/appointments')
      && url.searchParams.get('date') === today
      && url.searchParams.get('limit') === '50'
      && response.request().method() === 'GET';
  });
  const receptionPatientsResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/api/v2/patients')
      && url.searchParams.get('limit') === '10'
      && url.searchParams.get('status') === 'active'
      && response.request().method() === 'GET';
  });
  const receptionBillingResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith('/api/v2/billing/dashboard-summary')
      && response.request().method() === 'GET'
  ));
  await page.goto('/dashboards/reception');
  const [
    receptionAppointmentsResponse,
    receptionPatientsResponse,
    receptionBillingResponse,
  ] = await Promise.all([
    receptionAppointmentsResponsePromise,
    receptionPatientsResponsePromise,
    receptionBillingResponsePromise,
  ]);
  expect(receptionAppointmentsResponse.status()).toBeLessThan(300);
  expect(receptionPatientsResponse.status()).toBeLessThan(300);
  expect(receptionBillingResponse.status()).toBeLessThan(300);
  const receptionAppointmentsPayload = await receptionAppointmentsResponse.json();
  expect(v2DataList(receptionAppointmentsPayload).some((appointment) => appointment.id === appointmentId)).toBe(true);
  await expectWorkspace(page, '/dashboards/reception', 'Reception Dashboard');
  await expect(page.getByText(patientName).first()).toBeVisible();

  await page.goto(`/wards/${wardId}/board`);
  await expectWorkspace(page, `/wards/${wardId}/board`, wardName);
  await expect(page.getByRole('row', { name: `Open ward-board details for ${patientName}`, exact: true })).toBeVisible();

  await page.goto('/dashboards/inpatient');
  await expectWorkspace(page, '/my-work', 'My Work');
  await expect(page.getByRole('tab', { name: 'Inpatient', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page).toHaveURL(url => url.pathname === '/my-work' && url.searchParams.get('tab') === 'inpatient');

  expect(failures).toEqual([]);
});

test('Rust V2 referrals create inbox sent SLA and waitlist workflows use generated endpoints', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);

  const patientName = uniquePatientName('Referral');
  const patientPayload = await postV2FromBrowser(page, '/api/v2/patients', {
    first_name: 'Playwright',
    last_name: patientName.replace('Playwright ', ''),
    date_of_birth: '1984-03-14',
    sex: 'female',
  });
  const patientId = patientPayload?.data?.id;
  expect(patientId).toBeTruthy();

  await page.goto(`/patients/${patientId}`);
  await expect(page.getByRole('heading', { name: 'Unable to load patient record' })).toBeVisible();
  await expect(page.getByText('You do not have access to this patient Chronicle.')).toBeVisible();

  const createReferralPayload = await postV2FromBrowser(page, '/api/v2/referrals', {
    patient_id: patientId,
    to_service: 'cardiology',
    priority: 'urgent',
    reason: 'Playwright Rust V2 referral smoke review',
  });
  const referralId = createReferralPayload?.data?.id;
  expect(referralId).toBeTruthy();
  const referralDetailPayload = await getV2FromBrowser(page, `/api/v2/referrals/${referralId}`);
  expect(referralDetailPayload?.data?.id).toBe(referralId);

  const waitlistPayload = await postV2FromBrowser(page, '/api/v2/referrals/clinic-waitlist', {
    patient_id: patientId,
    service: 'cardiology',
    priority: 'urgent',
  });
  expect(waitlistPayload?.data?.id).toBeTruthy();
  expect(waitlistPayload?.data?.status).toBe('waiting');

  const inboxResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/api/v2/referrals')
      && url.searchParams.get('limit') === '50'
      && response.request().method() === 'GET';
  });
  const slaDashboardResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith('/api/v2/referrals/sla-dashboard')
      && response.request().method() === 'GET'
  ));
  const waitlistSummaryResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/api/v2/referrals/clinic-waitlist')
      && url.searchParams.get('limit') === '50'
      && response.request().method() === 'GET';
  });
  await page.goto('/referrals/inbox');
  const [
    inboxResponse,
    slaDashboardResponse,
    waitlistSummaryResponse,
  ] = await Promise.all([
    inboxResponsePromise,
    slaDashboardResponsePromise,
    waitlistSummaryResponsePromise,
  ]);
  expect(inboxResponse.status()).toBeLessThan(300);
  expect(slaDashboardResponse.status()).toBeLessThan(300);
  expect(waitlistSummaryResponse.status()).toBeLessThan(300);

  await expectWorkspace(page, '/referrals/inbox', 'Referral Inbox');
  await page.getByPlaceholder('Search by patient name, MRN, referral number, or reason...').fill(patientName);
  const inboxReferralCard = page.locator('.animate-chronicle-enter').filter({ hasText: patientName }).first();
  await expect(inboxReferralCard).toBeVisible();
  await expect(inboxReferralCard).toContainText('Pending Review');
  await expect(page.getByText(/\d+ Waitlist/).first()).toBeVisible();

  const acceptReferralResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith(`/api/v2/referrals/${referralId}/accept`)
      && response.request().method() === 'POST'
  ));
  await inboxReferralCard.getByRole('button', { name: 'Accept' }).click();
  await page.getByLabel(/Acceptance Notes/i).fill('Accepted from Playwright Rust V2 smoke');
  await page.getByRole('dialog').getByRole('button', { name: 'Accept Referral' }).click();
  const acceptReferralResponse = await acceptReferralResponsePromise;
  expect(acceptReferralResponse.status()).toBeLessThan(300);
  expect(acceptReferralResponse.request().postDataJSON()).toEqual({
    acceptance_notes: 'Accepted from Playwright Rust V2 smoke',
  });
  await expect(inboxReferralCard).toContainText('Accepted');

  const sentResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/api/v2/referrals')
      && url.searchParams.get('limit') === '50'
      && response.request().method() === 'GET';
  });
  const sentSlaDashboardResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith('/api/v2/referrals/sla-dashboard')
      && response.request().method() === 'GET'
  ));
  await page.goto('/referrals/sent');
  const sentResponse = await sentResponsePromise;
  const sentSlaDashboardResponse = await sentSlaDashboardResponsePromise;
  expect(sentResponse.status()).toBeLessThan(300);
  expect(sentSlaDashboardResponse.status()).toBeLessThan(300);
  await expectWorkspace(page, '/referrals/sent', 'Sent Referrals');
  await page.getByPlaceholder('Search by patient name, MRN, department, or reason...').fill(patientName);
  const sentReferralCard = page.locator('.animate-chronicle-enter').filter({ hasText: patientName }).first();
  await expect(sentReferralCard).toBeVisible();

  const slaStateResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith(`/api/v2/referrals/${referralId}/sla-state`)
      && response.request().method() === 'GET'
  ));
  await sentReferralCard.getByRole('button', { name: 'View Details' }).click();
  const slaStateResponse = await slaStateResponsePromise;
  expect(slaStateResponse.status()).toBeLessThan(300);
  await expect(page.getByRole('dialog').getByText('SLA Status')).toBeVisible();

  const offerNextResponse = await postV2FromBrowser(page, '/api/v2/referrals/clinic-waitlist/offer-next', {
    service: 'cardiology',
  });
  expect(offerNextResponse?.data?.status).toBe('offered');
  expect(offerNextResponse?.data?.patient_id).toBe(patientId);

  expect(failures).toEqual([]);
});

test('Rust V2 consent grant stays inside patient context and uses generated consents endpoint', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);

  const patientName = uniquePatientName('Consent');
  const patientPayload = await postV2FromBrowser(page, '/api/v2/patients', {
    first_name: 'Playwright',
    last_name: patientName.replace('Playwright ', ''),
    date_of_birth: '1992-04-23',
    sex: 'female',
  });
  const patientId = patientPayload?.data?.id;
  expect(patientId).toBeTruthy();

  await page.goto(`/patients/${patientId}`);
  await expectWorkspace(page, `/patients/${patientId}/chronicle`, patientName);
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Share Record' }).click();
  await expect(page.getByRole('heading', { name: 'Cross-Facility Share' })).toBeVisible();
  await expect(page.getByText('Consent Grant').first()).toBeVisible();
  await expect(page.getByText('Referral Request')).toHaveCount(0);
  await expect(page.getByText('Access Token')).toHaveCount(0);
  await expect(page.getByText('Step 1 of 1')).toBeVisible();

  await page.getByPlaceholder('E.g. REGIONAL-01').fill('KATH');
  await page.getByPlaceholder('Document the patient consent discussion...').fill(
    'Playwright Rust V2 consent grant smoke',
  );
  await page.getByPlaceholder('Leave blank for no expiration').fill('7');

  const consentResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith('/api/v2/consents') &&
    response.request().method() === 'POST'
  ));
  await page.getByRole('button', { name: 'Grant Consent' }).click();
  const consentResponse = await consentResponsePromise;
  expect(consentResponse.status()).toBeLessThan(300);
  const consentBody = consentResponse.request().postDataJSON();
  expect(consentBody).toEqual(expect.objectContaining({
    patient_id: patientId,
    scope: 'referral_coordination',
    purpose: 'Playwright Rust V2 consent grant smoke',
  }));
  expect(consentBody.expires_at).toEqual(expect.any(String));
  const consentPayload = await consentResponse.json();
  expect(consentPayload?.data?.status).toBe('active');

  expect(failures).toEqual([]);
});

test('Rust V2 patient registration requires an identity check without requiring a clinic', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);
  await page.goto('/patients/create');
  await expectWorkspace(page, '/patients/find-or-register', 'Find or Register Patient');

  await expect(page.getByRole('heading', { name: 'Find or Register Patient' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Check for Existing Patient' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Continue New Registration' })).toHaveCount(0);
  await checkPatientIdentity(page);
  await expect(page.getByRole('button', { name: 'Continue New Registration' })).toBeEnabled();

  expect(failures).toEqual([]);
});

test('Rust V2 patient registration creates the reviewed identity and opens its profile', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);
  await submitMinimumPatientRegistration(page);
  await expect(page.getByRole('heading', { name: 'Playwright Smoke' })).toBeVisible();

  expect(failures).toEqual([]);
});

test('Rust V2 patient profile preloads and updates demographics', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);
  await submitMinimumPatientRegistration(page);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();

  await expect(page.getByRole('textbox', { name: 'First Name' })).toHaveValue('Playwright');
  await expect(page.getByRole('textbox', { name: 'Last Name' })).toHaveValue('Smoke');
  await page.getByRole('textbox', { name: 'Last Name' }).fill('Updated');

  const [response] = await Promise.all([
    page.waitForResponse((result) => (
      /\/api\/v2\/patients\/[0-9a-f-]+$/.test(new URL(result.url()).pathname)
      && result.request().method() === 'PATCH'
    )),
    page.getByRole('button', { name: 'Save', exact: true }).click(),
  ]);
  expect(response.ok()).toBe(true);
  expect(response.request().postDataJSON()).toMatchObject({ first_name: 'Playwright', last_name: 'Updated' });
  await expect(page).toHaveURL(patientProfileRoutePattern);
  await expect(page.getByRole('heading', { name: 'Playwright Updated' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Playwright Updated' })).toBeVisible();

  expect(failures).toEqual([]);
});

test('Rust V2 Patient Directory searches real patients and opens detail through generated endpoints', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);

  await page.goto('/patients');
  await expect(page.getByRole('heading', { name: 'Patient Directory', exact: true })).toBeVisible();

  const searchResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/v2/patients/search'
      && response.request().method() === 'POST'
      && response.request().postDataJSON()?.search === assignedPatientName;
  });
  await page.getByRole('textbox', { name: 'Search by name, MRN, or NHIS ID' }).fill(assignedPatientName);
  const searchResponse = await searchResponsePromise;
  expect(searchResponse.status()).toBeLessThan(300);
  expect(new URL(searchResponse.url()).search).toBe('');
  const patient = v2DataList(await searchResponse.json()).find((row) => row.display_name === assignedPatientName);
  expect(patient?.id).toBeTruthy();

  const resultRow = page.getByRole('row', { name: `Open ${assignedPatientName} chart`, exact: true });
  await expect(resultRow).toBeVisible();
  await expect(resultRow.getByRole('cell', { name: 'Registered', exact: true })).toBeVisible();

  const detailResponsePromise = page.waitForResponse((response) => (
    new URL(response.url()).pathname === `/api/v2/patients/${patient.id}/chronicle`
      && response.request().method() === 'GET'
  ));
  await resultRow.click();
  const detailResponse = await detailResponsePromise;
  expect(detailResponse.status()).toBeLessThan(300);
  await expect(page).toHaveURL(new RegExp(`/patients/${patient.id}/chronicle$`));
  await expect(page.getByRole('heading', { name: assignedPatientName })).toBeVisible();

  expect(failures).toEqual([]);
});

test('Rust V2 my patients page renders context patients from the generated endpoint', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);

  const contextResponsePromise = page.waitForResponse((response) => (
    new URL(response.url()).pathname.endsWith('/api/v2/patients/context')
      && response.request().method() === 'GET'
  ));
  await page.goto('/patients/my-patients');
  const contextResponse = await contextResponsePromise;
  expect(contextResponse.status()).toBeLessThan(300);

  const contextPayload = await contextResponse.json();
  const contextPatients = v2DataList(contextPayload);
  expect(contextPatients.length).toBeGreaterThan(0);
  const contextPatient = contextPatients.find((patient) => patient.display_name === assignedPatientName);
  expect(contextPatient?.id).toBeTruthy();
  expect(contextPatient?.display_name).toBeTruthy();

  await expect(page).toHaveURL(url => url.pathname === '/patients' && url.searchParams.get('tab') === 'mine');
  await expect(page.getByRole('tab', { name: 'My Patients', exact: true })).toHaveAttribute('aria-selected', 'true');

  const patientRow = page.getByRole('row').filter({ hasText: contextPatient.display_name }).first();
  await expect(patientRow).toBeVisible();
  if (contextPatient.patient_code) {
    await expect(patientRow).toContainText(contextPatient.patient_code);
  }
  await expect(page.getByRole('columnheader', { name: /Context/ })).toBeVisible();
  await expect(patientRow).toContainText(contextPatient.context_kind, { ignoreCase: true });

  const detailResponsePromise = page.waitForResponse((response) => (
    new URL(response.url()).pathname === `/api/v2/patients/${contextPatient.id}/chronicle`
      && response.request().method() === 'GET'
  ));
  await patientRow.click();
  const detailResponse = await detailResponsePromise;
  expect(detailResponse.status()).toBeLessThan(300);
  await expect(page).toHaveURL(new RegExp(`/patients/${contextPatient.id}/chronicle$`));
  await expect(page.getByRole('heading', { name: assignedPatientName })).toBeVisible();

  expect(failures).toEqual([]);
});

test('Rust V2 pharmacy pending queue omits a completed stock dispense', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);

  const suffix = Date.now().toString(36).toUpperCase();
  const patientPayload = await postV2FromBrowser(page, '/api/v2/patients', {
    first_name: 'Pharmacy',
    last_name: `Dispense${suffix}`,
    date_of_birth: '1985-02-20',
    sex: 'female',
  });
  const patientId = patientPayload?.data?.id;
  expect(patientId).toBeTruthy();

  const itemsPayload = await getV2FromBrowser(page, '/api/v2/inventory/items?limit=100');
  const locationsPayload = await getV2FromBrowser(page, '/api/v2/inventory/storage-locations?limit=100');
  const inventoryItems = v2DataList(itemsPayload);
  const locations = v2DataList(locationsPayload);
  const stockItem = inventoryItems.find((item) => !item.controlled && /paracetamol/i.test(item.name))
    || inventoryItems.find((item) => !item.controlled);
  const pharmacyLocation = locations.find((location) => /pharmacy|dispensary/i.test(location.name))
    || locations[0];
  expect(stockItem?.id).toBeTruthy();
  expect(stockItem?.name).toBeTruthy();
  expect(pharmacyLocation?.id).toBeTruthy();

  await postV2FromBrowser(page, '/api/v2/inventory/stock-batches', {
    item_id: stockItem.id,
    location_id: pharmacyLocation.id,
    expected_unit: stockItem.unit,
    batch_number: `PWD-${suffix}`,
    expires_on: '2027-02-28',
    quantity_received: 6,
  });

  const dispensePayload = await postV2FromBrowser(page, '/api/v2/pharmacy/dispenses', {
    patient_id: patientId,
    item_id: stockItem.id,
    location_id: pharmacyLocation.id,
    quantity: 2,
  });
  const dispenseId = dispensePayload?.data?.id;
  expect(dispenseId).toBeTruthy();
  expect(dispensePayload?.data?.status).toBe('dispensed');

  const queueResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/v2/pharmacy/dispensing-queue' && response.request().method() === 'GET';
  });

  await page.goto('/pharmacy/dispensing');
  const queueResponse = await queueResponsePromise;
  expect(queueResponse.status()).toBeLessThan(300);
  const queuePayload = await queueResponse.json();
  expect(v2DataList(queuePayload).some((row) => row.id === dispenseId || row.patient_id === patientId)).toBe(false);

  const pharmacyMain = page.locator('main');
  await expectWorkspace(page, '/pharmacy/dispensing', 'Pharmacy Dispensing');
  await expect(pharmacyMain.getByRole('heading', { name: 'Queue Empty' })).toBeVisible();
  await expect(pharmacyMain.getByText(stockItem.name, { exact: true })).toHaveCount(0);
  await expect(pharmacyMain.getByRole('button', { name: /^Dispense$/i })).toHaveCount(0);
  await expect(pharmacyMain.getByRole('button', { name: /Dispense Selected/i })).toHaveCount(0);
  await expect(pharmacyMain.getByRole('checkbox')).toHaveCount(0);

  expect(failures).toEqual([]);
});

test('Rust V2 billing invoice creation detail and manual payment use generated endpoints', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);

  const suffix = Date.now().toString(36).toUpperCase();
  const patientFirstName = 'Billing';
  const patientLastName = `Invoice${suffix}`;
  const patientPayload = await postV2FromBrowser(page, '/api/v2/patients', {
    first_name: patientFirstName,
    last_name: patientLastName,
    date_of_birth: '1992-04-10',
    sex: 'female',
  });
  const patientId = patientPayload?.data?.id;
  expect(patientId).toBeTruthy();

  const servicesPayload = await getV2FromBrowser(page, '/api/v2/billing/service-catalog?limit=100&is_active=true');
  const billableServices = v2DataList(servicesPayload);
  const service = billableServices.find((item) => item.active_price_id || item.service_price_id)
    || billableServices[0];
  const servicePriceId = service?.active_price_id || service?.service_price_id;
  expect(service?.id).toBeTruthy();
  expect(service?.name).toBeTruthy();
  expect(servicePriceId).toBeTruthy();

  const serviceCatalogResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/api/v2/billing/service-catalog')
      && response.request().method() === 'GET';
  });
  await page.goto(`/billing/invoices/new?patient=${patientId}`);
  await expect(page.getByRole('heading', { name: /Create Invoice/i })).toBeVisible();
  await serviceCatalogResponsePromise;
  await expect(page.getByText(`${patientFirstName} ${patientLastName}`).first()).toBeVisible();

  await selectByVisibleText(
    page,
    page.getByRole('combobox').filter({ hasText: /Select from service catalog/i }).first(),
    service.name,
  );
  await page.locator('input[type="number"]').first().fill('2');
  await expect(page.getByRole('heading', { name: 'Invoice Item', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add Item' })).toHaveCount(0);
  await expect(page.getByLabel('Due Date')).toHaveCount(0);
  await expect(page.getByPlaceholder('Service or item description')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toHaveCount(0);

  const createInvoiceResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith('/api/v2/billing/invoices')
      && response.request().method() === 'POST'
  ));

  await page.getByRole('button', { name: 'Create Invoice' }).click();

  const createInvoiceResponse = await createInvoiceResponsePromise;
  expect(createInvoiceResponse.status()).toBeLessThan(300);
  expect(createInvoiceResponse.request().postDataJSON()).toEqual({
    patient_id: patientId,
    service_price_id: servicePriceId,
    quantity: 2,
  });
  const invoicePayload = await createInvoiceResponse.json();
  const invoiceId = invoicePayload?.data?.id;
  const invoiceNumber = invoicePayload?.data?.invoice_number;
  const patientCode = invoicePayload?.data?.patient_code;
  const invoiceBalanceMinor = invoicePayload?.data?.balance_minor;
  expect(invoiceId).toBeTruthy();
  expect(invoiceNumber).toBeTruthy();
  expect(patientCode).toBeTruthy();
  expect(invoiceBalanceMinor).toBeGreaterThan(0);

  await expect(page).toHaveURL(new RegExp(`/billing/invoices/${invoiceId}$`));
  await expect(page.getByRole('heading', { name: new RegExp(escapeRegExp(invoiceNumber)) })).toBeVisible();
  await expect(page.getByText(patientCode).first()).toBeVisible();
  const recordPaymentButton = page.getByRole('button', { name: 'Record Payment', exact: true });
  await expect(recordPaymentButton).toBeVisible();

  const detailResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith(`/api/v2/billing/invoices/${invoiceId}`)
      && response.request().method() === 'GET'
  ));
  await page.reload();
  const detailResponse = await detailResponsePromise;
  expect(detailResponse.status()).toBeLessThan(300);

  await recordPaymentButton.click();
  const paymentPanel = page.locator('div.fixed.inset-y-0.right-0').filter({ hasText: invoiceNumber });
  await expect(paymentPanel).toHaveClass(/translate-x-0/);
  await selectByVisibleText(
    page,
    paymentPanel.getByRole('combobox').filter({ hasText: /^Cash$/i }).first(),
    'Bank Transfer',
  );
  await expect(paymentPanel.getByRole('button', { name: 'Open Session' })).toHaveCount(0);
  await paymentPanel.getByLabel(/Reference Number/i).fill(`PW-PAY-${suffix}`);

  const paymentResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith('/api/v2/billing/payments')
      && response.request().method() === 'POST'
  ));

  await paymentPanel.getByRole('button', { name: /Record Payment \(Manual\)/i }).click();

  const paymentResponse = await paymentResponsePromise;
  expect(paymentResponse.status()).toBeLessThan(300);
  expect(paymentResponse.request().postDataJSON()).toEqual({
    invoice_id: invoiceId,
    amount_minor: invoiceBalanceMinor,
    method: 'bank_transfer',
    cash_session_id: null,
  });
  const paymentPayload = await paymentResponse.json();
  const paymentId = paymentPayload?.data?.id;
  const receiptNumber = paymentPayload?.data?.receipt_number;
  expect(paymentId).toBeTruthy();
  expect(receiptNumber).toBeTruthy();
  await expect(paymentPanel).toBeHidden();
  await expect(page.getByRole('button', { name: 'Record Payment', exact: true })).toHaveCount(0);
  await expect(page.getByText(/^Paid$/i).first()).toBeVisible();

  const invoiceListResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/api/v2/billing/invoices')
      && response.request().method() === 'GET';
  });
  await page.goto('/billing/invoices');
  const invoiceListResponse = await invoiceListResponsePromise;
  expect(invoiceListResponse.status()).toBeLessThan(300);
  await expect(page.getByRole('heading', { name: 'Invoices' })).toBeVisible();
  await expect(page.getByText(invoiceNumber).first()).toBeVisible();

  const paymentsResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/api/v2/billing/payments')
      && response.request().method() === 'GET';
  });
  await page.goto('/billing/payments');
  const paymentsResponse = await paymentsResponsePromise;
  expect(paymentsResponse.status()).toBeLessThan(300);
  await expect(page.getByRole('heading', { name: /Payment History/i })).toBeVisible();
  await expect(page.getByText(receiptNumber).first()).toBeVisible();
  await expect(page.getByText(/Bank/i).first()).toBeVisible();

  expect(failures).toEqual([]);
});

test('Rust V2 admin organization staff and audit workflows use generated endpoints', async ({ page }) => {
  test.setTimeout(60_000);
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);

  const suffix = Date.now().toString(36).toUpperCase();
  const orgCode = `PWDADM${suffix.slice(-6)}`;
  const orgName = `Playwright Admin Department ${suffix}`;

  const orgTreeResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/api/v2/admin/org-units')
      && response.request().method() === 'GET';
  });
  await page.goto('/admin/organization');
  const orgTreeResponse = await orgTreeResponsePromise;
  expect(orgTreeResponse.status()).toBeLessThan(300);
  await expect(page.getByRole('heading', { name: 'Organization' })).toBeVisible();

  await page.getByRole('button', { name: 'Create unit', exact: true }).click();
  const organizationDialog = page.getByRole('dialog', { name: 'Create organization unit' });
  await organizationDialog.getByLabel('Permanent unit type').click();
  await page.getByRole('option', { name: 'Department', exact: true }).click();
  await organizationDialog.getByLabel('Permanent code').fill(orgCode);
  await organizationDialog.getByLabel('Unit name').fill(orgName);
  await organizationDialog.getByRole('radio', { name: 'No parent unit' }).click();
  await organizationDialog.getByRole('button', { name: 'Refresh and review change' }).click();
  await organizationDialog.getByRole('checkbox', { name: 'I reviewed this exact organization change' }).click();

  const createOrgResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith('/api/v2/admin/org-units')
      && response.request().method() === 'POST'
  ));
  await organizationDialog.getByRole('button', { name: 'Confirm reviewed change' }).click();

  const createOrgResponse = await createOrgResponsePromise;
  expect(createOrgResponse.status()).toBeLessThan(300);
  const orgCommand = createOrgResponse.request().postDataJSON();
  expect(orgCommand).toEqual({
    code: orgCode,
    name: orgName,
    unit_type: 'department',
    parent_unit_id: null,
    client_request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
  });
  const createdOrgPayload = await createOrgResponse.json();
  const createdOrgUnit = createdOrgPayload?.data?.unit;
  expect(createdOrgUnit?.id).toBeTruthy();
  expect(createdOrgPayload.data).toMatchObject({
    client_request_id: orgCommand.client_request_id,
    changed: true,
    unit: { name: orgName, code: orgCode },
    reviewed_input: { action: 'create', code: orgCode, name: orgName, unit_type: 'department', parent_unit_id: null },
  });
  await expect(organizationDialog.getByText('Original change confirmed')).toBeVisible();
  await organizationDialog.getByRole('button', { name: 'Refresh directory and finish review' }).click();

  const departmentsPayload = await getV2FromBrowser(page, '/api/v2/admin/org-units?unit_type=department&is_active=true&limit=100');
  const availableDepartments = v2DataList(departmentsPayload);
  const staffDepartment = availableDepartments.find((department) => department.id === createdOrgUnit.id);
  expect(staffDepartment?.name).toBe(orgName);

  const staffFirstName = 'Admin';
  const staffLastName = `Staff${suffix}`;
  const staffDisplayName = `${staffFirstName} ${staffLastName}`;
  const staffEmail = `playwright.staff.${suffix.toLowerCase()}@example.test`;
  const initialPosition = 'Front Desk Officer';
  const updatedPosition = 'Senior Front Desk Officer';

  const departmentOptionsResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/api/v2/admin/org-units')
      && url.searchParams.get('unit_type') === 'department'
      && response.request().method() === 'GET';
  });
  await page.goto('/staff/create');
  const departmentOptionsResponse = await departmentOptionsResponsePromise;
  expect(departmentOptionsResponse.status()).toBeLessThan(300);

  await expect(page.getByRole('heading', { name: 'Add Staff Member' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Date of Birth/i })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: /Contact/i })).toHaveCount(0);
  await page.getByPlaceholder('First name').fill(staffFirstName);
  await page.getByPlaceholder('Last name').fill(staffLastName);
  await page.getByPlaceholder('Email address').fill(staffEmail);
  await selectByVisibleText(
    page,
    page.getByRole('combobox', { name: /Staff Profile/i }),
    'Receptionist',
  );
  await page.getByRole('button', { name: 'Next' }).click();

  await selectByVisibleText(
    page,
    page.getByRole('combobox').filter({ hasText: /Select department|No departments configured|Loading departments/i }).first(),
    staffDepartment.name,
  );
  await page.getByPlaceholder('Position').fill(initialPosition);
  const hireDay = await page.evaluate(() => String(new Date().getDate()));
  await pickVisibleCalendarDay(page, 'Hire Date', hireDay);
  await page.getByRole('button', { name: 'Next' }).click();

  const createStaffResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith('/api/v2/admin/staff')
      && response.request().method() === 'POST'
  ));
  const staffDetailResponsePromise = page.waitForResponse((response) => (
    /\/api\/v2\/admin\/staff\/[0-9a-f-]+$/.test(new URL(response.url()).pathname)
      && response.request().method() === 'GET'
  ));

  const createStaffButton = page.getByRole('button', { name: 'Create Staff Member' });
  await expect(createStaffButton).toBeVisible();
  await createStaffButton.click();

  const createStaffResponse = await createStaffResponsePromise;
  expect(createStaffResponse.status()).toBeLessThan(300);
  const createStaffBody = createStaffResponse.request().postDataJSON();
  expect(createStaffBody).toMatchObject({
    email: staffEmail,
    display_name: staffDisplayName,
    department: staffDepartment.name,
    position: initialPosition,
  });
  expect(createStaffBody).not.toHaveProperty('employee_id');
  expect(createStaffBody).not.toHaveProperty('temporary_password');
  expect(createStaffBody).not.toHaveProperty('date_of_birth');
  expect(createStaffBody.hire_date).toMatch(new RegExp(`^\\d{4}-\\d{2}-${hireDay.padStart(2, '0')}$`));

  const createdStaffPayload = await createStaffResponse.json();
  const staffId = createdStaffPayload?.data?.id;
  const employeeId = createdStaffPayload?.data?.employee_id;
  expect(staffId).toBeTruthy();
  expect(employeeId).toBeTruthy();
  const staffDetailResponse = await staffDetailResponsePromise;
  expect(staffDetailResponse.status()).toBeLessThan(300);
  expect(staffDetailResponse.url()).toContain(staffId);
  await expect(page).toHaveURL(new RegExp(`/staff/${staffId}$`));
  await expect(page.getByRole('heading', { name: staffDisplayName })).toBeVisible();
  await expect(page.getByText(employeeId).first()).toBeVisible();
  await expect(page.getByText(staffDepartment.name).first()).toBeVisible();
  await expect(page.getByText(initialPosition).first()).toBeVisible();
  await expect(page.getByText(staffEmail).first()).toBeVisible();

  await page.getByRole('button', { name: /Edit Profile/i }).click();
  await page.getByLabel('Position').fill(updatedPosition);
  const updateStaffResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith(`/api/v2/admin/staff/${staffId}`)
      && response.request().method() === 'PATCH'
  ));
  await page.getByRole('button', { name: /^Save$/ }).click();
  const updateStaffResponse = await updateStaffResponsePromise;
  expect(updateStaffResponse.status()).toBeLessThan(300);
  expect(updateStaffResponse.request().postDataJSON()).toMatchObject({
    department: staffDepartment.name,
    position: updatedPosition,
  });
  await expect(page.getByText(updatedPosition).first()).toBeVisible();

  const auditListResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/api/v2/admin/audit-events')
      && response.request().method() === 'GET';
  });
  await page.goto('/admin/audit-logs');
  const auditListResponse = await auditListResponsePromise;
  expect(auditListResponse.status()).toBeLessThan(300);
  await expect(page.getByRole('heading', { name: /Audit Logs/i })).toBeVisible();

  const auditSearchResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/api/v2/admin/audit-events/search')
      && response.request().method() === 'POST'
      && response.request().postDataJSON()?.search === 'staff';
  });
  await page.getByRole('textbox', { name: 'Search audit logs' }).fill('staff');
  const auditSearchResponse = await auditSearchResponsePromise;
  expect(auditSearchResponse.status()).toBeLessThan(300);
  const auditSearchPayload = await auditSearchResponse.json();
  expect(v2DataList(auditSearchPayload).some((event) => (
    event.resource_id === staffId && /^admin\.staff\./i.test(event.event_type || '')
  ))).toBe(true);
  await expect(page.getByText(/Admin Staff/i).first()).toBeVisible();

  expect(failures).toEqual([]);
});

test('Rust V2 appointment create schedules through the existing appointment UI', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);
  const appointmentId = await createSmokeAppointment(page);
  expect(appointmentId).toBeTruthy();

  expect(failures).toEqual([]);
});

test('Rust V2 appointment detail checks in through the existing appointment UI', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);
  const appointmentId = await createSmokeAppointment(page);
  expect(appointmentId).toBeTruthy();

  await expect(page.getByRole('button', { name: 'Check In' })).toBeVisible();

  const checkInResponse = page.waitForResponse((response) => (
    new URL(response.url()).pathname === `/api/v2/scheduling/appointments/${appointmentId}/arrive` &&
    response.request().method() === 'POST'
  ));

  await page.getByRole('button', { name: 'Check In' }).click();

  const response = await checkInResponse;
  expect(response.status()).toBeLessThan(300);
  await expect(page.getByText('Arrived', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /^Edit$/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cancel Appointment' })).toHaveCount(0);

  expect(failures).toEqual([]);
});

test('Rust V2 appointment detail cancels scheduled appointments through the existing appointment UI', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);
  const appointmentId = await createSmokeAppointment(page);
  expect(appointmentId).toBeTruthy();

  await expect(page.getByRole('button', { name: 'Cancel Appointment' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel Appointment' }).click();
  await page.getByLabel('Cancellation reason').fill('Patient requested cancellation during Rust V2 smoke.');

  const cancelResponse = page.waitForResponse((response) => (
    response.url().includes(`/api/v2/appointments/${appointmentId}/cancel`) &&
    response.request().method() === 'POST'
  ));

  await page.getByRole('button', { name: 'Confirm Cancellation' }).click();

  const response = await cancelResponse;
  expect(response.status()).toBeLessThan(300);
  expect(response.request().postDataJSON()).toEqual({
    reason: 'Patient requested cancellation during Rust V2 smoke.',
  });
  await expect(page.getByText(/^Cancelled$/i)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Check In' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Edit$/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cancel Appointment' })).toHaveCount(0);

  expect(failures).toEqual([]);
});

test('Rust V2 appointment edit reschedules through the existing appointment UI', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);
  const appointmentId = await createSmokeAppointment(page);
  expect(appointmentId).toBeTruthy();

  await page.getByRole('button', { name: /^Edit$/ }).click();
  const editor = page.getByRole('dialog', { name: 'Edit Appointment' });
  await expect(editor).toBeVisible();
  await expect(page).toHaveURL(url => url.pathname === `/appointments/${appointmentId}`);

  const rescheduleSlot = editor.getByRole('button', { name: /[A-Za-z]{3}, [A-Za-z]{3} \d+, \d{1,2}:\d{2} [AP]M - / }).last();
  await rescheduleSlot.click();
  await expect(rescheduleSlot).toHaveAttribute('aria-pressed', 'true');

  const updateResponse = page.waitForResponse((response) => (
    response.url().includes(`/api/v2/appointments/${appointmentId}`) &&
    response.request().method() === 'PATCH'
  ));

  await editor.getByRole('button', { name: 'Save Changes' }).click();

  const response = await updateResponse;
  await expect(editor).toBeHidden();
  expect(response.status()).toBeLessThan(300);
  await expect(page).toHaveURL(new RegExp(`/appointments/${appointmentId}$`));
  await expect(page.getByText(/^Booked$/i).first()).toBeVisible();

  expect(failures).toEqual([]);
});

test('Rust V2 practitioner availability opens as a read-only scheduling surface', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);
  await page.goto('/practitioner-availability');

  await expectWorkspace(page, '/practitioner-availability', 'Practitioner Availability');
  await expect(page.getByText(/This calendar is read-only/i)).toBeVisible();
  await expect(page.getByText(/Rust V2/i)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /new rule/i })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /block time/i })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /create rule/i })).toHaveCount(0);

  expect(failures).toEqual([]);
});

test('Rust V2 clinic waiting room calls a checked-in visit through the existing queue UI', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);
  const patientName = uniquePatientName('Waiting');
  const appointmentId = await createSmokeAppointment(page, {
    firstName: 'Playwright',
    lastName: patientName.replace('Playwright ', ''),
  });
  expect(appointmentId).toBeTruthy();

  const checkInResponse = page.waitForResponse((response) => (
    new URL(response.url()).pathname === `/api/v2/scheduling/appointments/${appointmentId}/arrive` &&
    response.request().method() === 'POST'
  ));

  await page.getByRole('button', { name: 'Check In' }).click();

  const visitResponse = await checkInResponse;
  expect(visitResponse.status()).toBeLessThan(300);
  const visitPayload = await visitResponse.json();
  const visitId = visitPayload?.data?.id;
  const clinicId = visitPayload?.data?.clinic_id;
  expect(visitId).toBeTruthy();
  expect(clinicId).toBeTruthy();

  await page.goto(`/clinics/${clinicId}/waiting-room`);
  await expect(page.getByRole('heading', { name: /Waiting Room/i })).toBeVisible();

  const waitingCard = page.getByRole('article', { name: patientName, exact: true });
  await expect(waitingCard).toBeVisible();

  const callResponse = page.waitForResponse((response) => (
    response.url().includes(`/api/v2/visits/${visitId}/call`) &&
    response.request().method() === 'POST'
  ));

  await waitingCard.getByRole('button', { name: 'Room Patient' }).click();

  const response = await callResponse;
  expect(response.status()).toBeLessThan(300);

  const { data: called } = await response.json();
  expect(called).toMatchObject({ id: visitId, status: 'called' });
  await expect(waitingCard.getByRole('button', { name: 'Start Consultation' })).toBeVisible();

  expect(failures).toEqual([]);
});

test('Rust V2 triage assesses a checked-in visit through the existing triage UI', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);
  const patientName = uniquePatientName('Triage');
  const appointmentId = await createSmokeAppointment(page, {
    firstName: 'Playwright',
    lastName: patientName.replace('Playwright ', ''),
  });
  expect(appointmentId).toBeTruthy();

  const checkInResponse = page.waitForResponse((response) => (
    new URL(response.url()).pathname === `/api/v2/scheduling/appointments/${appointmentId}/arrive` &&
    response.request().method() === 'POST'
  ));

  await page.getByRole('button', { name: 'Check In' }).click();

  const visitResponse = await checkInResponse;
  expect(visitResponse.status()).toBeLessThan(300);
  const visitPayload = await visitResponse.json();
  const visitId = visitPayload?.data?.id;
  expect(visitId).toBeTruthy();

  const triagePayload = await postV2FromBrowser(page, '/api/v2/triage', {
    visit_id: visitId,
    acuity: 'urgent',
  });
  const triageId = triagePayload?.data?.id;
  expect(triageId).toBeTruthy();

  await page.goto('/triage');
  await expect(page.getByRole('heading', { name: 'Triage Queue' })).toBeVisible();
  const triageRow = page.getByRole('grid', { name: 'Triage queue' }).getByRole('row')
    .filter({ has: page.getByRole('link', { name: patientName, exact: true }) });
  await triageRow.getByRole('button', { name: 'Assess' }).click();
  const assessmentDialog = page.getByRole('dialog', { name: 'Triage Assessment' });
  await assessmentDialog.getByText('Emergency').click();
  await assessmentDialog.getByLabel('Triage Notes').fill('Browser smoke assessment notes.');

  const assessmentResponse = page.waitForResponse((response) => (
    response.url().includes(`/api/v2/triage/${triageId}/assessment`) &&
    response.request().method() === 'POST'
  ));

  await assessmentDialog.getByRole('button', { name: 'Save Assessment' }).click();

  const response = await assessmentResponse;
  expect(response.status()).toBeLessThan(300);
  expect(response.request().postDataJSON()).toMatchObject({ acuity: 'emergency', notes: 'Browser smoke assessment notes.' });
  await expect(triageRow).toHaveCount(0);
  await page.getByRole('radiogroup', { name: 'Triage status' }).getByRole('radio', { name: 'Completed' }).click();
  await expect(triageRow.getByRole('gridcell', { name: 'completed', exact: true })).toBeVisible();
  await expect(triageRow.getByRole('gridcell', { name: 'emergency', exact: true })).toBeVisible();
  await expect(triageRow.getByRole('button', { name: 'Clinic handoff' })).toBeVisible();

  expect(failures).toEqual([]);
});

test('Rust V2 encounters create, detail, edit, workspace, and cancel through the existing UI', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);
  const patientName = uniquePatientName('Encounter');
  const patientId = await createSmokePatient(page, {
    firstName: 'Playwright',
    lastName: patientName.replace('Playwright ', ''),
  });
  expect(patientId).toBeTruthy();

  await page.goto('/encounters/new');
  await expect(page.getByRole('heading', { name: 'New Encounter' })).toBeVisible();

  await page.getByPlaceholder('Search for a patient...').fill(patientName);
  await expect(page.getByText(patientName)).toBeVisible();
  await page.getByText(patientName).click();

  const createResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith('/api/v2/encounters') &&
    response.request().method() === 'POST'
  ));

  await page.getByRole('button', { name: 'Create Encounter' }).click();

  const createResponse = await createResponsePromise;
  expect(createResponse.status()).toBeLessThan(300);
  const createPayload = await createResponse.json();
  const encounterId = createPayload?.data?.id;
  expect(encounterId).toBeTruthy();

  await expect(page).toHaveURL(encounterDetailRoutePattern);
  await expect(page.getByRole('heading', { name: 'Outpatient Visit' })).toBeVisible();
  await expect(page.getByRole('link', { name: patientName, exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Edit Encounter' }).click();
  await expect(page).toHaveURL(new RegExp(`/encounters/${encounterId}/edit$`));
  await expect(page.getByRole('heading', { name: 'Edit Encounter' })).toBeVisible();

  await page.getByRole('combobox').filter({ hasText: /Outpatient/i }).click();
  await page.getByRole('option', { name: 'Emergency' }).click();

  const updateResponsePromise = page.waitForResponse((response) => (
    response.url().includes(`/api/v2/encounters/${encounterId}`) &&
    response.request().method() === 'PATCH'
  ));

  await page.getByRole('button', { name: 'Update Encounter' }).click();

  const updateResponse = await updateResponsePromise;
  expect(updateResponse.status()).toBeLessThan(300);
  await expect(page).toHaveURL(new RegExp(`/encounters/${encounterId}$`));
  await expect(page.getByRole('heading', { name: 'Emergency Visit' })).toBeVisible();

  await page.goto(`/encounters/${encounterId}/workspace`);
  await expectWorkspace(page, `/patients/${patientId}/chronicle`, patientName);
  await expect(page).toHaveURL(url => url.pathname === `/patients/${patientId}/chronicle` && url.searchParams.get('visit') === encounterId);

  await page.goto(`/encounters/${encounterId}`);
  await page.getByRole('button', { name: /^Cancel$/ }).click();
  await expect(page.getByRole('heading', { name: 'Cancel Encounter' })).toBeVisible();

  const cancelResponsePromise = page.waitForResponse((response) => (
    response.url().includes(`/api/v2/encounters/${encounterId}/cancel`) &&
    response.request().method() === 'POST'
  ));

  await page.getByRole('button', { name: 'Cancel Encounter' }).click();

  const cancelResponse = await cancelResponsePromise;
  expect(cancelResponse.status()).toBeLessThan(300);
  await expect(page.getByText(/^Cancelled$/i)).toBeVisible();

  expect(failures).toEqual([]);
});

test('Rust V2 wards list, detail, section setup, and reports use the existing UI', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);
  await page.goto('/wards');
  await expect(page.getByRole('heading', { name: 'Ward Management' })).toBeVisible();
  await expect(page.getByText('Total Beds')).toBeVisible();

  const seededWardRow = page
    .getByRole('row')
    .filter({ hasText: 'Active' })
    .first();
  await expect(seededWardRow).toBeVisible();
  await seededWardRow.click();
  await expect(page).toHaveURL(/\/wards\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('tab', { name: 'Ward Overview' })).toBeVisible();
  await expect(page.getByText('Total Beds')).toBeVisible();

  const wardName = `Playwright Ward ${Date.now()}`;
  await page.goto('/wards/new');
  await expect(page.getByRole('heading', { name: 'Create New Ward' })).toBeVisible();
  await page.getByLabel('Ward Name').fill(wardName);
  await page.getByLabel('Total Beds').fill('1');
  await page.getByLabel(/Base Rate Per Night/i).fill('100');

  const createWardResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith('/api/v2/wards') &&
    response.request().method() === 'POST'
  ));

  await page.getByRole('button', { name: 'Create Ward' }).click();

  const createWardResponse = await createWardResponsePromise;
  expect(createWardResponse.status()).toBeLessThan(300);
  const createWardPayload = await createWardResponse.json();
  const wardId = createWardPayload?.data?.id;
  expect(wardId).toBeTruthy();

  await expect(page).toHaveURL(/\/wards$/);
  await page.getByPlaceholder('Search wards...').fill(wardName);
  const createdWardRow = page.getByRole('row').filter({ hasText: wardName }).first();
  await expect(createdWardRow).toBeVisible();
  await createdWardRow.click();
  await expect(page).toHaveURL(new RegExp(`/wards/${wardId}$`));
  await expect(page.getByRole('heading', { name: wardName })).toBeVisible();

  await page.getByRole('tab', { name: 'Manage Sections' }).click();
  await expect(page.getByRole('heading', { name: 'Ward Sections' })).toBeVisible();

  const sectionName = `Recovery Bay ${Date.now()}`;
  await page.getByRole('button', { name: 'Create Section' }).first().click();
  const sectionDialog = page.getByRole('dialog', { name: 'Create Section' });
  await expect(sectionDialog).toBeVisible();
  await sectionDialog.getByLabel(/Section Name/i).fill(sectionName);

  const createSectionResponsePromise = page.waitForResponse((response) => (
    response.url().includes(`/api/v2/wards/${wardId}/sections`) &&
    response.request().method() === 'POST'
  ));

  await sectionDialog.getByRole('button', { name: 'Create Section' }).click();

  const createSectionResponse = await createSectionResponsePromise;
  expect(createSectionResponse.status()).toBeLessThan(300);
  await expect(page.getByText(sectionName)).toBeVisible();

  await page.goto('/wards/reports');
  await expect(page.getByRole('heading', { name: /Ward Occupancy Reports/i })).toBeVisible();
  const reports = page.getByRole('region', { name: 'Report controls' });
  await expect(reports.getByRole('combobox', { name: 'Ward' })).toBeVisible();
  await expect(reports.getByRole('button', { name: 'Export Report' })).toBeVisible();

  expect(failures).toEqual([]);
});

test('Rust V2 Ward board patient scope loads through the existing UI', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);

  const patientName = uniquePatientName('Board');
  const patientId = await createSmokePatient(page, {
    firstName: 'Playwright',
    lastName: patientName.replace('Playwright ', ''),
  });
  expect(patientId).toBeTruthy();

  const wardSuffix = Date.now().toString(36).toUpperCase();
  const wardPayload = await postV2FromBrowser(page, '/api/v2/wards', {
    code: `PWB-${wardSuffix}`,
    name: `Playwright Board Ward ${wardSuffix}`,
  });
  const wardId = wardPayload?.data?.id;
  expect(wardId).toBeTruthy();

  const admissionPayload = await postV2FromBrowser(page, '/api/v2/admissions', {
    patient_id: patientId,
    ward_id: wardId,
    bed_id: null,
  });
  expect(admissionPayload?.data?.admission_id).toBeTruthy();

  const boardResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/v2/wards/board/search'
      && response.request().method() === 'POST'
      && response.request().postDataJSON()?.patient_id === patientId;
  });

  await page.goto(`/wards/${wardId}/board?patient=${patientId}`);

  const boardResponse = await boardResponsePromise;
  expect(boardResponse.status()).toBeLessThan(300);
  expect(boardResponse.request().postDataJSON()).toMatchObject({ ward_id: wardId });
  expect(new URL(boardResponse.url()).search).toBe('');
  expect(v2DataList(await boardResponse.json()).map((patient) => patient.patient_id)).toEqual([patientId]);
  await expect(page.getByRole('heading', { name: wardPayload.data.name, exact: true })).toBeVisible();
  await expect(page.getByRole('row', { name: `Open ward-board details for ${patientName}`, exact: true })).toBeVisible();

  expect(failures).toEqual([]);
});

test('Rust V2 admission and discharge queues complete the inpatient movement flow', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);

  const patientName = uniquePatientName('Admission');
  const patientId = await createSmokePatient(page, {
    firstName: 'Playwright',
    lastName: patientName.replace('Playwright ', ''),
  });
  expect(patientId).toBeTruthy();

  const suffix = Date.now().toString(36).toUpperCase();
  const wardPayload = await postV2FromBrowser(page, '/api/v2/wards', {
    code: `PWA-${suffix}`,
    name: `Playwright Admission Ward ${suffix}`,
  });
  const wardId = wardPayload?.data?.id;
  expect(wardId).toBeTruthy();

  const bedPayload = await postV2FromBrowser(page, `/api/v2/wards/${wardId}/beds`, {
    section_id: null,
    bed_code: `A-${suffix}`,
  });
  expect(bedPayload?.data?.id).toBeTruthy();

  const admissionCasePayload = await postV2FromBrowser(page, '/api/v2/admissions/cases', {
    patient_id: patientId,
    ward_id: wardId,
  });
  const admissionCaseId = admissionCasePayload?.data?.id;
  expect(admissionCaseId).toBeTruthy();

  await page.goto('/admissions/requests');
  await expect(page.getByRole('heading', { name: 'Admission Requests' })).toBeVisible();
  await expect(page.getByText(patientName).first()).toBeVisible();

  await page.goto(`/admissions/cases/${admissionCaseId}`);
  await expect(page.getByRole('heading', { name: patientName })).toBeVisible();

  const activateResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith(`/api/v2/admissions/cases/${admissionCaseId}/activate`) &&
    response.request().method() === 'POST'
  ));

  await page.getByRole('button', { name: 'Activate Admission' }).click();

  const activateResponse = await activateResponsePromise;
  expect(activateResponse.status()).toBeLessThan(300);

  await expect(page.getByRole('button', { name: 'Active Stay' })).toBeVisible();
  await page.getByRole('button', { name: 'Active Stay' }).click();
  await expect(page).toHaveURL(new RegExp(`/admissions/${admissionCaseId}$`));
  await expect(page.getByRole('heading', { name: patientName })).toBeVisible();

  const requestDischargeResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith('/api/v2/discharges') &&
    response.request().method() === 'POST'
  ));

  await page.getByRole('button', { name: 'Request Discharge' }).click();

  const requestDischargeResponse = await requestDischargeResponsePromise;
  expect(requestDischargeResponse.status()).toBeLessThan(300);
  const requestDischargePayload = await requestDischargeResponse.json();
  const dischargeId = requestDischargePayload?.data?.id;
  expect(dischargeId).toBeTruthy();

  await expectWorkspace(page, `/wards/${wardId}/board`, wardPayload.data.name);
  await expect(page).toHaveURL(url => url.searchParams.get('view') === 'discharge'
    && url.searchParams.get('case') === dischargeId && !url.searchParams.has('patient'));
  await expect(page.getByText(patientName).first()).toBeVisible();

  const dischargeSummaryPayload = await postV2FromBrowser(
    page,
    `/api/v2/patients/${patientId}/clinical/notes`,
    {
      note_type: 'discharge_summary',
      title: `Discharge summary ${suffix}`,
      body: 'Patient clinically stable for discharge.',
    },
  );
  expect(dischargeSummaryPayload?.data?.note_type).toBe('discharge_summary');
  expect(dischargeSummaryPayload?.data?.id).toBeTruthy();

  const postedSummaryPayload = await postV2FromBrowser(
    page,
    `/api/v2/clinical/notes/${dischargeSummaryPayload.data.id}/versions`,
    {
      body: 'Posted discharge summary: patient clinically stable for discharge.',
    },
  );
  expect(postedSummaryPayload?.data?.version).toBe(2);

  const nursingReleasePayload = await postV2FromBrowser(
    page,
    `/api/v2/discharges/${dischargeId}/nursing-release`,
    {
      expected_ward_id: wardId,
      education: 'Medication, wound care, and red flags reviewed with patient.',
      instructions: 'Return immediately if symptoms worsen.',
    },
  );
  expect(nursingReleasePayload?.data?.id).toBe(dischargeId);

  await page.goto(`/admissions/${admissionCaseId}`);
  await expectWorkspace(page, `/admissions/${admissionCaseId}`, patientName);
  await page.getByRole('button', { name: 'Review final discharge' }).click();
  const review = page.getByRole('alertdialog', { name: 'Finalize this discharge' });
  const completeDischargeResponsePromise = page.waitForResponse(response => (
    new URL(response.url()).pathname === `/api/v2/discharges/${dischargeId}/complete`
    && response.request().method() === 'POST'
  ));
  await review.getByRole('button', { name: 'Finalize discharge' }).click();
  const completeDischargeResponse = await completeDischargeResponsePromise;
  expect(completeDischargeResponse.status()).toBeLessThan(300);

  expect(failures).toEqual([]);
});

test('Rust V2 ward tasks and Chronicle handover use generated nursing contracts', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);

  const patientName = uniquePatientName('Nursing');
  const patientId = await createSmokePatient(page, {
    firstName: 'Playwright',
    lastName: patientName.replace('Playwright ', ''),
  });
  expect(patientId).toBeTruthy();

  const suffix = Date.now().toString(36).toUpperCase();
  const wardPayload = await postV2FromBrowser(page, '/api/v2/wards', {
    code: `PWN-${suffix}`,
    name: `Playwright Nursing Ward ${suffix}`,
  });
  const wardId = wardPayload?.data?.id;
  expect(wardId).toBeTruthy();

  const bedPayload = await postV2FromBrowser(page, `/api/v2/wards/${wardId}/beds`, {
    section_id: null,
    bed_code: `N-${suffix}`,
  });
  expect(bedPayload?.data?.id).toBeTruthy();

  const admissionCasePayload = await postV2FromBrowser(page, '/api/v2/admissions/cases', {
    patient_id: patientId,
    ward_id: wardId,
  });
  const admissionCaseId = admissionCasePayload?.data?.id;
  expect(admissionCaseId).toBeTruthy();

  const activatePayload = await postV2FromBrowser(page, `/api/v2/admissions/cases/${admissionCaseId}/activate`, {});
  expect(activatePayload?.data?.status).toBe('admitted');

  const taskPayload = await postV2FromBrowser(page, '/api/v2/nursing/tasks', {
    admission_case_id: admissionCaseId,
    task_type: 'observation',
    due_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    assigned_to_user_id: null,
  });
  const taskId = taskPayload?.data?.id;
  expect(taskId).toBeTruthy();

  await page.goto(`/wards/${wardId}/board`);
  await expectWorkspace(page, `/wards/${wardId}/board`, wardPayload.data.name);
  const row = page.getByRole('row', { name: `Open ward-board details for ${patientName}`, exact: true });
  await row.click();
  const tasks = page.getByRole('table', { name: 'Nursing tasks' });
  await expect(tasks).toBeVisible();

  const completeTaskResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith(`/api/v2/nursing/tasks/${taskId}/complete`) &&
    response.request().method() === 'POST'
  ));

  await tasks.getByRole('button', { name: 'Complete', exact: true }).click();

  const completeTaskResponse = await completeTaskResponsePromise;
  expect(completeTaskResponse.status()).toBeLessThan(300);

  await page.getByRole('dialog', { name: patientName }).getByRole('button', { name: 'Close', exact: true }).click();
  await row.getByRole('link', { name: `Open Chronicle for ${patientName}` }).click();
  await expectWorkspace(page, `/patients/${patientId}/chronicle`, patientName);
  await page.getByRole('button', { name: 'More actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Patient handover' }).click();
  await page.getByRole('button', { name: 'Record handover' }).click();
  await page.getByLabel('Shift', { exact: true }).selectOption('night');
  await page.getByLabel('Current condition (required)').fill('Stable for nursing handover.');
  await page.getByLabel('Pending tasks for the next shift (optional)').fill('Routine observations next shift.');
  await page.getByRole('button', { name: 'Review handover change' }).click();
  await page.getByLabel('I confirmed this patient and admission and reviewed every field.').check();

  const handoffResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith('/api/v2/nursing/patient-handovers') &&
    response.request().method() === 'POST'
  ));
  await page.getByRole('button', { name: 'Save reviewed handover' }).click();

  const handoffResponse = await handoffResponsePromise;
  expect(handoffResponse.status()).toBeLessThan(300);

  expect(failures).toEqual([]);
});

test('Rust V2 reviewed note template and encounter note retain the selected revision', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    if (response.url().includes('/api/v2/') && response.status() >= 500) {
      failures.push(`API response ${response.status()}`);
    }
  });

  await signInAsAdmin(page);

  const suffix = Date.now().toString(36).toUpperCase();
  const templateTitle = `AAA Playwright SOAP ${suffix}`;
  const patientName = uniquePatientName('Notes');
  const patient = await postV2FromBrowser(page, '/api/v2/patients', {
    first_name: 'Playwright',
    last_name: patientName.replace('Playwright ', ''),
    date_of_birth: '1993-07-21',
    sex: 'female',
  });
  const patientId = patient.data.id;
  const { data: encounter } = await postV2FromBrowser(page, '/api/v2/encounters', {
    patient_id: patientId,
    visit_id: null,
    encounter_type: 'outpatient',
  });

  await page.goto('/clinical-notes/templates');
  await expect(page.getByRole('heading', { name: 'Clinical note templates' })).toBeVisible();
  await page.getByRole('button', { name: 'Create note template' }).click();
  const editor = page.getByRole('dialog', { name: 'Create note template' });
  await editor.getByLabel('Template title').fill(templateTitle);
  await editor.getByRole('combobox', { name: 'Note type' }).click();
  await page.getByRole('option', { name: 'Doctor note' }).click();
  await editor.getByRole('button', { name: 'Add note section' }).click();
  await editor.getByRole('button', { name: 'Add note section' }).click();
  const sections = ['Subjective', 'Assessment', 'Plan'];
  const starters = ['Record symptoms.', 'Record the working assessment.', 'Record follow-up.'];
  for (const [index, section] of sections.entries()) {
    await editor.getByLabel(`Section ${index + 1} name`).fill(section);
    await editor.getByLabel('Starter text', { exact: true }).nth(index).fill(starters[index]);
  }
  await editor.getByRole('button', { name: 'Review template before saving' }).click();
  await editor.getByRole('checkbox', { name: 'I reviewed the complete template content and availability.' }).check();

  const createTemplateResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith('/api/v2/clinical/note-templates/record') &&
    response.request().method() === 'POST'
  ));
  await editor.getByRole('button', { name: 'Save reviewed template' }).click();

  const createTemplateResponse = await createTemplateResponsePromise;
  expect(createTemplateResponse.ok()).toBe(true);
  const { data: templateReceipt } = await createTemplateResponse.json();
  expect(templateReceipt).toMatchObject({
    client_request_id: createTemplateResponse.request().postDataJSON().client_request_id,
    action: 'created',
    template: { title: templateTitle, note_type: 'doctor_note', is_active: true, version: 1 },
  });
  const revisionId = templateReceipt.template.current_revision_id;
  await expect(editor.getByText(/Template revision saved/)).toBeVisible();
  await editor.getByRole('button', { name: 'Close', exact: true }).last().click();

  await page.getByLabel('Search template titles').fill(templateTitle);
  await page.getByRole('button', { name: 'Search templates' }).click();
  await page.getByRole('button', { name: new RegExp(`${templateTitle}.*Revision 1`) }).click();
  await page.getByRole('tab', { name: 'Revision history' }).click();
  const versionResponsePromise = page.waitForResponse((response) => response.url().endsWith(
    `/api/v2/clinical/note-templates/${templateReceipt.template.id}/versions/${revisionId}`,
  ));
  await page.getByRole('button', { name: new RegExp(`Revision 1 · ${templateTitle}`) }).click();
  const versionResponse = await versionResponsePromise;
  expect(versionResponse.ok()).toBe(true);
  expect((await versionResponse.json()).data.body_template).toBe(templateReceipt.template.body_template);

  await page.goto(`/encounters/${encounter.id}/clinical-notes`);
  await expect(page).toHaveURL((url) => url.pathname === `/patients/${patientId}/chronicle`);
  const noteEditor = page.getByRole('dialog', { name: 'New clinical note' });
  await noteEditor.getByRole('button', { name: 'Choose a template' }).click();
  await noteEditor.getByLabel('Find a template').fill(templateTitle);
  await noteEditor.getByRole('button', { name: 'Search templates' }).click();
  await noteEditor.getByRole('button', { name: new RegExp(`${templateTitle}.*Revision 1`) }).click();
  await noteEditor.getByRole('button', { name: 'Use this template revision' }).click();
  await expect(noteEditor.getByRole('textbox', { name: 'Note', exact: true })).toHaveValue('');
  await noteEditor.getByRole('button', { name: 'Generate patient-aware preview' }).click();
  await noteEditor.getByRole('checkbox', { name: /I reviewed this patient and the generated text/ }).check();
  await noteEditor.getByRole('button', { name: 'Apply reviewed preview to local draft' }).click();

  const originalBody = {
    subjective: 'Synthetic symptom observation.',
    assessment: 'Synthetic working assessment.',
    plan: 'Synthetic follow-up plan.',
  };
  for (const [index, section] of sections.entries()) {
    const field = noteEditor.getByRole('textbox', { name: section, exact: true });
    await expect(field).toHaveValue(starters[index]);
    await field.fill(originalBody[section.toLowerCase()]);
  }
  await noteEditor.getByRole('button', { name: 'Review note before saving' }).click();
  await noteEditor.getByRole('checkbox', { name: 'I confirmed this patient and reviewed the complete note.' }).check();

  const createNoteResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith(`/api/v2/patients/${patientId}/clinical/notes/record`) &&
    response.request().method() === 'POST'
  ));
  await noteEditor.getByRole('button', { name: 'Save reviewed note' }).click();

  const createNoteResponse = await createNoteResponsePromise;
  expect(createNoteResponse.ok()).toBe(true);
  const noteRequestBody = createNoteResponse.request().postDataJSON();
  expect(noteRequestBody).toMatchObject({
    encounter_id: encounter.id,
    template_revision_id: revisionId,
    note_type: 'doctor_note',
    title: templateTitle,
  });
  expect(JSON.parse(noteRequestBody.body)).toEqual(originalBody);

  const { data: receipt } = await createNoteResponse.json();
  const note = receipt.note;
  expect(receipt).toMatchObject({ client_request_id: noteRequestBody.client_request_id, action: 'recorded' });
  expect(note).toMatchObject({ version: 1, template_revision: { id: revisionId } });
  await expect(noteEditor.getByText(/Note saved/)).toBeVisible();
  await noteEditor.getByRole('button', { name: 'Return to Chronicle' }).click();

  const { data: amendment } = await postV2FromBrowser(page, `/api/v2/clinical/notes/${note.id}/amendments`, {
    client_request_id: randomUUID(),
    expected_version: 1,
    reason: 'Synthetic follow-up amendment.',
    body: JSON.stringify({ ...originalBody, plan: 'Synthetic amended follow-up.' }),
  });
  expect(amendment).toMatchObject({ action: 'amended', note: { id: note.id, version: 2, template_revision: { id: revisionId } } });

  expect(failures).toEqual([]);
});

test('Rust V2 patient Chronicle fails closed without patient-specific access', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);

  const patientName = uniquePatientName('Chronicle');
  const patientPayload = await postV2FromBrowser(page, '/api/v2/patients', {
    first_name: 'Playwright',
    last_name: patientName.replace('Playwright ', ''),
    date_of_birth: '1989-08-18',
    sex: 'female',
  });
  const patientId = patientPayload?.data?.id;
  expect(patientId).toBeTruthy();

  const chroniclePath = `/patients/${patientId}/chronicle`;
  const openChronicle = async () => {
    const [response] = await Promise.all([
      page.waitForResponse((result) => (
        new URL(result.url()).pathname === `/api/v2${chroniclePath}` && result.request().method() === 'GET'
      )),
      page.goto(chroniclePath),
    ]);
    return response;
  };
  expect((await openChronicle()).status()).toBe(403);
  await expect(page.getByRole('heading', { name: 'Chart access restricted' })).toBeVisible();
  await expect(page.getByRole('heading', { name: patientName, exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Request Break-Glass Access' }).click();
  const emergencyReview = page.getByRole('dialog', { name: 'Emergency clinical access' });
  await expect(emergencyReview).toBeVisible();
  await expect(emergencyReview.getByText(patientName, { exact: true })).toHaveCount(0);
  await expect(emergencyReview.getByLabel('Current password')).toBeVisible();
  await emergencyReview.getByRole('button', { name: 'Cancel' }).click();

  const breakGlassAttempt = await postV2FromBrowserRaw(page, `/api/v2/patients/${patientId}/break-glass`, {
    category: 'urgent_clinical_continuity',
  });
  expect(breakGlassAttempt.status).toBeLessThan(300);
  expect(breakGlassAttempt.payload?.data?.patient_id).toBe(patientId);

  expect((await openChronicle()).ok()).toBe(true);
  await expect(page.getByRole('heading', { name: patientName })).toBeVisible();

  const endGrantPayload = await postV2FromBrowser(page, `/api/v2/patients/${patientId}/break-glass/end`, {});
  expect(endGrantPayload?.data?.ended_count).toBeGreaterThanOrEqual(1);
  expect((await openChronicle()).status()).toBe(403);
  await expect(page.getByRole('heading', { name: 'Chart access restricted' })).toBeVisible();

  expect(failures).toEqual([]);
});

test('Rust V2 laboratory catalog order result workflow uses real specimen ids', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);

  const catalogPayload = await getV2FromBrowser(page, '/api/v2/laboratory/test-catalog');
  const labTest = catalogPayload?.data?.find((item) => item.code === 'FBC') || catalogPayload?.data?.[0];
  expect(labTest?.id).toBeTruthy();
  expect(labTest?.name).toBeTruthy();

  await page.goto('/laboratory/catalog');
  await expect(page.getByRole('heading', { name: 'Lab Catalog' })).toBeVisible();
  await expect(page.getByText(labTest.name).first()).toBeVisible();

  const patientName = uniquePatientName('Lab');
  const patientId = await createSmokePatient(page, {
    firstName: 'Playwright',
    lastName: patientName.replace('Playwright ', ''),
  });
  expect(patientId).toBeTruthy();

  await page.goto(`/patients/${patientId}`);
  await expectWorkspace(page, `/patients/${patientId}/chronicle`, patientName);
  await page.getByRole('button', { name: 'Order Labs' }).first().click();
  await expect(page.getByRole('heading', { name: 'Order Labs' })).toBeVisible();
  await page.getByLabel('Search tests and panels').fill(labTest.name);
  await page.getByRole('checkbox', { name: new RegExp(labTest.name, 'i') }).first().click();
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByLabel(/Clinical Indication/i).fill('Playwright Rust V2 laboratory smoke order');
  await page.getByRole('button', { name: 'Next' }).click();

  const createOrderResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith('/api/v2/laboratory/orders') &&
    response.request().method() === 'POST'
  ));
  const submitOrderResponsePromise = page.waitForResponse((response) => (
    response.url().includes('/api/v2/laboratory/orders/') &&
    response.url().endsWith('/submit') &&
    response.request().method() === 'POST'
  ));

  await page.getByRole('button', { name: 'Submit Order' }).click();

  const createOrderResponse = await createOrderResponsePromise;
  expect(createOrderResponse.status()).toBeLessThan(300);
  const createOrderPayload = await createOrderResponse.json();
  const orderId = createOrderPayload?.data?.id;
  const orderNumber = createOrderPayload?.data?.order_number || orderId;
  expect(orderId).toBeTruthy();
  expect(createOrderResponse.request().postDataJSON()).toEqual(expect.objectContaining({
    patient_id: patientId,
    test_ids: [labTest.id],
    priority: 'routine',
  }));

  const submitOrderResponse = await submitOrderResponsePromise;
  expect(submitOrderResponse.status()).toBeLessThan(300);

  await page.goto('/laboratory/orders');
  await expect(page.getByRole('heading', { name: 'Lab Orders' })).toBeVisible();
  await expect(page.getByText(orderNumber).first()).toBeVisible();

  await page.goto('/laboratory/dashboard');
  await expectWorkspace(page, '/laboratory/dashboard', 'Laboratory Worklist');
  const orderedArticle = page.locator('article').filter({ hasText: orderNumber }).first();
  await expect(orderedArticle).toBeVisible();
  await orderedArticle.getByRole('button', { name: 'Collect Specimen' }).click();
  await expect(page.getByRole('heading', { name: 'Collect Specimen' })).toBeVisible();
  await page.getByRole('combobox').filter({ hasText: /Select specimen type/i }).click();
  await page.getByRole('option', { name: 'Blood' }).click();
  await page.getByRole('combobox').filter({ hasText: /Select container type/i }).click();
  await page.getByRole('option', { name: /Red Top/i }).click();

  const createSpecimenResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith('/api/v2/laboratory/specimens') &&
    response.request().method() === 'POST'
  ));
  const collectOrderResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith(`/api/v2/laboratory/orders/${orderId}/collect`) &&
    response.request().method() === 'POST'
  ));

  await page.getByRole('dialog').getByRole('button', { name: 'Collect Specimen' }).click();

  const createSpecimenResponse = await createSpecimenResponsePromise;
  expect(createSpecimenResponse.status()).toBeLessThan(300);
  const createSpecimenPayload = await createSpecimenResponse.json();
  const specimenId = createSpecimenPayload?.data?.id;
  expect(specimenId).toBeTruthy();
  expect(createSpecimenResponse.request().postDataJSON()).toEqual(expect.objectContaining({
    order_id: orderId,
    specimen_type: 'blood',
  }));

  const collectOrderResponse = await collectOrderResponsePromise;
  expect(collectOrderResponse.status()).toBeLessThan(300);
  const collectOrderPayload = await collectOrderResponse.json();
  expect(collectOrderPayload?.data?.specimens?.[0]?.id).toBe(specimenId);

  await page.getByRole('tab', { name: /Collected/ }).click();
  const collectedArticle = page.locator('article').filter({ hasText: orderNumber }).first();
  await expect(collectedArticle).toBeVisible();

  await collectedArticle.getByRole('button', { name: 'Receive specimen' }).click();
  const receipt = page.getByRole('dialog', { name: 'Receive specimen' });
  const [received] = await Promise.all([
    page.waitForResponse(response => (
      new URL(response.url()).pathname === `/api/v2/laboratory/specimens/${specimenId}/receive` &&
      response.request().method() === 'POST'
    )),
    receipt.getByRole('button', { name: 'Receive specimen' }).click(),
  ]);
  expect(received.ok()).toBe(true);
  const { data: specimen } = await received.json();
  expect(specimen.id).toBe(specimenId);
  expect(specimen.status).toBe('received');
  await expect(receipt).toBeHidden();

  // Receipt leaves the order in Collected until results are entered.
  await collectedArticle.getByRole('button', { name: 'Enter Results' }).click();
  await expect(page.getByRole('heading', { name: 'Enter Lab Results' })).toBeVisible();
  await page.getByLabel(new RegExp(`Result value for ${labTest.name}`, 'i')).fill('12.4');

  const bulkCreateResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith('/api/v2/laboratory/results/bulk') &&
    response.request().method() === 'POST'
  ));

  await page.getByRole('button', { name: /Save 1 Result/i }).click();

  const bulkCreateResponse = await bulkCreateResponsePromise;
  expect(bulkCreateResponse.status()).toBeLessThan(300);
  expect(bulkCreateResponse.request().postDataJSON()).toEqual(expect.objectContaining({
    order_id: orderId,
    specimen_id: specimenId,
  }));

  await page.goto('/laboratory/results');
  await expect(page.getByRole('heading', { name: 'Lab Results' })).toBeVisible();
  await expect(page.getByText(orderNumber).first()).toBeVisible();

  await page.goto('/laboratory/dashboard');
  await page.getByRole('tab', { name: /Pending Verification/ }).click();
  const verificationArticle = page.locator('article').filter({ hasText: orderNumber }).first();
  await expect(verificationArticle).toBeVisible();

  const bulkVerifyResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith('/api/v2/laboratory/results/bulk-verify') &&
    response.request().method() === 'POST'
  ));

  await verificationArticle.getByRole('button', { name: 'Verify All' }).click();

  const bulkVerifyResponse = await bulkVerifyResponsePromise;
  expect(bulkVerifyResponse.status()).toBeLessThan(300);
  expect(bulkVerifyResponse.request().postDataJSON()).toEqual(expect.objectContaining({
    order_id: orderId,
  }));

  expect(failures).toEqual([]);
});

test('Rust V2 inventory stock procurement and controlled workflows use generated endpoints', async ({ page }) => {
  const failures = [];

  page.on('pageerror', (error) => {
    failures.push(`pageerror: ${error.name}`);
  });

  page.on('response', (response) => {
    const url = response.url();
    if (url.includes('/api/v2/') && response.status() >= 500) {
      failures.push(`V2 request failed with ${response.status()}`);
    }
  });

  await signInAsAdmin(page);

  const itemsPayload = await getV2FromBrowser(page, '/api/v2/inventory/items?limit=100');
  const locationsPayload = await getV2FromBrowser(page, '/api/v2/inventory/storage-locations?limit=100');
  const suppliersPayload = await getV2FromBrowser(page, '/api/v2/inventory/suppliers?limit=100');

  const inventoryItems = v2DataList(itemsPayload);
  const locations = v2DataList(locationsPayload);
  const suppliers = v2DataList(suppliersPayload);
  const stockItem = inventoryItems.find((item) => !item.controlled && /paracetamol/i.test(item.name))
    || inventoryItems.find((item) => !item.controlled);
  const controlledItem = inventoryItems.find((item) => item.controlled && /morphine/i.test(item.name))
    || inventoryItems.find((item) => item.controlled);
  const receivingLocation = locations.find((location) => /pharmacy|dispensary/i.test(location.name))
    || locations[0];
  const supplier = suppliers.find((entry) => /acme/i.test(entry.name)) || suppliers[0];

  expect(stockItem?.id).toBeTruthy();
  expect(controlledItem?.id).toBeTruthy();
  expect(receivingLocation?.id).toBeTruthy();
  expect(supplier?.id).toBeTruthy();

  const suffix = Date.now().toString(36).toUpperCase();
  const batchNumber = `PW-${suffix}`;
  const stockBatchPayload = await postV2FromBrowser(page, '/api/v2/inventory/stock-batches', {
    item_id: stockItem.id,
    location_id: receivingLocation.id,
    expected_unit: stockItem.unit,
    batch_number: batchNumber,
    expires_on: '2027-01-31',
    quantity_received: 17,
  });
  expect(stockBatchPayload?.data).toMatchObject({
    batch_number: batchNumber,
    quantity_on_hand: 17,
  });
  const itemStockPayload = await getV2FromBrowser(page, `/api/v2/inventory/items/${stockItem.id}/stock-by-location`);
  const expectedLocationStock = v2DataList(itemStockPayload)
    .find((row) => row.location_id === receivingLocation.id)
    ?.quantity_on_hand;
  expect(expectedLocationStock).toBeGreaterThanOrEqual(17);

  await page.goto(`/inventory/items/${stockItem.id}?tab=batches`);
  await expect(page.getByRole('heading', { name: new RegExp(escapeRegExp(stockItem.name), 'i') })).toBeVisible();
  const batchRow = page.getByRole('row').filter({ hasText: batchNumber }).first();
  await expect(batchRow).toBeVisible();
  await expect(batchRow).toContainText('17');

  await page.getByRole('tab', { name: 'Stock by Location' }).click();
  const locationRow = page.getByRole('row').filter({ hasText: receivingLocation.name }).first();
  await expect(locationRow).toBeVisible();
  await expect(locationRow).toContainText(String(expectedLocationStock));

  await page.getByRole('tab', { name: 'Movements' }).click();
  await expect(page.getByText('Receipt').first()).toBeVisible();
  await expect(page.getByText('+17').first()).toBeVisible();

  await page.goto('/inventory/purchase-orders');
  await expect(page.getByRole('heading', { name: 'Purchase Orders', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'New PO' }).first().click();
  const poDialog = page.getByRole('dialog', { name: /New Purchase Order/i });
  await expect(poDialog).toBeVisible();
  await selectByVisibleText(
    page,
    poDialog.getByRole('combobox').filter({ hasText: /Select supplier/i }),
    supplier.name,
  );
  await expect(poDialog.getByText(/tracks a supplier and status only/i)).toBeVisible();
  await expect(poDialog.getByRole('link', { name: 'Open Procurement' })).toHaveAttribute('href', '/inventory/procurement');
  await expect(poDialog.getByPlaceholder('Price')).toHaveCount(0);

  const createPoResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith('/api/v2/inventory/purchase-orders') &&
    response.request().method() === 'POST'
  ));

  await poDialog.getByRole('button', { name: 'Create PO' }).click();

  const createPoResponse = await createPoResponsePromise;
  expect(createPoResponse.status()).toBeLessThan(300);
  expect(createPoResponse.request().postDataJSON()).toEqual({
    supplier_name: supplier.name,
  });
  const poPayload = await createPoResponse.json();
  const purchaseOrderId = poPayload?.data?.id;
  expect(purchaseOrderId).toBeTruthy();

  await page.goto(`/inventory/purchase-orders/${purchaseOrderId}`);
  await expect(page.getByText(supplier.name).first()).toBeVisible();

  const approvePoResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith(`/api/v2/inventory/purchase-orders/${purchaseOrderId}/approve`) &&
    response.request().method() === 'POST'
  ));
  await page.getByRole('button', { name: 'Approve' }).click();
  const approvePoResponse = await approvePoResponsePromise;
  expect(approvePoResponse.status()).toBeLessThan(300);
  await expect(page.getByText(/^Approved$/i).first()).toBeVisible();

  await page.getByRole('button', { name: 'Mark as sent' }).click();
  const sendDialog = page.getByRole('dialog', { name: 'Mark as sent' });
  await expect(sendDialog).toBeVisible();
  const sendPoResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith(`/api/v2/inventory/purchase-orders/${purchaseOrderId}/send`) &&
    response.request().method() === 'POST'
  ));
  await sendDialog.getByRole('button', { name: 'Mark as sent' }).click();
  const sendPoResponse = await sendPoResponsePromise;
  expect(sendPoResponse.status()).toBeLessThan(300);
  await expect(page.getByText(/^Sent to Supplier$/i).first()).toBeVisible();

  await page.goto(`/inventory/grns?action=create&po=${purchaseOrderId}`);
  const grnDialog = page.getByRole('dialog', { name: /New Goods Received Note/i });
  await expect(grnDialog).toBeVisible();
  await expect(grnDialog.getByRole('combobox', { name: 'Sent purchase order' })).toContainText(purchaseOrderId);
  await expect(grnDialog.getByPlaceholder('Batch #')).toHaveCount(0);
  await expect(grnDialog.getByRole('link', { name: 'Open Procurement' })).toHaveAttribute('href', '/inventory/procurement');

  const createGrnResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith('/api/v2/inventory/goods-received-notes') &&
    response.request().method() === 'POST'
  ));

  await grnDialog.getByRole('button', { name: 'Create GRN' }).click();

  const createGrnResponse = await createGrnResponsePromise;
  expect(createGrnResponse.status()).toBeLessThan(300);
  expect(createGrnResponse.request().postDataJSON()).toEqual({
    purchase_order_id: purchaseOrderId,
  });
  const grnPayload = await createGrnResponse.json();
  const grnId = grnPayload?.data?.id;
  expect(grnId).toBeTruthy();

  await page.goto(`/inventory/grns/${grnId}`);
  await expect(page.getByText(supplier.name).first()).toBeVisible();

  const inspectGrnResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith(`/api/v2/inventory/goods-received-notes/${grnId}/inspect`) &&
    response.request().method() === 'POST'
  ));
  await page.getByRole('button', { name: 'Start Inspection' }).click();
  const inspectGrnResponse = await inspectGrnResponsePromise;
  expect(inspectGrnResponse.status()).toBeLessThan(300);
  await expect(page.getByText(/^Inspecting$/i).first()).toBeVisible();

  await page.getByRole('button', { name: 'Accept GRN', exact: true }).click();
  const acceptDialog = page.getByRole('dialog', { name: 'Accept GRN?' });
  await expect(acceptDialog).toBeVisible();
  const acceptGrnResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith(`/api/v2/inventory/goods-received-notes/${grnId}/accept`) &&
    response.request().method() === 'POST'
  ));
  await acceptDialog.getByRole('button', { name: 'Accept GRN', exact: true }).click();
  const acceptGrnResponse = await acceptGrnResponsePromise;
  expect(acceptGrnResponse.status()).toBeLessThan(300);
  await expect(page.getByText(/^Accepted$/i).first()).toBeVisible();

  const { data: controlledReceipt } = await postV2FromBrowser(page, '/api/v2/pharmacy/controlled-substances/register', {
    item_id: controlledItem.id,
    location_id: receivingLocation.id,
    movement_type: 'receipt',
    quantity_delta: 20,
    witness_user_id: null,
  });
  expect(controlledReceipt).toMatchObject({
    item_id: controlledItem.id, location_id: receivingLocation.id, movement_type: 'receipt', quantity_delta: 20,
  });
  const unwitnessedAdjustment = await postV2FromBrowserRaw(page, '/api/v2/pharmacy/controlled-substances/register', {
    item_id: controlledItem.id,
    location_id: receivingLocation.id,
    movement_type: 'adjustment',
    quantity_delta: -1,
    witness_user_id: null,
  });
  expect(unwitnessedAdjustment.status).toBe(400);
  const register = await getV2FromBrowser(page, `/api/v2/pharmacy/controlled-substances/register/${controlledReceipt.id}`);
  expect(register.data.current_balance).toBe(controlledReceipt.balance_after);

  await page.goto('/inventory/controlled');
  await expect(page.getByRole('heading', { name: 'Controlled Substances' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: controlledItem.name }).first()).toBeVisible();

  expect(failures).toEqual([]);
});
