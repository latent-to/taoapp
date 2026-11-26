type AudioContextWindow = Window &
    typeof globalThis & {
        webkitAudioContext?: typeof AudioContext;
    };

let audioContext: AudioContext | null = null;
let fallbackAudio: HTMLAudioElement | null = null;
let fallbackAudioUnlocked = false;
let fallbackUnlockPromise: Promise<void> | null = null;

const FALLBACK_DURATION = 26.4;
const FALLBACK_SAMPLE_RATE = 11025;

function getAudioContext(): AudioContext | null {
    if (audioContext && audioContext.state !== 'closed') return audioContext;

    const AudioContextConstructor =
        window.AudioContext ?? (window as AudioContextWindow).webkitAudioContext;

    if (!AudioContextConstructor) return null;

    audioContext = new AudioContextConstructor();
    return audioContext;
}

function addFallbackTone(
    samples: Float32Array,
    start: number,
    duration: number,
    frequency: number,
    endFrequency: number,
    volume: number,
    type: 'sine' | 'triangle' | 'square' = 'sine'
) {
    const firstSample = Math.floor(start * FALLBACK_SAMPLE_RATE);
    const sampleCount = Math.floor(duration * FALLBACK_SAMPLE_RATE);
    let phase = 0;

    for (let offset = 0; offset < sampleCount; offset += 1) {
        const progress = offset / Math.max(1, sampleCount - 1);
        const frequencyAtSample = frequency * Math.pow(endFrequency / frequency, progress);
        phase += (Math.PI * 2 * frequencyAtSample) / FALLBACK_SAMPLE_RATE;
        const attack = Math.min(1, progress / 0.12);
        const release = Math.min(1, (1 - progress) / 0.22);
        const envelope = Math.min(attack, release);
        const wave =
            type === 'square'
                ? Math.sign(Math.sin(phase))
                : type === 'triangle'
                  ? (2 / Math.PI) * Math.asin(Math.sin(phase))
                  : Math.sin(phase);
        const index = firstSample + offset;
        if (index < samples.length) samples[index] += wave * volume * envelope;
    }
}

function addFallbackNoise(samples: Float32Array, start: number, duration: number, volume: number) {
    const firstSample = Math.floor(start * FALLBACK_SAMPLE_RATE);
    const sampleCount = Math.floor(duration * FALLBACK_SAMPLE_RATE);
    let seed = 92821;
    let smoothedNoise = 0;

    for (let offset = 0; offset < sampleCount; offset += 1) {
        seed = (seed * 48271) % 2147483647;
        const noise = (seed / 2147483647) * 2 - 1;
        smoothedNoise = smoothedNoise * 0.72 + noise * 0.28;
        const progress = offset / Math.max(1, sampleCount - 1);
        const envelope = Math.sin(Math.PI * progress);
        const index = firstSample + offset;
        if (index < samples.length) samples[index] += smoothedNoise * volume * envelope;
    }
}

function encodeFallbackWav(samples: Float32Array): string {
    const bytes = new Uint8Array(44 + samples.length * 2);
    const view = new DataView(bytes.buffer);
    const writeText = (offset: number, value: string) => {
        for (let index = 0; index < value.length; index += 1) {
            view.setUint8(offset + index, value.charCodeAt(index));
        }
    };

    writeText(0, 'RIFF');
    view.setUint32(4, 36 + samples.length * 2, true);
    writeText(8, 'WAVE');
    writeText(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, FALLBACK_SAMPLE_RATE, true);
    view.setUint32(28, FALLBACK_SAMPLE_RATE * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeText(36, 'data');
    view.setUint32(40, samples.length * 2, true);

    samples.forEach((sample, index) => {
        const clamped = Math.max(-1, Math.min(1, sample));
        view.setInt16(44 + index * 2, clamped < 0 ? clamped * 32768 : clamped * 32767, true);
    });

    let binary = '';
    const chunkSize = 16384;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
    }

    return `data:audio/wav;base64,${btoa(binary)}`;
}

function createFallbackAudio(): HTMLAudioElement | null {
    if (typeof document === 'undefined') return null;

    const samples = new Float32Array(Math.ceil(FALLBACK_SAMPLE_RATE * FALLBACK_DURATION));
    addFallbackTone(samples, 0, 0.16, 180, 360, 0.2, 'triangle');
    addFallbackTone(samples, 0, 4.25, 72, 112, 0.1, 'triangle');
    addFallbackNoise(samples, 0, 4.25, 0.14);

    addFallbackTone(samples, 4.36, 0.3, 420, 240, 0.17, 'triangle');
    addFallbackTone(samples, 7.3, 0.54, 320, 115, 0.18);
    addFallbackTone(samples, 9.92, 0.44, 523.25, 523.25, 0.2);
    addFallbackTone(samples, 10.03, 0.44, 659.25, 659.25, 0.2);

    [
        { start: 4.54, duration: 0.9, count: 7 },
        { start: 9.92, duration: 1.7, count: 12 },
        { start: 14.56, duration: 1.5, count: 10 },
        { start: 19.08, duration: 2.62, count: 18 },
        { start: 22.38, duration: 1.9, count: 14 },
    ].forEach(group => {
        for (let index = 0; index < group.count; index += 1) {
            const start = group.start + (group.duration * index) / group.count;
            addFallbackTone(samples, start, 0.045, 920, 760, 0.055, 'square');
        }
    });

    addFallbackTone(samples, 21.76, 0.34, 523.25, 783.99, 0.16, 'sine');

    addFallbackTone(samples, 23.88, 2.45, 78, 132, 0.11, 'triangle');
    addFallbackNoise(samples, 23.88, 2.45, 0.16);

    const audio = document.createElement('audio');
    audio.preload = 'auto';
    audio.volume = 0.82;
    audio.src = encodeFallbackWav(samples);
    return audio;
}

