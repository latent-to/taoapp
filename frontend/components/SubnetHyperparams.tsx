'use client';

import React, { useState, useEffect } from 'react';
import { FiLoader, FiCheckCircle, FiXCircle } from 'react-icons/fi';
import { getSubnetEmissionWeights, getSubnetHyperparamsV2 } from '@/lib/subtensor-utils';
import { SubnetScreenerItem } from '@/types';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';

interface SubnetHyperparamsProps {
    subnetInfo?: SubnetScreenerItem;
}

interface HyperparamsData {
    rho: number;
    kappa: number;
    immunityPeriod: number;
    minAllowedWeights: number;
    maxWeightsLimit: number;
    tempo: number;
    minDifficulty: number;
    maxDifficulty: number;
    weightsVersion: number;
    weightsRateLimit: number;
    adjustmentInterval: number;
    activityCutoff: number;
    registrationAllowed: boolean;
    targetRegsPerInterval: number;
    minBurn: number;
    maxBurn: number;
    bondsMovingAvg: number;
    maxRegsPerBlock: number;
    servingRateLimit: number;
    maxValidators: number;
    adjustmentAlpha: number;
    difficulty: number;
    commitRevealPeriod: number;
    commitRevealWeightsEnabled: boolean;
    alphaHigh: number;
    alphaLow: number;
    liquidAlphaEnabled: boolean;
    alphaSigmoidSteepness: number;
    yumaVersion: number;
    subnetIsActive: boolean;
    transfersEnabled: boolean;
    bondsResetEnabled: boolean;
    userLiquidityEnabled: boolean;
    // Etao emission split (spec 480+), fractions of 1. Absent on a runtime
    // without SubnetInfoRuntimeApi.get_subnet_emission_weights.
    ownerEmission?: number;
    validatorEmission?: number;
    minerEmission?: number;
}

// Fractions of each block's Alpha emission, shown as percentages.
const shareFields = ['ownerEmission', 'validatorEmission', 'minerEmission'];

const formatValue = (key: string, value: any): React.ReactNode => {
    if (typeof value === 'boolean') {
        return (
            <div className="flex items-center gap-1">
                {value ? (
                    <FiCheckCircle className="h-4 w-4 text-green-400" />
                ) : (
                    <FiXCircle className="h-4 w-4 text-red-400" />
                )}
            </div>
        );
    }
    if (typeof value === 'number') {
        // Special formatting for decimal values that have been normalized
        const decimalFields = [
            'adjustmentAlpha',
            'alphaHigh',
            'alphaLow',
            'bondsMovingAvg',
            'difficulty',
            'kappa',
            'minDifficulty',
            'maxDifficulty',
            'maxWeightsLimit',
            'alphaSigmoidSteepness',
        ];

        if (shareFields.includes(key)) {
            return `${(value * 100).toFixed(2).replace(/\.?0+$/, '')}%`;
        }

        if (decimalFields.includes(key)) {
            // Show more decimal places for normalized values
            return value.toFixed(4).replace(/\.?0+$/, ''); // Remove trailing zeros
        }

        // Format large numbers with commas
        if (value >= 1000) {
            return value.toLocaleString();
        }
        return value.toString();
    }
    return String(value);
};

// Helper function to create consistent description ReactNodes
const createDescription = (text: string, displayName: string, url?: string): React.ReactNode => {
    const urlFragment = displayName.toLowerCase().replace(/\s+/g, '');
    return (
        <div className="space-y-2">
            <p className="text-sm leading-relaxed">{text}</p>
            <a
                href={
                    url ||
                    `https://docs.learnbittensor.org/subnets/subnet-hyperparameters#${urlFragment}`
                }
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary hover:text-primary/80 inline-flex items-center gap-1 text-sm font-medium underline underline-offset-2 transition-colors"
            >
                Learn more
            </a>
        </div>
    );
};

// Categorized hyperparameter configuration
const hyperparamCategories = {
    'Consensus & Weights': [
        'kappa',
        'tempo',
        'weightsVersion',
        'weightsRateLimit',
        'activityCutoff',
        'minAllowedWeights',
        'maxWeightsLimit',
        'maxValidators',
    ],
    'Registration & Difficulty': [
        'registrationAllowed',
        'immunityPeriod',
        'difficulty',
        'minDifficulty',
        'maxDifficulty',
        'adjustmentInterval',
        'adjustmentAlpha',
        'targetRegsPerInterval',
        'maxRegsPerBlock',
        'minBurn',
        'maxBurn',
    ],
    'Commit Reveal': ['commitRevealPeriod', 'commitRevealWeightsEnabled'],
    'Alpha & Consensus Mechanism': [
        'alphaHigh',
        'alphaLow',
        'liquidAlphaEnabled',
        'alphaSigmoidSteepness',
        'bondsResetEnabled',
        'bondsMovingAvg',
        'yumaVersion',
    ],
    'Network Features': ['subnetIsActive', 'transfersEnabled', 'servingRateLimit'],
    'Liquidity & Advanced Features': ['userLiquidityEnabled'],
    'Emission Split': ['ownerEmission', 'validatorEmission', 'minerEmission'],
};

