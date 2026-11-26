import { cn } from '@/lib/utils';

/** TAO mark from /TAOSymbol.svg, masked so it takes the surrounding text color. */
export function TaoSymbol({ className }: { className?: string }) {
    return (
        <span
            role="img"
            aria-label="TAO"
            className={cn(
                'inline-block h-[0.75em] w-[0.7em] shrink-0 bg-current align-[-0.05em] [mask:url(/TAOSymbol.svg)_center/contain_no-repeat]',
                className
            )}
        />
    );
}

/** Subnet ticker; the TAO ticker "T" renders as the mark. */
export function Ticker({ symbol }: { symbol?: string | null }) {
    return symbol === 'T' ? <TaoSymbol /> : <>{symbol}</>;
}

/** Plain-text name for a ticker. The TAO ticker "T" is the word TAO. */
export function tickerName(symbol?: string | null): string {
    return symbol === 'T' ? 'TAO' : (symbol ?? '');
}
