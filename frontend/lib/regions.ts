// ISO 3166-1 alpha-2 codes for EU 27 + EEA (IS, LI, NO) + UK.
// Used by proxy.ts (cookie) and layout.tsx (server-side) to gate analytics consent.
export const EU_EEA_UK = new Set([
    'AT',
    'BE',
    'BG',
    'HR',
    'CY',
    'CZ',
    'DK',
    'EE',
    'FI',
    'FR',
    'DE',
    'GR',
    'HU',
    'IE',
    'IT',
    'LV',
    'LT',
    'LU',
    'MT',
    'NL',
    'PL',
    'PT',
    'RO',
    'SK',
    'SI',
    'ES',
    'SE',
    'IS',
    'LI',
    'NO',
    'GB',
]);

export type Region = 'eu' | 'row';

export function resolveRegionFromCountry(countryCode: string): Region {
    return EU_EEA_UK.has(countryCode.toUpperCase()) ? 'eu' : 'row';
}
