import { isNursingReleaseId, releaseProjection } from '@/features/discharge/api/nursingRelease'
import { prepareWriteIntent } from './writeReplayPolicy'

const family = 'api/v2/discharges/nursing-release'

export function classifyNursingReleaseScope(path, method) {
  const discharge = /^\/api\/v2\/discharges\/([^/]+)\/nursing-release$/.exec(path)?.[1]
  const admission = /^\/api\/v2\/admissions\/cases\/([^/]+)\/nursing-release$/.exec(path)?.[1]
  if (method === 'POST' && isNursingReleaseId(discharge)) return { family, primary: discharge }
  if (method !== 'GET' || !isNursingReleaseId(admission)) return { excludeRead: true }
  return {
    family,
    receiptFingerprint({ data }, digest) {
      try {
        const release = releaseProjection(data, { admissionId: admission })
        if (release.release_status === 'recorded' && release.recorded_by_current_user) {
          return digest(prepareWriteIntent({
            path: '/api/v2/discharges/{id}/nursing-release',
            resolvedPath: `/api/v2/discharges/${release.discharge_case_id}/nursing-release`,
            query: {},
            body: { education: release.education, instructions: release.instructions, expected_ward_id: release.ward_id },
          }, 'POST').input)
        }
      } catch {
        // An invalid response supplies no evidence about the original write.
      }
      return digest('nursing-release:unconfirmed')
    },
  }
}
