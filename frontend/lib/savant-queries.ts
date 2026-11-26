// frontend/lib/savant-queries.ts

type QueryMatcher = {
    /** Pattern to match against pathname */
    pattern: string | RegExp | ((pathname: string) => boolean);
    /** Query generator - can be static array or dynamic function */
    queries: string[] | ((pathname: string) => string[]);
    /** Optional: description for documentation */
    description?: string;
};

/**
 * Query configurations - ADD NEW PAGES HERE ONLY
 * Patterns are checked in order, first match wins
 */
const QUERY_MATCHERS: QueryMatcher[] = [
    {
        pattern: /^\/subnets\/\d+/,
        queries: pathname => {
            const netuid = pathname.match(/\/subnets\/(\d+)/)?.[1] ?? 'X';
            return [
                `Explain subnet ${netuid}`,
                `Analyze the social activity in subnet ${netuid} over the past two weeks`,
                `Who has been actively staking into subnet ${netuid} in the last week?`,
            ];
        },
        description: 'Individual subnet pages',
    },
    {
        pattern: pathname => pathname.startsWith('/portfolio/'),
        queries: pathname => {
            const address = pathname.split('/portfolio/')[1];
            return [
                `Analyze this wallet's trading behavior: ${address}`,
                `What has this wallet been up to in the past week? ${address}`,
            ];
        },
        description: 'Wallet detail pages',
    },
];

/**
 * Get sample queries based on current pathname
 * Checks matchers in order, returns first match
 */
export function getSampleQueries(pathname: string): string[] {
    for (const matcher of QUERY_MATCHERS) {
        const { pattern, queries } = matcher;

        // Check if pattern matches
        let isMatch = false;
        if (typeof pattern === 'string') {
            isMatch = pathname === pattern;
        } else if (pattern instanceof RegExp) {
            isMatch = pattern.test(pathname);
        } else if (typeof pattern === 'function') {
            isMatch = pattern(pathname);
        }

        // If matched, return queries
        if (isMatch) {
            return typeof queries === 'function' ? queries(pathname) : queries;
        }
    }

    // No match found, return defaults
    return [];
}
