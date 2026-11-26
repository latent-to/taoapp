import { Button } from '@/components/ui/button';
import Link from 'next/link';

export default function OfflinePage() {
    return (
        <div className="flex min-h-screen flex-col items-center justify-center p-6 text-center">
            <div className="mb-8">
                <svg
                    className="text-muted-foreground mx-auto h-20 w-20"
                    fill="none"
                    height="24"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2"
                    viewBox="0 0 24 24"
                    width="24"
                    xmlns="http://www.w3.org/2000/svg"
                >
                    <line x1="2" x2="22" y1="2" y2="22" />
                    <path d="M8.5 16.5a5 5 0 0 1 7 0" />
                    <path d="M2 8.82a15 15 0 0 1 4.17-2.65" />
                    <path d="M10.66 5c4.01-.36 8.14.9 11.34 3.76" />
                    <path d="M16.85 11.25a10 10 0 0 1 2.22 1.68" />
                    <path d="M5 13a10 10 0 0 1 5.24-2.76" />
                </svg>
            </div>
            <h1 className="mb-4 text-3xl font-bold">You're Offline</h1>
            <p className="text-muted-foreground mb-8 max-w-md">
                It looks like you're currently offline. Please check your internet connection and
                try again.
            </p>
            <Button asChild>
                <Link href="/explorer">Try Again</Link>
            </Button>
        </div>
    );
}
