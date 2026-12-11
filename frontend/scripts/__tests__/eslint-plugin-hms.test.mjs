import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { RuleTester } from 'eslint'
import { hmsPlugin } from '../../eslint-plugin-hms.js'

const tester = new RuleTester({
  languageOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
})

describe('eslint-plugin-hms', () => {
  it('enforces no-dangerously-set-inner-html', () => {
    tester.run('no-dangerously-set-inner-html', hmsPlugin.rules['no-dangerously-set-inner-html'], {
      valid: ['const el = <div>safe</div>'],
      invalid: [
        {
          code: 'const el = <div dangerouslySetInnerHTML={{ __html: x }} />',
          errors: [{ message: /dangerouslySetInnerHTML/ }],
        },
      ],
    })
  })

  it('enforces no-legacy-lib-api', () => {
    tester.run('no-legacy-lib-api', hmsPlugin.rules['no-legacy-lib-api'], {
      valid: [
        'import { patientsApi } from "@/features/patients/api"',
        'import { v2Client } from "@/lib/api/v2/client"',
      ],
      invalid: [
        {
          code: 'import api from "@/lib/api"',
          errors: [{ message: /lib\/api\.js/ }],
        },
        {
          code: 'import api from "../../lib/api.js"',
          errors: [{ message: /lib\/api\.js/ }],
        },
      ],
    })
  })

  it('enforces no-phi-in-query-keys', () => {
    tester.run('no-phi-in-query-keys', hmsPlugin.rules['no-phi-in-query-keys'], {
      valid: [
        'useQuery({ queryKey: ["patients", scope, patientId] })',
        'useQuery({ queryKey: ["patients", hashQueryValue(mrn)] })',
      ],
      invalid: [
        {
          code: 'useQuery({ queryKey: ["patients", mrn] })',
          errors: [{ message: /PHI identifier "mrn"/ }],
        },
        {
          code: 'useQuery({ queryKey: ["patients", patient.fullName] })',
          errors: [{ message: /PHI property "\.fullName"/ }],
        },
        {
          code: 'useQuery({ queryKey: ["patients", window.location.href] })',
          errors: [{ message: /raw browser URL/ }],
        },
      ],
    })
  })

  it('enforces no-console-log', () => {
    tester.run('no-console-log', hmsPlugin.rules['no-console-log'], {
      valid: ['console.error("safe")'],
      invalid: [
        {
          code: 'console.log(patient)',
          errors: [{ message: /console\.log/ }],
        },
      ],
    })
  })

  it('enforces no-clinical-patient-route', () => {
    tester.run('no-clinical-patient-route', hmsPlugin.rules['no-clinical-patient-route'], {
      valid: [
        'const r = { path: "/patients/:id/chronicle" }',
        'const r = { path: "/encounters/:id/clinical-notes" }',
        'const r = { path: "/ward-board" }',
      ],
      invalid: [
        {
          code: 'const r = { path: "/nursing/fluid-balance/:patientId" }',
          errors: [{ message: /Patient Chronicle placement/ }],
        },
        {
          code: 'const r = { path: "/vitals/:id" }',
          errors: [{ message: /Patient Chronicle placement/ }],
        },
      ],
    })
  })

  it('enforces no-pages-workflow-logic', () => {
    tester.run('no-pages-workflow-logic', hmsPlugin.rules['no-pages-workflow-logic'], {
      valid: [
        {
          code: 'export default function UnauthorizedPage() { return null }',
          filename: '/repo/frontend/src/pages/UnauthorizedPage.jsx',
        },
        {
          code: 'export default function BillingPage() { return null }',
          filename: '/repo/frontend/src/features/billing/pages/BillingPage.jsx',
        },
      ],
      invalid: [
        {
          code: 'export default function FluidBalancePage() { return null }',
          filename: '/repo/frontend/src/pages/nursing/FluidBalancePage.jsx',
          errors: [{ message: /src\/features\/<domain>\/pages/ }],
        },
      ],
    })
    assert.ok(true)
  })

  it('enforces no-unsafe-browser-storage', () => {
    tester.run('no-unsafe-browser-storage', hmsPlugin.rules['no-unsafe-browser-storage'], {
      valid: [
        {
          code: 'localStorage.setItem("theme", "dark")',
          filename: '/repo/frontend/src/lib/safe-storage.js',
        },
        {
          code: 'sessionStorage.setItem("hms.pendingLoginToast", "1")',
          filename: '/repo/frontend/src/lib/auth/useAuthProviderController.js',
        },
      ],
      invalid: [
        {
          code: 'localStorage.setItem("pref", "1")',
          filename: '/repo/frontend/src/features/patients/Page.jsx',
          errors: [{ message: /safe-storage\.js/ }],
        },
        {
          code: 'sessionStorage.setItem("refresh_token", tok)',
          filename: '/repo/frontend/src/lib/auth/useAuthProviderController.js',
          errors: [{ message: /Never store auth tokens or PHI/ }],
        },
      ],
    })
  })
})
