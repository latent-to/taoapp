import Image from 'next/image';
import { useState } from 'react';
import { getOtherLogoPath } from '@/lib/utils';
import { cn } from '@/lib/utils';

interface OtherLogoProps {
    value: string;
    className?: string;
    style?: React.CSSProperties;
}

export function OtherLogo({ value, className, style }: OtherLogoProps) {
    const [hasError, setHasError] = useState(false);
    const logoPath = getOtherLogoPath(value);

    if (hasError) {
        return (
            <div className={cn('relative overflow-hidden rounded-full', className)} style={style} />
        );
    }

    return (
        <div className={cn('relative overflow-hidden rounded-full', className)} style={style}>
            <Image
                src={logoPath}
                fill
                className="pointer-events-none object-cover"
                sizes="32px"
                alt={value}
                onError={() => setHasError(true)}
            />
        </div>
    );
}
