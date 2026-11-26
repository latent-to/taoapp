import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    disposeRocketPerformanceSound,
    playRocketPerformanceSound,
    prepareRocketPerformanceSound,
} from '@/components/wallet-extension/lite-rocket-sound';

class TestAudioContext {
    static instances = 0;
    static oscillatorCount = 0;

    currentTime = 0;
    destination = {} as AudioDestinationNode;
    state: AudioContextState = 'running';

    constructor() {
        TestAudioContext.instances += 1;
    }

    createOscillator() {
        TestAudioContext.oscillatorCount += 1;
        return {
            type: 'sine',
            frequency: {
                setValueAtTime: vi.fn(),
                exponentialRampToValueAtTime: vi.fn(),
            },
            connect: vi.fn(destination => destination),
            start: vi.fn(),
            stop: vi.fn(),
        } as unknown as OscillatorNode;
    }

    createGain() {
        return {
            gain: {
                setValueAtTime: vi.fn(),
                exponentialRampToValueAtTime: vi.fn(),
            },
            connect: vi.fn(destination => destination),
        } as unknown as GainNode;
    }

    close() {
        this.state = 'closed';
        return Promise.resolve();
    }
}

describe('lite rocket sound', () => {
    beforeEach(() => {
        TestAudioContext.instances = 0;
        TestAudioContext.oscillatorCount = 0;
        vi.stubGlobal('AudioContext', TestAudioContext);
    });

    afterEach(() => {
        disposeRocketPerformanceSound();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('creates a Web Audio context when sound is prepared for the first time', async () => {
        const fallbackPlay = vi.spyOn(HTMLMediaElement.prototype, 'play');

        await prepareRocketPerformanceSound();

        expect(TestAudioContext.instances).toBe(1);
        expect(TestAudioContext.oscillatorCount).toBe(0);
        expect(fallbackPlay).not.toHaveBeenCalled();
    });

    it('silently unlocks fallback playback while preparing sound', async () => {
        vi.unstubAllGlobals();
        const mutedPlaybackStates: boolean[] = [];
        const playbackEvents: string[] = [];
        let finishUnlock: (() => void) | undefined;
        const fallbackPlay = vi
            .spyOn(HTMLMediaElement.prototype, 'play')
            .mockImplementation(function (this: HTMLMediaElement) {
                mutedPlaybackStates.push(this.muted);
                playbackEvents.push(this.muted ? 'muted-play' : 'audible-play');
                if (this.muted) {
                    return new Promise<void>(resolve => {
                        finishUnlock = resolve;
                    });
                }
                return Promise.resolve();
            });
        vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {
            playbackEvents.push('pause-reset');
        });

        const preparation = prepareRocketPerformanceSound();
        playRocketPerformanceSound();
        expect(fallbackPlay).toHaveBeenCalledTimes(1);
        finishUnlock?.();
        await preparation;
        await Promise.resolve();

        expect(fallbackPlay).toHaveBeenCalledTimes(2);
        expect(mutedPlaybackStates).toEqual([true, false]);
        expect(playbackEvents).toEqual(['muted-play', 'pause-reset', 'audible-play']);
    });
});
