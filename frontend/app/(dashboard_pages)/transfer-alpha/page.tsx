import TransferAlpha from '@/components/TransferAlpha';
import { pageMetadata } from '@/lib/site-metadata';

export const metadata = pageMetadata({
    title: 'Transfer Alpha',
    description:
        'Move subnet alpha stake between your own coldkeys from a connected wallet without unstaking to TAO first.',
    path: '/transfer-alpha',
    noIndex: true,
});

export default async function TransferAlphaPage() {
    return (
        <>
            <div className="mx-auto w-full max-w-3xl md:w-3/4">
                <TransferAlpha />
            </div>
        </>
    );
}
