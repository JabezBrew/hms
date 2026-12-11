import { hashQueryValue } from '@/shared/lib/privateQueryKey';

export const membershipKeys = {
  all: scope => ['laboratory', 'panel-membership', scope],
  detail: (scope, panelId) => [...membershipKeys.all(scope), hashQueryValue(panelId)],
};