const EMISSION_WEIGHTS_DOCS =
    'https://github.com/opentensor/subtensor/blob/main/docs/concepts/emission-weights.mdx';

// Configuration object for hyperparameter metadata
const hyperparamConfig: Record<string, { displayName: string; description: React.ReactNode }> = {
    kappa: {
        displayName: 'Kappa',
        description: createDescription(
            'The consensus majority ratio: the weights set by validators who have lower normalized stake than Kappa are not used in calculating consensus, which affects ranks, which affect incentives.',
            'Kappa'
        ),
    },
    immunityPeriod: {
        displayName: 'Immunity Period',
        description: createDescription(
            'The number of blocks after registration when a miner is protected from deregistration.',
            'Immunity Period'
        ),
    },
    minAllowedWeights: {
        displayName: 'Min Allowed Weights',
        description: createDescription(
            'The minimum number of weights a validator must set when assigning weights.',
            'Min Allowed Weights'
        ),
    },
    maxWeightsLimit: {
        displayName: 'Max Weights Limit',
        description: createDescription(
            "This sets the maximum allowed value for a validator's weight after all weights are scaled between 0 and 1. If a validator's weight is above this limit, it will be ignored. (On-chain, weights are stored as numbers up to 65535, but here they are shown as a value from 0 to 1 for easier understanding.)",
            'Max Weights Limit'
        ),
    },
    tempo: {
        displayName: 'Tempo',
        description: createDescription(
            'The heartbeat of the subnet - the number of blocks in each epoch when rewards are distributed. A shorter tempo means more frequent updates.',
            'Tempo'
        ),
    },
    minDifficulty: {
        displayName: 'Min Difficulty',
        description: createDescription(
            'The minimum of the range of the proof-of-work for registering on the subnet.',
            'Min Difficulty'
        ),
    },
    maxDifficulty: {
        displayName: 'Max Difficulty',
        description: createDescription(
            'The maximum of the dynamic range for difficulty of proof-of-work registration on the subnet.',
            'Max Difficulty'
        ),
    },
    weightsVersion: {
        displayName: 'Weights Version',
        description: createDescription(
            'If the version key specified in set_weights extrinsic is lower than this system-wide setting (WeightsVersionKey), the transaction will fail. This is a fool-proofing protection for validators to update, not a security feature.',
            'Weights Version'
        ),
    },
    weightsRateLimit: {
        displayName: 'Weights Rate Limit',
        description: createDescription(
            'How long, in blocks, a validator must wait between weight commits on a subnet.',
            'Weights Rate Limit'
        ),
    },
    adjustmentInterval: {
        displayName: 'Adjustment Interval',
        description: createDescription(
            'The number of blocks that pass between difficulty and burn adjustments.',
            'Adjustment Interval'
        ),
    },
    activityCutoff: {
        displayName: 'Activity Cutoff',
        description: createDescription(
            "The number of blocks for the stake to become inactive for the purpose of epoch in Yuma Consensus. If a validator doesn't submit weights within the first ActivityCutoff blocks of the epoch, it will not be able to participate until the start of the next epoch.",
            'Activity Cutoff'
        ),
    },
    registrationAllowed: {
        displayName: 'Registration Allowed',
        description: createDescription(
            'Determines if burned registrations are allowed.',
            'Registration Allowed'
        ),
    },
    targetRegsPerInterval: {
        displayName: 'Target Regs Per Interval',
        description: createDescription(
            'Maximum number of neuron (validators and miners)registrations allowed per interval. Interval is AdjustmentInterval.',
            'Target Regs Per Interval'
        ),
    },
    minBurn: {
        displayName: 'Min Burn (TAO)',
        description: createDescription(
            'The minimum of the range of the dynamic burn cost for registering on the subnet.',
            'Min Burn'
        ),
    },
    maxBurn: {
        displayName: 'Max Burn (TAO)',
        description: createDescription(
            'The maximum of the dynamic range for TAO cost of burn registration on the subnet.',
            'Max Burn'
        ),
    },
    bondsMovingAvg: {
        displayName: 'Bonds Moving Average',
        description: createDescription(
            'The moving average of bonds. The higher bonds yield to higher dividends for validators.',
            'Bonds Moving Average',
            'https://docs.learnbittensor.org/learn/yuma-consensus#bonding-mechanics'
        ),
    },
    maxRegsPerBlock: {
        displayName: 'Max Regs Per Block',
        description: createDescription(
            'Maximum neuron registrations per block. Note: Actual limit may be lower, as there is also per interval limit TargetRegistrationsPerInterval.',
            'Max Regs Per Block'
        ),
    },
    servingRateLimit: {
        displayName: 'Serving Rate Limit',
        description: createDescription(
            'Rate limit for calling serve_axon and serve_prometheus extrinsics used by miners.',
            'Serving Rate Limit'
        ),
    },
    maxValidators: {
        displayName: 'Max Validators',
        description: createDescription('Maximum validators on a subnet.', 'Max Validators'),
    },
    adjustmentAlpha: {
        displayName: 'Adjustment Alpha',
        description: createDescription(
            'Rate at which difficulty and burn are adjusted up or down.',
            'Adjustment Alpha'
        ),
    },
    difficulty: {
        displayName: 'Difficulty',
        description: createDescription(
            'Current dynamically computed value for the proof-of-work (POW) requirement for POW hotkey registration. Decreases over time but increases after new registrations, between the min and the maximum set by the subnet creator.',
            'Difficulty'
        ),
    },
    commitRevealPeriod: {
        displayName: 'Commit Reveal Period',
        description: createDescription(
            'How long, in blocks, the consensus weights for a subnet remain time-lock encrypted, preventing weight-copying.',
            'Commit Reveal Period'
        ),
    },
    commitRevealWeightsEnabled: {
        displayName: 'Commit Reveal Weights Enabled',
        description: createDescription(
            'Read more below.',
            'Commit Reveal Weights Enabled',
            'https://docs.learnbittensor.org/concepts/commit-reveal'
        ),
    },
    alphaHigh: {
        displayName: 'Alpha High',
        description: createDescription(
            'Read more here',
            '',
            'https://docs.learnbittensor.org/concepts/consensus-based-weights'
        ),
    },
    alphaLow: {
        displayName: 'Alpha Low',
        description: createDescription(
            'Read more here',
            '',
            'https://docs.learnbittensor.org/concepts/consensus-based-weights'
        ),
    },
    liquidAlphaEnabled: {
        displayName: 'Liquid Alpha Enabled',
        description: createDescription(
            'Read more here',
            'Liquid Alpha Enabled',
            'https://docs.learnbittensor.org/concepts/consensus-based-weights'
        ),
    },
    alphaSigmoidSteepness: {
        displayName: 'Alpha Sigmoid Steepness',
        description: createDescription(
            'Determines how the consensus mechanism assigns an alpha value for a given miner-validator pair based on voting alignment. Lower steepness values result in moderate alpha values, while higher steepness values push alpha values closer to the defined alpha_low or alpha_high values.',
            'Alpha Sigmoid Steepness',
            'https://docs.learnbittensor.org/concepts/consensus-based-weights'
        ),
    },
    yumaVersion: {
        displayName: 'Yuma Version',
        description: createDescription(
            'Toggles the consensus mechanism used by the subnet between Yuma Consensus v2 and v3.',
            'Yuma Version',
            'https://docs.learnbittensor.org/learn/yuma-consensus'
        ),
    },
    subnetIsActive: {
        displayName: 'Is Active',
        description: createDescription(
            "Indicates whether the subnet's emissions have started.",
            'Subnet Is Active'
        ),
    },
    transfersEnabled: {
        displayName: 'Transfers Enabled',
        description: createDescription(
            'Allows/disallows transfer of stake between coldkeys.',
            'toggletransfer'
        ),
    },
    bondsResetEnabled: {
        displayName: 'Bonds Reset Enabled',
        description: createDescription(
            'Determines whether or not bonds are reset-enabled.',
            'Bonds Reset Enabled'
        ),
    },
    userLiquidityEnabled: {
        displayName: 'User Liquidity Enabled',
        description: createDescription(
            'Determines whether or not the user liquidity provision feature (similar to Uniswap V3) is enabled on the subnet.',
            'User Liquidity Enabled'
        ),
    },
    ownerEmission: {
        displayName: 'Owner Emission',
        description: createDescription(
            "Share of each block's Alpha emission paid to the subnet owner. The owner can set it between 0% and 33% (once per 50,400 blocks); 18% until changed. A subnet created through a lease cannot go below 18%.",
            'Owner Emission',
            EMISSION_WEIGHTS_DOCS
        ),
    },
    validatorEmission: {
        displayName: 'Validator Emission',
        description: createDescription(
            "Share of each block's Alpha emission paid to the validator slot, at most 50%. Root TAO stakers are paid their baseline (41% × Root Prop) out of this slot first; Alpha validators receive the rest, and nothing when the baseline exceeds the slot.",
            'Validator Emission',
            EMISSION_WEIGHTS_DOCS
        ),
    },
    minerEmission: {
        displayName: 'Miner Emission',
        description: createDescription(
            "Share of each block's Alpha emission paid to miners, at least 33%.",
            'Miner Emission',
            EMISSION_WEIGHTS_DOCS
        ),
    },
};

