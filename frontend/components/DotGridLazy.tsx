'use client';

import dynamic from 'next/dynamic';

const DotGrid = dynamic(() => import('@/components/DotGrid'), { ssr: false });

export function DotGridLazy(props: React.ComponentProps<typeof DotGrid>) {
    return <DotGrid {...props} />;
}
