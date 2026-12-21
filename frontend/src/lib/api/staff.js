import { apiClient, handleApiError } from '../api-client';
import { v2Api } from './v2/client';
import {
  cacheCursorForNextPage as cacheScopedCursorForNextPage,
  resolveCursorPage as resolveScopedCursorPage,
} from './v2/cursorCache';
import { handleV2ApiError } from './v2/errors';
import { isRustV2ApiMode } from './v2/runtime';

const DEFAULT_STAFF_LIST_LIMIT = 25;
const MAX_STAFF_LIST_LIMIT = 100;
const staffCursorCache = new Map();

function normalizePositiveInteger(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return Math.min(parsed, MAX_STAFF_LIST_LIMIT);
}

function getStaffListQuery(params = {}) {
  const limit = normalizePositiveInteger(
    params.limit ?? params.page_size ?? params.pageSize,
    DEFAULT_STAFF_LIST_LIMIT,
  );
  const resolvedPage = resolveScopedCursorPage(staffCursorCache, 'staff:list', params);
  const cursor = params.cursor ?? params.next_cursor ?? resolvedPage.cursor;
  return compactObject({
    limit,
    ...(cursor ? { cursor } : {}),
    search: params.search ? String(params.search).trim() : undefined,
    is_active: params.is_active,
    practitioners_only: params.practitioners_only,
    staff_kind: params.staff_kind,
    department: params.department && params.department !== 'all' ? params.department : undefined,
    position: params.position && params.position !== 'all' ? params.position : undefined,
  });
}

function splitDisplayName(displayName) {
  const parts = String(displayName || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return { firstName: '', lastName: '' };
  }
  if (parts.length === 1) {
    return { firstName: parts[0], lastName: '' };
  }
  return {
    firstName: parts.slice(0, -1).join(' '),
    lastName: parts[parts.length - 1],
  };
}

function adaptV2StaffListItem(item = {}) {
  const displayName = item.display_name || item.name || item.email || 'Unknown Staff';
  const { firstName, lastName } = splitDisplayName(displayName);
  const isActive = item.is_active ?? true;
  const userType = item.user_type || 'staff';

  return {
    ...item,
    id: item.id,
    user_id: item.user_id,
    name: displayName,
    email: item.email || '',
    employee_id: item.employee_id || '',
    department: item.department || '',
    position: item.position || '',
    is_active: isActive,
    user_type: userType,
    user_details: {
      id: item.user_id,
      first_name: firstName,
      last_name: lastName,
      email: item.email || '',
      user_type: userType,
      is_active: isActive,
    },
  };
}

function adaptV2StaffPage(response, params = {}) {
  const resolvedPage = resolveScopedCursorPage(staffCursorCache, 'staff:list', params);
  const currentPage = resolvedPage.page;
  const results = Array.isArray(response?.data)
    ? response.data.map(adaptV2StaffListItem)
    : [];
  const limit = Number(response?.page?.limit || params.page_size || params.limit || DEFAULT_STAFF_LIST_LIMIT);
  const hasNext = Boolean(response?.page?.has_next && response?.page?.next_cursor);
  const knownCount = ((currentPage - 1) * limit) + results.length;
  cacheScopedCursorForNextPage(staffCursorCache, 'staff:list', params, response);

  return {
    results,
    count: knownCount + (hasNext ? 1 : 0),
    total: knownCount + (hasNext ? 1 : 0),
    count_exact: !hasNext,
    total_is_lower_bound: hasNext,
    page: currentPage,
    current_page: currentPage,
    requested_page: resolvedPage.requestedPage ?? currentPage,
    resolved_page: currentPage,
    cursor_missing: Boolean(resolvedPage.cursorMissing),
    page_size: limit,
    total_pages: hasNext ? currentPage + 1 : Math.max(1, currentPage),
    next: hasNext ? response.page.next_cursor : null,
    previous: currentPage > 1 ? String(currentPage - 1) : null,
    next_cursor: response?.page?.next_cursor || null,
  };
}

