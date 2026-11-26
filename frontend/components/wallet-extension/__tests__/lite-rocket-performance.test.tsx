import { fireEvent, render, waitFor } from '@testing-library/react';
import { StrictMode, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiteRocketPerformance } from '@/components/wallet-extension/lite-rocket-performance';

const gsapMocks = vi.hoisted(() => {
    const timeline = {
        to: vi.fn(),
        kill: vi.fn(),
    };
    timeline.to.mockReturnValue(timeline);

    return {
        set: vi.fn(),
        timelineFactory: vi.fn(() => timeline),
        timeline,
    };
});

const soundMocks = vi.hoisted(() => ({
    dispose: vi.fn(),
    stop: vi.fn(),
    play: vi.fn(),
    prepare: vi.fn(() => Promise.resolve()),
}));

soundMocks.play.mockImplementation(() => soundMocks.stop);

vi.mock('gsap', () => ({
    gsap: {
        set: gsapMocks.set,
        timeline: gsapMocks.timelineFactory,
    },
}));

vi.mock('@/components/wallet-extension/lite-rocket-sound', () => ({
    disposeRocketPerformanceSound: soundMocks.dispose,
    playRocketPerformanceSound: soundMocks.play,
    prepareRocketPerformanceSound: soundMocks.prepare,
}));

let intersectionCallback: IntersectionObserverCallback | undefined;

class TestIntersectionObserver implements IntersectionObserver {
    readonly root = null;
    readonly rootMargin = '0px';
    readonly thresholds = [0.25];
    disconnect = vi.fn();
    observe = vi.fn();
    takeRecords = vi.fn(() => []);
    unobserve = vi.fn();

    constructor(callback: IntersectionObserverCallback) {
        intersectionCallback = callback;
    }
}

function Fixture({ mounted = true }: { mounted?: boolean }) {
    const targetRef = useRef<HTMLElement>(null);

    return (
        <>
            <section ref={targetRef}>TAOApp Wallet is live</section>
            {mounted && <LiteRocketPerformance targetRef={targetRef} />}
        </>
    );
}

function setTargetIntersection(isIntersecting = true) {
    intersectionCallback?.(
        [{ isIntersecting } as IntersectionObserverEntry],
        {} as IntersectionObserver
    );
}

