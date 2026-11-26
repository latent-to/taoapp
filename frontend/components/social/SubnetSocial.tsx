'use client';

import type { ReactNode } from 'react';
import { SocialDigest, XPost } from '@/types';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { FiCalendar, FiLoader, FiExternalLink } from 'react-icons/fi';
import { FaDiscord, FaXTwitter } from 'react-icons/fa6';
import Image from 'next/image';

interface SubnetSocialProps {
    digests?: SocialDigest[];
    digestsLoading?: boolean;
    digestsLoaded?: boolean;
    digestsError?: unknown;
    posts?: XPost[];
    postsLoading?: boolean;
    postsLoaded?: boolean;
    postsError?: unknown;
}

const digestDayFormat = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
});

/** 'YYYY-MM-DD' is a calendar UTC day, so it is formatted in UTC. */
function formatDigestDay(day: string): string {
    const date = new Date(`${day}T00:00:00Z`);
    return Number.isNaN(date.getTime()) ? day : digestDayFormat.format(date);
}

function formatPostDate(createdAt: string): string {
    const date = new Date(createdAt);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
    const diffDays = Math.floor(diffHours / 24);

    if (diffHours < 1) return 'Just now';
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays < 7) return `${diffDays}d ago`;
    return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(date);
}

function ColumnLoader() {
    return (
        <div className="text-muted-foreground flex items-center justify-center gap-3 py-12">
            <FiLoader className="h-5 w-5 animate-spin" />
            <span className="text-sm">Loading...</span>
        </div>
    );
}

function ColumnMessage({ children }: { children: ReactNode }) {
    return <p className="text-muted-foreground py-8 text-center text-sm">{children}</p>;
}

/** Picks the column state: data first, then error, then empty, then loading. */
function columnBody<T>(
    items: T[],
    loaded: boolean,
    error: unknown,
    messages: { error: string; empty: string },
    renderItems: (items: T[]) => ReactNode
): ReactNode {
    if (items.length > 0) {
        return (
            <>
                {error ? (
                    <p className="text-muted-foreground px-3 pb-2 text-xs">Couldn&apos;t refresh</p>
                ) : null}
                {renderItems(items)}
            </>
        );
    }
    if (error) return <ColumnMessage>{messages.error}</ColumnMessage>;
    if (loaded) return <ColumnMessage>{messages.empty}</ColumnMessage>;
    return <ColumnLoader />;
}

function PostCard({ post }: { post: XPost }) {
    const body = (
        <div className="hover:bg-muted/50 border-border/50 flex gap-3 border-b p-3 transition-colors">
            <div className="relative h-10 w-10 flex-shrink-0 overflow-hidden rounded-full">
                {post.profile_image_url ? (
                    <Image
                        src={post.profile_image_url}
                        alt={post.display_name}
                        fill
                        className="object-cover"
                        unoptimized
                    />
                ) : (
                    <div className="bg-muted flex h-full w-full items-center justify-center">
                        <FaXTwitter className="text-muted-foreground h-5 w-5" />
                    </div>
                )}
            </div>
            <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">{post.display_name}</span>
                    <span className="text-muted-foreground truncate text-xs">@{post.username}</span>
                    <span className="text-muted-foreground text-xs">·</span>
                    <span className="text-muted-foreground flex-shrink-0 text-xs">
                        {formatPostDate(post.created_at)}
                    </span>
                    {post.url ? (
                        <FiExternalLink className="text-muted-foreground ml-auto h-3 w-3 flex-shrink-0 opacity-0 transition-opacity group-hover:opacity-100" />
                    ) : null}
                </div>
                <p className="text-muted-foreground mt-1 line-clamp-3 text-sm leading-relaxed">
                    {post.text}
                </p>
            </div>
        </div>
    );

    if (!post.url) return <div className="block last:[&>div]:border-b-0">{body}</div>;

    return (
        <a
            href={post.url}
            target="_blank"
            rel="noopener noreferrer"
            className="group block last:[&>div]:border-b-0"
        >
            {body}
        </a>
    );
}

function PostFeed({
    posts,
    loading,
    loaded,
    error,
}: {
    posts: XPost[];
    loading: boolean;
    loaded: boolean;
    error: unknown;
}) {
    return (
        <Card className="h-fit" aria-busy={loading}>
            <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-sm font-medium">
                    <FaXTwitter className="h-4 w-4" /> Recent Feed
                </CardTitle>
            </CardHeader>
            <CardContent className="p-0">
                {columnBody(
                    posts,
                    loaded,
                    error,
                    { error: "Couldn't load X posts", empty: 'No X posts for this period' },
                    items => (
                        <div className="max-h-[70vh] overflow-y-auto">
                            {items.map(post => (
                                <PostCard key={post.post_id} post={post} />
                            ))}
                        </div>
                    )
                )}
            </CardContent>
        </Card>
    );
}

