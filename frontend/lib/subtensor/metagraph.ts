'use client';

import { ApiPromise, WsProvider } from '@polkadot/api';
import { MetagraphItem, MechanismData } from '@/types';
import { U16MAX } from '../constants';
import { RAO_PER_TAO, ARCHIVE_ENDPOINT } from '../subtensor-utils';
import { ApiDecoration } from '@polkadot/api/types';

type ApiAt = ApiDecoration<'promise'>;

const METAGRAPH_INDICES: Record<string, number> = {
    Netuid: 0,
    Name: 1,
    Symbol: 2,
    Identity: 3,
    NetworkRegisteredAt: 4,
    OwnerHotkey: 5,
    OwnerColdkey: 6,
    Block: 7,
    Tempo: 8,
    LastStep: 9,
    BlocksSinceLastStep: 10,
    SubnetEmission: 11,
    AlphaIn: 12,
    AlphaOut: 13,
    TaoIn: 14,
    AlphaOutEmission: 15,
    AlphaInEmission: 16,
    TaoInEmission: 17,
    PendingAlphaEmission: 18,
    PendingRootEmission: 19,
    SubnetVolume: 20,
    MovingPrice: 21,
    Rho: 22,
    Kappa: 23,
    MinAllowedWeights: 24,
    MaxWeightsLimit: 25,
    WeightsVersion: 26,
    WeightsRateLimit: 27,
    ActivityCutoff: 28,
    MaxValidators: 29,
    NumUids: 30,
    MaxUids: 31,
    Burn: 32,
    Difficulty: 33,
    RegistrationAllowed: 34,
    PowRegistrationAllowed: 35,
    ImmunityPeriod: 36,
    MinDifficulty: 37,
    MaxDifficulty: 38,
    MinBurn: 39,
    MaxBurn: 40,
    AdjustmentAlpha: 41,
    AdjustmentInterval: 42,
    TargetRegsPerInterval: 43,
    MaxRegsPerBlock: 44,
    ServingRateLimit: 45,
    CommitRevealWeightsEnabled: 46,
    CommitRevealPeriod: 47,
    LiquidAlphaEnabled: 48,
    AlphaHigh: 49,
    AlphaLow: 50,
    BondsMovingAvg: 51,
    Hotkeys: 52,
    Coldkeys: 53,
    Identities: 54,
    Axons: 55,
    Active: 56,
    ValidatorPermit: 57,
    PruningScore: 58,
    LastUpdate: 59,
    Emission: 60,
    Dividends: 61,
    Incentives: 62,
    Consensus: 63,
    Trust: 64,
    Rank: 65,
    BlockAtRegistration: 66,
    AlphaStake: 67,
    TaoStake: 68,
    TotalStake: 69,
    TaoDividendsPerHotkey: 70,
    AlphaDividendsPerHotkey: 71,
    Validators: 72,
    Commitments: 73,
};

function capitalizeFirstLetter(string: string): string {
    return string.charAt(0).toUpperCase() + string.slice(1);
}

function getMetagraphIndices(fields: string[]): number[] {
    return fields.map(field => METAGRAPH_INDICES[capitalizeFirstLetter(field)]);
}

