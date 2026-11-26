export function createFormStateKey(
    account: string | null | undefined,
    netuid: number | null | undefined,
    direction?: string | null
): string {
    return `${account ?? ''}:${netuid ?? ''}:${direction ?? ''}`;
}

export function shouldApplyFormRequest(
    requestKey: string,
    currentKey: string,
    cancelled = false
): boolean {
    return !cancelled && requestKey === currentKey;
}
