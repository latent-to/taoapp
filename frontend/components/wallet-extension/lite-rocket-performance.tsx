'use client';

import { type RefObject, useEffect, useRef } from 'react';
import type { gsap } from 'gsap';
import styles from './lite-rocket-performance.module.css';
import { disposeRocketPerformanceSound, playRocketPerformanceSound } from './lite-rocket-sound';

interface LiteRocketPerformanceProps {
    targetRef: RefObject<HTMLElement | null>;
}

type SpeechStage = 'notice' | 'surprise' | 'install' | 'exit' | 'farewell';

const WORK_TERMS = ['Stake', 'TAO', 'Alpha', 'Ledger', 'Multisig', 'Vault', 'Proxy'];
const PAGE_PLAYED_ATTRIBUTE = 'data-lite-rocket-performance-played';

const SPEECH_LINES: Record<SpeechStage, [string, string]> = {
    notice: ["Wait! what's that?", ''],
    surprise: ['What? No way.', 'This is awesome!'],
    install: ["I'm going to install", 'this right now!'],
    exit: ['This is exactly it! Damn,', 'this is so smooth and easy to use.'],
    farewell: ['I love TAOApp ❤️', ''],
};

function shuffleWithCrypto<T>(values: readonly T[]): T[] {
    const shuffled = [...values];
    const randomValues = new Uint32Array(shuffled.length);
    window.crypto.getRandomValues(randomValues);

    for (let index = shuffled.length - 1; index > 0; index -= 1) {
        const randomIndex = randomValues[index] % (index + 1);
        [shuffled[index], shuffled[randomIndex]] = [shuffled[randomIndex], shuffled[index]];
    }

    return shuffled;
}

function RocketSpeechBubble({ stage, lines }: { stage: SpeechStage; lines: [string, string] }) {
    return (
        <g data-speech-bubble={stage}>
            <path
                d="M105 -49 H335 Q347 -49 347 -37 V-7 Q347 5 335 5 H217 L199 19 L202 5 H105 Q93 5 93 -7 V-37 Q93 -49 105 -49 Z"
                fill="#f1f3ff"
            />
            <text
                x="220"
                y="-27"
                textAnchor="middle"
                fill="#111522"
                fontFamily="var(--font-mono)"
                fontSize="11.5"
                fontWeight="600"
            >
                <tspan x="220" data-speech-line>
                    {lines[0]}
                </tspan>
                <tspan x="220" dy="16" data-speech-line>
                    {lines[1]}
                </tspan>
            </text>
        </g>
    );
}

