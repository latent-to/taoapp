import { MyValidatorsPage } from '@/components/validator/MyValidatorsPage';
import { pageMetadata } from '@/lib/site-metadata';

export const metadata = pageMetadata({
    title: 'My Validators',
    description:
        'Manage the hotkeys owned by your coldkey: registration status, vTrust, emissions, subnet registration and child hotkeys.',
    path: '/my-validators',
    noIndex: true,
});

export default function Page() {
    return <MyValidatorsPage />;
}