export async function prepareRocketPerformanceSound(): Promise<void> {
    const context = getAudioContext();
    if (!context) {
        fallbackAudio ??= createFallbackAudio();
        if (!fallbackAudio || fallbackAudioUnlocked || fallbackUnlockPromise) return;

        const audio = fallbackAudio;
        fallbackUnlockPromise = (async () => {
            audio.muted = true;
            try {
                await audio.play();
                audio.pause();
                audio.currentTime = 0;
                fallbackAudioUnlocked = fallbackAudio === audio;
            } catch {
                // Browsers can reject audio activation outside a trusted user gesture.
            } finally {
                audio.muted = false;
            }
        })();
        await fallbackUnlockPromise;
        return;
    }

    if (context.state === 'running') return;

    try {
        await context.resume();
    } catch {
        // Browsers can reject audio activation outside a trusted user gesture.
    }
}

function createNoiseBuffer(context: AudioContext, duration: number): AudioBuffer {
    const buffer = context.createBuffer(
        1,
        Math.ceil(context.sampleRate * duration),
        context.sampleRate
    );
    const channel = buffer.getChannelData(0);

    for (let index = 0; index < channel.length; index += 1) {
        channel[index] = Math.random() * 2 - 1;
    }

    return buffer;
}

function scheduleTone(
    context: AudioContext,
    destination: AudioNode,
    sources: AudioScheduledSourceNode[],
    startAt: number,
    frequency: number,
    endFrequency: number,
    volume: number,
    duration: number,
    type: OscillatorType = 'sine'
) {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(frequency, startAt);
    oscillator.frequency.exponentialRampToValueAtTime(endFrequency, startAt + duration);
    gain.gain.setValueAtTime(0.0001, startAt);
    gain.gain.exponentialRampToValueAtTime(volume, startAt + Math.min(0.025, duration / 3));
    gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
    oscillator.connect(gain).connect(destination);
    oscillator.start(startAt);
    oscillator.stop(startAt + duration + 0.02);
    sources.push(oscillator);
}

