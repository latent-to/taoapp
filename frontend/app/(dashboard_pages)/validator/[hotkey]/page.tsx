import { DetailedValidatorPage } from '@/components/validator/DetailedValidatorPage';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getAddressLabelName } from '@/lib/address-label-name';
import { notFoundMetadata, pageMetadata } from '@/lib/site-metadata';

// Define validator URL parameter type
type ValidatorParams = Promise<{
    hotkey: string;
}>;

type PageProps = {
    params: ValidatorParams;
    searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

const isValidHotkey = (hotkey: string): boolean => {
    return /^5[a-zA-Z0-9]{47}$/.test(hotkey);
};

// Generate metadata for the page, including dynamic title
export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
    const { hotkey } = await params;

    // Validate hotkey for metadata
    if (!isValidHotkey(hotkey)) {
        return notFoundMetadata('Validator Not Found');
    }

    // The validator's name when one is known, else the shortened hotkey
    const name = await getAddressLabelName(hotkey);
    const hotkeyShort = hotkey.substring(0, 8) + '...';

    return pageMetadata({
        title: `Validator ${name ?? hotkeyShort}`,
        description: `Bittensor validator ${name ? `${name} (${hotkey})` : hotkey}: stake, vTrust, dividends, APY, child hotkeys and subnet positions on TAOApp.`,
        path: `/validator/${hotkey}`,
    });
}

export default async function ValidatorDetailPage(props: PageProps) {
    // Await both the params Promise and searchParams Promise to access properties
    const [{ hotkey }, searchParams] = await Promise.all([props.params, props.searchParams]);

    // Validate hotkey format
    if (!isValidHotkey(hotkey)) {
        // If invalid hotkey, redirect to validators list page
        console.error(`Invalid hotkey format: ${hotkey}`);
        redirect('/validators');
    }

    return (
        <>
            {/* Detailed Validator Section */}
            <DetailedValidatorPage hotkey={hotkey} />
        </>
    );
}
