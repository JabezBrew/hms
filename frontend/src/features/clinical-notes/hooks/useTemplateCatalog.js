import { useStaticCatalogQuery } from '@/shared/hooks/useStaticCatalogQuery';
import { readTemplateEvidence } from '../api/templateHistory';
import { noteWorkspaceApi } from '../api/workspace';
import { noteKeys } from '../keys';

// Only the geometry of an unfiltered active page is safe to reuse. Even the
// summaries contain private titles, owner information and revision identifiers.
function pageGeometry(pageSize) {
  return (page) => Array.isArray(page?.rows) && page.rows.length <= pageSize
    ? { pageSize, rows: page.rows.length }
    : null;
}
const pageParams = new Set(['limit', 'activity', 'note_type', 'search', 'cursor']);
const pickerGeometry = pageGeometry(15);
const catalogGeometry = pageGeometry(25);

export function useTemplateCatalog({ scope, params, search, onDenied }) {
  const { limit, activity, note_type: noteType, cursor } = params;
  return useStaticCatalogQuery({
    queryKey: noteKeys.catalog(scope, params),
    queryFn: ({ signal }) => readTemplateEvidence(
      () => noteWorkspaceApi.templates(params, { signal }), signal, onDenied,
    ),
    retry: false,
    refetchOnMount: 'always',
    staleTime: 0,
    gcTime: 0,
  }, {
    catalog: 'templates',
    variant: limit,
    eligible: (limit === 15 || limit === 25) && activity === 'active'
      && !search && !params.search && !cursor && !noteType
      && Object.keys(params).every(key => pageParams.has(key)),
    project: limit === 15 ? pickerGeometry : catalogGeometry,
  });
}
