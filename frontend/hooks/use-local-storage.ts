import { useCallback, useEffect, useRef, useState } from 'react';

// A faithful, dependency-free replacement for usehooks-ts's `useLocalStorage`.
// Preserves the behaviors our call sites rely on:
//   - custom `serializer`/`deserializer` (used for Set-valued state)
//   - `initializeWithValue: false` for SSR-safe hydration after mount
//   - functional updaters: setValue(prev => next)
//   - same-tab sync between hook instances sharing a key, via a synthetic
//     "local-storage" event (two views share the 'subnet-watchlist-v0' key)
//   - cross-tab sync via the native "storage" event

declare global {
    interface WindowEventMap {
        'local-storage': StorageEvent;
    }
}

type SetValue<T> = (value: T | ((prev: T) => T)) => void;

interface UseLocalStorageOptions<T> {
    serializer?: (value: T) => string;
    deserializer?: (value: string) => T;
    initializeWithValue?: boolean;
}

const IS_SERVER = typeof window === 'undefined';

export function useLocalStorage<T>(
    key: string,
    initialValue: T | (() => T),
    options: UseLocalStorageOptions<T> = {}
): [T, SetValue<T>, () => void] {
    const { initializeWithValue = true } = options;

    const serializer = useCallback<(value: T) => string>(
        value => {
            if (options.serializer) {
                return options.serializer(value);
            }
            return JSON.stringify(value);
        },
        [options]
    );

    const deserializer = useCallback<(value: string) => T>(
        value => {
            if (options.deserializer) {
                return options.deserializer(value);
            }
            if (value === 'undefined') {
                return undefined as unknown as T;
            }
            const defaultValue = initialValue instanceof Function ? initialValue() : initialValue;
            let parsed: T;
            try {
                parsed = JSON.parse(value);
            } catch (error) {
                console.error('Error parsing JSON:', error);
                return defaultValue;
            }
            return parsed;
        },
        [options, initialValue]
    );

    const readValue = useCallback((): T => {
        const initialValueToUse = initialValue instanceof Function ? initialValue() : initialValue;
        if (IS_SERVER) {
            return initialValueToUse;
        }
        try {
            const raw = window.localStorage.getItem(key);
            return raw ? deserializer(raw) : initialValueToUse;
        } catch (error) {
            console.warn(`Error reading localStorage key “${key}”:`, error);
            return initialValueToUse;
        }
    }, [initialValue, key, deserializer]);

    const [storedValue, setStoredValue] = useState<T>(() => {
        if (initializeWithValue) {
            return readValue();
        }
        return initialValue instanceof Function ? initialValue() : initialValue;
    });

    // Refs keep setValue / the event listener stable while always invoking the
    // latest serializer + readValue closures (mirrors useEventCallback upstream).
    const readValueRef = useRef(readValue);
    readValueRef.current = readValue;
    const serializerRef = useRef(serializer);
    serializerRef.current = serializer;

    const setValue = useCallback<SetValue<T>>(
        value => {
            if (IS_SERVER) {
                console.warn(
                    `Tried setting localStorage key “${key}” even though environment is not a client`
                );
            }
            try {
                const newValue = value instanceof Function ? value(readValueRef.current()) : value;
                window.localStorage.setItem(key, serializerRef.current(newValue));
                setStoredValue(newValue);
                window.dispatchEvent(new StorageEvent('local-storage', { key }));
            } catch (error) {
                console.warn(`Error setting localStorage key “${key}”:`, error);
            }
        },
        [key]
    );

    const removeValue = useCallback(() => {
        if (IS_SERVER) {
            console.warn(
                `Tried removing localStorage key “${key}” even though environment is not a client`
            );
        }
        const defaultValue = initialValue instanceof Function ? initialValue() : initialValue;
        window.localStorage.removeItem(key);
        setStoredValue(defaultValue);
        window.dispatchEvent(new StorageEvent('local-storage', { key }));
    }, [initialValue, key]);

    // Re-read after mount so `initializeWithValue: false` hydrates from storage.
    useEffect(() => {
        setStoredValue(readValueRef.current());
    }, [key]);

    useEffect(() => {
        const handleStorageChange = (event: StorageEvent) => {
            if (event.key && event.key !== key) {
                return;
            }
            setStoredValue(readValueRef.current());
        };
        window.addEventListener('storage', handleStorageChange);
        window.addEventListener('local-storage', handleStorageChange);
        return () => {
            window.removeEventListener('storage', handleStorageChange);
            window.removeEventListener('local-storage', handleStorageChange);
        };
    }, [key]);

    return [storedValue, setValue, removeValue];
}