const getHyperparamInfo = (key: string) => {
    return (
        hyperparamConfig[key] || {
            displayName: key,
            description: 'No description available for this parameter.',
        }
    );
};

export default function SubnetHyperparams({ subnetInfo }: SubnetHyperparamsProps) {
    const [hyperparamsData, setHyperparamsData] = useState<HyperparamsData | null>(null);
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const { api } = useSubtensorApi();

    const fetchHyperparams = async () => {
        if (!api || !api.isConnected) {
            return;
        }

        if (!subnetInfo || subnetInfo.netuid === 0) {
            setError('No subnet selected or invalid subnet');
            return;
        }

        setIsLoading(true);
        setError(null);

        try {
            const [rawData, emissionWeights] = await Promise.all([
                getSubnetHyperparamsV2(api, subnetInfo.netuid),
                getSubnetEmissionWeights(api, subnetInfo.netuid),
            ]);

            if (!rawData) {
                throw new Error('Failed to fetch hyperparameters');
            }

            // V2 predates Etao; the split comes from its own runtime API and is
            // left out (section hidden) when the runtime does not have it.
            setHyperparamsData(
                emissionWeights
                    ? {
                          ...rawData,
                          ownerEmission: emissionWeights.ownerEmission,
                          validatorEmission: emissionWeights.validatorEmission,
                          minerEmission: emissionWeights.minerEmission,
                      }
                    : rawData
            );
        } catch (err: any) {
            console.error('Error fetching hyperparameters:', err);
            setError(err.message || 'Failed to fetch hyperparameters');
        } finally {
            setIsLoading(false);
        }
    };

    useEffect(() => {
        if (!api || !api.isConnected) {
            return;
        }
        fetchHyperparams();
    }, [subnetInfo?.netuid, api]);

    if (isLoading) {
        return (
            <div className="flex h-64 w-full items-center justify-center">
                <FiLoader className="text-muted-foreground h-8 w-8 animate-spin" />
            </div>
        );
    }

    if (error) {
        return (
            <div className="flex h-64 w-full items-center justify-center">
                <div className="text-center">
                    <p className="text-destructive mb-2">Error loading hyperparam</p>
                    <p className="text-muted-foreground text-sm">{error}</p>
                </div>
            </div>
        );
    }

    if (!hyperparamsData) {
        return (
            <div className="flex h-64 w-full items-center justify-center">
                <p className="text-muted-foreground">No hyperparam data available</p>
            </div>
        );
    }

    // Group sections into two columns
    const sectionEntries = Object.entries(hyperparamCategories).filter(([_, paramKeys]) => {
        return paramKeys.some(key => key in hyperparamsData && key !== 'rho');
    });

    const midpoint = Math.ceil(sectionEntries.length / 2);
    const leftColumnSections = sectionEntries.slice(0, midpoint);
    const rightColumnSections = sectionEntries.slice(midpoint);

    const renderSection = ([categoryName, paramKeys]: [string, string[]]) => {
        // Filter and sort parameters that exist in the data
        const categoryParams = paramKeys
            .filter(key => key in hyperparamsData && key !== 'rho')
            .sort((a, b) => {
                const aDisplayName = getHyperparamInfo(a).displayName;
                const bDisplayName = getHyperparamInfo(b).displayName;
                return aDisplayName.localeCompare(bDisplayName);
            })
            .map(key => ({ key, value: hyperparamsData[key as keyof HyperparamsData] }));

        return (
            <div key={categoryName} className="space-y-3">
                <h4 className="text-foreground border-border text-md border-b pb-2 font-semibold">
                    {categoryName}
                </h4>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
                    {categoryParams.map(({ key, value }) => {
                        const { displayName, description } = getHyperparamInfo(key);
                        return (
                            <div key={key} className="bg-card rounded-lg border p-3">
                                <div className="space-y-1">
                                    <div className="flex items-center gap-1">
                                        <h3 className="text-card-foreground text-xs leading-tight font-medium">
                                            {displayName}
                                        </h3>
                                        <ClickableInfoTooltip content={description} />
                                    </div>
                                    <div className="text-foreground text-lg leading-tight font-bold">
                                        {formatValue(key, value)}
                                    </div>
                                </div>
                            </div>
                        );
                    })}
                </div>
            </div>
        );
    };

    return (
        <div className="lg:divide-border grid grid-cols-1 gap-6 lg:grid-cols-2 lg:divide-x">
            <div className="space-y-6 lg:pr-6">{leftColumnSections.map(renderSection)}</div>
            <div className="space-y-6 lg:pl-6">{rightColumnSections.map(renderSection)}</div>
        </div>
    );
}
