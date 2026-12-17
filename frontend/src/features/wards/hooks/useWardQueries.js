import { useContext } from 'react';
import { AuthContext } from '@/lib/auth/AuthContext';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { optionalReadAccess } from '@/shared/lib/optionalReadAccess';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { wardsApi } from '@/features/wards/api';
import { useSearchQuery } from '@/hooks/useSearchQuery';
import { createKeyFactory } from '@/shared/lib/queryKeys';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { useCatalogRequestScope, useStaticCatalogQuery } from '@/shared/hooks/useStaticCatalogQuery';

// Query keys
const baseKeys = createKeyFactory('wards');
const wardBoardBaseKeys = createKeyFactory('ward-board');

export const wardKeys = {
  ...baseKeys,
  directory: (scope, filters) => [...wardKeys.lists(), scope, hashQueryValue(JSON.stringify(filters))],
  search: () => [...wardKeys.all, 'search'],
  beds: () => [...wardKeys.all, 'beds'],
  bedsList: (filters) => [...wardKeys.beds(), 'list', { filters }],
  bed: (id) => [...wardKeys.beds(), id],
  wardBedsRoot: (wardId) => [...wardKeys.detail(wardId), 'beds'],
  wardBeds: (wardId, filters) => [...wardKeys.wardBedsRoot(wardId), { filters }],
  wardBedMap: (wardId) => [...wardKeys.detail(wardId), 'bed-map'],
  availableBeds: (filters) => [...wardKeys.beds(), 'available', { filters }],
  transfers: () => [...wardKeys.all, 'transfers'],
  transfersList: (filters) => [...wardKeys.transfers(), 'list', { filters }],
  allocationLogs: () => [...wardKeys.all, 'allocationLogs'],
  allocationLogsList: (filters) => [...wardKeys.allocationLogs(), 'list', { filters }],
  admissions: () => [...wardKeys.all, 'admissions'],
  admissionsList: (filters) => [...wardKeys.admissions(), 'list', { filters }],
  admission: (id) => [...wardKeys.admissions(), id],
  sections: () => [...wardKeys.all, 'sections'],
  sectionsList: (filters) => [...wardKeys.sections(), 'list', { filters }],
  section: (id) => [...wardKeys.sections(), id],
  wardSections: (wardId) => [...wardKeys.detail(wardId), 'sections'],
  sectionBeds: (sectionId) => [...wardKeys.section(sectionId), 'beds'],
  amenities: () => [...wardKeys.all, 'amenities'],
  amenitiesList: (filters) => [...wardKeys.amenities(), 'list', { filters }],
  amenity: (id) => [...wardKeys.amenities(), id],
  staff: () => [...wardKeys.all, 'staff'],
  wardStaff: (wardId, category) => [...wardKeys.detail(wardId), 'staff', { category }],
  staffAssignments: () => [...wardKeys.all, 'staffAssignments'],
  staffAssignmentsList: (filters) => [...wardKeys.staffAssignments(), 'list', { filters }],
  staffAssignment: (id) => [...wardKeys.staffAssignments(), id],
  practitionerAssignments: (practitionerId) => [...wardKeys.staffAssignments(), 'practitioner', practitionerId],
  staffRoles: () => [...wardKeys.all, 'staffRoles'],
  staffRolesList: (filters) => [...wardKeys.staffRoles(), 'list', { filters }],
};

const wardBoardAssignmentKeys = {
  context: () => [...wardBoardBaseKeys.all, 'context'],
  lists: () => wardBoardBaseKeys.lists(),
};

function invalidateWardBedState(queryClient, wardId) {
  if (!wardId) return;

  queryClient.invalidateQueries({ queryKey: wardKeys.wardBedsRoot(wardId) });
  queryClient.invalidateQueries({ queryKey: wardKeys.wardBedMap(wardId) });
  queryClient.invalidateQueries({ queryKey: wardKeys.detail(wardId), exact: true });
}

function invalidateWardSectionState(queryClient, wardId) {
  if (!wardId) return;

  queryClient.invalidateQueries({ queryKey: wardKeys.wardSections(wardId) });
  queryClient.invalidateQueries({ queryKey: wardKeys.wardBedMap(wardId) });
  queryClient.invalidateQueries({ queryKey: wardKeys.detail(wardId), exact: true });
}

