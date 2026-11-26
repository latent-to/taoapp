import { describe, expect, it } from 'vitest';
import { isStaleServerActionError } from '../stale-server-action';

const STALE_ACTION_ERROR = new Error(
    "Server Action '80d6795db5aceb1704b2af16480a60910ce5fb28a7' was not found on the server. Read more: https://nextjs.org/docs/messages/failed-to-find-server-action"
);

describe('isStaleServerActionError', () => {
    it('detects missing Server Action IDs', () => {
        expect(isStaleServerActionError(STALE_ACTION_ERROR)).toBe(true);
        expect(isStaleServerActionError(new Error('Failed to find Server Action'))).toBe(true);
        expect(
            isStaleServerActionError(
                'Failed to find Server Action. This request might be from an older or newer deployment.'
            )
        ).toBe(true);
    });

    it('ignores unrelated errors', () => {
        expect(isStaleServerActionError(new Error('Failed to fetch'))).toBe(false);
        expect(isStaleServerActionError(new Error('Error loading metrics'))).toBe(false);
        expect(isStaleServerActionError(new Error('Route was not found on the server'))).toBe(
            false
        );
        expect(isStaleServerActionError(null)).toBe(false);
    });
});
