/**
 * Troca de SDP (offer/answer) com o robô pela rede local (modo AP ou STA-L).
 *
 *  • Porta 9991 ("con_notify"): firmware recente. O robô entrega uma chave
 *    pública RSA protegida (AES-GCM) e um sufixo de caminho; o SDP vai
 *    cifrado com AES e a chave AES vai cifrada com RSA.
 *  • Porta 8081 (/offer): firmware antigo, SDP em texto puro.
 *
 * Portado de unitree_webrtc_connect/unitree_auth.py (MIT). Veja NOTICE.
 */
import {
  aesDecrypt,
  aesEncrypt,
  base64ToUtf8,
  calcLocalPathEnding,
  decryptData1Legacy,
  decryptData1V3,
  generateAesKey,
  GcmAuthError,
  rsaEncrypt,
  rsaLoadPublicKey,
} from './crypto';
import { SIGNALING_PORT_LEGACY, SIGNALING_PORT_NEW } from './constants';

// ───────────────────────── Erros ─────────────────────────

export class Go2Error extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class SignalingUnreachableError extends Go2Error {
  constructor(host: string) {
    super(
      `Não foi possível falar com o robô em ${host} (portas ${SIGNALING_PORT_NEW} e ${SIGNALING_PORT_LEGACY}). ` +
        'Confira se o celular está no Wi-Fi do robô (modo AP), se o robô está ligado e se os dados móveis estão desligados.'
    );
  }
}

export class AesKeyRequiredError extends Go2Error {
  constructor() {
    super(
      'Este robô exige a chave AES-128 do dispositivo (firmware 1.1.15 ou superior). ' +
        'Informe a chave de 32 caracteres hexadecimais nas opções.'
    );
  }
}

export class AesKeyRejectedError extends Go2Error {
  constructor() {
    super('O robô não aceitou a chave AES informada. Confira se ela pertence a este robô.');
  }
}

export class NoSdpAnswerError extends Go2Error {
  constructor(detail = '') {
    super(`O robô não devolveu uma resposta SDP válida. ${detail}`.trim());
  }
}

export class RobotBusyError extends Go2Error {
  constructor() {
    super(
      'O robô recusou a conexão: outro cliente WebRTC (por exemplo o app oficial) já está conectado. ' +
        'Feche o outro app e tente de novo.'
    );
  }
}

// ───────────────────────── HTTP ─────────────────────────

export interface SignalingOptions {
  host: string;
  /** Chave AES-128 do dispositivo (32 hex), só para firmware ≥ 1.1.15. */
  aesKeyHex?: string;
  timeoutMs?: number;
  /** Sobrescreve as portas (usado nos testes). */
  ports?: { modern: number; legacy: number };
  fetchImpl?: typeof fetch;
}

async function postText(
  url: string,
  body: string | undefined,
  headers: Record<string, string> | undefined,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      body,
      headers,
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

// ───────────────────────── Fluxos ─────────────────────────

/** Fluxo moderno (porta 9991, con_notify). */
async function sendSdpModern(
  sdpOfferJson: string,
  opts: Required<Pick<SignalingOptions, 'host' | 'timeoutMs' | 'fetchImpl'>> &
    Pick<SignalingOptions, 'aesKeyHex'> & { port: number }
): Promise<string> {
  const base = `http://${opts.host}:${opts.port}`;

  const notifyText = await postText(`${base}/con_notify`, undefined, undefined, opts.timeoutMs, opts.fetchImpl);
  const notify = JSON.parse(base64ToUtf8(notifyText.trim())) as { data1?: string; data2?: number };
  if (typeof notify.data1 !== 'string') throw new NoSdpAnswerError('Resposta con_notify sem data1.');

  let data1 = notify.data1;
  try {
    if (notify.data2 === 2) {
      data1 = decryptData1Legacy(data1);
    } else if (notify.data2 === 3) {
      if (!opts.aesKeyHex) throw new AesKeyRequiredError();
      data1 = decryptData1V3(data1, opts.aesKeyHex);
    }
    // data2 === 1 (ou ausente): data1 já vem em texto puro.
  } catch (e) {
    if (e instanceof GcmAuthError) {
      throw notify.data2 === 3 ? new AesKeyRejectedError() : e;
    }
    throw e;
  }

  const publicKeyB64 = data1.slice(10, data1.length - 10);
  const pathEnding = calcLocalPathEnding(data1);

  const aesKey = generateAesKey();
  const publicKey = rsaLoadPublicKey(publicKeyB64);
  const body = JSON.stringify({
    data1: aesEncrypt(sdpOfferJson, aesKey),
    data2: rsaEncrypt(aesKey, publicKey),
  });

  const answerText = await postText(
    `${base}/con_ing_${pathEnding}`,
    body,
    { 'Content-Type': 'application/x-www-form-urlencoded' },
    opts.timeoutMs,
    opts.fetchImpl
  );
  return aesDecrypt(answerText.trim(), aesKey);
}

/** Fluxo legado (porta 8081, /offer, texto puro). */
async function sendSdpLegacy(
  sdpOfferJson: string,
  opts: Required<Pick<SignalingOptions, 'host' | 'timeoutMs' | 'fetchImpl'>> & { port: number }
): Promise<string> {
  return postText(
    `http://${opts.host}:${opts.port}/offer`,
    sdpOfferJson,
    { 'Content-Type': 'application/json' },
    opts.timeoutMs,
    opts.fetchImpl
  );
}

/**
 * Envia a offer SDP (JSON) ao robô e devolve a answer SDP (JSON, em texto).
 * Tenta o fluxo moderno primeiro; se a porta 9991 não responder, tenta o legado.
 */
export async function sendSdpToLocalPeer(sdpOfferJson: string, options: SignalingOptions): Promise<string> {
  const timeoutMs = options.timeoutMs ?? 5000;
  const fetchImpl = options.fetchImpl ?? fetch;
  const ports = options.ports ?? { modern: SIGNALING_PORT_NEW, legacy: SIGNALING_PORT_LEGACY };

  let modernNetworkFailure = false;
  try {
    return await sendSdpModern(sdpOfferJson, {
      host: options.host,
      aesKeyHex: options.aesKeyHex,
      timeoutMs,
      fetchImpl,
      port: ports.modern,
    });
  } catch (e) {
    // Erros de chave/protocolo são definitivos; só falhas de rede caem no legado.
    if (e instanceof Go2Error) throw e;
    modernNetworkFailure = true;
  }

  if (modernNetworkFailure) {
    try {
      return await sendSdpLegacy(sdpOfferJson, {
        host: options.host,
        timeoutMs,
        fetchImpl,
        port: ports.legacy,
      });
    } catch {
      throw new SignalingUnreachableError(options.host);
    }
  }
  throw new SignalingUnreachableError(options.host);
}