export function invalidateWardBoardAssignmentState(queryClient) {
  queryClient.invalidateQueries({ queryKey: wardBoardAssignmentKeys.context() });
  queryClient.invalidateQueries({ queryKey: wardBoardAssignmentKeys.lists() });
}

/**
 * Get wards API root information
 * @returns {Object} Query result
 */
export function useWardsRoot() {
  return useQuery({
    queryKey: wardKeys.all,
    queryFn: ({ signal }) => wardsApi.getWardsRoot({ signal }),
  });
}

// Size the directory placeholders without persisting names, bed identifiers,
// assignments or live capacity. The bed map always comes from its own request.
function wardStructure(wards) {
  if (!Array.isArray(wards) || wards.length > 100) return null;
  let beds = 0;
  for (const ward of wards) {
    if (!Number.isSafeInteger(ward?.total_beds) || ward.total_beds < 0) return null;
    beds += ward.total_beds;
  }
  return beds <= 100000 ? { pageSize: 100, rows: wards.length, beds } : null;
}

/**
 * Get wards list with optional filtering
 * @param {Object} filters - Query parameters for filtering
 * @param {Object} options - React Query options
 * @returns {Object} Query result
 */
export function useWards(filters = {}, options = {}) {
  const scope = useCatalogRequestScope();
  const auth = useContext(AuthContext);
  const firstPage = Object.keys(filters).every(key => key === 'search' && filters.search === undefined);
  return useStaticCatalogQuery({
    queryKey: isRustV2ApiMode() ? wardKeys.directory(scope, filters) : wardKeys.list(filters),
    queryFn: ({ signal }) => wardsApi.getWards({ ...filters, signal }),
    ...options,
  }, {
    catalog: 'wards',
    variant: 100,
    eligible: firstPage && Object.keys(options).length === 0 && Boolean(scope) && optionalReadAccess(auth?.user).wardWork,
    project: wardStructure,
  });
}

/**
 * Search wards by name for picker UIs
 * @param {Object} filters - Optional filters
 * @param {Object} options - Search options
 * @returns {Object} Search query result
 */
export function useWardSearch(filters = {}, options = {}) {
  return useSearchQuery(
    [...wardKeys.search(), { filters }],
    (query, requestOptions) => wardsApi.searchWards(query, {
      ...filters,
      signal: requestOptions?.signal,
    }),
    {
      staleTime: 60 * 1000,
      ...options,
    }
  );
}

/**
 * Get a single ward by ID
 * @param {string} id - Ward ID
 * @returns {Object} Query result
 */
export function useWard(id) {
  return useQuery({
    queryKey: wardKeys.detail(id),
    queryFn: ({ signal }) => wardsApi.getWard(id, { signal }),
    enabled: !!id, // Only run the query if we have an ID

  });
}

/**
 * Create a new ward (admin only)
 * @returns {Object} Mutation result
 */
export function useCreateWard() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data) => wardsApi.createWard(data),
    onSuccess: () => {
      // Invalidate the wards list query to refetch
      queryClient.invalidateQueries({ queryKey: wardKeys.lists() });
    },
  });
}

/**
 * Update an existing ward (admin only)
 * @returns {Object} Mutation result
 */
export function useUpdateWard() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }) => wardsApi.updateWard(id, data),

    // Optimistic update - immediately update UI before server responds
    onMutate: async ({ id, data }) => {
      // Cancel any outgoing refetches so they don't overwrite our optimistic update
      await queryClient.cancelQueries({ queryKey: wardKeys.detail(id) });

      // Snapshot the previous value
      const previousWard = queryClient.getQueryData(wardKeys.detail(id));

      // Optimistically update to the new value
      queryClient.setQueryData(wardKeys.detail(id), (old) => ({
        ...old,
        ...data,
      }));

      // Return context with the previous value for potential rollback
      return { previousWard, id };
    },

    // If mutation fails, rollback to the previous value
    onError: (err, variables, context) => {
      if (context?.previousWard) {
        queryClient.setQueryData(
          wardKeys.detail(context.id),
          context.previousWard
        );
      }
    },

    // Always refetch after error or success to ensure consistency
    onSettled: (data, error, variables) => {
      queryClient.invalidateQueries({
        queryKey: wardKeys.detail(variables.id)
      });
      queryClient.invalidateQueries({
        queryKey: wardKeys.lists()
      });
    },
  });
}

