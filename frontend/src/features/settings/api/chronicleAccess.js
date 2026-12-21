import { v2Request } from '@/lib/api/v2/client'

function validateSetting({ data }, change) {
  if (typeof data?.require_care_team !== 'boolean' || !Number.isSafeInteger(data.version) || data.version < 0
    || (change && (data.version !== change.expected_version + 1 || data.require_care_team !== change.require_care_team))) {
    throw new Error('The chart access setting could not be verified.')
  }
}

const path = '/api/v2/admin/chronicle-access'
export const chronicleAccessKey = scope => ['settings', 'chronicle-access', scope]

export async function readChronicleAccess({ signal }) {
  return (await v2Request({ path, method: 'GET', signal, validateResponse: validateSetting })).data
}

export async function saveChronicleAccess(change, signal) {
  // A policy write belongs to the reviewed sign-in and must not replay after refresh.
  return (await v2Request({
    path, method: 'PUT', body: change, signal, skipAuthRefresh: true,
    validateResponse: response => validateSetting(response, change),
  })).data
}
