import { useCallback, useRef, useState } from 'react';
import { createFormStateKey, shouldApplyFormRequest } from '@/lib/form-state-key';

export function useFormStateKey(
    account: string | null | undefined,
    netuid: number | null | undefined,
    direction?: string | null
) {
    const formStateKey = createFormStateKey(account, netuid, direction);
    const formStateKeyRef = useRef(formStateKey);
    formStateKeyRef.current = formStateKey;

    // True only during the pre-commit render that detects a key change (for
    // clearing dependent state). The committed render always sees false.
    const [prevFormStateKey, setPrevFormStateKey] = useState(formStateKey);
    const hasFormStateKeyChanged = prevFormStateKey !== formStateKey;
    if (hasFormStateKeyChanged) {
        setPrevFormStateKey(formStateKey);
    }

    const shouldApply = useCallback((requestKey: string, cancelled = false) => {
        return shouldApplyFormRequest(requestKey, formStateKeyRef.current, cancelled);
    }, []);

    return {
        formStateKey,
        formStateKeyRef,
        prevFormStateKey,
        hasFormStateKeyChanged,
        shouldApply,
    };
}