/**
 * Delete a ward (admin only)
 * @returns {Object} Mutation result
 */
export function useDeleteWard() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id) => wardsApi.deleteWard(id),
    onSuccess: (data, variables) => {
      // Invalidate the ward detail query
      queryClient.invalidateQueries({ 
        queryKey: wardKeys.detail(variables) 
      });
      // Also invalidate the list to reflect changes
      queryClient.invalidateQueries({ 
        queryKey: wardKeys.lists() 
      });
    },
  });
}

/**
 * Get beds list with optional filtering
 * @param {Object} filters - Query parameters for filtering
 * @returns {Object} Query result
 */
export function useBeds(filters = {}) {
  return useQuery({
    queryKey: wardKeys.bedsList(filters),
    queryFn: ({ signal }) => wardsApi.getBeds({ ...filters, signal }),
  });
}

/**
 * Get beds for a specific ward
 * @param {string} wardId - Ward ID
 * @param {Object} filters - Additional query parameters
 * @returns {Object} Query result
 */
export function useWardBeds(wardId, filters = {}) {
  return useQuery({
    queryKey: wardKeys.wardBeds(wardId, filters),
    queryFn: ({ signal }) => wardsApi.getBeds({ ward: wardId, ...filters, signal }),
    enabled: !!wardId,
  });
}

/**
 * Get the complete operational bed map for a ward.
 * @param {string} wardId - Ward ID
 * @returns {Object} Query result
 */
export function useWardBedMap(wardId) {
  return useQuery({
    queryKey: wardKeys.wardBedMap(wardId),
    queryFn: ({ signal }) => wardsApi.getBedMap(wardId, { signal }),
    enabled: !!wardId,
  });
}

/**
 * Get a single bed by ID
 * @param {string} id - Bed ID
 * @returns {Object} Query result
 */
export function useBed(id) {
  return useQuery({
    queryKey: wardKeys.bed(id),
    queryFn: ({ signal }) => wardsApi.getBed(id, { signal }),
    enabled: !!id,
  });
}

/**
 * Create a new bed (admin only)
 * @returns {Object} Mutation result
 */
export function useCreateBed() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data) => wardsApi.createBed(data),
    onSuccess: (data) => {
      // Invalidate the beds list query to refetch
      queryClient.invalidateQueries({ queryKey: wardKeys.beds() });

      // If the bed has a ward, also invalidate that ward's beds
      invalidateWardBedState(queryClient, data?.ward ?? data?.ward_id);
    },
  });
}

/**
 * Update an existing bed (admin only)
 * @returns {Object} Mutation result
 */
export function useUpdateBed() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }) => wardsApi.updateBed(id, data),
    onSuccess: (responseData, variables) => {
      // Update the cache for this specific bed
      queryClient.invalidateQueries({ 
        queryKey: wardKeys.bed(variables.id) 
      });

      // Invalidate the beds list
      queryClient.invalidateQueries({ 
        queryKey: wardKeys.beds() 
      });

      // If the bed has a ward, also invalidate that ward's beds
      invalidateWardBedState(queryClient, responseData?.ward ?? responseData?.ward_id);

      // If the bed was moved from one ward to another, invalidate both wards
      invalidateWardBedState(queryClient, variables.data?.ward ?? variables.data?.ward_id);
    },
  });
}

/**
 * Delete a bed (admin only)
 * @returns {Object} Mutation result
 */
export function useDeleteBed() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id }) => {
      // wardId is optional and used only for cache invalidation
      return wardsApi.deleteBed(id);
    },
    onSuccess: (data, variables) => {
      // Invalidate the bed detail query
      queryClient.invalidateQueries({ 
        queryKey: wardKeys.bed(variables.id) 
      });

      // Invalidate the beds list
      queryClient.invalidateQueries({ 
        queryKey: wardKeys.beds() 
      });

      // If wardId was provided, invalidate that ward's beds
      invalidateWardBedState(queryClient, variables.wardId);
    },
  });
}

/**
 * Get transfers list with optional filtering
 * @param {Object} filters - Query parameters for filtering
 * @returns {Object} Query result
 */
export function useTransfers(filters = {}) {
  return useQuery({
    queryKey: wardKeys.transfersList(filters),
    queryFn: ({ signal }) => wardsApi.getTransfers({ ...filters, signal }),
  });
}

