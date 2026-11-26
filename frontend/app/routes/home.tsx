import { Welcome } from '@/app/welcome/welcome';
import { Metadata } from 'next';

export const metadata: Metadata = {
    title: 'TAO.app',
    description: 'by Latent Holdings',
};

export default function Home() {
    return <Welcome />;
}
