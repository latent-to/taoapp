import { pageMetadata } from '@/lib/site-metadata';
import { FiUsers } from 'react-icons/fi';
import { MemberCard } from '@/components/landing/LandingPageCards';
import { TEAM_MEMBERS } from '@/components/landing/team-data';

export const metadata = pageMetadata({
    title: 'Team',
    description:
        'Meet the Latent Holdings team behind TAOApp: the people building the Bittensor explorer, portfolio tracker and staking gateway.',
    path: '/team',
});

export default function TeamPage() {
    return (
        <div className="py-6">
            {/* Header */}
            <div className="mb-8 flex items-start gap-4">
                <div className="bg-foreground/10 flex h-12 w-12 shrink-0 items-center justify-center rounded-lg">
                    <FiUsers className="size-icon-xl text-foreground" />
                </div>
                <div>
                    <h2 className="text-foreground text-xl font-bold tracking-tight">
                        Meet the Team
                    </h2>
                    <p className="text-muted-foreground mt-1 text-sm">
                        Builders who have developed and maintain the majority of Bittensor&apos;s
                        chain code, SDK, CLI, and documentation.
                    </p>
                </div>
            </div>

            {/* Team Grid */}
            <div className="grid grid-cols-2 gap-3 sm:flex sm:flex-wrap sm:justify-center sm:gap-4">
                {TEAM_MEMBERS.map(member => (
                    <MemberCard key={member.name} member={member} />
                ))}
            </div>
        </div>
    );
}
