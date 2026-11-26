/**
 * Criptografia da sinalização local do Go2, em JavaScript puro (node-forge).
 * Funciona em React Native sem módulos nativos extras e também em Node
 * (usado pelos testes).
 *
 * Portado de unitree_webrtc_connect/encryption.py e unitree_auth.py
 * (MIT, Konstantin Severov). Veja NOTICE.
 */
import forge from 'node-forge';
import { LEGACY_GCM_KEY_BYTES, VALIDATION_PREFIX } from './constants';

export type RandomBytesFn = (length: number) => Uint8Array;

let randomBytesImpl: RandomBytesFn | null = null;

/**
 * Define a fonte de aleatoriedade segura. No app, use expo-crypto
 * (`getRandomBytes`); nos testes, `crypto.randomBytes` do Node.
 */
export function setRandomBytes(fn: RandomBytesFn): void {
  randomBytesImpl = fn;
}

function randomBytes(length: number): Uint8Array {
  if (!randomBytesImpl) {
    throw new Error(
      'Fonte de aleatoriedade não configurada. Chame setRandomBytes() na inicialização.'
    );
  }
  const out = randomBytesImpl(length);
  if (out.length !== length) {
    throw new Error('Fonte de aleatoriedade devolveu tamanho inesperado.');
  }
  return out;
}

function bytesToBinary(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

function bytesFromArray(values: readonly number[]): string {
  return String.fromCharCode(...values);
}

// ───────────────────────── AES (ECB/PKCS7) ─────────────────────────

/**
 * Gera a chave AES da sessão: 16 bytes aleatórios em hexadecimal (32
 * caracteres). A string de 32 caracteres é usada como chave AES-256.
 */
export function generateAesKey(): string {
  return forge.util.bytesToHex(bytesToBinary(randomBytes(16)));
}

/** AES-ECB com padding PKCS7; devolve Base64. A chave é a string de 32 chars. */
export function aesEncrypt(data: string, key: string): string {
  const cipher = forge.cipher.createCipher('AES-ECB', forge.util.encodeUtf8(key));
  cipher.start();
  cipher.update(forge.util.createBuffer(forge.util.encodeUtf8(data)));
  if (!cipher.finish()) throw new Error('Falha ao cifrar com AES.');
  return forge.util.encode64(cipher.output.getBytes());
}

/** Inverso de aesEncrypt. */
export function aesDecrypt(encryptedB64: string, key: string): string {
  const decipher = forge.cipher.createDecipher('AES-ECB', forge.util.encodeUtf8(key));
  decipher.start();
  decipher.update(forge.util.createBuffer(forge.util.decode64(encryptedB64)));
  if (!decipher.finish()) throw new Error('Falha ao decifrar com AES (padding inválido).');
  return forge.util.decodeUtf8(decipher.output.getBytes());
}

// ───────────────────────── AES-GCM (data1 do con_notify) ─────────────────────────

/**
 * Decifra o `data1` do con_notify. Formato: Base64( ciphertext | nonce(12) | tag(16) ).
 * `keyBinary` é a chave de 16 bytes como string binária.
 */
function gcmDecryptData1(data1B64: string, keyBinary: string): string {
  const raw = forge.util.decode64(data1B64);
  if (raw.length < 28) throw new Error('data1 curto demais para AES-GCM.');
  const tag = raw.slice(raw.length - 16);
  const nonce = raw.slice(raw.length - 28, raw.length - 16);
  const ciphertext = raw.slice(0, raw.length - 28);

  const decipher = forge.cipher.createDecipher('AES-GCM', keyBinary);
  decipher.start({ iv: nonce, tag: forge.util.createBuffer(tag) });
  decipher.update(forge.util.createBuffer(ciphertext));
  if (!decipher.finish()) throw new GcmAuthError();
  return forge.util.decodeUtf8(decipher.output.getBytes());
}

export class GcmAuthError extends Error {
  constructor() {
    super('Falha na verificação AES-GCM (chave incorreta ou dados corrompidos).');
    this.name = 'GcmAuthError';
  }
}

/** `data2 === 2`: chave estática (firmware ≤ 1.1.14). */
export function decryptData1Legacy(data1B64: string): string {
  return gcmDecryptData1(data1B64, bytesFromArray(LEGACY_GCM_KEY_BYTES));
}

/** `data2 === 3`: chave AES-128 por dispositivo (32 hex), firmware ≥ 1.1.15. */
export function decryptData1V3(data1B64: string, aesKeyHex: string): string {
  const hex = aesKeyHex.trim().toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) {
    throw new Error('A chave AES deve ter exatamente 32 caracteres hexadecimais.');
  }
  return gcmDecryptData1(data1B64, forge.util.hexToBytes(hex));
}

// ───────────────────────── RSA (PKCS#1 v1.5, em blocos) ─────────────────────────

/** Carrega a chave pública (DER em Base64, sem cabeçalho PEM). */
export function rsaLoadPublicKey(derB64: string): forge.pki.rsa.PublicKey {
  const asn1 = forge.asn1.fromDer(forge.util.createBuffer(forge.util.decode64(derB64)));
  return forge.pki.publicKeyFromAsn1(asn1) as forge.pki.rsa.PublicKey;
}

/**
 * RSA/ECB/PKCS1Padding em blocos de (k - 11) bytes, concatenados e em Base64.
 * O padding aleatório é montado aqui para usar a fonte segura configurada
 * (em vez do PRNG interno do forge) e depois cifrado em modo RAW.
 */
export function rsaEncrypt(data: string, publicKey: forge.pki.rsa.PublicKey): string {
  const k = Math.ceil(publicKey.n.bitLength() / 8);
  const maxChunk = k - 11;
  const bytes = forge.util.encodeUtf8(data);

  let out = '';
  for (let i = 0; i < bytes.length; i += maxChunk) {
    const chunk = bytes.slice(i, i + maxChunk);
    const padLen = k - 3 - chunk.length;
    let padding = '';
    while (padding.length < padLen) {
      const need = padLen - padding.length;
      const candidate = randomBytes(need + 16);
      for (let j = 0; j < candidate.length && padding.length < padLen; j++) {
        if (candidate[j] !== 0) padding += String.fromCharCode(candidate[j]);
      }
    }
    const block = '\x00\x02' + padding + '\x00' + chunk;
    out += publicKey.encrypt(block, 'RAW');
  }
  return forge.util.encode64(out);
}

// ───────────────────────── Validação do data channel ─────────────────────────

/** Resposta de validação: Base64( MD5("UnitreeGo2_" + chave) ). */
export function validationResponse(key: string): string {
  const md = forge.md.md5.create();
  md.update(VALIDATION_PREFIX + key, 'utf8');
  return forge.util.encode64(md.digest().getBytes());
}

// ───────────────────────── Utilidades ─────────────────────────

/** Decodifica Base64 → string UTF-8. */
export function base64ToUtf8(b64: string): string {
  return forge.util.decodeUtf8(forge.util.decode64(b64));
}

/**
 * Deriva o sufixo do caminho `con_ing_<sufixo>`: pega os 10 últimos
 * caracteres do `data1` decifrado, agrupa de 2 em 2 e mapeia o segundo
 * caractere de cada par (A–J) para o seu índice (0–9).
 */
export function calcLocalPathEnding(data1: string): string {
  const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
  const last10 = data1.slice(-10);
  let out = '';
  for (let i = 0; i < last10.length; i += 2) {
    const chunk = last10.slice(i, i + 2);
    if (chunk.length > 1) {
      const idx = letters.indexOf(chunk[1]);
      if (idx >= 0) out += String(idx);
    }
  }
  return out;
}
