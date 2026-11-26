import type { Extrinsic } from '@/types';
import {
    formatExtrinsicAddress,
    formatExtrinsicAmount,
    getExtrinsicPriceLimit,
} from './extrinsic-movements';

export interface ExtrinsicCallParameter {
    label: string;
    value: string;
    address?: string;
    hotkey?: boolean;
    fiat?: { quantity: number; token: string; perToken?: string };
    usd?: string;
}

export function getExtrinsicCallParameters(extrinsic: Extrinsic): ExtrinsicCallParameter[] {
    const arg = (name: string) => extrinsic.call_args.find(arg => arg.name === name)?.value;
    const netuid = arg('netuid') ?? arg('origin_netuid');
    const alpha = /^\d+$/.test(String(netuid))
        ? Number(netuid) === 0
            ? 'TAO'
            : `SN${Number(netuid)}`
        : undefined;
    const staking = extrinsic.call_module === 'SubtensorModule';
    return extrinsic.call_args.map(({ name, value }) => {
        const parameter: ExtrinsicCallParameter = {
            label: name.replace(/_/g, ' '),
            value: typeof value === 'string' ? value : (JSON.stringify(value) ?? 'Unknown'),
        };
        if (
            /^(?:origin_|destination_)?hotkey$/.test(name) ||
            /coldkey$/.test(name) ||
            name === 'dest'
        ) {
            // MultiAddress arguments may arrive as a JSON-encoded Id variant.
            try {
                const decoded = JSON.parse(String(value));
                parameter.value =
                    typeof decoded === 'string' ? decoded : (decoded?.Id ?? parameter.value);
            } catch {
                /* Already a plain address. */
            }
            if (/^5[1-9A-HJ-NP-Za-km-z]{47}$/.test(parameter.value)) {
                parameter.address = parameter.value;
                parameter.hotkey = name.includes('hotkey');
                parameter.value = formatExtrinsicAddress(parameter.address);
            }
        }
        const unit = staking
            ? name === 'amount_staked'
                ? 'TAO'
                : ['amount_unstaked', 'alpha_amount'].includes(name)
                  ? alpha
                  : undefined
            : extrinsic.call_module === 'Balances' && ['value', 'amount'].includes(name)
              ? 'TAO'
              : undefined;
        if (unit) {
            parameter.value = formatExtrinsicAmount(value, unit) ?? parameter.value;
            if (/^\d+$/.test(String(value)))
                parameter.fiat = { quantity: Number(value) / 1e9, token: unit };
        }
        if (name === 'limit_price') {
            const limit = getExtrinsicPriceLimit(extrinsic);
            if (limit) {
                parameter.value = limit;
                parameter.label = 'price limit';
                const units = limit.split(' ').at(-1)!.split('/');
                parameter.fiat = {
                    quantity: Number(value) / 1e9,
                    token: units[0],
                    perToken: units[1],
                };
            }
        }
        if (/(^|_)netuid$/.test(name) && /^\d+$/.test(String(value)))
            parameter.value = `SN${Number(value)}`;
        return parameter;
    });
}
