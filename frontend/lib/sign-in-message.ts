/** How long the API's nonce token (NONCE_TOKEN_EXPIRY_MINUTES in api/auth.py) lets a message be signed. */
const SIGN_IN_WINDOW_MS = 5 * 60 * 1000;

const TIMESTAMP = '\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}Z';

/** The time of an ISO timestamp in whole seconds, or null when it is not a real instant. */
function parseInstant(text: string): number | null {
    const time = Date.parse(text);
    if (!Number.isFinite(time)) return null;
    return new Date(time).toISOString().replace('.000Z', 'Z') === text ? time : null;
}

/**
 * Accept only the text api/sign_in.py writes for this site and account: seven lines, short
 * enough that a hardware wallet signs the text itself (it signs a hash of anything over 256
 * bytes). The five-minute window is the API's, counted from "Issued At".
 */
export function isValidSignInMessage(
    message: string,
    address: string,
    site: { host: string; origin: string },
    now: number
): boolean {
    const lines = message.split('\n');
    if (
        lines.length !== 7 ||
        lines[0] !== `${site.host} wants you to sign in with your Substrate account:` ||
        lines[1] !== address ||
        lines[2] !== '' ||
        lines[3] !== `URI: ${site.origin}` ||
        lines[4] !== 'Version: 1.0.0' ||
        !/^Nonce: [a-f0-9]{32}$/.test(lines[5]) ||
        !new RegExp(`^Issued At: ${TIMESTAMP}$`).test(lines[6])
    ) {
        return false;
    }
    const issuedAt = parseInstant(lines[6].slice('Issued At: '.length));
    return issuedAt !== null && issuedAt + SIGN_IN_WINDOW_MS > now;
}
