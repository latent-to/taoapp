import { notFound, redirect } from 'next/navigation';
import { parseIntegerParam } from '@/lib/extrinsic-params';
import { fetchEventLocation } from '@/lib/tao-api-service';
import { U16MAX } from '@/lib/constants';

export default async function BlockEventPage({
    params,
}: {
    params: Promise<{ number: string; event_id: string }>;
}) {
    const { number, event_id } = await params;
    const blockNumber = parseIntegerParam(number);
    const eventIndex = parseIntegerParam(event_id);
    if (blockNumber === null || eventIndex === null) notFound();

    // Lookup covers indexed events only; recent blocks may be unavailable until ETL catches up.
    const event = await fetchEventLocation(blockNumber, eventIndex);
    if (!event) notFound();

    const path =
        event.extrinsic_idx === U16MAX
            ? `/blocks/${blockNumber}/events`
            : `/blocks/${blockNumber}/extrinsics/${event.extrinsic_idx}`;
    redirect(`${path}#event-${eventIndex}`);
}
