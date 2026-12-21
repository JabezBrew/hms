import { safeStorage } from '@/lib/safe-storage';
import { bindWindowLayout, saveWindowLayout } from './readerLayout';

const groupKeys = new WeakMap();
const temporary = new Map();

function preferenceKey(group, prefix) {
  return 'chronicle_' + group + (prefix === '--minimized' ? '_minimized' : '') + '_geometry';
}

const positionLimit = 65536;
export const MIN_READER_WIDTH = 272;
export const MIN_READER_HEIGHT = 192;

function pixels(value, minimum = 0) {
  return Number.isFinite(value) && value >= minimum && value <= positionLimit;
}

function chartEnd(panel) {
  return (parseFloat(panel.style.getPropertyValue('--reader-left')) || 0)
    + (parseFloat(panel.style.getPropertyValue('--reader-width')) || 0);
}

export function saveReaderGeometry({ panel, prefix }) {
  const read = property => parseFloat(panel.style.getPropertyValue(property));
  const geometry = {};
  const x = read(prefix + '-x');
  const y = read(prefix + '-y');
  if (pixels(x) && pixels(y)) {
    geometry.x = x;
    geometry.y = y;
    if (panel.style.getPropertyValue(prefix + '-limit')) geometry.chartEnd = chartEnd(panel);
  }
  if (prefix === '--reader' && panel.hasAttribute('data-resized')) {
    const width = read('--window-width');
    const height = read('--window-height');
    if (pixels(width, MIN_READER_WIDTH) && pixels(height, MIN_READER_HEIGHT)) {
      geometry.width = width;
      geometry.height = height;
    }
  }

  const group = groupKeys.get(panel);
  if (!group) return saveWindowLayout(panel, prefix, geometry);
  const key = preferenceKey(group, prefix);
  if (group.startsWith('tab:') || !safeStorage.setJSON(key, geometry)) temporary.set(key, geometry);
  else temporary.delete(key);
}

export function restoreReaderGeometry(panel, layoutKey, group) {
  if (layoutKey) return bindWindowLayout(panel, layoutKey, (prefix, saved) => applyGeometry(panel, prefix, saved));
  if (!group) return;
  groupKeys.set(panel, group);
  for (const prefix of ['--reader', '--minimized']) {
    const key = preferenceKey(group, prefix);
    const saved = temporary.get(key) ?? safeStorage.getJSON(key);
    if (saved) applyGeometry(panel, prefix, saved);
  }
  return () => groupKeys.delete(panel);
}

function applyGeometry(panel, prefix, saved) {
  if (pixels(saved.x) && pixels(saved.y)) {
    panel.style.setProperty(prefix + '-x', saved.x + 'px');
    panel.style.setProperty(prefix + '-y', saved.y + 'px');
    // Preserve intentional overlap in the same workspace. When a new
    // slide-over takes space, let the chart bounds clamp the window.
    if (pixels(saved.chartEnd) && chartEnd(panel) >= saved.chartEnd) {
      panel.style.setProperty(prefix + '-limit', document.documentElement.clientWidth + 'px');
    }
  }
  if (prefix === '--reader' && pixels(saved.width, MIN_READER_WIDTH) && pixels(saved.height, MIN_READER_HEIGHT)) {
    panel.style.setProperty('--window-width', saved.width + 'px');
    panel.style.setProperty('--window-height', saved.height + 'px');
    panel.dataset.resized = '';
  }
}
