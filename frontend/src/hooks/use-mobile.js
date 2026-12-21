import { useCallback, useMemo, useSyncExternalStore } from 'react'


export function useIsMobile(query = '(width < 48rem)') {
  const media = useMemo(() => typeof window === 'undefined' ? null : window.matchMedia(query), [query])
  const subscribe = useCallback((notify) => {
    media.addEventListener('change', notify)
    return () => media.removeEventListener('change', notify)
  }, [media])
  return useSyncExternalStore(subscribe, () => media.matches, () => false)
}