function adaptV2StaffFacetOptions(options = []) {
  return Array.isArray(options)
    ? options.map((option) => ({
      value: option.value || '',
      label: option.label || option.value || '',
      count: Number(option.count || 0),
    })).filter((option) => option.value)
    : [];
}

function adaptV2StaffFilterFacets(response = {}) {
  const data = response?.data || response || {};
  return {
    departments: adaptV2StaffFacetOptions(data.departments),
    positions: adaptV2StaffFacetOptions(data.positions),
  };
}

function compactObject(value) {
  return Object.fromEntries(
    Object.entries(value).filter(([, entryValue]) => entryValue !== undefined && entryValue !== null && entryValue !== ''),
  );
}

function stripServerManagedStaffCreateFields(data = {}) {
  const {
    employee_id: _employeeId,
    temporary_password: _temporaryPassword,
    temp_password: _tempPassword,
    password: _password,
    ...safeData
  } = data;
  return safeData;
}

function normalizeV2StaffCreatePayload(data = {}) {
  const displayName = data.display_name
    || [data.first_name, data.last_name].filter(Boolean).join(' ').trim()
    || data.name
    || data.email;

  const practitionerProfile = data.practitioner_profile
    ?? (
      data.license_number || data.specialization || data.qualification
        ? compactObject({
          license_number: data.license_number,
          specialization: data.specialization,
          qualification: data.qualification,
        })
        : undefined
    );

  return compactObject({
    email: data.email,
    display_name: displayName,
    department: data.department,
    position: data.position,
    workspace_role: data.workspace_role === 'automatic' ? undefined : data.workspace_role,
    hire_date: data.hire_date,
    practitioner_profile: practitionerProfile,
  });
}

function normalizeV2StaffUpdatePayload(data = {}) {
  const displayName = data.display_name
    ?? data.name
    ?? ([data.first_name, data.last_name].filter(Boolean).join(' ').trim() || undefined);

  return compactObject({
    display_name: displayName,
    department: data.department,
    position: data.position,
    workspace_role: data.workspace_role,
  });
}

function adaptV2StaffLifecycleResponse(response, mode, detail) {
  return {
    mode,
    detail,
    staff: adaptV2StaffListItem(response?.data || {}),
  };
}

function adaptV2PractitionerListItem(item = {}) {
  const displayName = item.display_name || item.name || 'Unknown Practitioner';
  const { firstName, lastName } = splitDisplayName(displayName);
  return {
    ...item,
    id: item.id,
    staff: item.staff_id,
    staff_id: item.staff_id,
    user_id: item.user_id,
    name: displayName,
    employee_id: item.employee_id || '',
    license_number: item.license_number || '',
    specialization: item.specialization || '',
    qualification: item.qualification || '',
    is_active: item.is_active ?? true,
    user_details: {
      id: item.user_id,
      first_name: firstName,
      last_name: lastName,
      user_type: 'doctor',
      is_active: item.is_active ?? true,
    },
  };
}

function staffMatchesFilters(staff, filters = {}) {
  if (!filters.includeInactive && staff.is_active === false) {
    return false;
  }

  if (filters.practitionersOnly && !staff.practitioner_profile) {
    return false;
  }

  if (filters.userTypes) {
    const requested = Array.isArray(filters.userTypes)
      ? filters.userTypes
      : String(filters.userTypes).split(',');
    const normalized = requested.flatMap((value) => {
      const normalizedValue = String(value).trim().toLowerCase();
      return normalizedValue ? [normalizedValue] : [];
    });
    if (normalized.length > 0 && !normalized.includes(String(staff.user_type || '').toLowerCase())) {
      return false;
    }
  }

  return true;
}

/**
 * Staff API service
 */
