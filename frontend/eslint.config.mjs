import coreWebVitals from 'eslint-config-next/core-web-vitals';

const eslintConfig = [
    {
        ignores: [
            '.next/**',
            '.pnp.cjs',
            '.pnp.loader.mjs',
            '.yarn/**',
            'coverage/**',
            'public/static/**',
        ],
    },
    ...coreWebVitals,
    {
        rules: {
            'react/no-unescaped-entities': 'off',
            '@next/next/no-page-custom-font': 'off',
            '@typescript-eslint/no-explicit-any': 'off',
            '@typescript-eslint/no-unused-vars': 'off',
            'prefer-const': 'off',
            // Existing components predate the React Compiler lint rules enabled by
            // eslint-config-next 16. 16.4 pulls eslint-plugin-react-hooks 7.1,
            // which adds use-memo and error-boundaries as recommended errors.
            // Keep the migration behavior-neutral; these rules can be enabled
            // incrementally in a separate React refactor.
            'react-hooks/error-boundaries': 'off',
            'react-hooks/immutability': 'off',
            'react-hooks/preserve-manual-memoization': 'off',
            'react-hooks/purity': 'off',
            'react-hooks/refs': 'off',
            'react-hooks/set-state-in-effect': 'off',
            'react-hooks/static-components': 'off',
            'react-hooks/use-memo': 'off',
            'react/display-name': 'off',
        },
    },
];

export default eslintConfig;
