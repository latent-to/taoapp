import { dataErrorMessage, logDataError } from '@/lib/data-error';
import { fetchSubnetAbout, fetchSubnetIdentityChanges } from '@/lib/tao-api-service';
import type { SubnetAboutContent, SubnetIdentityChange, SubnetRead } from '@/types';

// The about and identity-changes routes reject a netuid outside 1..256.
const ABOUT_NETUID_MIN = 1;
const ABOUT_NETUID_MAX = 256;

function hasAboutReads(netuid: number): boolean {
    return Number.isInteger(netuid) && netuid >= ABOUT_NETUID_MIN && netuid <= ABOUT_NETUID_MAX;
}

/** Curated about copy for the subnet page. A miss is null; a failed read is an error. */
export async function loadSubnetAbout(
    netuid: number
): Promise<SubnetRead<SubnetAboutContent | null>> {
    if (!hasAboutReads(netuid)) return { status: 'ready', data: null };
    try {
        return { status: 'ready', data: await fetchSubnetAbout(netuid) };
    } catch (error) {
        logDataError(error, 'subnet about');
        return { status: 'error', message: dataErrorMessage(error, 'subnet about') };
    }
}

/** Name history for the subnet page. A miss is an empty list; a failed read is an error. */
export async function loadIdentityChanges(
    netuid: number
): Promise<SubnetRead<SubnetIdentityChange[]>> {
    if (!hasAboutReads(netuid)) return { status: 'ready', data: [] };
    try {
        return { status: 'ready', data: await fetchSubnetIdentityChanges(netuid) };
    } catch (error) {
        logDataError(error, 'subnet identity changes');
        return { status: 'error', message: dataErrorMessage(error, 'subnet identity changes') };
    }
}
