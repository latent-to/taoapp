import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiteRocketEasterEgg } from '@/components/wallet-extension/lite-rocket-easter-egg';

const soundMocks = vi.hoisted(() => ({
    dispose: vi.fn(),
    prepare: vi.fn(() => Promise.resolve()),
}));

vi.mock('@/components/wallet-extension/lite-rocket-sound', () => ({
    disposeRocketPerformanceSound: soundMocks.dispose,
    prepareRocketPerformanceSound: soundMocks.prepare,
}));

vi.mock('@/components/wallet-extension/lite-rocket-performance', () => ({
    LiteRocketPerformance: () => <div data-testid="lite-rocket-performance" />,
}));

function typeTao(
    target: Window | Document | Node | Element = document,
    options: KeyboardEventInit = {}
) {
    fireEvent.keyDown(target, { key: 't', ...options });
    fireEvent.keyDown(target, { key: 'a', ...options });
    fireEvent.keyDown(target, { key: 'o', ...options });
}

describe('LiteRocketEasterEgg', () => {
    beforeEach(() => {
        vi.stubGlobal(
            'matchMedia',
            vi.fn(() => ({ matches: false }))
        );
        soundMocks.prepare.mockClear();
        soundMocks.dispose.mockClear();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('starts the performance after tao is typed', () => {
        render(<LiteRocketEasterEgg>Swap</LiteRocketEasterEgg>);

        expect(screen.queryByTestId('lite-rocket-performance')).not.toBeInTheDocument();

        typeTao();

        expect(screen.getByTestId('lite-rocket-performance')).toBeInTheDocument();
        expect(soundMocks.prepare).toHaveBeenCalledTimes(1);
        expect(screen.queryByText('TAOApp Wallet is live')).not.toBeInTheDocument();
    });

    it('ignores input, modifier, and repeated keydown events', () => {
        const { container } = render(
            <LiteRocketEasterEgg>
                <input aria-label="search" />
                <div contentEditable aria-label="editable" />
            </LiteRocketEasterEgg>
        );
        const input = screen.getByRole('textbox', { name: 'search' });
        const editable = screen.getByLabelText('editable');

        typeTao(input);
        typeTao(editable);
        typeTao(document, { ctrlKey: true });
        typeTao(document, { shiftKey: true });
        typeTao(document, { repeat: true });

        expect(soundMocks.prepare).not.toHaveBeenCalled();
        expect(container.querySelector('[data-testid="lite-rocket-performance"]')).toBeNull();
    });

    it('does not start when reduced motion is preferred', () => {
        vi.mocked(window.matchMedia).mockReturnValue({ matches: true } as MediaQueryList);
        render(<LiteRocketEasterEgg>Swap</LiteRocketEasterEgg>);

        typeTao();

        expect(screen.queryByTestId('lite-rocket-performance')).not.toBeInTheDocument();
        expect(soundMocks.prepare).not.toHaveBeenCalled();
    });

    it('stops the performance on Escape', () => {
        render(<LiteRocketEasterEgg>Swap</LiteRocketEasterEgg>);

        typeTao();
        fireEvent.keyDown(document, { key: 'Escape' });

        expect(screen.queryByTestId('lite-rocket-performance')).not.toBeInTheDocument();
        expect(soundMocks.dispose).toHaveBeenCalledTimes(1);
    });

    it('stops the performance when the document becomes hidden', () => {
        render(<LiteRocketEasterEgg>Swap</LiteRocketEasterEgg>);

        typeTao();
        vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
        fireEvent(document, new Event('visibilitychange'));

        expect(screen.queryByTestId('lite-rocket-performance')).not.toBeInTheDocument();
        expect(soundMocks.dispose).toHaveBeenCalledTimes(1);
    });

    it('does not replay after the performance is cancelled', () => {
        render(<LiteRocketEasterEgg>Swap</LiteRocketEasterEgg>);

        typeTao();
        fireEvent.keyDown(document, { key: 'Escape' });
        typeTao();

        expect(soundMocks.prepare).toHaveBeenCalledTimes(1);
        expect(screen.queryByTestId('lite-rocket-performance')).not.toBeInTheDocument();
    });

    it('disposes pending primed sound on unmount', () => {
        const view = render(<LiteRocketEasterEgg>Swap</LiteRocketEasterEgg>);

        typeTao();
        view.unmount();

        expect(soundMocks.dispose).toHaveBeenCalledTimes(1);
    });
});
