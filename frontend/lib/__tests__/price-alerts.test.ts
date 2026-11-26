import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PriceAlert, SubnetScreenerItem } from '@/types';
import { defaultSubnetScreenerItem } from '@/lib/utils';

vi.mock('@/lib/tao-api-service', () => ({
    subscribeToPriceAlerts: vi.fn(),
    updatePriceAlerts: vi.fn(),
    deleteAlert: vi.fn(),
}));

vi.mock('@/lib/env', () => ({
    env: () => undefined,
}));

function createSubnet(overrides: Partial<SubnetScreenerItem>): SubnetScreenerItem {
    return { ...defaultSubnetScreenerItem(), ...overrides };
}

function createAlert(overrides: Partial<PriceAlert>): PriceAlert {
    return {
        id: 'test-alert-1',
        netuid: 1,
        subnetName: 'TestSubnet',
        metric: 'price',
        condition: 'above',
        targetValue: 5.0,
        isActive: true,
        isTriggered: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        ...overrides,
    };
}

describe('PriceAlertManager.checkAlerts', () => {
    let PriceAlertManager: any;

    beforeEach(async () => {
        vi.resetModules();
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
        const mod = await import('../price-alerts');
        PriceAlertManager = mod.PriceAlertManager;
        logSpy.mockRestore();
    });

    it('triggers alert when price >= targetValue (above condition)', () => {
        const subnets = [createSubnet({ netuid: 1, price: 6.0 })];
        const alerts = [createAlert({ targetValue: 5.0, condition: 'above' })];

        const result = PriceAlertManager.checkAlerts(alerts, subnets);

        expect(result[0].isTriggered).toBe(true);
        expect(result[0].triggeredAt).toBeDefined();
        expect(result[0].currentValue).toBe(6.0);
    });

    it('triggers alert when price exactly equals targetValue (above)', () => {
        const subnets = [createSubnet({ netuid: 1, price: 5.0 })];
        const alerts = [createAlert({ targetValue: 5.0, condition: 'above' })];

        const result = PriceAlertManager.checkAlerts(alerts, subnets);
        expect(result[0].isTriggered).toBe(true);
    });

    it('does not trigger above alert when price is below target', () => {
        const subnets = [createSubnet({ netuid: 1, price: 4.0 })];
        const alerts = [createAlert({ targetValue: 5.0, condition: 'above' })];

        const result = PriceAlertManager.checkAlerts(alerts, subnets);
        expect(result[0].isTriggered).toBe(false);
        expect(result[0].currentValue).toBe(4.0);
    });

    it('triggers alert when price <= targetValue (below condition)', () => {
        const subnets = [createSubnet({ netuid: 1, price: 3.0 })];
        const alerts = [createAlert({ targetValue: 5.0, condition: 'below' })];

        const result = PriceAlertManager.checkAlerts(alerts, subnets);
        expect(result[0].isTriggered).toBe(true);
        expect(result[0].currentValue).toBe(3.0);
    });

    it('does not trigger below alert when price is above target', () => {
        const subnets = [createSubnet({ netuid: 1, price: 7.0 })];
        const alerts = [createAlert({ targetValue: 5.0, condition: 'below' })];

        const result = PriceAlertManager.checkAlerts(alerts, subnets);
        expect(result[0].isTriggered).toBe(false);
    });

    it('does not re-trigger an already-triggered alert', () => {
        const subnets = [createSubnet({ netuid: 1, price: 10.0 })];
        const alerts = [
            createAlert({
                targetValue: 5.0,
                condition: 'above',
                isTriggered: true,
                triggeredAt: '2026-01-01T01:00:00.000Z',
            }),
        ];

        const result = PriceAlertManager.checkAlerts(alerts, subnets);
        expect(result[0].triggeredAt).toBe('2026-01-01T01:00:00.000Z');
        expect(result[0].currentValue).toBe(10.0);
    });

    it('does not trigger an inactive alert', () => {
        const subnets = [createSubnet({ netuid: 1, price: 10.0 })];
        const alerts = [createAlert({ isActive: false, targetValue: 5.0, condition: 'above' })];

        const result = PriceAlertManager.checkAlerts(alerts, subnets);
        expect(result[0].isTriggered).toBe(false);
        expect(result[0].currentValue).toBe(10.0);
    });

    it('triggers ATH alert when price breaks above 60d high', () => {
        const subnets = [createSubnet({ netuid: 1, price: 15.0, ath_60d: 12.0 })];
        const alerts = [createAlert({ metric: 'ath_60d', condition: 'above', targetValue: 0 })];

        const result = PriceAlertManager.checkAlerts(alerts, subnets);
        expect(result[0].isTriggered).toBe(true);
    });

    it('does not trigger ATH alert when price is below 60d high', () => {
        const subnets = [createSubnet({ netuid: 1, price: 10.0, ath_60d: 12.0 })];
        const alerts = [createAlert({ metric: 'ath_60d', condition: 'above', targetValue: 0 })];

        const result = PriceAlertManager.checkAlerts(alerts, subnets);
        expect(result[0].isTriggered).toBe(false);
    });

    it('triggers ATL alert when price breaks below 60d low', () => {
        const subnets = [createSubnet({ netuid: 1, price: 2.0, atl_60d: 3.0 })];
        const alerts = [createAlert({ metric: 'atl_60d', condition: 'below', targetValue: 0 })];

        const result = PriceAlertManager.checkAlerts(alerts, subnets);
        expect(result[0].isTriggered).toBe(true);
    });

    it('returns alert unchanged when subnet is not found', () => {
        const subnets = [createSubnet({ netuid: 99, price: 5.0 })];
        const alerts = [createAlert({ netuid: 1 })];

        const result = PriceAlertManager.checkAlerts(alerts, subnets);
        expect(result[0]).toEqual(alerts[0]);
    });

    it('processes multiple alerts for different subnets', () => {
        const subnets = [
            createSubnet({ netuid: 1, price: 10.0 }),
            createSubnet({ netuid: 2, price: 1.0 }),
        ];
        const alerts = [
            createAlert({ id: 'a1', netuid: 1, condition: 'above', targetValue: 5.0 }),
            createAlert({ id: 'a2', netuid: 2, condition: 'below', targetValue: 2.0 }),
            createAlert({ id: 'a3', netuid: 2, condition: 'above', targetValue: 5.0 }),
        ];

        const result = PriceAlertManager.checkAlerts(alerts, subnets);

        expect(result[0].isTriggered).toBe(true);
        expect(result[1].isTriggered).toBe(true);
        expect(result[2].isTriggered).toBe(false);
    });

    it('reads correct metric value from subnet', () => {
        const subnet = createSubnet({
            netuid: 1,
            price: 5.0,
            total_volume_pct_change: 12.5,
            price_1h_pct_change: -3.2,
            price_1d_pct_change: 7.8,
        });

        expect(PriceAlertManager.getCurrentValue(subnet, 'price')).toBe(5.0);
        expect(PriceAlertManager.getCurrentValue(subnet, 'total_volume_pct_change')).toBe(12.5);
        expect(PriceAlertManager.getCurrentValue(subnet, 'price_1h_pct_change')).toBe(-3.2);
        expect(PriceAlertManager.getCurrentValue(subnet, 'price_1d_pct_change')).toBe(7.8);
    });
});
