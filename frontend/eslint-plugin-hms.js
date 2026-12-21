/**
 * Local HMS ESLint rules converting formerly prose-only AGENTS.md / skill rules
 * into executable compile/lint errors.
 */
import path from 'node:path'

const PHI_KEY_PATTERN =
  /^(?:mrn|patient_?name|full_?name|first_?name|last_?name|date_?of_?birth|dob|phone_?number|raw_?url|clinical_?note|note_?body|diagnosis_?text|patient_?mrn|national_?id)$/i

const PHI_STRING_PATTERN =
  /\b(?:mrn|patientName|patient_name|fullName|full_name|dateOfBirth|rawUrl|clinicalNote|noteBody)\b/i

const ALLOWED_PAGES_FILES = new Set([
  'UnauthorizedPage.jsx',
  'FeatureUnavailablePage.jsx',
])

const STANDALONE_CLINICAL_PREFIXES = [
  '/nursing/',
  '/vitals/',
  '/fluid-balance/',
  '/mar/',
  '/medications/',
  '/clinical-notes/',
  '/lab-results/',
  '/allergies/',
  '/problems/',
]

function checkQueryKeyNode(context, node) {
  if (!node) return
  if (node.type === 'Identifier' && PHI_KEY_PATTERN.test(node.name)) {
    context.report({
      node,
      message: `Do not place PHI identifier "${node.name}" directly in a React Query key; pass an opaque ID or hashQueryValue(...) instead.`,
    })
    return
  }
  if (node.type === 'MemberExpression') {
    if (
      !node.computed &&
      node.property?.type === 'Identifier' &&
      PHI_KEY_PATTERN.test(node.property.name)
    ) {
      context.report({
        node,
        message: `Do not place PHI property ".${node.property.name}" directly in a React Query key; use an opaque ID or hashQueryValue(...).`,
      })
      return
    }
    if (
      !node.computed &&
      node.object?.type === 'MemberExpression' &&
      node.object.property?.name === 'location' &&
      ['href', 'pathname', 'search'].includes(node.property?.name)
    ) {
      context.report({
        node,
        message: 'Do not place raw browser URL values in React Query keys; use route templates or sanitized enum params.',
      })
      return
    }
    if (
      !node.computed &&
      node.object?.type === 'Identifier' &&
      node.object.name === 'location' &&
      ['href', 'pathname', 'search'].includes(node.property?.name)
    ) {
      context.report({
        node,
        message: 'Do not place raw browser URL values in React Query keys.',
      })
      return
    }
  }
  if (node.type === 'ArrayExpression') {
    for (const el of node.elements) {
      if (el) checkQueryKeyNode(context, el.type === 'SpreadElement' ? el.argument : el)
    }
  } else if (node.type === 'ObjectExpression') {
    for (const prop of node.properties) {
      if (prop.type === 'Property') {
        if (prop.key?.type === 'Identifier' && PHI_KEY_PATTERN.test(prop.key.name)) {
          context.report({
            node: prop,
            message: `Do not place PHI field "${prop.key.name}" in a React Query key; sanitize or hash it first.`,
          })
        } else {
          checkQueryKeyNode(context, prop.value)
        }
      } else if (prop.type === 'SpreadElement') {
        checkQueryKeyNode(context, prop.argument)
      }
    }
  } else if (node.type === 'TemplateLiteral') {
    for (const expr of node.expressions) {
      checkQueryKeyNode(context, expr)
    }
  } else if (node.type === 'Literal' && typeof node.value === 'string' && PHI_STRING_PATTERN.test(node.value)) {
    // Allow static namespace strings like 'clinical-notes'; only flag exact PHI field strings with interpolation cues
    if (PHI_KEY_PATTERN.test(node.value.trim())) {
      context.report({
        node,
        message: `Avoid PHI literal "${node.value}" in a React Query key.`,
      })
    }
  }
}

