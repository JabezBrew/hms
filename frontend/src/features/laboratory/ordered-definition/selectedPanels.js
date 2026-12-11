import { exactCatalogVersion } from './model';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function decodeSelectedPanels(value, orderTests) {
  if (value?.state === 'legacy_unknown') return { state: 'legacy_unknown' };
  if (value?.state !== 'captured' || !Array.isArray(value.panels) || !Array.isArray(value.test_ids)
    || value.panels.length > 100 || value.test_ids.length > 500
    || Boolean(value.panels.length) !== Boolean(value.test_ids.length)) return undefined;

  const orderedIds = new Set(orderTests.map(row => row.test_id));
  const testIds = new Set(value.test_ids);
  if (testIds.size !== value.test_ids.length
    || value.test_ids.some(id => typeof id !== 'string' || !UUID.test(id) || !orderedIds.has(id))) return undefined;

  const panels = [];
  const panelIds = new Set();
  for (const panel of value.panels) {
    if (typeof panel?.id !== 'string' || !UUID.test(panel.id) || panelIds.has(panel.id)
      || typeof panel.code !== 'string' || typeof panel.name !== 'string'
      || !exactCatalogVersion(panel.catalog_version)
      || !(panel.membership_generation === '0' || exactCatalogVersion(panel.membership_generation))
      || typeof panel.member_bits !== 'string' || panel.member_bits.length !== testIds.size
      || /[^01]/.test(panel.member_bits) || !panel.member_bits.includes('1')) return undefined;
    panelIds.add(panel.id);
    const { id, code, name, catalog_version, membership_generation, member_bits } = panel;
    panels.push({ id, code, name, catalog_version, membership_generation, member_bits });
  }

  return { state: 'captured', test_ids: value.test_ids, panels };
}