export function LiteRocketPerformance({ targetRef }: LiteRocketPerformanceProps) {
    const sceneRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const scene = sceneRef.current;
        const target = targetRef.current;
        const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

        if (!scene || !target || reducedMotion || typeof IntersectionObserver === 'undefined') {
            return;
        }

        let disposed = false;
        let started = false;
        let targetIsVisible = false;
        let timeline: gsap.core.Timeline | null = null;
        let stopSound: (() => void) | null = null;

        const hideScene = () => {
            scene.dataset.animationState = 'complete';
            scene.style.opacity = '0';
            scene.style.display = 'none';
        };

        const startPerformance = async () => {
            const { gsap } = await import('gsap');
            if (disposed) return;

            const targetRect = target.getBoundingClientRect();
            const viewportWidth = window.innerWidth;
            const viewportHeight = window.innerHeight;
            const scale = Math.min(1, Math.max(0.58, viewportWidth / 1440));
            const sceneWidth = 360 * scale;
            const sceneHeight = 260 * scale;
            const maxX = Math.max(12, viewportWidth - sceneWidth - 12);
            const maxY = Math.max(24, viewportHeight - sceneHeight - 24);
            const clampX = (value: number) => Math.min(maxX, Math.max(12, value));
            const clampY = (value: number) => Math.min(maxY, Math.max(68, value));

            const startX = -sceneWidth * 0.28;
            const startY = Math.max(
                72,
                Math.min(viewportHeight * 0.18, targetRect.top - sceneHeight * 1.25)
            );
            const distantX = clampX(viewportWidth * 0.12);
            const distantY = clampY(startY - 12);
            const arcX = clampX(viewportWidth * 0.36);
            const arcY = clampY(startY + 24);
            const overshootX = clampX(targetRect.right + sceneWidth * 0.18);
            const overshootY = clampY(
                Math.min(targetRect.top - sceneHeight * 0.95, startY + viewportHeight * 0.14)
            );
            const callToActionRect = target.querySelector('a')?.getBoundingClientRect();
            const landingRiderX = callToActionRect
                ? callToActionRect.left - 88 * scale
                : targetRect.left + targetRect.width / 2;
            const returnX = clampX(landingRiderX - 185 * scale);
            const returnY = clampY(targetRect.top - 207 * scale);

            const vehicle = scene.querySelector<SVGGElement>('[data-vehicle]');
            const outboundLabel = scene.querySelector<SVGGElement>('[data-rocket-label-outbound]');
            const returnLabel = scene.querySelector<SVGGElement>('[data-rocket-label-return]');
            const leftArm = scene.querySelector<SVGGElement>('[data-arm-left]');
            const rightArm = scene.querySelector<SVGGElement>('[data-arm-right]');
            const noticePointer = scene.querySelector<SVGGElement>('[data-notice-pointer]');
            const leftLeg = scene.querySelector<SVGGElement>('[data-leg-left]');
            const rightLeg = scene.querySelector<SVGGElement>('[data-leg-right]');
            const head = scene.querySelector<SVGGElement>('[data-head]');
            const outboundFace = scene.querySelector<SVGGElement>('[data-outbound-face]');
            const noticeFace = scene.querySelector<SVGImageElement>('[data-notice-face]');
            const surprisedFace = scene.querySelector<SVGImageElement>('[data-surprised-face]');
            const delightedFace = scene.querySelector<SVGImageElement>('[data-delighted-face]');
            const smilingFace = scene.querySelector<SVGImageElement>('[data-smiling-face]');
            const fullSmileFace = scene.querySelector<SVGImageElement>('[data-full-smile-face]');
            const laptopFocusFace = scene.querySelector<SVGImageElement>(
                '[data-laptop-focus-face]'
            );
            const laptopSmileFace = scene.querySelector<SVGImageElement>(
                '[data-laptop-smile-face]'
            );
            const laptopRig = scene.querySelector<SVGGElement>('[data-laptop-rig]');
            const laptopLeftHand = scene.querySelector<SVGGElement>('[data-laptop-hand-left]');
            const laptopRightHand = scene.querySelector<SVGGElement>('[data-laptop-hand-right]');
            const workTerms = Array.from(
                scene.querySelectorAll<SVGTextElement>('[data-work-term]')
            );
            const noticeBubble = scene.querySelector<SVGGElement>('[data-speech-bubble="notice"]');
            const surpriseBubble = scene.querySelector<SVGGElement>(
                '[data-speech-bubble="surprise"]'
            );
            const installBubble = scene.querySelector<SVGGElement>(
                '[data-speech-bubble="install"]'
            );
            const exitBubble = scene.querySelector<SVGGElement>('[data-speech-bubble="exit"]');
            const farewellBubble = scene.querySelector<SVGGElement>(
                '[data-speech-bubble="farewell"]'
            );

            if (
                !vehicle ||
                !outboundLabel ||
                !returnLabel ||
                !leftArm ||
                !rightArm ||
                !noticePointer ||
                !leftLeg ||
                !rightLeg ||
                !head ||
                !outboundFace ||
                !noticeFace ||
                !surprisedFace ||
                !delightedFace ||
                !smilingFace ||
                !fullSmileFace ||
                !laptopFocusFace ||
                !laptopSmileFace ||
                !laptopRig ||
                !laptopLeftHand ||
                !laptopRightHand ||
                workTerms.length !== WORK_TERMS.length ||
                !noticeBubble ||
                !surpriseBubble ||
                !installBubble ||
                !exitBubble ||
                !farewellBubble
            ) {
                hideScene();
                return;
            }

            scene.style.display = 'block';
            scene.style.willChange = 'transform, opacity';
            scene.dataset.animationState = 'active';
            stopSound = playRocketPerformanceSound();
            scene.dataset.soundState = stopSound ? 'playing' : 'blocked';

            gsap.set(scene, {
                x: startX,
                y: startY,
                scale: scale * 0.16,
                rotation: 2,
                opacity: 0,
                transformOrigin: '0 0',
            });
            gsap.set(vehicle, { transformOrigin: '50% 50%' });
            gsap.set([outboundLabel, returnLabel], { transformOrigin: '50% 50%' });
            gsap.set(returnLabel, {
                opacity: 0,
            });
            gsap.set(head, {
                transformBox: 'fill-box',
                transformOrigin: '50% 50%',
            });
            gsap.set(leftLeg, { svgOrigin: '166 92' });
            gsap.set(rightLeg, { svgOrigin: '204 92' });
            gsap.set(leftArm, { svgOrigin: '161 75' });
            gsap.set(rightArm, { svgOrigin: '209 75' });
            gsap.set([leftArm, rightArm], { opacity: 0 });
            gsap.set(noticePointer, {
                opacity: 0,
                rotation: -8,
                transformBox: 'fill-box',
                transformOrigin: '100% 0%',
            });
            gsap.set(
                [
                    noticeFace,
                    surprisedFace,
                    delightedFace,
                    smilingFace,
                    fullSmileFace,
                    laptopFocusFace,
                    laptopSmileFace,
                ],
                {
                    opacity: 0,
                    scale: 0.985,
                    transformOrigin: '50% 62%',
                }
            );
            gsap.set(laptopRig, {
                opacity: 0,
                y: 14,
                scale: 0.72,
                transformBox: 'fill-box',
                transformOrigin: '50% 100%',
            });
            gsap.set([laptopLeftHand, laptopRightHand], {
                transformBox: 'fill-box',
                transformOrigin: '50% 50%',
            });
            gsap.set(workTerms, {
                opacity: 0,
                scale: 0.72,
                transformOrigin: '50% 50%',
            });
            gsap.set([noticeBubble, surpriseBubble, installBubble, exitBubble, farewellBubble], {
                opacity: 0,
                y: 10,
                scale: 0.92,
                transformOrigin: '58% 100%',
            });

            const queueTypedSpeech = (
                bubble: SVGGElement,
                stage: SpeechStage,
                startAt: number,
                duration: number
            ) => {
                const lineElements = Array.from(
                    bubble.querySelectorAll<SVGTSpanElement>('[data-speech-line]')
                );
                const characters = SPEECH_LINES[stage].join('\n');
                const typingState = { visibleCharacters: 0 };

                lineElements.forEach(line => {
                    line.textContent = '';
                });

                timeline?.to(
                    typingState,
                    {
                        visibleCharacters: characters.length,
                        duration,
                        ease: 'none',
                        snap: { visibleCharacters: 1 },
                        onUpdate: () => {
                            const visibleText = characters.slice(0, typingState.visibleCharacters);
                            const visibleLines = visibleText.split('\n');
                            lineElements.forEach((line, index) => {
                                line.textContent = visibleLines[index] ?? '';
                            });
                        },
                    },
                    startAt
                );
            };

            timeline = gsap.timeline({
                delay: 0.25,
                onComplete: () => {
                    stopSound?.();
                    disposeRocketPerformanceSound();
                    scene.style.willChange = 'auto';
                    hideScene();
                },
            });

            const shuffledWorkTerms = shuffleWithCrypto(WORK_TERMS);

            const workTermOffsets = [
                { x: -104, y: -54, rotation: -10 },
                { x: -86, y: -76, rotation: 7 },
                { x: -72, y: -40, rotation: -6 },
                { x: -112, y: -24, rotation: 8 },
                { x: -66, y: -66, rotation: -8 },
                { x: -92, y: -38, rotation: 10 },
                { x: -76, y: -18, rotation: 5 },
            ];

            workTerms.forEach((term, index) => {
                term.textContent = shuffledWorkTerms[index];
                const offset = workTermOffsets[index];
                const startAt = 19.28 + index * 0.25;

                timeline
                    ?.to(
                        term,
                        {
                            x: offset.x * 0.35,
                            y: offset.y * 0.35,
                            rotation: offset.rotation * 0.4,
                            scale: 1,
                            opacity: 1,
                            duration: 0.3,
                            ease: 'back.out(1.4)',
                        },
                        startAt
                    )
                    .to(
                        term,
                        {
                            x: offset.x,
                            y: offset.y,
                            rotation: offset.rotation,
                            scale: 0.92,
                            opacity: 0,
                            duration: 1.5,
                            ease: 'power1.out',
                        },
                        startAt + 0.3
                    );
            });

            queueTypedSpeech(noticeBubble, 'notice', 4.54, 0.9);
            queueTypedSpeech(surpriseBubble, 'surprise', 9.92, 1.7);
            queueTypedSpeech(installBubble, 'install', 14.56, 1.5);
            queueTypedSpeech(exitBubble, 'exit', 19.08, 1.45);
            queueTypedSpeech(farewellBubble, 'farewell', 22.38, 1.9);

            timeline
                .to(scene, { opacity: 1, duration: 0.12, ease: 'power1.out' }, 0)
                .to(
                    laptopRig,
                    { opacity: 1, y: 0, scale: 1, duration: 0.34, ease: 'back.out(1.2)' },
                    0.18
                )
                .to(
                    laptopLeftHand,
                    {
                        x: 2,
                        y: 2.5,
                        rotation: -5,
                        duration: 0.11,
                        repeat: 25,
                        yoyo: true,
                        ease: 'sine.inOut',
                    },
                    0.52
                )
                .to(
                    laptopRightHand,
                    {
                        x: -2,
                        y: 2.5,
                        rotation: 5,
                        duration: 0.1,
                        repeat: 27,
                        yoyo: true,
                        ease: 'sine.inOut',
                    },
                    0.61
                )
                .to(
                    scene,
                    {
                        keyframes: [
                            {
                                x: distantX,
                                y: distantY,
                                scale: scale * 0.38,
                                rotation: 1,
                                duration: 1.05,
                            },
                            {
                                x: arcX,
                                y: arcY,
                                scale: scale * 0.72,
                                rotation: 5,
                                duration: 1.2,
                            },
                            {
                                x: overshootX,
                                y: overshootY,
                                scale,
                                rotation: 9,
                                duration: 1.75,
                            },
                        ],
                        ease: 'power2.inOut',
                    },
                    0
                )
                .to(leftLeg, { rotation: -14, duration: 0.24, repeat: 13, yoyo: true }, 0.12)
                .to(rightLeg, { rotation: 12, duration: 0.24, repeat: 13, yoyo: true }, 0.22)
                .to(
                    laptopRig,
                    { opacity: 0, y: 8, scale: 0.88, duration: 0.24, ease: 'power2.in' },
                    3.82
                )
                .to(
                    [laptopLeftHand, laptopRightHand],
                    { x: 0, y: 0, rotation: 0, duration: 0 },
                    4.06
                )
                .to([leftArm, rightArm], { opacity: 1, duration: 0.18 }, 3.98)
                .to(scene, { y: overshootY - 5, duration: 0.3, ease: 'power1.out' }, 4)
                .to(outboundFace, { opacity: 0, duration: 0.2 }, 4.18)
                .to(noticeFace, { opacity: 1, scale: 1, duration: 0.24 }, 4.18)
                .to(leftArm, { opacity: 0, duration: 0.16 }, 4.22)
                .to(
                    noticePointer,
                    { opacity: 1, rotation: 0, duration: 0.34, ease: 'back.out(1.2)' },
                    4.24
                )
                .to(
                    noticeBubble,
                    { opacity: 1, y: 0, scale: 1, duration: 0.34, ease: 'back.out(1.2)' },
                    4.38
                )
                .to(noticeBubble, { opacity: 0, y: -5, duration: 0.26 }, 7.05)
                .to(noticePointer, { opacity: 0, rotation: -8, duration: 0.2 }, 7.08)
                .to(leftArm, { opacity: 1, duration: 0.2 }, 7.18)
                .to(vehicle, { scaleX: -1, duration: 0.46, ease: 'back.inOut(1.35)' }, 7.36)
                .to(outboundLabel, { opacity: 0, duration: 0.14 }, 7.53)
                .to(returnLabel, { opacity: 1, duration: 0.14 }, 7.56)
                .to(
                    scene,
                    {
                        keyframes: [
                            {
                                x: returnX,
                                y: returnY - 14 * scale,
                                rotation: -2,
                                duration: 1,
                            },
                            { y: returnY + 3 * scale, rotation: 1, duration: 0.24 },
                            { y: returnY, rotation: 0, duration: 0.28 },
                        ],
                        ease: 'power3.out',
                    },
                    7.84
                )
                .to(noticeFace, { opacity: 0, duration: 0.2, ease: 'power1.inOut' }, 9.56)
                .to(
                    surprisedFace,
                    { opacity: 1, scale: 1, duration: 0.24, ease: 'power2.out' },
                    9.56
                )
                .to(leftArm, { rotation: 90, duration: 0.38, ease: 'back.out(1.4)' }, 9.59)
                .to(rightArm, { rotation: -90, duration: 0.38, ease: 'back.out(1.4)' }, 9.59)
                .to(surprisedFace, { opacity: 0, duration: 0.22 }, 9.96)
                .to(
                    delightedFace,
                    { opacity: 1, scale: 1, duration: 0.28, ease: 'power2.out' },
                    9.96
                )
                .to(
                    surpriseBubble,
                    { opacity: 1, y: 0, scale: 1, duration: 0.38, ease: 'back.out(1.25)' },
                    9.76
                )
                .to(
                    leftArm,
                    {
                        rotation: 80,
                        duration: 0.22,
                        repeat: 3,
                        yoyo: true,
                        ease: 'power1.inOut',
                    },
                    10.05
                )
                .to(
                    rightArm,
                    {
                        rotation: -80,
                        duration: 0.22,
                        repeat: 3,
                        yoyo: true,
                        ease: 'power1.inOut',
                    },
                    10.17
                )
                .to(surpriseBubble, { opacity: 0, y: -5, duration: 0.24 }, 14.05)
                .to(delightedFace, { opacity: 0, duration: 0.22 }, 14.07)
                .to(
                    fullSmileFace,
                    { opacity: 1, scale: 1, duration: 0.28, ease: 'power2.out' },
                    14.07
                )
                .to(leftArm, { opacity: 0, duration: 0.18 }, 14.11)
                .to(
                    noticePointer,
                    { opacity: 1, rotation: 0, duration: 0.34, ease: 'back.out(1.2)' },
                    14.2
                )
                .to(
                    installBubble,
                    { opacity: 1, y: 0, scale: 1, duration: 0.34, ease: 'back.out(1.2)' },
                    14.4
                )
                .to(
                    head,
                    {
                        rotation: 5,
                        y: -2,
                        duration: 0.38,
                        repeat: 7,
                        yoyo: true,
                        ease: 'sine.inOut',
                    },
                    9.96
                )
                .to(installBubble, { opacity: 0, y: -5, duration: 0.24 }, 18.52)
                .to(noticePointer, { opacity: 0, rotation: -8, duration: 0.2 }, 18.52)
                .to(fullSmileFace, { opacity: 0, duration: 0.22 }, 18.54)
                .to(
                    smilingFace,
                    { opacity: 1, scale: 1, duration: 0.26, ease: 'power2.out' },
                    18.54
                )
                .to(leftArm, { rotation: 0, duration: 0.35, ease: 'power2.inOut' }, 18.7)
                .to(rightArm, { rotation: 0, duration: 0.35, ease: 'power2.inOut' }, 18.7)
                .to([leftArm, rightArm], { opacity: 0, duration: 0.18 }, 18.86)
                .to(smilingFace, { opacity: 0, duration: 0.18 }, 18.86)
                .to(laptopFocusFace, { opacity: 1, scale: 1, duration: 0.24 }, 18.9)
                .to(
                    laptopRig,
                    { opacity: 1, y: 0, scale: 1, duration: 0.42, ease: 'back.out(1.25)' },
                    18.9
                )
                .to(
                    exitBubble,
                    { opacity: 1, y: 0, scale: 1, duration: 0.34, ease: 'back.out(1.2)' },
                    18.92
                )
                .to(
                    laptopLeftHand,
                    {
                        x: 2,
                        y: 2.5,
                        rotation: -5,
                        duration: 0.1,
                        repeat: 24,
                        yoyo: true,
                        ease: 'sine.inOut',
                    },
                    19.24
                )
                .to(
                    laptopRightHand,
                    {
                        x: -2,
                        y: 2.5,
                        rotation: 5,
                        duration: 0.11,
                        repeat: 21,
                        yoyo: true,
                        ease: 'sine.inOut',
                    },
                    19.32
                )
                .to(laptopFocusFace, { opacity: 0, duration: 0.2 }, 20.48)
                .to(laptopSmileFace, { opacity: 1, scale: 1, duration: 0.24 }, 20.48)
                .to(exitBubble, { opacity: 0, y: -5, duration: 0.24 }, 21.9)
                .to(
                    farewellBubble,
                    { opacity: 1, y: 0, scale: 1, duration: 0.34, ease: 'back.out(1.2)' },
                    22.16
                )
                .to(
                    scene,
                    {
                        x: -sceneWidth - 36,
                        y: returnY - sceneHeight * 0.38,
                        rotation: -10,
                        duration: 2.35,
                        ease: 'power2.in',
                    },
                    23.9
                );
        };

        function startWhenReady() {
            if (!scene) return;
            if (
                !targetIsVisible ||
                started ||
                disposed ||
                document.documentElement.hasAttribute(PAGE_PLAYED_ATTRIBUTE)
            )
                return;

            started = true;
            document.documentElement.setAttribute(PAGE_PLAYED_ATTRIBUTE, 'true');
            observer.disconnect();
            scene.querySelectorAll<SVGImageElement>('[data-image-src]').forEach(image => {
                const source = image.dataset.imageSrc;
                if (source) image.setAttribute('href', source);
            });
            void startPerformance();
        }

        const observer = new IntersectionObserver(
            ([entry]) => {
                targetIsVisible = Boolean(entry?.isIntersecting);
                if (!targetIsVisible) return;
                startWhenReady();
            },
            { threshold: 0.25 }
        );

        observer.observe(target);

        return () => {
            disposed = true;
            observer.disconnect();
            timeline?.kill();
            stopSound?.();
        };
    }, [targetRef]);

    return (
        <div
            ref={sceneRef}
            className={styles.scene}
            aria-hidden="true"
            data-animation-state="idle"
            data-sound-state="idle"
            data-testid="lite-rocket-performance"
        >
            <svg viewBox="0 -60 360 260" className={styles.artwork} focusable="false">
                <defs>
                    <linearGradient id="rocket-shell" x1="0" y1="0" x2="1" y2="1">
                        <stop offset="0" stopColor="#eef1ff" />
                        <stop offset="0.52" stopColor="var(--wallet-action)" />
                        <stop offset="1" stopColor="#7187bb" />
                    </linearGradient>
                    <linearGradient id="rocket-window" x1="0" y1="0" x2="1" y2="1">
                        <stop offset="0" stopColor="#1d2333" />
                        <stop offset="1" stopColor="#080b14" />
                    </linearGradient>
                    <clipPath id="rider-head-clip">
                        <circle cx="185" cy="50" r="36" />
                    </clipPath>
                </defs>

                <g data-vehicle>
                    <g className={styles.flame}>
                        <path
                            className={styles.flameOuter}
                            d="M47 111 C22 106 8 115 0 128 C14 139 28 145 49 141 Z"
                            fill="#7b88ff"
                        />
                        <path
                            className={styles.flameInner}
                            d="M48 117 C29 118 20 123 13 129 C25 135 35 137 49 135 Z"
                            fill="#e8ecff"
                        />
                    </g>

                    <path d="M72 105 L43 81 L92 91 Z" fill="#6375a5" />
                    <path d="M72 151 L43 175 L92 161 Z" fill="#6375a5" />
                    <rect x="47" y="94" width="255" height="66" rx="33" fill="url(#rocket-shell)" />
                    <path
                        d="M67 142 C126 154 226 154 285 139"
                        fill="none"
                        stroke="#435681"
                        strokeWidth="4"
                        opacity="0.48"
                    />
                    <path
                        d="M72 105 C125 97 220 97 277 104"
                        fill="none"
                        stroke="#ffffff"
                        strokeWidth="2"
                        opacity="0.42"
                    />
                    <circle cx="73" cy="126" r="2.5" fill="#24304b" opacity="0.7" />
                    <circle cx="93" cy="149" r="2" fill="#dfe5ff" opacity="0.7" />
                    <circle cx="261" cy="149" r="2" fill="#dfe5ff" opacity="0.7" />

                    <g data-rocket-label-outbound>
                        <text
                            x="111"
                            y="134"
                            textAnchor="middle"
                            fill="#111522"
                            stroke="#eef1ff"
                            strokeWidth="0.45"
                            paintOrder="stroke"
                            fontFamily="var(--font-mono)"
                            fontSize="12.5"
                            fontStyle="italic"
                            fontWeight="700"
                            letterSpacing="0.8"
                        >
                            BITTENSOR
                        </text>
                    </g>
                    <g data-rocket-label-return transform="translate(200 0) scale(-1 1)">
                        <text
                            x="100"
                            y="134"
                            textAnchor="middle"
                            fill="#111522"
                            stroke="#eef1ff"
                            strokeWidth="0.45"
                            paintOrder="stroke"
                            fontFamily="var(--font-mono)"
                            fontSize="12.5"
                            fontStyle="italic"
                            fontWeight="700"
                            letterSpacing="0.8"
                        >
                            BITTENSOR
                        </text>
                    </g>
                    <path
                        d="M276 94 C310 98 333 110 351 127 C333 146 310 157 276 160 Z"
                        fill="#dce3ff"
                    />
                    <circle cx="285" cy="127" r="18" fill="url(#rocket-window)" />
                    <circle cx="280" cy="121" r="5" fill="#c7cffd" opacity="0.65" />
                    <path d="M93 94 L113 72 L151 94 Z" fill="#7f91c2" />
                    <path d="M94 160 L114 180 L153 160 Z" fill="#53658f" />

                    <g data-leg-left>
                        <path
                            d="M166 92 C154 108 151 124 159 137"
                            fill="none"
                            stroke="#30394f"
                            strokeWidth="12"
                            strokeLinecap="round"
                        />
                        <ellipse cx="160" cy="141" rx="11" ry="6" fill="#11151e" />
                    </g>
                    <g data-leg-right>
                        <path
                            d="M204 92 C218 107 221 122 215 137"
                            fill="none"
                            stroke="#30394f"
                            strokeWidth="12"
                            strokeLinecap="round"
                        />
                        <ellipse cx="215" cy="141" rx="11" ry="6" fill="#11151e" />
                    </g>

                    <g data-arm-left>
                        <path
                            d="M161 75 C144 77 136 89 130 102"
                            fill="none"
                            stroke="#30394f"
                            strokeWidth="10"
                            strokeLinecap="round"
                        />
                        <circle cx="128" cy="105" r="6" fill="#e0a177" />
                    </g>
                    <g data-arm-right>
                        <path
                            d="M209 75 C225 79 232 90 238 102"
                            fill="none"
                            stroke="#30394f"
                            strokeWidth="10"
                            strokeLinecap="round"
                        />
                        <circle cx="240" cy="105" r="6" fill="#e0a177" />
                    </g>

                    <path d="M159 69 Q185 57 211 69 L215 105 Q185 116 155 105 Z" fill="#20283a" />
                    <path
                        d="M169 77 H201"
                        stroke="var(--wallet-action)"
                        strokeWidth="3"
                        strokeLinecap="round"
                    />

                    <g data-notice-pointer>
                        <path
                            d="M161 75 C156 88 150 101 141 114"
                            fill="none"
                            stroke="#30394f"
                            strokeWidth="10"
                            strokeLinecap="round"
                        />
                        <circle cx="138" cy="117" r="6" fill="#e0a177" />
                        <path
                            d="M135 121 L128 130"
                            fill="none"
                            stroke="#e0a177"
                            strokeWidth="4"
                            strokeLinecap="round"
                        />
                    </g>

                    <g data-head>
                        <circle
                            cx="185"
                            cy="50"
                            r="40"
                            fill="#121722"
                            stroke="#a3befb"
                            strokeWidth="2"
                        />
                        <g data-outbound-face transform="translate(370 0) scale(-1 1)">
                            <image
                                data-image-src="/wallet-extension/announcement-motion-01.avif"
                                x="149"
                                y="14"
                                width="72"
                                height="72"
                                preserveAspectRatio="xMidYMid slice"
                                clipPath="url(#rider-head-clip)"
                            />
                        </g>
                        <image
                            data-notice-face
                            data-image-src="/wallet-extension/announcement-motion-01.avif"
                            x="149"
                            y="14"
                            width="72"
                            height="72"
                            preserveAspectRatio="xMidYMid slice"
                            clipPath="url(#rider-head-clip)"
                        />
                        <image
                            data-surprised-face
                            data-image-src="/wallet-extension/announcement-motion-02.avif"
                            x="149"
                            y="14"
                            width="72"
                            height="72"
                            preserveAspectRatio="xMidYMid slice"
                            clipPath="url(#rider-head-clip)"
                        />
                        <image
                            data-delighted-face
                            data-image-src="/wallet-extension/announcement-motion-03.avif"
                            x="149"
                            y="14"
                            width="72"
                            height="72"
                            preserveAspectRatio="xMidYMid slice"
                            clipPath="url(#rider-head-clip)"
                        />
                        <image
                            data-smiling-face
                            data-image-src="/wallet-extension/announcement-motion-04.avif"
                            x="149"
                            y="14"
                            width="72"
                            height="72"
                            preserveAspectRatio="xMidYMid slice"
                            clipPath="url(#rider-head-clip)"
                        />
                        <image
                            data-full-smile-face
                            data-image-src="/wallet-extension/announcement-motion-05.avif"
                            x="149"
                            y="14"
                            width="72"
                            height="72"
                            preserveAspectRatio="xMidYMid slice"
                            clipPath="url(#rider-head-clip)"
                        />
                        <image
                            data-laptop-focus-face
                            data-image-src="/wallet-extension/announcement-motion-06.avif"
                            x="149"
                            y="14"
                            width="72"
                            height="72"
                            preserveAspectRatio="xMidYMid slice"
                            clipPath="url(#rider-head-clip)"
                        />
                        <image
                            data-laptop-smile-face
                            data-image-src="/wallet-extension/announcement-motion-07.avif"
                            x="149"
                            y="14"
                            width="72"
                            height="72"
                            preserveAspectRatio="xMidYMid slice"
                            clipPath="url(#rider-head-clip)"
                        />
                    </g>

                    <g data-laptop-rig>
                        <path
                            d="M161 76 C169 88 181 99 194 108"
                            fill="none"
                            stroke="#30394f"
                            strokeWidth="10"
                            strokeLinecap="round"
                        />
                        <path
                            d="M209 76 C216 86 221 97 223 108"
                            fill="none"
                            stroke="#30394f"
                            strokeWidth="10"
                            strokeLinecap="round"
                        />
                        <path
                            d="M190 79 L251 86 L247 120 L186 112 Z"
                            fill="#111522"
                            stroke="#8ea8e6"
                            strokeWidth="2"
                            strokeLinejoin="round"
                        />
                        <path d="M198 87 L242 92 L240 111 L195 106 Z" fill="#202a42" />
                        <path d="M182 112 L250 120 L238 132 L174 122 Z" fill="#7589bc" />
                        <path
                            d="M188 116 L238 122"
                            stroke="#dce3ff"
                            strokeWidth="2"
                            strokeLinecap="round"
                            opacity="0.58"
                        />
                        <g transform="translate(436 0) scale(-1 1)">
                            <text
                                x="218"
                                y="102"
                                textAnchor="middle"
                                fill="#c7cffd"
                                fontFamily="var(--font-mono)"
                                fontSize="7"
                                fontWeight="700"
                                transform="rotate(-7 218 102)"
                            >
                                TAOApp
                            </text>
                        </g>
                        <g data-laptop-hand-left>
                            <ellipse cx="194" cy="113" rx="7" ry="5.5" fill="#e0a177" />
                            <path
                                d="M190 111 L198 112 M190 114 L198 115"
                                stroke="#efbb96"
                                strokeWidth="1.6"
                                strokeLinecap="round"
                            />
                        </g>
                        <g data-laptop-hand-right>
                            <ellipse cx="222" cy="117" rx="7" ry="5.5" fill="#e0a177" />
                            <path
                                d="M218 115 L226 116 M218 118 L226 119"
                                stroke="#efbb96"
                                strokeWidth="1.6"
                                strokeLinecap="round"
                            />
                        </g>
                    </g>

                    <g className={styles.sparkles}>
                        <circle cx="134" cy="39" r="3" fill="#c7cffd" />
                        <circle cx="230" cy="48" r="2.5" fill="#ffffff" />
                        <path
                            d="M238 24 L241 31 L248 34 L241 37 L238 44 L235 37 L228 34 L235 31 Z"
                            fill="#a3befb"
                        />
                    </g>
                </g>

                <g data-work-terms>
                    {WORK_TERMS.map((term, index) => (
                        <text
                            key={term}
                            data-work-term
                            x="142"
                            y="101"
                            textAnchor="middle"
                            fill={index % 2 === 0 ? '#c7cffd' : '#78e8c2'}
                            stroke="#111522"
                            strokeWidth="3.5"
                            paintOrder="stroke"
                            fontFamily="var(--font-mono)"
                            fontSize="11.5"
                            fontWeight="700"
                        >
                            {term}
                        </text>
                    ))}
                </g>

                <RocketSpeechBubble stage="notice" lines={SPEECH_LINES.notice} />
                <RocketSpeechBubble stage="surprise" lines={SPEECH_LINES.surprise} />
                <RocketSpeechBubble stage="install" lines={SPEECH_LINES.install} />
                <RocketSpeechBubble stage="exit" lines={SPEECH_LINES.exit} />
                <RocketSpeechBubble stage="farewell" lines={SPEECH_LINES.farewell} />
            </svg>
        </div>
    );
}
