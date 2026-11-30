import neostandard from 'newneostandard'

// Migrated from the legacy .eslintrc / .eslintignore to ESLint flat config.
// newneostandard is the flat-config successor to `standard` (with built-in
// TypeScript support), replacing the old
//   extends: ['standard', 'plugin:@typescript-eslint/recommended']
// plus the @typescript-eslint parser/plugin wiring.
//
// The rule overrides below are carried over unchanged from .eslintrc. Core
// stylistic rules (indent, operator-linebreak, comma-dangle, ...) now live
// under the `@stylistic/*` namespace in flat config.

export default [
    {
        // A global ignores object (no other keys). Passing `ignores` to
        // neostandard() only scopes its own config objects, so the
        // file-agnostic rule objects below would still reach these files,
        // where the `@stylistic` plugin is not registered.
        ignores: [
            'node_modules/**',
            'dist/**',
            'build/**',
            'coverage/**',
            'public/**',
            '*.min.js',
            'test/*.js',
            'lib.es5.d.ts'
        ]
    },
    ...neostandard({ ts: true }),
    {
        // The old eslintrc setup left reportUnusedDisableDirectives off;
        // ESLint 10 flat config defaults it to "warn". Keep it off to match
        // the previous behavior.
        linterOptions: {
            reportUnusedDisableDirectives: 'off'
        }
    },
    {
        rules: {
            'no-control-regex': 'off',
            'dot-notation': 'off',
            'no-undef': 'off',
            // eslint-config-standard (the old base) allowed `void expr` as a
            // statement; newneostandard dropped that. The codebase relies on
            // `void promise` for fire-and-forget, so restore the old option.
            'no-void': ['error', { allowAsStatement: true }],
            '@stylistic/operator-linebreak': 'off',
            '@stylistic/multiline-ternary': 'off',
            '@stylistic/comma-dangle': 'off',
            '@stylistic/no-multiple-empty-lines': ['error', {
                max: 1,
                maxEOF: 1
            }],
            '@stylistic/indent': ['error', 4, {
                SwitchCase: 1,
                ignoredNodes: ['TemplateLiteral *']
            }],
            '@stylistic/no-multi-spaces': ['error', {
                ignoreEOLComments: true
            }]
        }
    },
    {
        files: ['**/*.ts', '**/*.tsx'],
        rules: {
            '@typescript-eslint/no-explicit-any': 'off',
            '@typescript-eslint/consistent-type-imports': ['error', {
                prefer: 'type-imports'
            }],
            '@typescript-eslint/no-unused-vars': ['error', {
                argsIgnorePattern: '^_',
                varsIgnorePattern: '^_',
                caughtErrorsIgnorePattern: '^_'
            }],
            // The old `standard` config used the core key-spacing /
            // space-infix-ops / arrow-spacing rules, which only understand
            // JavaScript expressions and never inspected TypeScript type
            // syntax. newneostandard's @stylistic/* replacements are
            // TS-aware, so they would flag the house style (`key:string`,
            // `'a'|'b'`, `()=>void`). Restore the old effective behavior:
            // keep enforcing spacing on real expressions, skip type-level
            // syntax.
            '@stylistic/key-spacing': ['error', {
                beforeColon: false,
                afterColon: true,
                ignoredNodes: [
                    'TSTypeLiteral',
                    'TSInterfaceBody',
                    'ClassBody'
                ]
            }],
            '@stylistic/space-infix-ops': ['error', {
                ignoreTypes: true
            }],
            '@stylistic/arrow-spacing': 'off'
        }
    }
]
