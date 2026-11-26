/**
 * Curated logos for subnets whose on-chain identity sets no usable logoUrl.
 *
 * Keyed by on-chain identity name, never by netuid: a netuid can be
 * deregistered and reused, so a netuid-keyed asset ends up branding whoever
 * occupies that slot next. An identity-keyed asset stops applying the moment
 * the name changes.
 *
 * An entry is only valid while NetworkRegisteredAt[netuid] predates the
 * asset's commit date. If the current occupant registered after the PNG
 * landed, the artwork belonged to a previous subnet — drop the entry
 * (trav / greevils / Thirty Spokes / Memo were that failure).
 *
 * Only add an entry after checking the artwork against the subnet's current
 * identity. Entries are a stopgap — the subnet setting logoUrl on chain always
 * wins over this map.
 */
const CURATED_LOGOS_BY_IDENTITY: Record<string, string> = {
    affine: '/subnet-logos/affine.png',
    apex: '/subnet-logos/apex.png',
    bitmind: '/subnet-logos/bitmind.png',
    bitsecai: '/subnet-logos/bitsec-ai.png',
    chronoseek: '/subnet-logos/chronoseek.png',
    cliqueai: '/subnet-logos/clique-ai.png',
    computehorde: '/subnet-logos/compute-horde.png',
    datauniverse: '/subnet-logos/data-universe.png',
    // On-chain logoUrl (desearch.ai/assets/logo-icon-C18R0lAC.png) 404s after a
    // www redirect.
    desearch: '/subnet-logos/desearch.png',
    dojo: '/subnet-logos/dojo.png',
    feval: '/subnet-logos/feval.png',
    graphite: '/subnet-logos/graphite.png',
    hone: '/subnet-logos/hone.png',
    hotfloat: '/subnet-logos/hotfloat.png',
    iota: '/subnet-logos/iota.png',
    itsai: '/subnet-logos/its-ai.png',
    // On-chain logoUrl still points at Datura-ai/lium-logos Celium_Icon_FullColor.png,
    // which 404s. Keep both the identity name ("lium.io") and the short screener name.
    lium: '/subnet-logos/lium.png',
    liumio: '/subnet-logos/lium.png',
    orion: '/subnet-logos/orion.png',
    quasar: '/subnet-logos/quasar.png',
    readyai: '/subnet-logos/ready-ai.png',
    rec4ll: '/subnet-logos/rec4ll.png',
    redteam: '/subnet-logos/redteam.png',
    streetvision: '/subnet-logos/streetvision.png',
    streetvisionbynatix: '/subnet-logos/streetvision.png',
    synth: '/subnet-logos/synth.png',
    // On-chain logoUrl is a Next.js /_next/image URL (black-on-transparent,
    // 403 when hotlinked). normalizeLogoUrl drops it so this asset can paint.
    trishool: '/subnet-logos/trishool.png',
    // Abstract crest, visually confirmed against the current Vocence identity
    // (registered 8 days after this asset was added in #1312).
    vocence: '/subnet-logos/vocence.png',
};

/**
 * Identity names vary in spacing, case and punctuation between updates, and
 * frequently swap in τ for a t (e.g. "hoτfloaτ").
 */
export function normalizeIdentityKey(name?: string | null): string {
    if (!name) return '';
    return name
        .toLowerCase()
        .replace(/τ/g, 't')
        .replace(/[^a-z0-9]/g, '');
}

export function getCuratedSubnetLogo(identityName?: string | null): string | null {
    const key = normalizeIdentityKey(identityName);
    if (!key) return null;
    return CURATED_LOGOS_BY_IDENTITY[key] ?? null;
}