/**
 * Create a new transfer
 * @returns {Object} Mutation result
 */
export function useCreateTransfer() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data) => wardsApi.createTransfer(data),
    onSuccess: (data, variables) => {
      // Invalidate the transfers list
      queryClient.invalidateQueries({ 
        queryKey: wardKeys.transfers() 
      });

      // Invalidate the beds lists since bed assignments may have changed
      queryClient.invalidateQueries({ 
        queryKey: wardKeys.beds() 
      });

      // If we know the source and destination wards, invalidate their beds too
      invalidateWardBedState(queryClient, data?.source_ward ?? variables?.source_ward);
      invalidateWardBedState(queryClient, data?.destination_ward ?? variables?.destination_ward);
    },
  });
}

/**
 * Get admissions list with optional filtering
 * @param {Object} filters - Query parameters for filtering
 * @param {Object} options - Additional query options
 * @returns {Object} Query result
 */
export function useAdmissions(filters = {}, options = {}) {
  return useQuery({
    queryKey: wardKeys.admissionsList(filters),
    queryFn: ({ signal }) => wardsApi.getAdmissions(filters, { signal }),
    ...options,
  });
}

/**
 * Get allocation logs list with optional filtering
 * @param {Object} filters - Query parameters for filtering
 * @returns {Object} Query result
 */
export function useAllocationLogs(filters = {}) {
  return useQuery({
    queryKey: wardKeys.allocationLogsList(filters),
    queryFn: ({ signal }) => wardsApi.getAllocationLogs({ ...filters, signal }),
  });
}

// =============================================================================
// WARD SECTIONS HOOKS
// =============================================================================

/**
 * Get all ward sections with optional filtering
 * @param {Object} filters - Query parameters for filtering
 * @param {Object} options - Additional query options
 * @returns {Object} Query result
 */
export function useSections(filters = {}, options = {}) {
  return useQuery({
    queryKey: wardKeys.sectionsList(filters),
    queryFn: ({ signal }) => wardsApi.getSections({ ...filters, signal }),
    ...options,
  });
}

/**
 * Get sections for a specific ward
 * @param {string} wardId - Ward ID
 * @param {Object} options - Additional query options
 * @returns {Object} Query result
 */
export function useWardSections(wardId, options = {}) {
  return useQuery({
    queryKey: wardKeys.wardSections(wardId),
    queryFn: ({ signal }) => wardsApi.getWardSections(wardId, { signal }),
    enabled: !!wardId,
    ...options,
  });
}

/**
 * Get a single section by ID
 * @param {string} id - Section ID
 * @param {Object} options - Additional query options
 * @returns {Object} Query result
 */
export function useSection(id, options = {}) {
  return useQuery({
    queryKey: wardKeys.section(id),
    queryFn: ({ signal }) => wardsApi.getSection(id, { signal }),
    enabled: !!id,
    ...options,
  });
}

/**
 * Get beds in a specific section
 * @param {string} sectionId - Section ID
 * @param {Object} options - Additional query options
 * @returns {Object} Query result
 */
export function useSectionBeds(sectionId, options = {}) {
  return useQuery({
    queryKey: wardKeys.sectionBeds(sectionId),
    queryFn: ({ signal }) => wardsApi.getSectionBeds(sectionId, {}, { signal }),
    enabled: !!sectionId,
    ...options,
  });
}

/**
 * Create a new ward section (admin only)
 * @returns {Object} Mutation result
 */
export function useCreateSection() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data) => wardsApi.createSection(data),
    onSuccess: (data) => {
      // Invalidate sections list
      queryClient.invalidateQueries({ queryKey: wardKeys.sections() });

      // If section has a ward, invalidate that ward's sections
      invalidateWardSectionState(queryClient, data?.ward ?? data?.ward_id);
    },
  });
}

/**
 * Update an existing ward section (admin only)
 * @returns {Object} Mutation result
 */
export function useUpdateSection() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }) => wardsApi.updateSection(id, data),
    onSuccess: (responseData, variables) => {
      // Update the cache for this specific section
      queryClient.invalidateQueries({
        queryKey: wardKeys.section(variables.id)
      });

      // Invalidate sections list
      queryClient.invalidateQueries({
        queryKey: wardKeys.sections()
      });

      // If section has a ward, invalidate that ward's sections
      invalidateWardSectionState(queryClient, responseData?.ward ?? responseData?.ward_id);
      invalidateWardSectionState(queryClient, variables.data?.ward ?? variables.data?.ward_id);
    },
  });
}

