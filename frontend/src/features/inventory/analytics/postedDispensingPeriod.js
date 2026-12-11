export const postedDispensingPeriods = new Map([
  ['7d', { days: 7, label: 'Last 7 days' }],
  ['30d', { days: 30, label: 'Last 30 days' }],
  ['90d', { days: 90, label: 'Last 90 days' }],
  ['1y', { days: 365, label: 'Last 365 days' }],
])

export const postedDispensingPeriod = value => postedDispensingPeriods.has(value) ? value : '30d'

export function postedDispensingWindow(period, through) {
  const { days } = postedDispensingPeriods.get(period)
  return {
    startAt: new Date(through - days * 86400000).toISOString(),
    endAt: new Date(through).toISOString(),
  }
}
