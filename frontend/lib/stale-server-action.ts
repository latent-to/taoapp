function errorMessage(error: unknown): string {
    if (error instanceof Error) return error.message;
    if (typeof error === 'string') return error;
    if (error && typeof error === 'object' && 'message' in error) {
        return String((error as { message: unknown }).message);
    }
    return '';
}

/** Next.js throws this when a tab is still on a previous deploy's JS bundle. */
export const STALE_SERVER_ACTION_PATTERN =
    /server action.+was not found on the server|failed to find server action/i;

export function isStaleServerActionError(error: unknown): boolean {
    return STALE_SERVER_ACTION_PATTERN.test(errorMessage(error));
}