/**
 * Delete a ward section (admin only)
 * @returns {Object} Mutation result
 */
export function useDeleteSection() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id }) => {
      // wardId is optional and used only for cache invalidation
      return wardsApi.deleteSection(id);
    },
    onSuccess: (data, variables) => {
      // Invalidate the section detail query
      queryClient.invalidateQueries({
        queryKey: wardKeys.section(variables.id)
      });

      // Invalidate sections list
      queryClient.invalidateQueries({
        queryKey: wardKeys.sections()
      });

      // If wardId was provided, invalidate that ward's sections
      invalidateWardSectionState(queryClient, variables.wardId);
    },
  });
}

// =============================================================================
// BED AMENITIES HOOKS
// =============================================================================

/**
 * Get all bed amenities with optional filtering
 * @param {Object} filters - Query parameters for filtering
 * @param {Object} options - Additional query options
 * @returns {Object} Query result
 */
export function useAmenities(filters = {}, options = {}) {
  return useQuery({
    queryKey: wardKeys.amenitiesList(filters),
    queryFn: ({ signal }) => wardsApi.getAmenities({ ...filters, signal }),
    ...options,
  });
}

/**
 * Get a single amenity by ID
 * @param {string} id - Amenity ID
 * @param {Object} options - Additional query options
 * @returns {Object} Query result
 */
export function useAmenity(id, options = {}) {
  return useQuery({
    queryKey: wardKeys.amenity(id),
    queryFn: ({ signal }) => wardsApi.getAmenity(id, { signal }),
    enabled: !!id,
    ...options,
  });
}

/**
 * Create a new bed amenity (admin only)
 * @returns {Object} Mutation result
 */
export function useCreateAmenity() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data) => wardsApi.createAmenity(data),
    onSuccess: () => {
      // Invalidate amenities list
      queryClient.invalidateQueries({ queryKey: wardKeys.amenities() });
    },
  });
}

/**
 * Update an existing bed amenity (admin only)
 * @returns {Object} Mutation result
 */
export function useUpdateAmenity() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }) => wardsApi.updateAmenity(id, data),
    onSuccess: (responseData, variables) => {
      // Update the cache for this specific amenity
      queryClient.invalidateQueries({
        queryKey: wardKeys.amenity(variables.id)
      });

      // Invalidate amenities list
      queryClient.invalidateQueries({
        queryKey: wardKeys.amenities()
      });
    },
  });
}

/**
 * Delete a bed amenity (admin only)
 * @returns {Object} Mutation result
 */
export function useDeleteAmenity() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id) => wardsApi.deleteAmenity(id),
    onSuccess: (data, variables) => {
      // Invalidate the amenity detail query
      queryClient.invalidateQueries({
        queryKey: wardKeys.amenity(variables)
      });

      // Invalidate amenities list
      queryClient.invalidateQueries({
        queryKey: wardKeys.amenities()
      });
    },
  });
}

// =============================================================================
// AVAILABLE BEDS HOOKS
// =============================================================================

/**
 * Get available beds with advanced filtering
 * @param {Object} filters - Query parameters:
 *   - ward: Ward ID
 *   - section: Section ID
 *   - gender: Patient gender (M/F) for automatic compatibility filtering
 *   - accommodation_tier: Tier (open, semi_private, private, vip)
 *   - isolation_capable: Boolean for isolation capability
 *   - amenities: Comma-separated amenity codes
 * @param {Object} options - Additional query options
 * @returns {Object} Query result
 */
export function useAvailableBeds(filters = {}, options = {}) {
  return useQuery({
    queryKey: wardKeys.availableBeds(filters),
    queryFn: ({ signal }) => wardsApi.getAvailableBeds({ ...filters, signal }),
    ...options,
  });
}

// =============================================================================
// WARD STAFF HOOKS
// =============================================================================

/**
 * Get staff assigned to a ward
 * @param {string} wardId - Ward ID
 * @param {string|null} category - Optional role category filter ('nursing', 'medical', 'allied')
 * @param {Object} options - Additional query options
 * @returns {Object} Query result with staff list containing id, full_name, role_name
 */
