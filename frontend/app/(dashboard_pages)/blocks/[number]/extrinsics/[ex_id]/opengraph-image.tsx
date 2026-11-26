import { getExtrinsicPreview } from '@/lib/extrinsic-preview';
import { renderExtrinsicImage } from '@/lib/extrinsic-og-image';

export const alt = 'Bittensor transaction details | TAO.app';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default async function Image({
    params,
}: {
    params: Promise<{ number: string; ex_id: string }>;
}) {
    const { number, ex_id } = await params;
    return renderExtrinsicImage(await getExtrinsicPreview('extrinsics', `${number}-${ex_id}`));
}
