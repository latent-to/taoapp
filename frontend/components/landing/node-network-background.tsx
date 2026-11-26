'use client';

import { useEffect, useRef } from 'react';

const REFERENCE_WIDTH = 380;
const REFERENCE_HEIGHT = 600;
const BASE_PARTICLE_COUNT = 29;
const AREA_SCALE_EXPONENT = 0.6;
const MIN_PARTICLES = 20;
const MAX_PARTICLES = 80;
const CONNECTION_DISTANCE = 100;
const PARTICLE_RADIUS = 1.5;
const BREATH_AMPLITUDE = 0.7;
const BREATH_PERIOD_MIN = 3;
const BREATH_PERIOD_MAX = 5;
const MAX_VELOCITY = 0.3;
const LINE_MAX_OPACITY = 0.21;
const PARTICLE_OPACITY = 0.54;
const LINE_WIDTH = 0.5;

const PULSE_RADIUS = 2;
const PULSE_OPACITY = 0.8;
const PULSE_DURATION_MS = 800;
const PULSE_SPAWN_INTERVAL_MS = 1500;
const MAX_ACTIVE_PULSES = 3;

const MAX_ACTIVE_TINTS = 3;
const TINT_SPAWN_INTERVAL_MS = 2200;
const TINT_SPAWN_CHANCE = 0.4;
const TINT_MIN_DURATION_MS = 1600;
const TINT_MAX_DURATION_MS = 2800;
const TINT_MAX_OPACITY = 0.75;
const TINT_GLOW_BLUR = 6;
const TINT_RADIUS_BOOST = 1.2;

// Match the wallet's dark-theme particle palette without changing the page background.
const PARTICLE_COLOR = 'rgb(241 244 248 / 0.3)';
const TINT_COLORS = ['#8086c4', '#bd7e95', '#57a89a', '#7e93ad', '#8a97a8', '#9aa6ba'];

interface Particle {
    x: number;
    y: number;
    vx: number;
    vy: number;
    breathPhase: number;
    breathSpeed: number;
}

interface Pulse {
    fromIdx: number;
    toIdx: number;
    startTime: number;
}

interface Tint {
    particleIdx: number;
    color: string;
    startTime: number;
    duration: number;
}

interface NodeNetworkBackgroundProps {
    className?: string;
}

function envelopeFade(t: number): number {
    if (t <= 0 || t >= 1) return 0;
    if (t < 0.2) return t / 0.2;
    if (t > 0.8) return (1 - t) / 0.2;
    return 1;
}

function computeParticleCount(surfaceArea: number): number {
    if (surfaceArea <= 0) return MIN_PARTICLES;
    const referenceArea = REFERENCE_WIDTH * REFERENCE_HEIGHT;
    return Math.max(
        MIN_PARTICLES,
        Math.min(
            MAX_PARTICLES,
            Math.round(
                BASE_PARTICLE_COUNT * Math.pow(surfaceArea / referenceArea, AREA_SCALE_EXPONENT)
            )
        )
    );
}

