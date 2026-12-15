import { pageMetadata } from '@/lib/site-metadata';
import { Card, CardContent } from '@/components/ui/card';
import { ScrollArea } from '@/components/ui/scroll-area';
import { HiOutlineDocumentText, HiOutlineClock, HiOutlineEnvelope } from 'react-icons/hi2';

export const metadata = pageMetadata({
    title: 'Terms of Service',
    description:
        'Terms of Service for TAOApp: acceptable use, your responsibility for wallets and transactions, data accuracy and limits of liability.',
    path: '/tos',
});

const sections = [
    { id: 'service', number: 1, title: 'The Service' },
    { id: 'eligibility', number: 2, title: 'Eligibility' },
    { id: 'prohibited', number: 3, title: 'Prohibited Activities' },
    { id: 'third-party', number: 4, title: 'Third-Party Services' },
    { id: 'warranties', number: 5, title: 'Disclaimer of Warranties' },
    { id: 'liability', number: 6, title: 'Limitation of Liability' },
    { id: 'advice', number: 7, title: 'No Advice' },
    { id: 'indemnification', number: 8, title: 'Indemnification' },
    { id: 'severability', number: 9, title: 'Severability' },
    { id: 'waiver', number: 10, title: 'No Waiver' },
    { id: 'force-majeure', number: 11, title: 'Force Majeure' },
    { id: 'termination', number: 12, title: 'Termination' },
    { id: 'assignment', number: 13, title: 'Assignment' },
    { id: 'entire-agreement', number: 14, title: 'Entire Agreement' },
    { id: 'governing-law', number: 15, title: 'Governing Law' },
    { id: 'amendments', number: 16, title: 'Amendments' },
    { id: 'notice', number: 17, title: 'Notice' },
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

export default function TermsOfServicePage() {
    return (
        <div className="container max-w-6xl py-6">
            {/* Header */}
            <div className="mb-6 flex items-start gap-4">
                <div className="bg-foreground/10 flex h-12 w-12 shrink-0 items-center justify-center rounded-lg">
                    <HiOutlineDocumentText className="size-icon-xl text-foreground" />
                </div>
                <div>
                    <h2 className="text-foreground text-xl font-bold tracking-tight">
                        Terms of Service
                    </h2>
                    <p className="text-muted-foreground mt-1 text-sm">Last updated: May 12, 2025</p>
                </div>
            </div>

            <div className="grid gap-6 lg:grid-cols-[1fr_240px]">
                {/* Main Content */}
                <Card className="border-border/50">
                    <CardContent className="p-6">
                        {/* Intro */}
                        <div className="bg-surface mb-6 rounded-lg border p-4">
                            <p className="text-muted-foreground text-sm leading-relaxed">
                                This Terms of Service Agreement (&ldquo;Terms&rdquo;) governs your
                                access to and use of TAOApp, all pages of TAOApp and any of its
                                subpages (the &ldquo;Service&rdquo;). TAOApp is a website-hosted
                                application operated by Latent Holdings (the &ldquo;Company&rdquo;,
                                &ldquo;us&rdquo;, &ldquo;we&rdquo;, &ldquo;our&rdquo;), a
                                corporation organized under the laws of the Cayman Islands.
                            </p>
                            <p className="text-muted-foreground mt-3 text-sm leading-relaxed">
                                By accessing or using the Service, you agree to be bound by these
                                Terms. If you do not agree, you are not permitted to access or use
                                the Service.
                            </p>

                            <p className="text-muted-foreground mt-3 text-sm leading-relaxed">
                                The Service is not a payment service provider, crypto asset
                                exchange, payment processor, custodian, bank, or liquidity provider.
                                The Service does not provide any financial or professional advice
                                and disclaims any liability for losses or damages related to any
                                actions taken using the Service.
                            </p>
                        </div>

                        {/* Sections */}
                        <div className="space-y-6">
                            <Section id="service" number={1} title="The Service">
                                <p>
                                    The Service provides analytics and insights for the Bittensor
                                    network.
                                </p>
                                <p>
                                    The Service facilitates interaction with the Bittensor network
                                    by providing decentralized, permissionless and non-custodial
                                    token swaps between Bittensor&apos;s native token, TAO and each
                                    subnet&apos;s token, which are collectively referred to as
                                    Alphas. Token swaps conducted on TAOApp are executed by
                                    non-custodial wallet software. TAOApp is not a payment service
                                    provider, crypto asset exchange, payment processor, custodian,
                                    bank, or liquidity provider.
                                </p>
                                <p>
                                    The Service allows you to connect your non-custodial third party
                                    wallet cryptocurrency wallet to interact with Bittensor. The
                                    Company has no custody or control over third party
                                    cryptocurrency wallets.
                                </p>
                                <p>
                                    TAOApp Savant provides advice on how to use the Service and
                                    provides analytics on the network.
                                </p>
                                <p>
                                    The Service is not an investment advisor and disclaims any
                                    liability for losses or damages related to any actions taken
                                    using the Service.
                                </p>
                                <p>
                                    The Service is not an exclusive means of accessing Bittensor nor
                                    is it an exclusive means of executing TAO swaps.
                                </p>
                            </Section>

                            <Section id="eligibility" number={2} title="Eligibility">
                                <p>To use this service you must:</p>
                                <ul className="list-inside list-disc space-y-1 pl-2">
                                    <li>
                                        Be at least 18 years of age, and at legal age of contractual
                                        capacity in your jurisdiction
                                    </li>
                                    <li>Have not been previously blacklisted from the Service</li>
                                    <li>Not be a resident of a Prohibited Jurisdiction</li>
                                    <li>
                                        Not be a Prohibited Person as defined by this Terms of
                                        Service Agreement
                                    </li>
                                </ul>
                                <p>
                                    Prohibited Persons include residents of a Prohibited
                                    Jurisdiction; the Government of Venezuela and officials of the
                                    Government of Venezuela; and individuals, organizations and
                                    representatives of an organization that are sanctioned under
                                    Economic, AML or CFT laws.
                                </p>
                                <p>
                                    Prohibited Jurisdictions include Cuba, North Korea, Iran, Syria,
                                    Crimea, and the Donetsk, Kherson, Luhansk and Zaporizhzhia
                                    oblasts of Ukraine.
                                </p>
                            </Section>

                            <Section id="prohibited" number={3} title="Prohibited Activities">
                                <p>By accessing or using the Services, you agree not to:</p>
                                <ul className="list-inside list-disc space-y-1 pl-2">
                                    <li>
                                        Use the Service for any illegal or unauthorized purpose,
                                        including money laundering, terrorism financing, fraud,
                                        cyberattack, market manipulation, intellectual property
                                        infringement, or violation of Sanctions
                                    </li>
                                    <li>
                                        Attempt to reverse-engineer, decompile, hack the Service or
                                        its underlying technology or make use of any technical
                                        malfunction, failure, or delay
                                    </li>
                                    <li>
                                        Use the Service to transmit malware, viruses, or harmful
                                        code
                                    </li>
                                    <li>
                                        Overload, disrupt, or interfere with the Service&apos;s
                                        infrastructure (e.g. through DDoS attacks)
                                    </li>
                                    <li>
                                        Utilize the Service for the benefit of a Prohibited Person
                                    </li>
                                    <li>
                                        Use or attempt to use another person&apos;s credentials
                                        without authorization
                                    </li>
                                </ul>
                                <p>
                                    Your access to the Service may be disrupted or prevented should
                                    you violate these terms.
                                </p>
                            </Section>

                            <Section id="third-party" number={4} title="Third-Party Services">
                                <p>
                                    The Service allows you to connect third-party cryptocurrency
                                    wallets to interact with Bittensor. You acknowledge that:
                                </p>
                                <ul className="list-inside list-disc space-y-1 pl-2">
                                    <li>
                                        The Company does not store or manage your private keys or
                                        funds.
                                    </li>
                                    <li>The Company has no access or control of your wallet.</li>
                                    <li>
                                        You are solely responsible for your wallet&apos;s security
                                        and management.
                                    </li>
                                    <li>
                                        Refer to the terms of service provided by your third party
                                        wallet provider to understand your rights and obligations.
                                    </li>
                                </ul>
                            </Section>

                            <Section id="warranties" number={5} title="Disclaimer of Warranties">
                                <p>
                                    The Service is provided &ldquo;as is&rdquo; and &ldquo;as
                                    available&rdquo; without warranties of any kind, express or
                                    implied, including of merchantability, title, fitness for a
                                    particular purpose, non-infringement, accuracy, completeness,
                                    reliability, security, or timeliness. No oral or written advice
                                    provided by the Company and its affiliates, officers, directors,
                                    employees or agents shall create any warranty. The Company makes
                                    no representations, warranties or guarantees of any kind, to the
                                    extent permitted by law, that access to the Services is without
                                    disruption, that it is error-free or without delay, or that
                                    information will be secure or continuously available as a result
                                    of software failures, scheduled or unscheduled maintenance,
                                    Force Majeure Event or other causes within or outside our
                                    control.
                                </p>
                                <p>
                                    We are not responsible for the performance, security,
                                    reliability or delays of third-party services.
                                </p>
                                <p>
                                    Using digital assets, blockchain technology and third-party
                                    wallets involves inherent risk including loss of funds due to
                                    wallet mis-management, volatility of digital assets, network
                                    outages, security breaches, and unauthorized acts of third
                                    parties such as hacks, fraud, or cyberattacks. You assume all
                                    risks associated with using the Service and risks associated
                                    with digital assets.
                                </p>
                            </Section>

                            <Section id="liability" number={6} title="Limitation of Liability">
                                <p>
                                    To the maximum extent permitted by Law, the Company and its
                                    affiliates, officers, directors, employees or agents will not be
                                    liable for any indirect, incidental, special, consequential, or
                                    punitive damages including loss of profits, data, or assets
                                    arising from your use of the Service.
                                </p>
                            </Section>

                            <Section id="advice" number={7} title="No Advice">
                                <p>
                                    Public information presented by the Service is for informational
                                    purposes only and should not be construed as professional,
                                    legal, operational, tax or investment advice. No action should
                                    be taken based on any information contained in the Service. You
                                    should seek independent professional advice from a person who is
                                    licensed and/or qualified in the applicable area. You
                                    acknowledge and agree that nothing contained in these Terms nor
                                    the Service establishes fiduciary duty between the Company and
                                    any user.
                                </p>
                            </Section>

                            <Section id="indemnification" number={8} title="Indemnification">
                                <p>
                                    You hereby agree to defend, release and indemnify the Company
                                    and its affiliates, officers, shareholders, members, employees,
                                    and agents (collectively &ldquo;Indemnified Parties&rdquo;) of
                                    any claims, demands, actions, losses, costs or expenses,
                                    including reasonable attorney fees, arising from your use of the
                                    Service, your violation of this agreement, or your interaction
                                    with third party services.
                                </p>
                            </Section>

                            <Section id="severability" number={9} title="Severability">
                                <p>
                                    If any provision of these Terms is found invalid, unenforceable,
                                    void, or unlawful, the provision will be deemed severable and
                                    the remaining provisions for these Terms remain in effect.
                                </p>
                            </Section>

                            <Section id="waiver" number={10} title="No Waiver">
                                <p>
                                    Our failure to delay or enforce any right or provision of these
                                    Terms does not waive that right or provision.
                                </p>
                            </Section>

                            <Section id="force-majeure" number={11} title="Force Majeure">
                                <p>
                                    The company is not liable for interruptions of service which are
                                    a direct or indirect result of a condition beyond the
                                    Company&apos;s reasonable control, including but not limited to:
                                    acts of government authorities; acts of terrorism; war; strike
                                    or labor insurrections; civil or industrial disturbances; fires,
                                    earthquakes, floods or other extraordinary nature-related
                                    events; telecommunications, network or internet disruptions;
                                    power, equipment or software malfunctions; security breaches or
                                    cyber attacks; criminal acts; any and all changes in market
                                    volatility or market conditions; or acts of God. In the event of
                                    a force majeure, the Company shall not be liable for the
                                    performance of obligations provided under these Terms.
                                </p>
                            </Section>

                            <Section id="termination" number={12} title="Termination">
                                <p>
                                    Without notice, the Company reserves the right to temporarily or
                                    permanently suspend your access and use of the Services in its
                                    sole discretion, and may do so for any reason including; to
                                    abide by a legal order or law enforcement request; to adhere to
                                    relevant laws and regulations; in the event that you are
                                    suspected or determined to be using the Service, intentionally
                                    or unintentionally, in violation of these Terms or for
                                    unauthorized, deceptive, fraudulent or unlawful purposes.
                                </p>
                            </Section>

                            <Section id="assignment" number={13} title="Assignment">
                                <p>
                                    You may not assign or transfer any of your rights or obligations
                                    under these Terms without prior written consent from the
                                    Company, including by operation of law or in connection with any
                                    change of control. The Company may assign or transfer any or all
                                    of its rights under these Terms, in whole or in part, without
                                    obtaining your consent or approval.
                                </p>
                            </Section>

                            <Section id="entire-agreement" number={14} title="Entire Agreement">
                                <p>
                                    This Terms of Service Agreement, including all documents
                                    expressly incorporated by reference, constitutes the entire
                                    agreement between you and the Company and supersedes all prior
                                    or contemporaneous communications, whether electronic, oral or
                                    written.
                                </p>
                            </Section>

                            <Section
                                id="governing-law"
                                number={15}
                                title="Governing Law, Conflict Resolution and Class Action Waiver"
                            >
                                <p>
                                    These Terms are governed by and construed in accordance with the
                                    laws of the Cayman Islands.
                                </p>
                                <p>
                                    You agree to notify us, in writing, of any claims or dispute
                                    within 30 days of when it arises so that the parties can
                                    attempt, in good faith, to resolve the dispute informally. Any
                                    dispute related to these Terms or your use of the Service that
                                    cannot be resolved informally will be resolved by binding
                                    arbitration in George Town, Cayman Islands and in accordance
                                    with the Cayman Islands Arbitration Act. The arbitration will be
                                    conducted in English by a single arbitrator.
                                </p>
                                <p>
                                    All arbitration proceedings will be conducted solely on an
                                    individual basis. You waive your right to participate in class
                                    actions or class-wide arbitration. You agree that any judicial
                                    proceeding will be brought in the courts located in the Cayman
                                    Islands.
                                </p>
                            </Section>

                            <Section id="amendments" number={16} title="Amendments">
                                <p>
                                    Amendments to these Terms may be made from time to time to
                                    reflect changes in the Service or legal requirements. The
                                    amended Terms are effective immediately on the date they are
                                    posted to the Service unless otherwise stated in said notice. It
                                    is your responsibility to check back from time to time to remain
                                    informed and up-to-date. Your continued use of the Service after
                                    such changes constitutes your acceptance of the revised Terms.
                                </p>
                            </Section>

                            <Section id="notice" number={17} title="Notice">
                                <p>
                                    Notices under these Terms, including those regarding
                                    modifications to these Terms, may be provided using commercially
                                    reasonable methods including posting to the Service, using
                                    public communication channels, and through electronic
                                    communication.
                                </p>
                            </Section>
                        </div>

                        {/* Footer */}
                        <div className="bg-surface mt-6 flex flex-col gap-2 rounded-lg border p-4 sm:flex-row sm:items-center sm:justify-between">
                            <div className="text-muted-foreground flex items-center gap-2 text-sm">
                                <HiOutlineClock className="size-icon-sm" />
                                <span>Last Updated: May 12, 2025</span>
                            </div>
                            <div className="text-muted-foreground flex items-center gap-2 text-sm">
                                <HiOutlineEnvelope className="size-icon-sm" />
                                <a
                                    href="mailto:legal@latent.to"
                                    className="hover:text-foreground transition-colors"
                                >
                                    legal@latent.to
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