export const staffApi = {
  /**
   * Get all staff members with optional filtering
   * @param {Object} params - Query parameters for filtering
   * @returns {Promise<Array>} List of staff members
   */
  getStaff: async (params = {}, options = {}) => {
    if (isRustV2ApiMode()) {
      try {
        const response = await v2Api.getAdminStaff({
          query: getStaffListQuery(params),
          signal: options.signal,
        });
        const page = adaptV2StaffPage(response, params);
        return params.paginated ? page : page.results;
      } catch (error) {
        if (error?.name === 'AbortError') {
          throw error;
        }
        throw new Error(handleV2ApiError(error, 'Failed to fetch staff members'));
      }
    }

    try {
      const queryString = new URLSearchParams(params).toString();
      const endpoint = `/users/staff/${queryString ? `?${queryString}` : ''}`;
      return await apiClient.get(endpoint, options);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to fetch staff members'));
    }
  },

  /**
   * Get server-backed staff filter option facets.
   * @param {Object} params - Query parameters for filter scoping
   * @returns {Promise<Object>} Department and position facet options
   */
  getStaffFilterFacets: async (params = {}, options = {}) => {
    if (isRustV2ApiMode()) {
      try {
        const response = await v2Api.getAdminStaffFilterFacets({
          query: compactObject({
            is_active: params.is_active,
          }),
          signal: options.signal,
        });
        return adaptV2StaffFilterFacets(response);
      } catch (error) {
        if (error?.name === 'AbortError') {
          throw error;
        }
        throw new Error(handleV2ApiError(error, 'Failed to fetch staff filter options'));
      }
    }

    return { departments: [], positions: [] };
  },

  /**
   * Get a single staff member by ID
   * @param {string} id - Staff ID
   * @returns {Promise<Object>} Staff data
   */
  getStaffMember: async (id, options = {}) => {
    if (isRustV2ApiMode()) {
      try {
        const response = await v2Api.getAdminStaffById({ id }, options);
        return adaptV2StaffListItem(response?.data);
      } catch (error) {
        if (error?.name === 'AbortError') {
          throw error;
        }
        throw new Error(handleV2ApiError(error, 'Failed to fetch staff member'));
      }
    }

    try {
      return await apiClient.get(`/users/staff/${id}/`, options);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to fetch staff member'));
    }
  },

  /**
   * Create a new staff member
   * @param {Object} data - Staff data
   * @returns {Promise<Object>} Created staff data
   */
  createStaff: async (data, options = {}) => {
    if (isRustV2ApiMode()) {
      try {
        const response = await v2Api.postAdminStaff(
          normalizeV2StaffCreatePayload(data),
          { signal: options.signal || data?.signal },
        );
        return adaptV2StaffListItem(response?.data);
      } catch (error) {
        if (error?.name === 'AbortError') {
          throw error;
        }
        throw new Error(handleV2ApiError(error, 'Failed to create staff member'));
      }
    }

    try {
      return await apiClient.post('/users/staff/', stripServerManagedStaffCreateFields(data));
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to create staff member'));
    }
  },

  /**
   * Update a staff member
   * @param {string} id - Staff ID
   * @param {Object} data - Staff data to update
   * @returns {Promise<Object>} Updated staff data
   */
  updateStaff: async (id, data, options = {}) => {
    if (isRustV2ApiMode()) {
      try {
        const response = await v2Api.patchAdminStaff(
          { id },
          normalizeV2StaffUpdatePayload(data),
          { signal: options.signal },
        );
        return adaptV2StaffListItem(response?.data);
      } catch (error) {
        if (error?.name === 'AbortError') {
          throw error;
        }
        throw new Error(handleV2ApiError(error, 'Failed to update staff member'));
      }
    }

    try {
      return await apiClient.patch(`/users/staff/${id}/`, data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to update staff member'));
    }
  },

  /**
   * Delete a staff member
   * @param {string} id - Staff ID
   * @returns {Promise<void>}
   */
  deleteStaff: async (id, options = {}) => {
    if (isRustV2ApiMode()) {
      try {
        const response = await v2Api.postAdminStaffDeactivate(
          { id },
          { signal: options.signal },
        );
        return adaptV2StaffListItem(response?.data);
      } catch (error) {
        if (error?.name === 'AbortError') {
          throw error;
        }
        throw new Error(handleV2ApiError(error, 'Failed to deactivate staff member'));
      }
    }

    try {
      return await apiClient.delete(`/users/staff/${id}/`);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to delete staff member'));
    }
  },

  /**
   * Register a new staff member with FHIR resource creation for practitioners
   * @param {Object} data - Staff registration data
   * @returns {Promise<Object>} Registered staff data
   */
  registerStaff: async (data, options = {}) => {
    if (isRustV2ApiMode()) {
      return staffApi.createStaff(data, options);
    }

    try {
      return await apiClient.post('/users/staff/register/', data);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to register staff member'));
    }
  },

  /**
   * Reactivate a deprovisioned staff account and send a setup/reset link
   * @param {string} staffId - Staff ID
   * @returns {Promise<Object>} API response with mode, detail, and staff
   */
  reactivateStaff: async (staffId, options = {}) => {
    if (isRustV2ApiMode()) {
      try {
        const response = await v2Api.postAdminStaffReactivate(
          { id: staffId },
          { signal: options.signal },
        );
        return adaptV2StaffLifecycleResponse(
          response,
          'password_reset',
          'Staff account reactivated and password reset required.',
        );
      } catch (error) {
        if (error?.name === 'AbortError') {
          throw error;
        }
        throw new Error(handleV2ApiError(error, 'Failed to reactivate staff account'));
      }
    }

    try {
      return await apiClient.post(`/users/staff/${staffId}/reactivate/`);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to reactivate staff account'));
    }
  },

  /**
   * Resend account setup/reset link for an existing staff account
   * @param {string} staffId - Staff ID
   * @returns {Promise<Object>} API response with mode and detail
   */
  resendSetupLink: async (staffId, options = {}) => {
    if (isRustV2ApiMode()) {
      try {
        const response = await v2Api.postAdminStaffForcePasswordReset(
          { id: staffId },
          { signal: options.signal },
        );
        return adaptV2StaffLifecycleResponse(
          response,
          'password_reset',
          'Password reset link sent successfully.',
        );
      } catch (error) {
        if (error?.name === 'AbortError') {
          throw error;
        }
        throw new Error(handleV2ApiError(error, 'Failed to resend setup link'));
      }
    }

    try {
      return await apiClient.post(`/users/staff/${staffId}/resend-setup-link/`);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to resend setup link'));
    }
  },

  /**
   * Get practitioners (doctors, nurses)
   * @returns {Promise<Array>} List of practitioners
   */
  getPractitioners: async (params = {}, options = {}) => {
    if (isRustV2ApiMode()) {
      try {
        const response = await v2Api.getAdminPractitioners({
          query: getStaffListQuery(params),
          signal: options.signal || params.signal,
        });
        return Array.isArray(response?.data)
          ? response.data.map(adaptV2PractitionerListItem)
          : [];
      } catch (error) {
        if (error?.name === 'AbortError') {
          throw error;
        }
        throw new Error(handleV2ApiError(error, 'Failed to fetch practitioners'));
      }
    }

    try {
      const queryString = new URLSearchParams(params).toString();
      const endpoint = `/users/practitioners/${queryString ? `?${queryString}` : ''}`;
      return await apiClient.get(endpoint);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to fetch practitioners'));
    }
  },

  /**
   * Search practitioners by name, employee number, or license number
   * @param {string} query - Search query
   * @param {boolean} doctorsOnly - Whether to filter for doctors only
   * @returns {Promise<Array>} List of matching practitioners
   */
  searchPractitioners: async (query, doctorsOnly = false, options = {}) => {
    try {
      if (!query || query.length < 2) {
        return [];
      }

      if (isRustV2ApiMode()) {
        const response = await v2Api.getAdminPractitioners({
          query: {
            limit: DEFAULT_STAFF_LIST_LIMIT,
            search: query.trim(),
            is_active: true,
          },
          signal: options.signal,
        });
        return Array.isArray(response?.data)
          ? response.data.map(adaptV2PractitionerListItem)
          : [];
      }

      const params = new URLSearchParams({
        q: query
      });

      if (doctorsOnly) {
        params.append('doctors_only', 'true');
      }

      const response = await apiClient.get(`/users/practitioners/search/?${params.toString()}`);

      // Handle the response structure which includes a "practitioners" array
      // Each item has { fhir_resource, local_data } - we need to flatten to simple objects
      if (response && response.practitioners) {
        return response.practitioners.map(p => {
          const localData = p.local_data || {};
          const userDetails = localData.staff_details?.user_details || {};
          return {
            id: localData.id,
            name: `${userDetails.first_name || ''} ${userDetails.last_name || ''}`.trim() || 'Unknown',
            email: userDetails.email,
            user_type: userDetails.user_type,
            department: localData.staff_details?.department,
            specialization: localData.specialization,
            license_number: localData.license_number,
            qualification: localData.qualification,
            staff: localData.staff,
          };
        });
      }

      // Fallback to the old response structure for backward compatibility
      return Array.isArray(response) ? response : [];
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to search practitioners'));
      }
      throw new Error(handleApiError(error, 'Failed to search practitioners'));
    }
  },

  /**
   * Search staff by name or employee ID
   * @param {string} query - Search query
   * @param {Object} filters - Optional filters
   * @returns {Promise<Array>} List of matching staff
   */
  searchStaff: async (query, filters = {}) => {
    try {
      if (!query || query.length < 2) {
        return [];
      }

      if (isRustV2ApiMode()) {
        const staff = await staffApi.getStaff(
          {
            limit: DEFAULT_STAFF_LIST_LIMIT,
            search: query.trim(),
            is_active: filters.includeInactive ? undefined : true,
            practitioners_only: filters.practitionersOnly ? true : undefined,
            staff_kind: filters.staffKind ? String(filters.staffKind).toLowerCase() : undefined,
          },
          { signal: filters.signal },
        );
        return staff.filter((member) => staffMatchesFilters(member, filters));
      }

      const params = new URLSearchParams({ q: query });

      if (filters.staffKind) {
        params.append('staff_kind', filters.staffKind);
      }
      if (filters.practitionersOnly) {
        params.append('practitioners_only', 'true');
      }
      if (filters.userTypes) {
        const userTypes = Array.isArray(filters.userTypes)
          ? filters.userTypes.join(',')
          : filters.userTypes;
        if (userTypes) {
          params.append('user_type', userTypes);
        }
      }
      if (filters.includeInactive) {
        params.append('include_inactive', 'true');
      }

      return await apiClient.get(`/users/staff/search/?${params.toString()}`);
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw error;
      }
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to search staff'));
      }
      throw new Error(handleApiError(error, 'Failed to search staff'));
    }
  },

  /**
   * Get a single practitioner by ID
   * @param {string} id - Practitioner ID
   * @returns {Promise<Object>} Practitioner data
   */
  getPractitioner: async (id, options = {}) => {
    if (isRustV2ApiMode()) {
      try {
        const response = await v2Api.getAdminPractitionerById(
          { id },
          { signal: options.signal },
        );
        return adaptV2PractitionerListItem(response?.data || {});
      } catch (error) {
        if (error?.name === 'AbortError') {
          throw error;
        }
        throw new Error(handleV2ApiError(error, 'Failed to fetch practitioner'));
      }
    }

    try {
      return await apiClient.get(`/users/practitioners/${id}/`);
    } catch (error) {
      throw new Error(handleApiError(error, 'Failed to fetch practitioner'));
    }
  }
};
