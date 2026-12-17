import { v2Api } from '@/lib/api/v2/client';
import { acknowledgeWriteResponse, markWriteResponseUncertain } from '@/lib/api/v2/writeUncertainty';
import { organizationApi } from '../organization/api';
import { validId } from '../organization/model';
import { APPOINTMENT_PAGE_SIZE, appointmentChoicePage, appointmentMatches, positionChoice, staffChoice } from './authorityAppointment';

export class AppointmentUnconfirmedError extends Error {
  constructor(item = 'appointment', list = 'the grant list') {
    super(`The ${item} may already be saved. Review ${list} before making another change.`);
  }
}

export const authorityAppointmentApi = {
  async positions(cursor, { signal } = {}) {
    const envelope = await v2Api.getAdminPositions({ query: { limit: APPOINTMENT_PAGE_SIZE, ...(cursor ? { cursor } : {}) }, signal });
    return appointmentChoicePage(envelope, positionChoice);
  },
  async staff(cursor, search, { signal } = {}) {
    const filter = validId(search) ? { user_id: search } : search ? { search } : {};
    const envelope = await v2Api.getAdminAuthorityAppointmentStaff({ query: {
      limit: APPOINTMENT_PAGE_SIZE, ...(cursor ? { cursor } : {}), ...filter,
    }, signal });
    return appointmentChoicePage(envelope, staffChoice);
  },
  async confirmChoices({ position, staff }, { signal } = {}) {
    const [unit, staffResponse] = await Promise.all([
      organizationApi.get(position.unitId, { signal }),
      v2Api.getAdminAuthorityAppointmentStaff({ query: { user_id: staff.userId, limit: APPOINTMENT_PAGE_SIZE }, signal }),
    ]);
    if (!unit.is_active || unit.name !== position.unitName) {
      throw new Error('The source organization unit changed. Choose the position again.');
    }
    const current = appointmentChoicePage(staffResponse, staffChoice);
    if (current.next !== null || current.rows.length !== 1 || current.rows[0].userId !== staff.userId
      || current.rows[0].label !== staff.label) throw new Error('The staff record changed. Choose the staff member again.');
  },
  async create(review, { signal } = {}) {
    let envelope;
    try {
      envelope = await v2Api.postAdminAuthorityAppointments(review.body, { signal });
      if (!appointmentMatches(envelope?.data, review)) throw new AppointmentUnconfirmedError();
      acknowledgeWriteResponse(envelope);
      return envelope.data;
    } catch (error) {
      const code = error.data?.error?.code || error.code;
      if (error.name === 'AbortError' || (error.status >= 400 && error.status < 500
        && code !== 'authority_appointment_create_write_unconfirmed')) throw error;
      markWriteResponseUncertain(envelope || error);
      throw new AppointmentUnconfirmedError();
    }
  },
};

export const adminAccessApi = {
  async list(query, { signal } = {}) {
    const envelope = await v2Api.getAdminAccessGrants({ query, signal });
    if (!Array.isArray(envelope?.data) || !envelope?.page) throw new Error('Access grants were not returned. Refresh before making changes.');
    return envelope;
  },
  async revoke(kind, id, reconciliation, { signal } = {}) {
    let envelope;
    try {
      envelope = await v2Api.postAdminAccessGrantRevoke({ kind, id }, reconciliation ? { reconciliation } : {}, { signal });
      const saved = envelope?.data;
      if (saved?.id !== id || saved.kind !== kind || saved.status !== 'revoked' || !Number.isFinite(Date.parse(saved.revoked_at))) throw new Error('The server did not confirm the revoked grant.');
      acknowledgeWriteResponse(envelope); return saved;
    } catch (error) {
      if (!error.status || error.status >= 500 || error.data?.error?.code === 'access_grant_revoke_failed') markWriteResponseUncertain(envelope || error);
      throw error;
    }
  },
};
