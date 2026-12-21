import { webcrypto } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { safeStorage } from '@/lib/safe-storage';
import { bindWindowLayout, windowLayoutKey, saveWindowLayout } from '../timeline-window/readerLayout';

const user = { id: 'synthetic-user', facilityCode: 'synthetic-facility' };
const geometry = { x: 44, y: 120, width: 400, height: 320 };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  safeStorage.remove('chronicle_reader_windows');
});

it('keeps preferences separate for different clinicians and facilities', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const key = await windowLayoutKey(user, 'note', 'one');
  expect(await windowLayoutKey(user, 'lab-history', 'one')).not.toBe(key);
  expect(await windowLayoutKey(user, 'vitals', 'one')).not.toBe(key);
  expect(await windowLayoutKey(user, 'vitals', 'one')).not.toBe(await windowLayoutKey(user, 'vitals', 'two'));
  expect(key).toMatch(/^[a-f0-9]{32}$/);
  expect(await windowLayoutKey({ ...user, id: 'second-user' }, 'note', 'one')).not.toBe(key);
  expect(await windowLayoutKey({ ...user, facilityCode: 'other' }, 'note', 'one')).not.toBe(key);
});

it('remembers adjustments in this tab when storage is unavailable', async () => {
  vi.stubGlobal('crypto', webcrypto);
  vi.spyOn(safeStorage, 'setJSON').mockReturnValue(false);
  const key = windowLayoutKey(user, 'note', 'blocked-storage');
  const panel = {};
  const close = bindWindowLayout(panel, key, vi.fn());
  await key;
  saveWindowLayout(panel, '--reader', geometry);
  close();
  const restore = vi.fn();
  const reopened = windowLayoutKey(user, 'note', 'blocked-storage');
  bindWindowLayout({}, reopened, restore);
  await reopened;
  expect(restore).toHaveBeenCalledWith('--reader', geometry);
  expect(safeStorage.getJSON('chronicle_reader_windows')).toBeNull();
});

it('keeps a gesture made before preference lookup completes without restoring a closed panel', async () => {
  const lookup = Promise.withResolvers();
  const panel = {};
  const restore = vi.fn();
  const close = bindWindowLayout(panel, lookup.promise, restore);
  saveWindowLayout(panel, '--reader', geometry);
  close();
  lookup.resolve('synthetic-preference');
  await lookup.promise;
  expect(restore).not.toHaveBeenCalled();
  bindWindowLayout({}, lookup.promise, restore);
  await lookup.promise;
  expect(restore).toHaveBeenCalledWith('--reader', geometry);
});

it('forgets layouts and ignores late preference lookups when the session ends', async () => {
  const { clearSessionData } = await import('@/lib/sessionPrivacy');
  const lookup = Promise.withResolvers();
  const panel = {};
  bindWindowLayout(panel, lookup.promise, vi.fn());
  saveWindowLayout(panel, '--reader', geometry);
  clearSessionData();
  lookup.resolve('late-preference');
  await lookup.promise;
  const restore = vi.fn();
  bindWindowLayout({}, lookup.promise, restore);
  await lookup.promise;
  expect(restore).not.toHaveBeenCalled();
});
