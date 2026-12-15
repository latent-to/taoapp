import { pageMetadata } from '@/lib/site-metadata';
import { Card, CardContent } from '@/components/ui/card';
import { ConsentPreferences } from '@/components/privacy/consent-preferences';
import { ScrollArea } from '@/components/ui/scroll-area';
import { HiOutlineShieldCheck, HiOutlineClock, HiOutlineEnvelope } from 'react-icons/hi2';

export const metadata = pageMetadata({
    title: 'Privacy Policy',
    description:
        'How TAOApp collects, uses and protects your data: analytics, cookies, wallet addresses and the choices you have under our privacy policy.',
    path: '/privacy',
});

const sections = [
    { id: 'information-collect', number: 1, title: 'Information We May Collect' },
    { id: 'how-we-use', number: 2, title: 'How We Use Your Information' },
    { id: 'analytics', number: 3, title: 'Analytics and Third-Party Services' },
    { id: 'cookies', number: 4, title: 'Cookies and Tracking Technologies' },
    { id: 'data-retention', number: 5, title: 'Data Retention' },
    { id: 'data-security', number: 6, title: 'Data Security' },
    { id: 'your-rights', number: 7, title: 'Your Rights and Choices' },
    { id: 'data-deletion', number: 8, title: 'Requesting Data Deletion' },
    { id: 'user-responsibility', number: 9, title: 'User Responsibility' },
    { id: 'children', number: 10, title: 'Children and Minors' },
    { id: 'international', number: 11, title: 'International Users' },
    { id: 'changes', number: 12, title: 'Changes to This Policy' },
    { id: 'contact', number: 13, title: 'Contact Us' },
];

function Section({
    id,
    number,
    title,
    children,
}: {
    id: string;
    number: number;
    title: string;
    children: React.ReactNode;
}) {
    return (
        <section id={id} className="scroll-mt-6">
            <h2 className="text-foreground mb-3 flex items-center gap-2 text-lg font-semibold">
                <span className="bg-foreground/10 text-foreground flex h-6 w-6 items-center justify-center rounded text-xs font-bold">
                    {number}
                </span>
                {title}
            </h2>
            <div className="text-muted-foreground space-y-2 text-sm leading-relaxed">
                {children}
            </div>
        </section>
    );
}

