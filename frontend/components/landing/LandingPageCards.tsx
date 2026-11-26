import Link from 'next/link';
import { FaXTwitter } from 'react-icons/fa6';
import { FiGithub, FiLinkedin } from 'react-icons/fi';
import type { TeamMember } from './team-data';

export function MemberCard({ member }: { member: TeamMember }) {
    return (
        <div
            key={member.name}
            className="group flex w-full flex-col items-center rounded-xl border border-neutral-900 bg-neutral-950/50 p-4 backdrop-blur-sm transition-all hover:border-neutral-700 sm:w-44 sm:rounded-2xl sm:p-5"
        >
            <div className="mb-3 h-16 w-16 overflow-hidden rounded-full ring-2 ring-neutral-800 transition-all group-hover:ring-neutral-600">
                <img src={member.image} alt={member.name} className="h-full w-full object-cover" />
            </div>
            <h3 className="font-funnel mb-1 text-center text-sm font-semibold text-white">
                {member.name}
            </h3>
            <p className="font-inter mb-3 text-xs text-neutral-300">{member.role}</p>
            <div className="flex gap-3">
                {member.x && (
                    <Link
                        href={member.x}
                        target="_blank"
                        className="text-neutral-300 transition-colors hover:text-white"
                    >
                        <FaXTwitter size={14} />
                    </Link>
                )}
                {member.github && (
                    <Link
                        href={member.github}
                        target="_blank"
                        className="text-neutral-300 transition-colors hover:text-white"
                    >
                        <FiGithub size={14} />
                    </Link>
                )}
                {member.linkedin && (
                    <Link
                        href={member.linkedin}
                        target="_blank"
                        className="text-neutral-300 transition-colors hover:text-white"
                    >
                        <FiLinkedin size={14} />
                    </Link>
                )}
            </div>
        </div>
    );
}

export function CapabilityCard({
    capability,
}: {
    capability: {
        href?: string;
        target?: string;
        icon: React.ReactNode;
        name: string;
        description: string;
        footer?: React.ReactNode;
    };
}) {
    return capability.href ? (
        <Link
            href={capability.href}
            target={capability.target}
            className="group relative flex flex-col overflow-hidden rounded-xl border border-neutral-900 bg-neutral-950/50 p-5 backdrop-blur-sm transition-all hover:border-neutral-700 sm:rounded-2xl sm:p-8"
        >
            <div className="absolute -top-20 -right-20 h-60 w-60 rounded-full bg-neutral-800/20 blur-3xl transition-all group-hover:bg-neutral-700/30" />
            <div className="relative flex flex-1 flex-col">
                <div className="mb-5 flex h-12 w-12 items-center justify-center rounded-xl bg-neutral-900 ring-1 ring-neutral-800">
                    {capability.icon}
                </div>
                <h3 className="font-funnel mb-3 text-xl font-semibold text-white">
                    {capability.name}
                </h3>
                <p className="font-inter mb-6 flex-1 text-base leading-relaxed text-neutral-300">
                    {capability.description}
                </p>

                {capability.footer}
            </div>
        </Link>
    ) : (
        <div className="group relative flex flex-col overflow-hidden rounded-xl border border-neutral-900 bg-neutral-950/50 p-5 backdrop-blur-sm transition-all hover:border-neutral-700 sm:rounded-2xl sm:p-8">
            <div className="absolute -top-20 -right-20 h-60 w-60 rounded-full bg-neutral-800/20 blur-3xl transition-all group-hover:bg-neutral-700/30" />
            <div className="relative flex flex-1 flex-col">
                <div className="mb-5 flex h-12 w-12 items-center justify-center rounded-xl bg-neutral-900 ring-1 ring-neutral-800">
                    {capability.icon}
                </div>
                <h3 className="font-funnel mb-3 text-xl font-semibold text-white">
                    {capability.name}
                </h3>
                <p className="font-inter mb-6 flex-1 text-base leading-relaxed text-neutral-300">
                    {capability.description}
                </p>

                {capability.footer}
            </div>
        </div>
    );
}