export function playRocketPerformanceSound(): (() => void) | null {
    const context = audioContext;
    if (!context || context.state === 'closed') {
        if (!fallbackAudio) return null;

        const audio = fallbackAudio;
        let stopped = false;
        const startPlayback = () => {
            if (stopped || fallbackAudio !== audio) return;
            void audio.play().catch(() => undefined);
        };
        if (fallbackUnlockPromise) {
            void fallbackUnlockPromise.then(startPlayback);
        } else {
            startPlayback();
        }

        return () => {
            stopped = true;
            audio.pause();
            audio.currentTime = 0;
        };
    }

    if (context.state === 'suspended') {
        void context.resume().catch(() => undefined);
    }

    const startAt = context.currentTime + 0.02;
    const sources: AudioScheduledSourceNode[] = [];
    const master = context.createGain();
    master.gain.setValueAtTime(0.0001, startAt);
    master.gain.exponentialRampToValueAtTime(0.55, startAt + 0.08);
    master.gain.setValueAtTime(0.5, startAt + 23.88);
    master.gain.exponentialRampToValueAtTime(0.0001, startAt + 26.34);
    master.connect(context.destination);

    const engine = context.createOscillator();
    const engineGain = context.createGain();
    engine.type = 'triangle';
    engine.frequency.setValueAtTime(72, startAt);
    engine.frequency.exponentialRampToValueAtTime(112, startAt + 4.1);
    engine.frequency.exponentialRampToValueAtTime(78, startAt + 7.25);
    engine.frequency.setValueAtTime(78, startAt + 23.88);
    engine.frequency.exponentialRampToValueAtTime(132, startAt + 26.16);
    engineGain.gain.setValueAtTime(0.0001, startAt);
    engineGain.gain.exponentialRampToValueAtTime(0.1, startAt + 0.12);
    engineGain.gain.setValueAtTime(0.034, startAt + 7.25);
    engineGain.gain.setValueAtTime(0.034, startAt + 23.88);
    engineGain.gain.exponentialRampToValueAtTime(0.0001, startAt + 26.3);
    engine.connect(engineGain).connect(master);
    engine.start(startAt);
    engine.stop(startAt + 26.34);
    sources.push(engine);

    const whoosh = context.createBufferSource();
    const whooshFilter = context.createBiquadFilter();
    const whooshGain = context.createGain();
    whoosh.buffer = createNoiseBuffer(context, 4.25);
    whooshFilter.type = 'bandpass';
    whooshFilter.Q.value = 0.7;
    whooshFilter.frequency.setValueAtTime(420, startAt);
    whooshFilter.frequency.exponentialRampToValueAtTime(1800, startAt + 4.05);
    whooshGain.gain.setValueAtTime(0.0001, startAt);
    whooshGain.gain.exponentialRampToValueAtTime(0.14, startAt + 0.18);
    whooshGain.gain.exponentialRampToValueAtTime(0.0001, startAt + 4.2);
    whoosh.connect(whooshFilter).connect(whooshGain).connect(master);
    whoosh.start(startAt);
    whoosh.stop(startAt + 4.25);
    sources.push(whoosh);

    scheduleTone(context, master, sources, startAt + 4.36, 420, 240, 0.13, 0.3, 'triangle');

    const turn = context.createOscillator();
    const turnGain = context.createGain();
    turn.type = 'sine';
    turn.frequency.setValueAtTime(320, startAt + 7.3);
    turn.frequency.exponentialRampToValueAtTime(115, startAt + 7.8);
    turnGain.gain.setValueAtTime(0.0001, startAt + 7.3);
    turnGain.gain.exponentialRampToValueAtTime(0.16, startAt + 7.4);
    turnGain.gain.exponentialRampToValueAtTime(0.0001, startAt + 7.82);
    turn.connect(turnGain).connect(master);
    turn.start(startAt + 7.3);
    turn.stop(startAt + 7.84);
    sources.push(turn);

    [523.25, 659.25].forEach((frequency, index) => {
        const chime = context.createOscillator();
        const chimeGain = context.createGain();
        const chimeAt = startAt + 9.92 + index * 0.11;
        chime.type = 'sine';
        chime.frequency.value = frequency;
        chimeGain.gain.setValueAtTime(0.0001, chimeAt);
        chimeGain.gain.exponentialRampToValueAtTime(0.19, chimeAt + 0.025);
        chimeGain.gain.exponentialRampToValueAtTime(0.0001, chimeAt + 0.42);
        chime.connect(chimeGain).connect(master);
        chime.start(chimeAt);
        chime.stop(chimeAt + 0.44);
        sources.push(chime);
    });

    [
        { start: 4.54, duration: 0.9, count: 7 },
        { start: 9.92, duration: 1.7, count: 12 },
        { start: 14.56, duration: 1.5, count: 10 },
        { start: 19.08, duration: 2.62, count: 18 },
        { start: 22.38, duration: 1.9, count: 14 },
    ].forEach(group => {
        for (let index = 0; index < group.count; index += 1) {
            const offset = group.start + (group.duration * index) / group.count;
            scheduleTone(
                context,
                master,
                sources,
                startAt + offset,
                920 + (index % 3) * 90,
                760 + (index % 2) * 80,
                0.035,
                0.045,
                'square'
            );
        }
    });

    scheduleTone(context, master, sources, startAt + 21.76, 523.25, 783.99, 0.14, 0.34);

    const exitWhoosh = context.createBufferSource();
    const exitFilter = context.createBiquadFilter();
    const exitGain = context.createGain();
    exitWhoosh.buffer = createNoiseBuffer(context, 2.45);
    exitFilter.type = 'bandpass';
    exitFilter.Q.value = 0.65;
    exitFilter.frequency.setValueAtTime(520, startAt + 23.88);
    exitFilter.frequency.exponentialRampToValueAtTime(2100, startAt + 26.16);
    exitGain.gain.setValueAtTime(0.0001, startAt + 23.88);
    exitGain.gain.exponentialRampToValueAtTime(0.14, startAt + 24.12);
    exitGain.gain.exponentialRampToValueAtTime(0.0001, startAt + 26.3);
    exitWhoosh.connect(exitFilter).connect(exitGain).connect(master);
    exitWhoosh.start(startAt + 23.88);
    exitWhoosh.stop(startAt + 26.34);
    sources.push(exitWhoosh);

    let stopped = false;

    return () => {
        if (stopped) return;
        stopped = true;

        sources.forEach(source => {
            try {
                source.stop();
            } catch {
                // A scheduled source may already have finished naturally.
            }
        });
        master.disconnect();
    };
}

export function disposeRocketPerformanceSound(): void {
    const context = audioContext;
    audioContext = null;

    fallbackAudio?.pause();
    fallbackAudio = null;
    fallbackAudioUnlocked = false;
    fallbackUnlockPromise = null;

    if (context && context.state !== 'closed') {
        void context.close().catch(() => undefined);
    }
}
