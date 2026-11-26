declare module 'xchacha20-js' {
    export class XChaCha20 {
        constructor();
        encrypt(
            payloadBytes: Buffer,
            nonce: Buffer,
            key: Buffer,
            blockCounter: number
        ): Promise<Buffer>;
    }
}
