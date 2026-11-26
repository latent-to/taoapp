'use client';

import { useState, useEffect, useCallback } from 'react';
import { type TimeDisplayMode, cycleTimeDisplayMode } from '@/lib/format-date';

const SETTINGS_KEY = 'global-settings';
const SETTINGS_EVENT = 'global-settings-change';

interface GlobalSettings {
    showInUSD: boolean;
    isAdvancedMode: boolean;
    isMevShieldOn: boolean;
    isRelayEnabled: boolean;
    timeDisplayMode: TimeDisplayMode;
}

const defaultSettings: GlobalSettings = {
    showInUSD: false,
    isAdvancedMode: false,
    isMevShieldOn: true,
    isRelayEnabled: true,
    timeDisplayMode: 'relative',
};

function getSettings(): GlobalSettings {
    if (typeof window === 'undefined') return defaultSettings;
    try {
        const stored = localStorage.getItem(SETTINGS_KEY);
        return stored ? { ...defaultSettings, ...JSON.parse(stored) } : defaultSettings;
    } catch {
        return defaultSettings;
    }
}

function saveSettings(settings: GlobalSettings) {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    window.dispatchEvent(new CustomEvent(SETTINGS_EVENT, { detail: settings }));
}

export function useGlobalSettings() {
    const [settings, setSettingsState] = useState<GlobalSettings>(defaultSettings);

    useEffect(() => {
        setSettingsState(getSettings());

        const handleChange = (e: CustomEvent<GlobalSettings>) => {
            setSettingsState(e.detail);
        };

        const handleStorage = (e: StorageEvent) => {
            if (e.key === SETTINGS_KEY && e.newValue) {
                try {
                    setSettingsState({ ...defaultSettings, ...JSON.parse(e.newValue) });
                } catch {
                    // Invalid JSON from another tab/extension - ignore
                }
            }
        };

        window.addEventListener(SETTINGS_EVENT, handleChange as EventListener);
        window.addEventListener('storage', handleStorage);

        return () => {
            window.removeEventListener(SETTINGS_EVENT, handleChange as EventListener);
            window.removeEventListener('storage', handleStorage);
        };
    }, []);

    const updateSettings = useCallback((updates: Partial<GlobalSettings>) => {
        const newSettings = { ...getSettings(), ...updates };
        saveSettings(newSettings);
        setSettingsState(newSettings);
    }, []);

    const setShowInUSD = useCallback(
        (value: boolean) => {
            updateSettings({ showInUSD: value });
        },
        [updateSettings]
    );

    const toggleShowInUSD = useCallback(() => {
        updateSettings({ showInUSD: !getSettings().showInUSD });
    }, [updateSettings]);

    const setIsAdvancedMode = useCallback(
        (value: boolean) => {
            updateSettings({ isAdvancedMode: value });
        },
        [updateSettings]
    );

    const toggleAdvancedMode = useCallback(() => {
        updateSettings({ isAdvancedMode: !getSettings().isAdvancedMode });
    }, [updateSettings]);

    const setIsMevShieldOn = useCallback(
        (value: boolean) => {
            updateSettings({ isMevShieldOn: value });
        },
        [updateSettings]
    );

    const toggleMevShield = useCallback(() => {
        const currentSettings = getSettings();
        const newMevShield = !currentSettings.isMevShieldOn;
        // If turning off MEV Shield, also turn off relay
        if (!newMevShield) {
            updateSettings({ isMevShieldOn: newMevShield, isRelayEnabled: false });
        } else {
            updateSettings({ isMevShieldOn: newMevShield });
        }
    }, [updateSettings]);

    const setIsRelayEnabled = useCallback(
        (value: boolean) => {
            updateSettings({ isRelayEnabled: value });
        },
        [updateSettings]
    );

    const toggleRelay = useCallback(() => {
        updateSettings({ isRelayEnabled: !getSettings().isRelayEnabled });
    }, [updateSettings]);

    const toggleTimeDisplayMode = useCallback(() => {
        updateSettings({ timeDisplayMode: cycleTimeDisplayMode(getSettings().timeDisplayMode) });
    }, [updateSettings]);

    return {
        ...settings,
        setShowInUSD,
        toggleShowInUSD,
        setIsAdvancedMode,
        toggleAdvancedMode,
        setIsMevShieldOn,
        toggleMevShield,
        setIsRelayEnabled,
        toggleRelay,
        toggleTimeDisplayMode,
        updateSettings,
    };
}