function DigestItem({ digest, isLast }: { digest: SocialDigest; isLast: boolean }) {
    const quiet = digest.status === 'quiet';

    return (
        <div className="flex w-full gap-4 pb-8" data-testid="digest-item" data-day={digest.day}>
            <div className="flex flex-col items-center">
                <div className="bg-primary h-3 w-3 rounded-full" />
                {!isLast && <div className="bg-border mt-2 h-full w-px" />}
            </div>

            <Card className="flex-1">
                <CardContent className="space-y-2 p-4">
                    <div className="text-muted-foreground flex items-center gap-2 text-xs">
                        <FiCalendar className="h-3 w-3" />
                        {formatDigestDay(digest.day)}
                        {!quiet && (
                            <span>
                                · {digest.total_messages} messages · {digest.unique_authors} people
                            </span>
                        )}
                    </div>

                    {quiet ? (
                        <p className="text-muted-foreground text-sm">No discussion</p>
                    ) : (
                        <>
                            <p className="text-sm leading-relaxed font-medium">{digest.headline}</p>
                            <ul className="list-disc space-y-1 pl-5">
                                {digest.points.map((point, pointIndex) => (
                                    <li key={pointIndex} className="text-sm leading-relaxed">
                                        {point.text}
                                        {point.sources.map((source, sourceIndex) => (
                                            <a
                                                key={source.message_id}
                                                href={source.url}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                aria-label={`Discord message ${sourceIndex + 1} (Bittensor server)`}
                                                className="text-primary hover:bg-muted ml-1 inline-flex min-h-6 min-w-6 items-center justify-center rounded align-middle text-xs hover:underline"
                                            >
                                                {sourceIndex + 1}
                                            </a>
                                        ))}
                                    </li>
                                ))}
                            </ul>
                        </>
                    )}
                </CardContent>
            </Card>
        </div>
    );
}

export function SubnetSocial({
    digests = [],
    digestsLoading = false,
    digestsLoaded = false,
    digestsError = null,
    posts = [],
    postsLoading = false,
    postsLoaded = false,
    postsError = null,
}: SubnetSocialProps) {
    return (
        <div className="space-y-6">
            {/* Grid Layout: Discord (left) + X posts (right) */}
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
                {/* Left Column - Discord Summaries (2/3 width on desktop) */}
                <div className="lg:col-span-2" aria-busy={digestsLoading}>
                    <div className="mb-4 flex items-center justify-between">
                        <h3 className="text-lg font-semibold">Daily Summaries</h3>
                        <Badge variant="outline" className="text-xs">
                            AI summary
                        </Badge>
                    </div>

                    {columnBody(
                        digests,
                        digestsLoaded,
                        digestsError,
                        {
                            error: "Couldn't load Discord summaries",
                            empty: 'No Discord summaries for this period',
                        },
                        items => (
                            <div className="relative">
                                {items.map((digest, index) => (
                                    <DigestItem
                                        key={digest.day}
                                        digest={digest}
                                        isLast={index === items.length - 1}
                                    />
                                ))}
                            </div>
                        )
                    )}

                    {/* Discord Contact Section */}
                    <div className="mt-8 border-t pt-6 pb-6">
                        <div className="text-center">
                            <p className="text-muted-foreground mb-4 text-sm">
                                Beta Feature: Want to help improve our AI-generated community
                                analysis?
                            </p>
                            <a
                                href="https://discord.gg/WJuZU5jbRH"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center justify-center rounded-md bg-[#5865F2] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#4752C4] sm:px-6 sm:py-3 sm:text-base"
                            >
                                <FaDiscord className="mr-2 h-4 w-4" />
                                Share feedback on Discord
                            </a>
                        </div>
                    </div>
                </div>

                {/* Right Column - X posts (1/3 width on desktop, sticky) */}
                <div className="lg:sticky lg:top-4 lg:self-start">
                    <PostFeed
                        posts={posts}
                        loading={postsLoading}
                        loaded={postsLoaded}
                        error={postsError}
                    />
                </div>
            </div>
        </div>
    );
}
