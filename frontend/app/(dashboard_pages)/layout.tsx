import { TaoMetricsClient } from '@/components/TaoMetricsClient';

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
    return (
        <div className="space-y-4 pb-16 md:pb-8">
            <TaoMetricsClient />
            {children}
        </div>
    );
}