describe('LiteRocketPerformance', () => {
    beforeEach(() => {
        intersectionCallback = undefined;
        document.documentElement.removeAttribute('data-lite-rocket-performance-played');
        vi.clearAllMocks();
        vi.stubGlobal('IntersectionObserver', TestIntersectionObserver);
        vi.stubGlobal(
            'matchMedia',
            vi.fn(() => ({
                matches: false,
                media: '(prefers-reduced-motion: reduce)',
                onchange: null,
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
                addListener: vi.fn(),
                removeListener: vi.fn(),
                dispatchEvent: vi.fn(),
            }))
        );
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
            x: 320,
            y: 420,
            top: 420,
            right: 1088,
            bottom: 532,
            left: 320,
            width: 768,
            height: 112,
            toJSON: () => ({}),
        });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('starts when the controlled performance mounts while the banner is visible only once per page load', async () => {
        const first = render(<Fixture mounted={false} />);

        expect(gsapMocks.timelineFactory).not.toHaveBeenCalled();
        setTargetIntersection();
        expect(gsapMocks.timelineFactory).not.toHaveBeenCalled();
        first.rerender(<Fixture />);
        setTargetIntersection();

        await waitFor(() => expect(gsapMocks.timelineFactory).toHaveBeenCalledTimes(1));
        expect(soundMocks.prepare).not.toHaveBeenCalled();
        expect(soundMocks.play).toHaveBeenCalledTimes(1);
        expect(first.getByTestId('lite-rocket-performance')).toHaveAttribute(
            'data-animation-state',
            'active'
        );

        first.unmount();
        render(<Fixture />);
        setTargetIntersection();

        await waitFor(() => expect(gsapMocks.timelineFactory).toHaveBeenCalledTimes(1));
    });

    it('does not dispose primed sound before controlled playback starts', async () => {
        soundMocks.prepare();
        const { rerender } = render(<Fixture mounted={false} />);

        rerender(<Fixture />);
        setTargetIntersection();

        await waitFor(() => expect(soundMocks.play).toHaveBeenCalledTimes(1));
        expect(soundMocks.prepare).toHaveBeenCalledTimes(1);
        expect(soundMocks.dispose).not.toHaveBeenCalled();
    });

    it('preserves primed sound through the StrictMode lifecycle probe', async () => {
        render(
            <StrictMode>
                <Fixture />
            </StrictMode>
        );

        expect(soundMocks.dispose).not.toHaveBeenCalled();

        setTargetIntersection();

        await waitFor(() => expect(soundMocks.play).toHaveBeenCalledTimes(1));
        expect(soundMocks.dispose).not.toHaveBeenCalled();
    });

    it('does not start before the target intersects', () => {
        render(<Fixture />);

        fireEvent.keyDown(document, { key: 't' });
        fireEvent.keyDown(document, { key: 'a' });
        fireEvent.keyDown(document, { key: 'o' });

        expect(soundMocks.prepare).not.toHaveBeenCalled();
        expect(gsapMocks.timelineFactory).not.toHaveBeenCalled();
    });

    it('does not start when reduced motion is enabled', () => {
        vi.mocked(window.matchMedia).mockReturnValue({
            matches: true,
        } as MediaQueryList);

        render(<Fixture />);

        expect(intersectionCallback).toBeUndefined();
        expect(gsapMocks.timelineFactory).not.toHaveBeenCalled();
    });

    it('does not start from keyboard input without an intersection', () => {
        const { getByTestId } = render(<Fixture />);
        fireEvent.keyDown(document, { key: 't' });
        fireEvent.keyDown(document, { key: 'a' });

        expect(soundMocks.prepare).not.toHaveBeenCalled();
        expect(gsapMocks.timelineFactory).not.toHaveBeenCalled();
        expect(getByTestId('lite-rocket-performance')).toHaveAttribute(
            'data-animation-state',
            'idle'
        );
    });

    it('does not register its own keyboard listener', () => {
        const addEventListener = vi.spyOn(document, 'addEventListener');

        render(<Fixture />);

        expect(
            addEventListener.mock.calls.filter(([eventName]) => eventName === 'keydown')
        ).toHaveLength(0);
    });

    it('stops and hides the scene when the controlled lifecycle unmounts', async () => {
        const { getByTestId, rerender } = render(<Fixture />);
        const scene = getByTestId('lite-rocket-performance');
        setTargetIntersection();
        await waitFor(() => expect(gsapMocks.timelineFactory).toHaveBeenCalledTimes(1));

        rerender(<Fixture mounted={false} />);

        expect(gsapMocks.timeline.kill).toHaveBeenCalledTimes(1);
        expect(soundMocks.stop).toHaveBeenCalledTimes(1);
        expect(soundMocks.dispose).not.toHaveBeenCalled();
        expect(scene).not.toBeInTheDocument();
    });

    it('does not begin after the controlled lifecycle unmounts before the target intersects', async () => {
        const { rerender } = render(<Fixture />);
        rerender(<Fixture mounted={false} />);
        setTargetIntersection();

        await waitFor(() => expect(gsapMocks.timelineFactory).not.toHaveBeenCalled());
        expect(soundMocks.play).not.toHaveBeenCalled();
    });

    it('does not start after the banner leaves the viewport', () => {
        render(<Fixture />);
        setTargetIntersection(false);

        expect(soundMocks.play).not.toHaveBeenCalled();
        expect(gsapMocks.timelineFactory).not.toHaveBeenCalled();
    });
});
