import { notFound, redirect } from 'next/navigation';
import { parseExtrinsicParam } from '@/lib/extrinsic-params';
import { U16MAX } from '@/lib/constants';

// Legacy route kept only as a redirect: extrinsics are addressed canonically
// as /blocks/{block}/extrinsics/{index} (system events as /blocks/{block}/events),
// and tx hashes as /tx/{hash}.

interface ExtrinsicsPageProps {
    params: Promise<{
        number: string;
    }>;
}

export default async function ExtrinsicsPage({ params }: ExtrinsicsPageProps) {
    const { number } = await params;
    const parsed = parseExtrinsicParam(number);

    if (!parsed) {
        notFound();
    }

    if (parsed.kind === 'blockExtrinsic') {
        // Index U16MAX is the sentinel for events emitted by the block itself
        // (emissions, scheduled tasks) — no such extrinsic exists
        if (parsed.extrinsicIndex === U16MAX) {
            redirect(`/blocks/${parsed.blockNumber}/events`);
        }
        redirect(`/blocks/${parsed.blockNumber}/extrinsics/${parsed.extrinsicIndex}`);
    }

    redirect(`/tx/${parsed.extrinsicHash}`);
}
