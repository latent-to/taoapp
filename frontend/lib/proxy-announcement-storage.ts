/**
 * Utility for managing proxy announcements in localStorage
 */

export interface ProxyAnnouncement {
    gammaReceiptId?: string;
    callHash: string;
    callData: string;
    real: string; // The address being proxied for
    signerAddress: string; // The proxy/signer address
    proxyType: string;
    proxyDelay?: number; // The proxy delay in blocks (optional for backwards compatibility)
    blockNumber: number;
    timestamp: number;
    txHash: string;
}

const STORAGE_KEY = 'proxy_announcements';

/**
 * Get all stored proxy announcements
 */
export function getStoredAnnouncements(): ProxyAnnouncement[] {
    try {
        const stored = localStorage.getItem(STORAGE_KEY);
        if (!stored) return [];
        return JSON.parse(stored);
    } catch (error) {
        console.error('Error reading proxy announcements from localStorage:', error);
        return [];
    }
}

/**
 * Get announcements for a specific signer address
 */
export function getAnnouncementsForSigner(signerAddress: string): ProxyAnnouncement[] {
    const all = getStoredAnnouncements();
    return all.filter(a => a.signerAddress.toLowerCase() === signerAddress.toLowerCase());
}

/**
 * Save a new proxy announcement
 */
export function saveAnnouncement(announcement: ProxyAnnouncement): void {
    try {
        const existing = getStoredAnnouncements();

        // Check if this announcement already exists (by callHash and signerAddress)
        const isDuplicate = existing.some(
            a =>
                a.callHash === announcement.callHash &&
                a.signerAddress.toLowerCase() === announcement.signerAddress.toLowerCase()
        );

        if (!isDuplicate) {
            existing.push(announcement);
            localStorage.setItem(STORAGE_KEY, JSON.stringify(existing));
        }
    } catch (error) {
        console.error('Error saving proxy announcement to localStorage:', error);
    }
}

/**
 * Remove an announcement after it has been executed
 */
export function removeAnnouncement(callHash: string, signerAddress: string): void {
    try {
        const existing = getStoredAnnouncements();
        const filtered = existing.filter(
            a =>
                !(
                    a.callHash === callHash &&
                    a.signerAddress.toLowerCase() === signerAddress.toLowerCase()
                )
        );
        localStorage.setItem(STORAGE_KEY, JSON.stringify(filtered));
    } catch (error) {
        console.error('Error removing proxy announcement from localStorage:', error);
    }
}

/**
 * Clean up old announcements (older than 30 days)
 */
export function cleanupOldAnnouncements(): void {
    try {
        const existing = getStoredAnnouncements();
        const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
        const filtered = existing.filter(a => a.timestamp > thirtyDaysAgo);

        if (filtered.length < existing.length) {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(filtered));
        }
    } catch (error) {
        console.error('Error cleaning up old proxy announcements:', error);
    }
}
