import { ApiPromise } from '@polkadot/api';
import { SubmittableExtrinsic } from '@polkadot/api/types';
import { xxhashAsU8a } from '@polkadot/util-crypto';

import { MlKem768 } from 'mlkem';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { U16MAX } from './constants';
import { numberToU8a } from '@polkadot/util';

function deriveAeadKey(ss_bytes: Uint8Array): Uint8Array {
    // Just use the ss_bytes as the key

    /// Use the ML‑KEM shared secret directly as the AEAD key.
    ///
    /// Canonical "v1" KDF:
    ///   AEAD key = shared_secret (32 bytes), no HKDF / hashing.
    return ss_bytes;
}

class XNonce {
    public nonce: Uint8Array;

    constructor(nonce: Uint8Array) {
        this.nonce = nonce;
    }
}

class XChaCha20Poly1305 {
    private key: Uint8Array;

    constructor(key: Uint8Array) {
        this.key = key;
    }

    encrypt(xNonce: XNonce, payloadBytes: Uint8Array): Uint8Array {
        let chacha = xchacha20poly1305(this.key, xNonce.nonce, new Uint8Array(0));

        const ciphertext = chacha.encrypt(payloadBytes);

        return new Uint8Array(ciphertext);
    }
}

async function encryptMlkem768(pkBytes: Uint8Array, plaintext: Uint8Array): Promise<Uint8Array> {
    const MLKEM_NONCE_LEN = 24;
    const KEY_HASH_LEN = 16;

    const maxOutLength = KEY_HASH_LEN + 2048 + plaintext.length + 64;
    let outBuf = new Uint8Array(maxOutLength);

    const sender = new MlKem768();
    const [ct, ssS] = await sender.encap(pkBytes);

    const kem_ct_bytes = ct;
    const kem_ct_len = kem_ct_bytes.length;

    if (kem_ct_len > U16MAX) {
        throw new Error('KEM CT length exceeds U16MAX');
    }

    const ss_bytes = ssS;
    if (ss_bytes.length != 32) {
        throw new Error('SS bytes length is not 32');
    }

    const aead_key = deriveAeadKey(ss_bytes);

    const aead = new XChaCha20Poly1305(aead_key);
    let nonce = new Uint8Array(MLKEM_NONCE_LEN);
    crypto.getRandomValues(nonce);

    const nonce_x = new XNonce(nonce);
    const aead_ct = aead.encrypt(nonce_x, plaintext);

    // twox_128(pk) = two xxHash64 with seeds 0,1 concatenated LE
    const keyHash = xxhashAsU8a(pkBytes, 128);

    // Wire format: [key_hash(16)][u16 kem_len LE][kem_ct][nonce24][aead_ct]
    let total_len = KEY_HASH_LEN + 2 + kem_ct_len + MLKEM_NONCE_LEN + aead_ct.length;
    if (total_len > maxOutLength) {
        throw new Error('Total length exceeds out length');
    }

    let offset = 0;
    outBuf.set(keyHash, offset);
    offset += KEY_HASH_LEN;

    const kem_ct_len_bytes = numberToU8a(kem_ct_len, 16);
    outBuf.set(kem_ct_len_bytes.reverse(), offset);
    offset += 2;

    outBuf.set(kem_ct_bytes, offset);
    offset += kem_ct_len;

    outBuf.set(nonce, offset);
    offset += MLKEM_NONCE_LEN;

    outBuf.set(aead_ct, offset);

    return outBuf.slice(0, total_len);
}

export async function getMevShieldCipherText(
    api: ApiPromise,
    payload: Uint8Array
): Promise<{ ciphertext: Uint8Array; encryptionBlock: number }> {
    const [result, header] = await Promise.all([
        api.query.mevShield.nextKey(),
        api.rpc.chain.getHeader(),
    ]);

    if (!result) {
        throw new Error('MEV Shield NextKey not available in storage.');
    }

    const pkBytes = (result as any).unwrap().toU8a().slice(2);

    // Validate public_key size for ML-KEM-768 (must be exactly 1184 bytes)
    const MLKEM768_PUBLIC_KEY_SIZE = 1184;
    if (pkBytes.length != MLKEM768_PUBLIC_KEY_SIZE) {
        throw new Error(
            `Invalid ML-KEM-768 public key size: ${pkBytes.length} bytes. Expected exactly ${MLKEM768_PUBLIC_KEY_SIZE} bytes.`
        );
    }

    const ciphertext = await encryptMlkem768(pkBytes, payload);

    return { ciphertext, encryptionBlock: header.number.toNumber() };
}

export function getMevShieldPayload(signedExt: SubmittableExtrinsic<'promise'>): Uint8Array {
    const asBytes = signedExt.toU8a();
    return asBytes;
}