async function _getMetagraph(
    api: ApiPromise,
    netuid: number,
    mechanism?: number
): Promise<MetagraphItem[]> {
    class MetagraphDataToPull {
        hotkeys: string[];
        coldkeys: string[];
        trust: number[];
        taoStake: number[];
        alphaStake: number[];
        dividends: number[];
        incentives: number[];
        emission: number[];
        maxUids: number;
        block: number;
        constructor() {
            this.hotkeys = [];
            this.coldkeys = [];
            this.trust = [];
            this.taoStake = [];
            this.alphaStake = [];
            this.dividends = [];
            this.incentives = [];
            this.emission = [];
            this.maxUids = 0;
            this.block = 0;
        }
    }
    let metagraphData: MetagraphDataToPull = new MetagraphDataToPull();

    const metagraphIndices: number[] = getMetagraphIndices(Object.keys(metagraphData));
    const metagraphCall =
        mechanism !== undefined
            ? api.call.subnetInfoRuntimeApi.getSelectiveMechagraph(
                  netuid,
                  mechanism,
                  metagraphIndices
              )
            : api.call.subnetInfoRuntimeApi.getSelectiveMetagraph(netuid, metagraphIndices);

    const [metagraph, validatorTrusts] = await Promise.all([
        metagraphCall,
        api.query.subtensorModule.validatorTrust(netuid),
    ]);

    metagraphData = metagraph.toJSON() as unknown as MetagraphDataToPull;

    const validatorTrustsData = validatorTrusts.toJSON() as number[];

    const maxUids = metagraphData.maxUids;
    const metagraphItems: MetagraphItem[] = [];

    for (let uid = 0; uid < maxUids; uid++) {
        const item: MetagraphItem = {
            block_number: metagraphData.block,
            netuid,
            uid,
            hotkey: metagraphData.hotkeys[uid] || '',
            coldkey: metagraphData.coldkeys[uid] || '',
            validator_trust: validatorTrustsData[uid] / 65535 || 0,
            trust: metagraphData.trust[uid] / 65535 || 0,
            stake:
                0.18 * (metagraphData.taoStake[uid] / RAO_PER_TAO || 0) +
                (metagraphData.alphaStake[uid] / RAO_PER_TAO || 0),
            tao_stake: 0.18 * (metagraphData.taoStake[uid] / RAO_PER_TAO) || 0,
            alpha_stake: metagraphData.alphaStake[uid] / RAO_PER_TAO || 0,
            dividend: metagraphData.dividends[uid] / 65535 || 0,
            incentive: metagraphData.incentives[uid] / 65535 || 0,
            emission: metagraphData.emission[uid] / RAO_PER_TAO || 0,
            tao_dividends_per_hotkey: 0,
            alpha_dividends_per_hotkey: 0,
            nominated_stake: 0,
        };
        metagraphItems.push(item);
    }

    return metagraphItems;
}

export async function getMetagraph(api: ApiPromise, netuid: number): Promise<MetagraphItem[]> {
    const metagraphItems = await _getMetagraph(api, netuid);
    return metagraphItems;
}

export async function getMechanismIncentiveAndLastUpdate(
    api: ApiPromise,
    netuid: number,
    mechanism: number,
    blockNumber?: number
): Promise<[number[], number[]]> {
    const mechStorageIndex = mechanism * 4096 + netuid;

    let apiAt: ApiPromise | ApiAt = api;
    if (blockNumber) {
        const blockHash = await api.rpc.chain.getBlockHash(blockNumber);
        try {
            apiAt = await api.at(blockHash);
        } catch (error) {
            // try archive rpc
            const archiveApi = new ApiPromise({
                provider: new WsProvider(ARCHIVE_ENDPOINT),
            });
            await archiveApi.isReady;
            apiAt = await archiveApi.at(blockHash);
        }
    }

    const incentive = await apiAt.query.subtensorModule.incentive(mechStorageIndex);
    const lastupdate = await apiAt.query.subtensorModule.lastUpdate(mechStorageIndex);
    return [incentive.toJSON() as number[], lastupdate.toJSON() as number[]];
}

export async function getCombinedMechanismIncentiveAndLastUpdate(
    api: ApiPromise,
    netuid: number,
    mechanisms: number[],
    uidCount: number
): Promise<[number[], number[]]> {
    const incentiveAndLastUpdate = await Promise.all(
        mechanisms.map(mechanism_i => getMechanismIncentiveAndLastUpdate(api, netuid, mechanism_i))
    );
    const [incentives, lastupdates] = incentiveAndLastUpdate.reduce(
        (acc: [number[], number[]], curr: [number[], number[]]) => {
            const [incentive, lastupdate] = curr;
            // sum the incentives for each, take the max lastupdate for each
            acc[0] = incentive.map((incentive: number, index: number) => acc[0][index] + incentive);
            acc[1] = lastupdate.map((lastupdate: number, index: number) =>
                Math.max(acc[1][index], lastupdate)
            );
            return acc;
        },
        [Array(uidCount).fill(0), Array(uidCount).fill(-1)]
    );

    return [incentives, lastupdates];
}

export async function getMechanismMetagraph(
    api: ApiPromise,
    netuid: number,
    mechanism: number
): Promise<MetagraphItem[]> {
    const metagraphItems = await _getMetagraph(api, netuid, mechanism);
    return metagraphItems;
}

export async function getMechanismData(api: ApiPromise, netuid: number): Promise<MechanismData> {
    const mechanismCount_ = await api.query.subtensorModule.mechanismCountCurrent(netuid);
    const emissionSplit_ = await api.query.subtensorModule.mechanismEmissionSplit(netuid);

    const mechanismCount = mechanismCount_.toJSON() as unknown as number;
    const emissionSplit = emissionSplit_.toJSON() as unknown as number[];

    return {
        mechanismCount: mechanismCount,
        emissionSplit: emissionSplit
            ? emissionSplit.map((emissionSplit: number) => emissionSplit / U16MAX)
            : [1.0],
    };
}
