// The cursor bridge includes the first unseen record as a lower bound.
export function formatBillingListCount(data, singular, plural = `${singular}s`) {
  const count = data?.count ?? data?.total ?? data?.results?.length ?? 0;
  const approximate = data?.count_exact === false || data?.total_is_lower_bound === true;
  return `${approximate ? 'At least ' : ''}${count} ${count === 1 ? singular : plural} found`;
}
