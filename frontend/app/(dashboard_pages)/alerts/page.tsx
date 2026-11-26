import { PriceAlertsManager } from '@/components/price-alerts/PriceAlertsManager';
import { pageMetadata } from '@/lib/site-metadata';

export const metadata = pageMetadata({
    title: 'Alerts',
    description:
        'Set price alerts for TAO and subnet alpha tokens and get notified when a price crosses your threshold. Requires a signed-in TAOApp wallet.',
    path: '/alerts',
    noIndex: true,
});

export default function PriceAlertsPage() {
    return <PriceAlertsManager />;
}
