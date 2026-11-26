#!/usr/bin/env node
/**
 * Builds the frozen deflate preset dictionary for the TAOAppv1 subnet identity
 * payload (see lib/subnet-identity/codec.ts).
 *
 * The dictionary is PART OF THE v1 WIRE FORMAT. Payloads already on chain can
 * only be decoded with the exact bytes this script produced when v1 shipped.
 * Never re-run it to "improve" v1 — a new dictionary is a new payload version.
 *
 * Layout (zlib rewards proximity, so the most reusable text is at the END):
 *   1. vocabulary: Bittensor / AI / URL fragments and English function words
 *   2. corpus: prose from clickhouse/seed/subnet_about_content.sql
 *   3. skeleton: the JSON keys and enum values of the payload schema
 *
 * Output:
 *   lib/subnet-identity/dictionary.v1.txt  canonical bytes (read by the Python test)
 *   lib/subnet-identity/dictionary.v1.ts   the same bytes as a string constant
 *
 * Usage: node scripts/build-identity-dictionary.mjs
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const seedPath = resolve(repoRoot, 'clickhouse/seed/subnet_about_content.sql');
const outDir = resolve(here, '..', 'lib/subnet-identity');

// zlib's sliding window: bytes further back than this are unreachable.
const MAX_DICTIONARY_BYTES = 32768;

const VOCABULARY = [
    'https://github.com/ https://x.com/ https://twitter.com/ https://t.me/ https://discord.gg/',
    'https://www.linkedin.com/in/ https://huggingface.co/ https://www.youtube.com/ https://docs.',
    'https://www. .com .ai .io .net .org /docs /dashboard /leaderboard /whitepaper README.md',
    'Bittensor subnet subnets subnetwork validator validators miner miners owner coldkey hotkey',
    'TAO alpha emissions emission incentive incentives rewards reward stake staking staked weights',
    'consensus Yuma decentralized decentralised permissionless open-source open source on-chain',
    'network networks node nodes protocol infrastructure compute GPU GPUs CPU inference training',
    'fine-tuning fine-tune pre-training model models LLM LLMs large language model agent agents',
    'machine learning deep learning artificial intelligence AI data dataset datasets benchmark',
    'benchmarks evaluation evaluate evaluated scoring score scores quality accuracy latency',
    'throughput performance verifiable verification proof proofs zero-knowledge cryptographic',
    'secure security privacy private confidential trusted trustless marketplace market pricing',
    'price prices cost costs cheaper affordable enterprise enterprises developer developers API',
    'APIs application applications app apps platform platforms service services provider providers',
    'storage retrieval search index indexing scraping crawl web real-time realtime streaming',
    'prediction predictions forecast forecasting signal signals trading finance financial DeFi',
    'image images video videos audio speech text generation generative synthetic 3D vision',
    'medical healthcare science scientific research protein molecule drug discovery simulation',
    'The the a an and or of to in on for with by from as at is are was were be been being that',
    'this these those it its their they them we our you your not no yes can will would should',
    'must may might into over under across between through while when where which who what how',
    'more most less least than then also only both each every all any some such via within',
    'without provide provides providing provided enable enables enabling enabled ensure ensures',
    'ensuring build builds building built create creates creating created deliver delivers',
    'delivering compete competes competing competitive competition submit submits submitting',
    'submissions submission respond responses response request requests query queries task tasks',
    'challenge challenges solve solves solving solution solutions problem problems approach',
    'high-quality highest lowest fastest best optimal efficient efficiency scalable scale scaling',
    'Coming soon. Learn more Read more Get started Try it View the Run the Join the Visit the',
    'Validators verify Validators evaluate Validators score Validators reward Miners compete',
    'Miners provide Miners generate Miners run Miners submit Miners earn rewards based on',
].join(' ');

const CATEGORY_VALUES =
    'inference training compute data storage agents finance media science other';

const SKELETON =
    '{"tagline":"","category":"inference","tags":["",""],' +
    '"links":{"x":"https://x.com/","telegram":"https://t.me/","docs":"https://","dashboard":"https://",' +
    '"whitepaper":"https://","huggingface":"https://huggingface.co/","youtube":"https://www.youtube.com/",' +
    '"linkedin":"https://www.linkedin.com/company/","github":"https://github.com/"},' +
    '"about":{"title":"","subtitle":"","problem":"","solution":"","validators":"","miners":"",' +
    '"future":["Coming soon"],' +
    '"benchmark":{"benchmark_description":"","benchmark_url":"https://","benchmark_button_text":"","benchmark_subtext":""},' +
    '"team":[{"name":"","description":"","twitter":"https://x.com/","linkedin":"https://www.linkedin.com/in/"}],' +
    '"read_more":[{"title":"","subtitle":"","url":"https://"}]}}';

/** Pulls every single-quoted SQL string (with '' escapes) out of a statement. */
function sqlStrings(statement) {
    const out = [];
    const re = /'((?:[^']|'')*)'/g;
    let match;
    while ((match = re.exec(statement)) !== null) {
        out.push(match[1].replace(/''/g, "'"));
    }
    return out;
}