export const hmsPlugin = {
  meta: { name: 'eslint-plugin-hms' },
  rules: {
    'no-dangerously-set-inner-html': {
      meta: {
        type: 'problem',
        docs: { description: 'Disallow dangerouslySetInnerHTML in clinical UI surfaces.' },
      },
      create(context) {
        return {
          JSXAttribute(node) {
            if (node.name?.name === 'dangerouslySetInnerHTML') {
              context.report({
                node,
                message: 'dangerouslySetInnerHTML is forbidden in HMS UI; render structured React elements instead.',
              })
            }
          },
        }
      },
    },

    'no-legacy-lib-api': {
      meta: {
        type: 'problem',
        docs: { description: 'Disallow importing legacy monolithic src/lib/api.js; use feature or shared API modules.' },
      },
      create(context) {
        return {
          ImportDeclaration(node) {
            const source = node.source?.value
            if (typeof source !== 'string') return
            if (
              source === '@/lib/api' ||
              source === '@/lib/api.js' ||
              /(?:^|\/)lib\/api(?:\.js)?$/.test(source)
            ) {
              context.report({
                node,
                message: 'Do not import legacy monolithic lib/api.js; use feature/shared API modules or @/lib/api/v2.',
              })
            }
          },
        }
      },
    },

    'no-phi-in-query-keys': {
      meta: {
        type: 'problem',
        docs: { description: 'Disallow raw PHI identifiers or raw URLs in TanStack Query keys.' },
      },
      create(context) {
        return {
          Property(node) {
            const keyName =
              node.key?.type === 'Identifier'
                ? node.key.name
                : node.key?.type === 'Literal'
                  ? node.key.value
                  : null
            if (keyName === 'queryKey') {
              checkQueryKeyNode(context, node.value)
            }
          },
        }
      },
    },

    'no-console-log': {
      meta: {
        type: 'problem',
        docs: { description: 'Disallow console.log in production frontend code to prevent PHI/token leakage.' },
      },
      create(context) {
        return {
          CallExpression(node) {
            if (
              node.callee?.type === 'MemberExpression' &&
              node.callee.object?.type === 'Identifier' &&
              node.callee.object.name === 'console' &&
              node.callee.property?.type === 'Identifier' &&
              node.callee.property.name === 'log'
            ) {
              context.report({
                node,
                message: 'Do not use console.log in production HMS frontend code (PHI/token leakage risk).',
              })
            }
          },
        }
      },
    },

    'no-pages-workflow-logic': {
      meta: {
        type: 'problem',
        docs: { description: 'Keep src/pages/* restricted to global denied/unavailable compatibility wrappers.' },
      },
      create(context) {
        const filename = context.filename || ''
        const normalized = filename.replace(/\\/g, '/')
        const marker = '/src/pages/'
        const idx = normalized.indexOf(marker)
        if (idx === -1) return {}
        const rel = normalized.slice(idx + marker.length)
        if (ALLOWED_PAGES_FILES.has(path.basename(rel)) && !rel.includes('/')) {
          return {}
        }
        return {
          Program(node) {
            context.report({
              node,
              message: `Product workflow pages belong in src/features/<domain>/pages/, not src/pages/${rel}.`,
            })
          },
        }
      },
    },

    'no-clinical-patient-route': {
      meta: {
        type: 'problem',
        docs: { description: 'Prevent standalone patient clinical-data routes outside Patient Chronicle.' },
      },
      create(context) {
        return {
          Property(node) {
            const keyName =
              node.key?.type === 'Identifier'
                ? node.key.name
                : node.key?.type === 'Literal'
                  ? node.key.value
                  : null
            if (keyName !== 'path') return
            if (node.value?.type !== 'Literal' || typeof node.value.value !== 'string') return
            const routePath = node.value.value
            const hasPatientParam = /:(?:patientId|patient_id|id)(?:\/|$)/.test(routePath)
            if (
              hasPatientParam &&
              STANDALONE_CLINICAL_PREFIXES.some((prefix) => routePath.startsWith(prefix))
            ) {
              context.report({
                node: node.value,
                message: `Standalone clinical patient route "${routePath}" violates Patient Chronicle placement; mount patient clinical data under /patients/:id/... or inside a Chronicle panel.`,
              })
            }
          },
        }
      },
    },

    'no-unsafe-browser-storage': {
      meta: {
        type: 'problem',
        docs: { description: 'Disallow direct localStorage writes outside safe-storage.js and forbid tokens/PHI in browser storage.' },
      },
      create(context) {
        const normalized = (context.filename || '').replace(/\\/g, '/')
        const file = normalized.split('/src/').at(-1)
        const approved = new Set([
          'lib/auth-storage.js', 'lib/auth/sessionBoundary.js', 'components/theme-provider.jsx',
          'components/ui/slideOverWidth.js', 'components/ui/timeline-window/readerGeometry.js',
          'shared/components/omni-search/OmniSearchProvider.jsx',
        ])
        const name = node => node?.name ?? node?.value ?? node?.property?.name ?? node?.property?.value
        const sensitive = /(?:refresh_?token|access_?token|jwt|password|mrn|patient_?(?:name|id)|clinical_?note|admission_?id|appointment_?id|recovery_?code|secret)/i
        const storage = new Set(['localStorage', 'sessionStorage'])
        return {
          ImportDeclaration(node) {
            if (/\/safe-storage(?:\.js)?$/.test(node.source.value) && !approved.has(file)) {
              context.report({ node, message: 'Use a reviewed preference helper instead of importing browser storage.' })
            }
          },
          AssignmentExpression(node) {
            if (storage.has(name(node.left?.object)) || name(node.left?.object) === 'history' || (name(node.left) === 'cookie' && file !== 'components/ui/sidebar.jsx')) {
              context.report({ node, message: 'Do not persist browser data by direct assignment.' })
            }
          },
          CallExpression(node) {
            if (node.callee?.type !== 'MemberExpression') return
            const obj = name(node.callee.object)
            const prop = name(node.callee.property)
            const [key, value] = node.arguments
            const inFile = path => file === path
            const reject = message => context.report({ node, message })
            if ((obj === 'indexedDB' && prop === 'open' && !inFile('lib/cockpit-cache.js'))
              || (obj === 'caches' && prop === 'open' && !normalized.endsWith('/public/hms-static-sw.js'))) {
              reject('Persistent caches are limited to approved non-clinical storage.')
            }
            if (obj === 'clipboard' && ['write', 'writeText'].includes(prop)
              && !inFile('lib/sensitiveClipboard.js') && !inFile('app/AppFailureState.jsx')) {
              reject('Use copySensitiveText for a deliberate, confirmed clipboard transfer.')
            }
            if (obj === 'history' && ['pushState', 'replaceState'].includes(prop)
              && !inFile('app/privateHistory.js') && !inFile('lib/resetLink.js')) {
              reject('Use the private router to keep sensitive values out of browser history.')
            }
            if (['safeStorage', 'rawStorage'].includes(obj) && ['set', 'setJSON'].includes(prop)) {
              if (!approved.has(file) || sensitive.test(key?.value)) reject('New browser persistence requires a reviewed storage policy.')
            }
            if (!storage.has(obj) || prop !== 'setItem') return
            if (sensitive.test(key?.value)) return reject('Never store auth tokens or PHI in browser storage.')
            if (obj === 'localStorage' && !inFile('lib/safe-storage.js')) {
              reject('Do not write directly to localStorage. Use src/lib/safe-storage.js.')
            }
            if (obj === 'sessionStorage'
              && !(inFile('lib/auth/useAuthProviderController.js') && key?.value === 'hms.pendingLoginToast' && value?.value === '1')
              && !(inFile('lib/api/v2/writeUncertainty.js') && name(key) === 'WRITE_UNCERTAINTY_KEY')) {
              reject('New sessionStorage writes require a reviewed storage policy.')
            }
          },
        }
      },
    },
  },
}
