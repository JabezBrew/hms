import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import { hmsPlugin } from './eslint-plugin-hms.js'

export default [
  { ignores: ['dist', 'coverage', 'html'] },
  {
    files: ['**/*.{js,jsx}'],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
      parserOptions: {
        ecmaVersion: 'latest',
        ecmaFeatures: { jsx: true },
        sourceType: 'module',
      },
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
      hms: hmsPlugin,
    },
    rules: {
      ...js.configs.recommended.rules,
      ...reactHooks.configs.recommended.rules,
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'hms/no-dangerously-set-inner-html': 'error',
      'hms/no-legacy-lib-api': 'error',
      'hms/no-phi-in-query-keys': 'error',
      'hms/no-console-log': 'error',
      'hms/no-pages-workflow-logic': 'error',
      'hms/no-clinical-patient-route': 'error',
      'hms/no-unsafe-browser-storage': 'error',
      'no-unused-vars': ['warn', { varsIgnorePattern: '^[A-Z_]', argsIgnorePattern: '^[A-Z_]' }],
      'react-refresh/only-export-components': [
        'warn',
        { allowConstantExport: true },
      ],
    },
  },
  {
    // Timeline references must stay usable beside an editor. Existing blocking
    // workflows and legacy dialogs stay separate until explicitly migrated.
    files: [
      'src/components/chronicle/**/*.{js,jsx}',
      'src/features/patients/chronicle/**/*.{js,jsx}',
      'src/features/clinical-notes/**/*.{js,jsx}',
    ],
    ignores: [
      '**/__tests__/**', '**/*.{spec,test}.{js,jsx}',
      'src/components/chronicle/{BreakGlassDialog,CopyNoteModal,NoteHistoryModal,PrescriptionActionsDialogSections}.jsx',
      'src/features/clinical-notes/components/{ClinicalNoteDialog,ClinicalNoteWorkspace,NoteUnavailable,TemplateRevisionDialog}.jsx',
      'src/features/patients/chronicle/ward-round/history/WardRoundHistoryDialog.jsx',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...[
          'ImportDeclaration[source.value=/\\/ui\\/dialog(\\.jsx?)?$|^@radix-ui\\/react-dialog$/]',
          'ImportDeclaration[source.value="react-dom"] ImportSpecifier[imported.name="createPortal"]',
          'JSXOpeningElement[name.name=/^(dialog|Dialog|DialogContent)$/]',
          'JSXAttribute[name.name="role"][value.value="dialog"]',
        ].map(selector => ({
          selector,
          message: 'Use the shared TimelineWindow for Chronicle references. Reserve AlertDialog for blocking confirmations.',
        })),
      ],
    },
  },
  {
    files: ['scripts/**/*.{js,mjs}', 'e2e/**/*.{js,mjs}', '*.config.{js,mjs}'],
    languageOptions: {
      globals: globals.node,
    },
    rules: {
      'hms/no-console-log': 'off',
    },
  },
  {
    files: ['**/*.{test,spec}.{js,jsx,ts,tsx}', 'tests/**/*.{js,jsx,ts,tsx}'],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
        ...globals.vitest,
      },
    },
    rules: {
      'no-unused-vars': 'warn',
      'hms/no-console-log': 'off',
      'hms/no-clinical-patient-route': 'off',
      'hms/no-unsafe-browser-storage': 'off',
    },
  },
  {
    files: ['vite.config.js', 'vitest.config.js'],
    languageOptions: {
      globals: {
        ...globals.node,
        __dirname: 'readonly',
      },
    },
  },
]