export function NodeNetworkBackground({ className }: NodeNetworkBackgroundProps) {
    const canvasRef = useRef<HTMLCanvasElement>(null);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        let width = 0;
        let height = 0;
        let particles: Particle[] = [];
        let pulses: Pulse[] = [];
        let tints: Tint[] = [];
        let lastPulseSpawn = 0;
        let lastTintSpawn = 0;
        let frameId = 0;
        let resizeFrameId = 0;
        let running = false;
        const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
        let reducedMotion = reducedMotionQuery.matches;

        const makeParticle = (): Particle => ({
            x: Math.random() * width,
            y: Math.random() * height,
            vx: (Math.random() - 0.5) * MAX_VELOCITY * 2,
            vy: (Math.random() - 0.5) * MAX_VELOCITY * 2,
            breathPhase: Math.random() * Math.PI * 2,
            breathSpeed:
                (Math.PI * 2) /
                ((BREATH_PERIOD_MIN + Math.random() * (BREATH_PERIOD_MAX - BREATH_PERIOD_MIN)) *
                    1000),
        });

        const activeConnections: [number, number][] = [];

        const drawScene = (time: number, animate: boolean) => {
            ctx.clearRect(0, 0, width, height);

            if (animate) {
                for (const particle of particles) {
                    particle.x += particle.vx;
                    particle.y += particle.vy;
                    if (particle.x < 0 || particle.x > width) particle.vx *= -1;
                    if (particle.y < 0 || particle.y > height) particle.vy *= -1;
                }
            }

            activeConnections.length = 0;
            ctx.lineWidth = LINE_WIDTH;
            ctx.strokeStyle = PARTICLE_COLOR;
            for (let i = 0; i < particles.length; i++) {
                for (let j = i + 1; j < particles.length; j++) {
                    const dx = particles[i].x - particles[j].x;
                    const dy = particles[i].y - particles[j].y;
                    const distance = Math.sqrt(dx * dx + dy * dy);
                    if (distance < CONNECTION_DISTANCE) {
                        ctx.globalAlpha = LINE_MAX_OPACITY * (1 - distance / CONNECTION_DISTANCE);
                        ctx.beginPath();
                        ctx.moveTo(particles[i].x, particles[i].y);
                        ctx.lineTo(particles[j].x, particles[j].y);
                        ctx.stroke();
                        activeConnections.push([i, j]);
                    }
                }
            }

            if (
                animate &&
                activeConnections.length > 0 &&
                pulses.length < MAX_ACTIVE_PULSES &&
                time - lastPulseSpawn > PULSE_SPAWN_INTERVAL_MS
            ) {
                const [fromIdx, toIdx] =
                    activeConnections[Math.floor(Math.random() * activeConnections.length)];
                pulses.push({ fromIdx, toIdx, startTime: time });
                lastPulseSpawn = time;
            }

            if (animate && pulses.length > 0) {
                ctx.fillStyle = PARTICLE_COLOR;
                pulses = pulses.filter(pulse => {
                    const elapsed = time - pulse.startTime;
                    if (elapsed > PULSE_DURATION_MS) return false;
                    const from = particles[pulse.fromIdx];
                    const to = particles[pulse.toIdx];
                    if (!from || !to) return false;
                    const progress = elapsed / PULSE_DURATION_MS;
                    ctx.globalAlpha = PULSE_OPACITY * envelopeFade(progress);
                    ctx.beginPath();
                    ctx.arc(
                        from.x + (to.x - from.x) * progress,
                        from.y + (to.y - from.y) * progress,
                        PULSE_RADIUS,
                        0,
                        Math.PI * 2
                    );
                    ctx.fill();
                    return true;
                });
            }

            ctx.fillStyle = PARTICLE_COLOR;
            for (const particle of particles) {
                const radius = animate
                    ? PARTICLE_RADIUS +
                      Math.sin(time * particle.breathSpeed + particle.breathPhase) *
                          BREATH_AMPLITUDE
                    : PARTICLE_RADIUS;
                ctx.globalAlpha = PARTICLE_OPACITY;
                ctx.beginPath();
                ctx.arc(particle.x, particle.y, radius, 0, Math.PI * 2);
                ctx.fill();
            }

            if (
                animate &&
                particles.length > 0 &&
                TINT_COLORS.length > 0 &&
                tints.length < MAX_ACTIVE_TINTS &&
                time - lastTintSpawn > TINT_SPAWN_INTERVAL_MS &&
                Math.random() < TINT_SPAWN_CHANCE
            ) {
                tints.push({
                    particleIdx: Math.floor(Math.random() * particles.length),
                    color: TINT_COLORS[Math.floor(Math.random() * TINT_COLORS.length)],
                    startTime: time,
                    duration:
                        TINT_MIN_DURATION_MS +
                        Math.random() * (TINT_MAX_DURATION_MS - TINT_MIN_DURATION_MS),
                });
                lastTintSpawn = time;
            }

            if (animate && tints.length > 0) {
                tints = tints.filter(tint => {
                    const elapsed = time - tint.startTime;
                    if (elapsed > tint.duration) return false;
                    const particle = particles[tint.particleIdx];
                    if (!particle) return false;
                    const fade = envelopeFade(elapsed / tint.duration);
                    const radius =
                        PARTICLE_RADIUS +
                        Math.sin(time * particle.breathSpeed + particle.breathPhase) *
                            BREATH_AMPLITUDE +
                        TINT_RADIUS_BOOST * fade;
                    ctx.fillStyle = tint.color;
                    ctx.shadowColor = tint.color;
                    ctx.shadowBlur = TINT_GLOW_BLUR * fade;
                    ctx.globalAlpha = TINT_MAX_OPACITY * fade;
                    ctx.beginPath();
                    ctx.arc(particle.x, particle.y, radius, 0, Math.PI * 2);
                    ctx.fill();
                    return true;
                });
                ctx.shadowBlur = 0;
            }

            ctx.globalAlpha = 1;
        };

        const renderStatic = () => {
            cancelAnimationFrame(frameId);
            drawScene(performance.now(), false);
        };

        const applyCanvasSize = (nextWidth: number, nextHeight: number) => {
            width = nextWidth;
            height = nextHeight;
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            canvas.width = Math.round(width * dpr);
            canvas.height = Math.round(height * dpr);
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

            for (const particle of particles) {
                particle.x = Math.min(Math.max(particle.x, 0), width);
                particle.y = Math.min(Math.max(particle.y, 0), height);
            }

            const targetCount = computeParticleCount(width * height);
            while (particles.length < targetCount) particles.push(makeParticle());
            if (particles.length > targetCount) particles.length = targetCount;
            drawScene(performance.now(), false);
        };

        const resizeObserver = new ResizeObserver(entries => {
            const { width: nextWidth, height: nextHeight } = entries[0].contentRect;
            if (nextWidth === width && nextHeight === height) return;
            cancelAnimationFrame(resizeFrameId);
            resizeFrameId = requestAnimationFrame(() => applyCanvasSize(nextWidth, nextHeight));
        });

        const frame = (time: number) => {
            drawScene(time, true);
            if (running) frameId = requestAnimationFrame(frame);
        };

        const stop = () => {
            running = false;
            cancelAnimationFrame(frameId);
        };

        const start = () => {
            stop();
            if (reducedMotion || document.hidden) {
                renderStatic();
                return;
            }
            running = true;
            frameId = requestAnimationFrame(frame);
        };

        const handleVisibilityChange = () => {
            if (document.hidden) stop();
            else start();
        };

        const handleReducedMotionChange = () => {
            reducedMotion = reducedMotionQuery.matches;
            start();
        };

        applyCanvasSize(canvas.clientWidth, canvas.clientHeight);
        resizeObserver.observe(canvas);
        document.addEventListener('visibilitychange', handleVisibilityChange);
        reducedMotionQuery.addEventListener('change', handleReducedMotionChange);
        start();

        return () => {
            stop();
            cancelAnimationFrame(resizeFrameId);
            resizeObserver.disconnect();
            document.removeEventListener('visibilitychange', handleVisibilityChange);
            reducedMotionQuery.removeEventListener('change', handleReducedMotionChange);
        };
    }, []);

    return <canvas ref={canvasRef} aria-hidden="true" className={className} />;
}