/** Flattens every string value of a JSON document into prose. */
function jsonStrings(text) {
    try {
        const doc = JSON.parse(text);
        const out = [];
        const walk = value => {
            if (typeof value === 'string') out.push(value);
            else if (Array.isArray(value)) value.forEach(walk);
            else if (value && typeof value === 'object') Object.values(value).forEach(walk);
        };
        walk(doc);
        return out;
    } catch {
        return [text];
    }
}

function buildCorpus() {
    const sql = readFileSync(seedPath, 'utf8');
    const statements = sql.match(/INSERT INTO serving\.subnet_about_content[\s\S]*?\);/g) ?? [];
    const prose = [];
    for (const statement of statements) {
        for (const value of sqlStrings(statement)) {
            const trimmed = value.trim();
            if (!trimmed) continue;
            if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
                prose.push(...jsonStrings(trimmed));
            } else {
                prose.push(trimmed);
            }
        }
    }
    return prose.join(' ');
}

function build() {
    const encoder = new TextEncoder();
    const head = `${VOCABULARY}\n${CATEGORY_VALUES}\n`;
    const tail = `\n${SKELETON}`;
    const budget = MAX_DICTIONARY_BYTES - encoder.encode(head).length - encoder.encode(tail).length;

    let corpus = buildCorpus();
    // Keep the END of the corpus: it sits closest to the payload, so it is
    // the part deflate can reference with the shortest distance codes.
    let corpusBytes = encoder.encode(corpus);
    if (corpusBytes.length > budget) {
        corpusBytes = corpusBytes.slice(corpusBytes.length - budget);
        corpus = new TextDecoder('utf-8', { fatal: false }).decode(corpusBytes);
        // Drop a possibly half-cut first character / word.
        corpus = corpus.replace(/^\S*\s/, '');
    }

    const dictionary = `${head}${corpus}${tail}`;
    const bytes = encoder.encode(dictionary);
    if (bytes.length > MAX_DICTIONARY_BYTES) {
        throw new Error(`dictionary is ${bytes.length} bytes, over ${MAX_DICTIONARY_BYTES}`);
    }

    const sha256 = createHash('sha256').update(bytes).digest('hex');
    writeFileSync(resolve(outDir, 'dictionary.v1.txt'), bytes);
    writeFileSync(
        resolve(outDir, 'dictionary.v1.ts'),
        [
            '// GENERATED by scripts/build-identity-dictionary.mjs — DO NOT EDIT.',
            '// Frozen deflate preset dictionary for the TAOAppv1 payload. Changing a',
            '// single byte breaks decoding of every payload already on chain.',
            `// sha256: ${sha256}`,
            `// bytes: ${bytes.length}`,
            '',
            `export const DICTIONARY_V1_SHA256 = '${sha256}';`,
            '',
            `export const DICTIONARY_V1 = ${JSON.stringify(dictionary)};`,
            '',
        ].join('\n')
    );
    console.log(`dictionary.v1: ${bytes.length} bytes, sha256 ${sha256}`);
}

build();
