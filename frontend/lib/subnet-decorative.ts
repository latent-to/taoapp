import type { SubnetAboutContent, SubnetIdentityChange, SubnetRead } from '@/types';

/** Already settled, so a panel with no page promise does not suspend. */
export const EMPTY_SUBNET_ABOUT: Promise<SubnetRead<SubnetAboutContent | null>> = Promise.resolve({
    status: 'ready',
    data: null,
});

export const EMPTY_IDENTITY_CHANGES: Promise<SubnetRead<SubnetIdentityChange[]>> = Promise.resolve({
    status: 'ready',
    data: [],
});
