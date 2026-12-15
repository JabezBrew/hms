import { pageActions, pageAliases } from './omniActions'

function normalize(text) {
  return text.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

function indexItem(page) {
  const action = pageActions.get(page.path)
  const label = normalize(page.label)
  const title = normalize(page.title || page.label)
  const phrases = new Set([
    label, ...page.keywords.map(normalize),
    ...(pageAliases.get(page.path) || []).map(normalize),
    ...(action ? [normalize(action.label), ...action.keywords.map(normalize)] : []),
  ])
  phrases.delete('')
  const initials = new Set()
  const words = new Set()
  for (const phrase of phrases) {
    const parts = phrase.split(' ')
    for (const word of parts) words.add(word)
    if (parts.length > 1) initials.add(parts.map(word => word[0]).join(''))
  }
  return { page, action, label, title, phrases, words: [...words], initials }
}

export function indexPages(pages) {
  return pages.map(indexItem)
}

// One missing, extra, substituted or transposed letter. This runs only on
// navigation words, never on names, identifiers or any server result.
function nearWord(a, b) {
  if (a.length < 4 || b.length < 4 || Math.abs(a.length - b.length) > 1) return false
  if (a.length > b.length) return nearWord(b, a)
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  if (a.length !== b.length) return a.slice(i) === b.slice(i + 1)
  return a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
}

function scorePage(entry, query, tokens) {
  if (entry.title === query) return 1050
  if (entry.label === query) return 1000
  if (entry.phrases.has(query)) return 950
  if (entry.initials.has(query)) return 900
  if (entry.label.startsWith(query)) return 850
  if (nearWord(query, entry.label)) return 700
  let score = 0
  for (const token of tokens) {
    let best = 0
    for (const word of entry.words) {
      if (word === token) {
        best = 80
        break
      }
      if (word.startsWith(token)) best = 60
      else if (best < 40 && token.length >= 3 && word.includes(token)) best = 40
      else if (best === 0 && nearWord(token, word)) best = 15
    }
    if (!best) return 0
    score += best + (entry.label.includes(token) ? 10 : 0)
  }
  return score / tokens.length
}

export function findPages(index, text, pagesOnly = false) {
  if (!text) return pagesOnly ? index.map(entry => entry.page) : []
  const query = normalize(text)
  if (!query) return []
  const tokens = query.split(' ')
  const hits = []
  for (const entry of index) {
    const score = scorePage(entry, query, tokens)
    if (score) hits.push({ entry, score })
  }
  hits.sort((a, b) => b.score - a.score || a.entry.label.length - b.entry.label.length)
  return hits.slice(0, pagesOnly ? hits.length : 8).map(({ entry }) =>
    !pagesOnly && entry.action
      ? { ...entry.page, label: entry.action.label, action: true }
      : entry.page
  )
}
