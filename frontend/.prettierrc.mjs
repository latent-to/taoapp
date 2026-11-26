import * as tailwindcss from 'prettier-plugin-tailwindcss';

const config = {
    semi: true,
    singleQuote: true,
    tabWidth: 4,
    printWidth: 100,
    trailingComma: 'es5',
    bracketSpacing: true,
    arrowParens: 'avoid',
    endOfLine: 'lf',
    plugins: [tailwindcss],
};

export default config;
