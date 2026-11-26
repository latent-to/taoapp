import { polkadotIcon } from '@polkadot/ui-shared';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SS58_ADDRESS_PATTERN } from './address-labels';

/**
 * The same identicon the site shows next to an address, drawn from the circles that
 * `@polkadot/react-identicon` renders: that component needs React hooks, which the image
 * renderer does not run. Nothing is drawn for a value that is not an address ("Unsigned").
 */
export function AddressIcon({ address, size }: { address: string; size: number }) {
    if (!SS58_ADDRESS_PATTERN.test(address)) return null;
    return (
        <svg width={size} height={size} viewBox="0 0 64 64" style={{ flexShrink: 0 }}>
            {polkadotIcon(address, {}).map(({ cx, cy, r, fill }, index) => (
                <circle key={index} cx={cx} cy={cy} r={r} fill={fill} />
            ))}
        </svg>
    );
}

/**
 * The sidebar wordmark as a data URL, so the image renderer needs no network request.
 * A missing asset resolves to '' and the caller draws a text wordmark instead of failing
 * the image route.
 */
export async function readOgLogo(): Promise<string> {
    return readFile(join(process.cwd(), 'public/Logo.svg'))
        .then(logo => `data:image/svg+xml;base64,${logo.toString('base64')}`)
        .catch(() => '');
}