export default function PrivacyPolicyPage() {
    return (
        <div className="container max-w-6xl py-6">
            {/* Header */}
            <div className="mb-6 flex items-start gap-4">
                <div className="bg-foreground/10 flex h-12 w-12 shrink-0 items-center justify-center rounded-lg">
                    <HiOutlineShieldCheck className="size-icon-xl text-foreground" />
                </div>
                <div>
                    <h2 className="text-foreground text-xl font-bold tracking-tight">
                        Privacy Policy
                    </h2>
                    <p className="text-muted-foreground mt-1 text-sm">
                        Last updated: December 29, 2025
                    </p>
                </div>
            </div>

            <div className="grid gap-6 lg:grid-cols-[1fr_240px]">
                {/* Main Content */}
                <Card className="border-border/50">
                    <CardContent className="p-6">
                        {/* Intro */}
                        <div className="bg-surface mb-6 rounded-lg border p-4">
                            <p className="text-muted-foreground text-sm leading-relaxed">
                                This Privacy Policy explains how TAOApp (&ldquo;we&rdquo;,
                                &ldquo;us&rdquo;, or &ldquo;our&rdquo;) collects, uses, stores, and
                                protects your information when you use the TAOApp website, mobile
                                application, and related services (collectively, the
                                &ldquo;Service&rdquo;).
                            </p>
                            <p className="text-muted-foreground mt-3 text-sm leading-relaxed">
                                By accessing or using the Service, you agree to the collection and
                                use of information in accordance with this Privacy Policy.
                            </p>
                            <p className="text-muted-foreground mt-3 text-sm leading-relaxed">
                                TAOApp is a non-custodial application. We do not control, store, or
                                have access to your private keys, seed phrases, or digital assets.
                            </p>
                        </div>

                        {/* Sections */}
                        <div className="space-y-6">
                            <Section
                                id="information-collect"
                                number={1}
                                title="Information We May Collect"
                            >
                                <p className="text-foreground font-medium">
                                    1.1 Information You Provide Voluntarily
                                </p>
                                <p>
                                    We may collect information that you choose to provide,
                                    including:
                                </p>
                                <ul className="list-inside list-disc space-y-1 pl-2">
                                    <li>
                                        Feedback, feature suggestions, or other messages voluntarily
                                        submitted by users
                                    </li>
                                </ul>
                                <p>
                                    Such submissions may be anonymous. Providing this information is
                                    optional, and users may choose not to submit any personal
                                    information.
                                </p>

                                <p className="text-foreground mt-4 font-medium">
                                    1.2 Automatically Collected Information
                                </p>
                                <p>
                                    When you use the Service, we may automatically collect limited
                                    technical information, including:
                                </p>
                                <ul className="list-inside list-disc space-y-1 pl-2">
                                    <li>Device type, operating system, and app version</li>
                                    <li>
                                        IP address and general location (city and country level)
                                    </li>
                                    <li>
                                        Usage data such as pages viewed, features used, and session
                                        duration
                                    </li>
                                </ul>
                                <p>
                                    This information is used solely to operate, maintain, secure,
                                    and improve the Service.
                                </p>

                                <p className="text-foreground mt-4 font-medium">
                                    1.3 Blockchain-Related Data
                                </p>
                                <p>
                                    TAOApp may display or analyze publicly available blockchain
                                    data, including wallet addresses and transaction metadata.
                                </p>
                                <p>
                                    We do not control, generate, or modify blockchain data. Public
                                    blockchain information is not considered private, and we do not
                                    associate such data with a user&apos;s personal identity unless
                                    the user explicitly provides that association.
                                </p>

                                <p className="text-foreground mt-4 font-medium">
                                    1.4 AI-Powered Features (Savant)
                                </p>
                                <p>
                                    TAOApp includes AI-powered features, including an MCP-based
                                    chatbot product known as Savant.
                                </p>
                                <p>When users interact with Savant, we may collect:</p>
                                <ul className="list-inside list-disc space-y-1 pl-2">
                                    <li>The user&apos;s query or prompt</li>
                                    <li>
                                        The system-generated response associated with that request
                                    </li>
                                    <li>The timestamp of the interaction</li>
                                    <li>
                                        A public blockchain wallet address associated with the
                                        request (if provided)
                                    </li>
                                </ul>
                                <p>This information is used solely to:</p>
                                <ul className="list-inside list-disc space-y-1 pl-2">
                                    <li>Provide the requested functionality</li>
                                    <li>Ensure system reliability and quality of service</li>
                                    <li>Improve system performance and response quality</li>
                                    <li>Monitor for abuse, security, or operational issues</li>
                                </ul>
                                <p>
                                    We do not use this data to identify individuals, and we do not
                                    associate wallet addresses with personal identity unless
                                    explicitly provided by the user.
                                </p>

                                <p className="text-foreground mt-4 font-medium">
                                    1.5 Saved Charts and Visual Configurations
                                </p>
                                <p>
                                    TAOApp allows users to save chart layouts, indicators, and
                                    visual configurations for analytical purposes, including
                                    charting functionality powered by third-party tools such as
                                    TradingView.
                                </p>
                                <p>
                                    When a user chooses to save a chart, the layout is stored
                                    locally in that browser (for example in local storage) so it can
                                    be restored on later visits to this device. This may include:
                                </p>
                                <ul className="list-inside list-disc space-y-1 pl-2">
                                    <li>
                                        Chart configuration data (such as indicators, timeframes,
                                        and layout settings)
                                    </li>
                                    <li>
                                        The timestamp of when the chart was saved or last updated
                                    </li>
                                </ul>
                                <p>
                                    Saved chart layouts are not uploaded to our servers and are not
                                    synced across devices.
                                </p>
                                <p>
                                    Saved chart data is not used for advertising, tracking,
                                    profiling, or automated decision-making.
                                </p>

                                <p className="text-foreground mt-4 font-medium">
                                    1.6 Price Alerts and Notifications
                                </p>
                                <p>
                                    TAOApp allows users to create custom alerts and receive
                                    notifications based on conditions they define, such as price
                                    thresholds or network-related events.
                                </p>
                                <p>To provide this functionality, we may store:</p>
                                <ul className="list-inside list-disc space-y-1 pl-2">
                                    <li>
                                        User-defined alert parameters (such as thresholds or
                                        conditions)
                                    </li>
                                    <li>
                                        Web push subscription identifiers required to deliver
                                        browser notifications
                                    </li>
                                    <li>
                                        Associated wallet addresses or internal identifiers (if
                                        provided)
                                    </li>
                                    <li>
                                        Timestamps related to alert creation, updates, and
                                        triggering
                                    </li>
                                </ul>
                                <p>This data is used solely to:</p>
                                <ul className="list-inside list-disc space-y-1 pl-2">
                                    <li>Monitor for user-defined alert conditions</li>
                                    <li>Deliver notifications explicitly requested by the user</li>
                                    <li>
                                        Maintain and manage alert and notification functionality
                                    </li>
                                </ul>
                                <p>
                                    Alert and notification data is not used to provide financial
                                    advice, make automated decisions, or track users across
                                    applications or services.
                                </p>

                                <p className="text-foreground mt-4 font-medium">
                                    1.7 Automated Execution Features (TWAP)
                                </p>
                                <p>
                                    TAOApp may provide user-initiated automated execution features,
                                    such as time-weighted average price (TWAP) execution, where
                                    actions are performed according to parameters explicitly defined
                                    by the user.
                                </p>
                                <p>To provide this functionality, we may store:</p>
                                <ul className="list-inside list-disc space-y-1 pl-2">
                                    <li>
                                        User-defined execution parameters (such as frequency,
                                        duration, and amount)
                                    </li>
                                    <li>
                                        A public blockchain wallet address associated with the
                                        execution
                                    </li>
                                    <li>
                                        A user-approved execution proxy or authorization reference
                                    </li>
                                    <li>Timestamps related to execution scheduling and activity</li>
                                </ul>
                                <p>This information is stored solely to:</p>
                                <ul className="list-inside list-disc space-y-1 pl-2">
                                    <li>
                                        Execute actions strictly according to user-defined
                                        instructions
                                    </li>
                                    <li>Maintain execution continuity and reliability</li>
                                    <li>Monitor for errors, abuse, or operational issues</li>
                                </ul>
                                <p>
                                    All wallet addresses are pseudonymous by nature. We do not
                                    control user funds, do not take custody of assets, and do not
                                    associate wallet addresses with personal identity unless
                                    explicitly provided by the user.
                                </p>
                            </Section>

                            <Section id="how-we-use" number={2} title="How We Use Your Information">
                                <p>We use collected information to:</p>
                                <ul className="list-inside list-disc space-y-1 pl-2">
                                    <li>Provide and maintain the Service</li>
                                    <li>Improve functionality, performance, and user experience</li>
                                    <li>Respond to inquiries and support requests</li>
                                    <li>Monitor for security, abuse, or technical issues</li>
                                    <li>Comply with applicable legal obligations</li>
                                </ul>
                                <p className="text-foreground mt-3 font-medium">
                                    We do not sell or monetize your personal data.
                                </p>
                            </Section>

                            <Section
                                id="analytics"
                                number={3}
                                title="Analytics and Third-Party Services"
                            >
                                <p>
                                    We may use trusted third-party service providers to support the
                                    operation of the Service, including:
                                </p>
                                <ul className="list-inside list-disc space-y-1 pl-2">
                                    <li>Application analytics</li>
                                    <li>Error monitoring</li>
                                    <li>Infrastructure hosting</li>
                                </ul>
                                <p>
                                    These providers may process limited data on our behalf and are
                                    contractually required to protect it and use it only for
                                    authorized purposes.
                                </p>
                                <p>
                                    TAOApp may display insights or summaries derived from publicly
                                    available or community-provided information sources. Such
                                    information is presented in aggregated or transformed form and
                                    is not used to identify individuals.
                                </p>
                            </Section>

                            <Section
                                id="cookies"
                                number={4}
                                title="Cookies and Tracking Technologies"
                            >
                                <p>The Service may use cookies or similar technologies to:</p>
                                <ul className="list-inside list-disc space-y-1 pl-2">
                                    <li>Maintain user sessions</li>
                                    <li>Understand feature usage</li>
                                    <li>Improve performance and reliability</li>
                                </ul>
                                <p>
                                    You can manage or disable cookies through your browser or device
                                    settings, though some features may be affected.
                                </p>
                                <ConsentPreferences />
                            </Section>

                            <Section id="data-retention" number={5} title="Data Retention">
                                <p>
                                    We retain personal information only for as long as reasonably
                                    necessary to:
                                </p>
                                <ul className="list-inside list-disc space-y-1 pl-2">
                                    <li>Provide the Service</li>
                                    <li>Fulfill legal, accounting, or reporting requirements</li>
                                </ul>
                                <p>
                                    Public blockchain data is retained as displayed, as it is
                                    inherently public and immutable.
                                </p>
                            </Section>

                            <Section id="data-security" number={6} title="Data Security">
                                <p>
                                    We implement reasonable administrative, technical, and
                                    organizational safeguards designed to protect your information.
                                    However, no method of transmission or storage is completely
                                    secure, and we cannot guarantee absolute security.
                                </p>
                            </Section>

                            <Section id="your-rights" number={7} title="Your Rights and Choices">
                                <p>Depending on your jurisdiction, you may have the right to:</p>
                                <ul className="list-inside list-disc space-y-1 pl-2">
                                    <li>Access the personal information we hold about you</li>
                                    <li>Request correction or deletion of your personal data</li>
                                    <li>Withdraw consent where applicable</li>
                                </ul>
                            </Section>

                            <Section id="data-deletion" number={8} title="Requesting Data Deletion">
                                <p>
                                    You may request deletion of your personal information at any
                                    time by contacting us at:
                                </p>
                                <ul className="list-inside list-disc space-y-1 pl-2">
                                    <li>
                                        Email:{' '}
                                        <a
                                            href="mailto:privacy@latent.to"
                                            className="text-foreground hover:underline"
                                        >
                                            privacy@latent.to
                                        </a>
                                    </li>
                                    <li>Subject line: &ldquo;Data Deletion Request&rdquo;</li>
                                </ul>
                                <p>
                                    We will process verified requests within a reasonable timeframe,
                                    subject to legal obligations.
                                </p>
                            </Section>

                            <Section
                                id="user-responsibility"
                                number={9}
                                title="User Responsibility"
                            >
                                <p>You acknowledge and agree that:</p>
                                <ul className="list-inside list-disc space-y-1 pl-2">
                                    <li>You are solely responsible for your wallet security</li>
                                    <li>
                                        Loss of your recovery phrase may result in permanent loss of
                                        funds
                                    </li>
                                    <li>Blockchain transactions are irreversible</li>
                                    <li>TAOApp cannot recover wallets or reverse transactions</li>
                                </ul>
                            </Section>

                            <Section id="children" number={10} title="Children and Minors">
                                <p>
                                    TAOApp is not intended for use by individuals under the age of
                                    18. We do not knowingly collect personal data from children. If
                                    you believe that personal data has been submitted improperly,
                                    please contact us and we will take appropriate action.
                                </p>
                            </Section>

                            <Section id="international" number={11} title="International Users">
                                <p>
                                    If you access the Service from outside the country where our
                                    servers are located, your information may be transferred to,
                                    stored, and processed in other jurisdictions in accordance with
                                    this Privacy Policy.
                                </p>
                            </Section>

                            <Section id="changes" number={12} title="Changes to This Policy">
                                <p>
                                    We may update this Privacy Policy from time to time. Any changes
                                    will be posted on this page with an updated &ldquo;Last
                                    updated&rdquo; date. Changes will be effective immediately upon
                                    posting within the App or on our website. Continued use of
                                    TAOApp constitutes acceptance of the updated policy.
                                </p>
                            </Section>

                            <Section id="contact" number={13} title="Contact Us">
                                <p>
                                    If you have questions about this Privacy Policy or our data
                                    practices, you may contact us at:
                                </p>
                                <ul className="list-inside list-disc space-y-1 pl-2">
                                    <li>
                                        Email:{' '}
                                        <a
                                            href="mailto:privacy@latent.to"
                                            className="text-foreground hover:underline"
                                        >
                                            privacy@latent.to
                                        </a>
                                    </li>
                                    <li>
                                        Legal Inquiries:{' '}
                                        <a
                                            href="mailto:legal@latent.to"
                                            className="text-foreground hover:underline"
                                        >
                                            legal@latent.to
                                        </a>
                                    </li>
                                </ul>
                            </Section>
                        </div>

                        {/* Footer */}
                        <div className="bg-surface mt-6 flex flex-col gap-2 rounded-lg border p-4 sm:flex-row sm:items-center sm:justify-between">
                            <div className="text-muted-foreground flex items-center gap-2 text-sm">
                                <HiOutlineClock className="size-icon-sm" />
                                <span>Last Updated: December 29, 2025</span>
                            </div>
                            <div className="text-muted-foreground flex items-center gap-2 text-sm">
                                <HiOutlineEnvelope className="size-icon-sm" />
                                <a
                                    href="mailto:privacy@latent.to"
                                    className="hover:text-foreground transition-colors"
                                >
                                    privacy@latent.to
                                </a>
                            </div>
                        </div>
                    </CardContent>
                </Card>

                {/* Table of Contents Sidebar */}
                <div className="hidden lg:block">
                    <div className="sticky top-6">
                        <Card className="border-border/50">
                            <CardContent className="p-4">
                                <h3 className="text-foreground mb-3 text-sm font-semibold">
                                    Contents
                                </h3>
                                <ScrollArea className="h-[calc(100vh-200px)]">
                                    <nav className="space-y-1">
                                        {sections.map(section => (
                                            <a
                                                key={section.id}
                                                href={`#${section.id}`}
                                                className="text-muted-foreground hover:text-foreground hover:bg-interactive-hover block rounded px-2 py-1.5 text-xs transition-colors"
                                            >
                                                <span className="text-muted-foreground/60 mr-1.5">
                                                    {section.number}.
                                                </span>
                                                {section.title}
                                            </a>
                                        ))}
                                    </nav>
                                </ScrollArea>
                            </CardContent>
                        </Card>
                    </div>
                </div>
            </div>
        </div>
    );
}
