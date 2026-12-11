const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const patientContactFieldNames = [
  'email', 'phone_number', 'address_line1', 'address_line2', 'city', 'state', 'postal_code', 'country',
  'emergency_contact_name', 'emergency_contact_phone', 'emergency_contact_relationship',
];

export function parseContactDetails(response, id) {
  const row = response?.data;
  if (typeof row?.patient_id !== 'string' || !UUID.test(row.patient_id)
    || (id !== undefined && row.patient_id.toLowerCase() !== id.toLowerCase())
    || (row.version !== null && (typeof row.version !== 'string' || !UUID.test(row.version)))) {
    throw new Error('Patient contact details could not be confirmed.');
  }
  const fields = {};
  for (const name of patientContactFieldNames) {
    const value = row[name];
    if (value !== null && typeof value !== 'string') throw new Error('Patient contact details could not be confirmed.');
    fields[name] = value;
  }
  return { version: row.version, ...fields };
}