export function useWardStaff(wardId, category = null, options = {}) {
  return useQuery({
    queryKey: wardKeys.wardStaff(wardId, category),
    queryFn: ({ signal }) => {
      const params = category ? { category, signal } : { signal };
      return wardsApi.getWardStaff(wardId, params);
    },
    enabled: !!wardId,
    placeholderData: [],
    ...options,
  });
}

/**
 * Get detailed staff assignments (for management UI)
 * @param {Object} filters - Query parameters (ward, practitioner, category, show_inactive)
 * @param {Object} options - Additional query options
 * @returns {Object} Query result with detailed assignment data
 */
export function useStaffAssignments(filters = {}, options = {}) {
  return useQuery({
    queryKey: wardKeys.staffAssignmentsList(filters),
    queryFn: ({ signal }) => wardsApi.getStaffAssignments({ ...filters, signal }),
    ...options,
  });
}

/**
 * Get ward assignments for a specific practitioner
 * @param {string} practitionerId - Practitioner ID
 * @param {Object} options - Additional query options
 * @returns {Object} Query result with practitioner's ward assignments
 */
export function usePractitionerAssignments(practitionerId, options = {}) {
  return useQuery({
    queryKey: wardKeys.practitionerAssignments(practitionerId),
    queryFn: ({ signal }) => wardsApi.getStaffAssignmentsByPractitioner(practitionerId, { signal }),
    enabled: !!practitionerId,
    placeholderData: [],
    ...options,
  });
}

/**
 * Get staff roles (for assignment forms)
 * @param {Object} filters - Query parameters (category, show_inactive)
 * @param {Object} options - Additional query options
 * @returns {Object} Query result with staff roles
 */
export function useStaffRoles(filters = {}, options = {}) {
  return useQuery({
    queryKey: wardKeys.staffRolesList(filters),
    queryFn: ({ signal }) => wardsApi.getStaffRoles({ ...filters, signal }),
    ...options,
  });
}

/**
 * Create a new staff assignment
 * @returns {Object} Mutation result
 */
export function useCreateStaffAssignment() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data) => wardsApi.createStaffAssignment(data),
    onSuccess: (responseData, variables) => {
      // Invalidate staff assignments list
      queryClient.invalidateQueries({ queryKey: wardKeys.staffAssignments() });
      invalidateWardBoardAssignmentState(queryClient);

      // Invalidate ward staff (lightweight endpoint)
      if (variables.ward) {
        queryClient.invalidateQueries({
          queryKey: wardKeys.wardStaff(variables.ward, null)
        });
      }

      // Invalidate practitioner assignments
      if (variables.practitioner) {
        queryClient.invalidateQueries({
          queryKey: wardKeys.practitionerAssignments(variables.practitioner)
        });
      }
    },
  });
}

/**
 * Update an existing staff assignment
 * @returns {Object} Mutation result
 */
export function useUpdateStaffAssignment() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }) => wardsApi.updateStaffAssignment(id, data),
    onSuccess: (responseData, variables) => {
      // Invalidate the specific assignment
      queryClient.invalidateQueries({
        queryKey: wardKeys.staffAssignment(variables.id)
      });

      // Invalidate staff assignments list
      queryClient.invalidateQueries({ queryKey: wardKeys.staffAssignments() });
      invalidateWardBoardAssignmentState(queryClient);

      // Invalidate ward staff queries
      if (responseData?.ward) {
        queryClient.invalidateQueries({
          queryKey: wardKeys.wardStaff(responseData.ward, null)
        });
      }

      // Invalidate practitioner assignments
      if (responseData?.practitioner) {
        queryClient.invalidateQueries({
          queryKey: wardKeys.practitionerAssignments(responseData.practitioner)
        });
      }
    },
  });
}

/**
 * Delete a staff assignment
 * @returns {Object} Mutation result
 */
export function useDeleteStaffAssignment() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id) => wardsApi.deleteStaffAssignment(id),
    onSuccess: () => {
      // Invalidate all staff assignment related queries
      queryClient.invalidateQueries({ queryKey: wardKeys.staffAssignments() });
      queryClient.invalidateQueries({ queryKey: wardKeys.staff() });
      invalidateWardBoardAssignmentState(queryClient);
    },
  });
}
