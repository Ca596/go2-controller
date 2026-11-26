/**
 * Testes da criptografia e da sinalização local.
 *
 * Rodar:  npm test
 *
 * Os testes de interoperabilidade usam um "robô" simulado em Python
 * (tests/mock_robot.py) baseado no driver de referência MIT. Eles só rodam se
 * a variável REF_ENCRYPTION_PY apontar para o encryption.py do driver:
 *
 *   git clone https://github.com/legion1581/unitree_webrtc_connect ../ref
 *   REF_ENCRYPTION_PY=../ref/unitree_webrtc_connect/encryption.py npm test
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import {
  aesDecrypt,
  aesEncrypt,
  calcLocalPathEnding,
  generateAesKey,
  setRandomBytes,
  validationResponse,
} from '../src/go2/crypto';
import {
  AesKeyRejectedError,
  AesKeyRequiredError,
  SignalingUnreachableError,
  sendSdpToLocalPeer,
} from '../src/go2/signaling';

setRandomBytes((n) => new Uint8Array(randomBytes(n)));

const REF = process.env.REF_ENCRYPTION_PY;
const OFFER = JSON.stringify({ id: '', sdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-', type: 'offer', token: '' });

// ───────────────────────── Vetores fixos ─────────────────────────

describe('criptografia (vetores fixos, gerados em Python)', () => {
  it('resposta de validação = base64(md5("UnitreeGo2_" + chave))', () => {
    assert.equal(validationResponse('abc'), '4abXPNYxcgdRuaRNpcKTtg==');
    assert.equal(validationResponse('xyz-123'), 'hDT4hv6ckRSFmeMRzEu6qA==');
  });

  it('sufixo do caminho con_ing_', () => {
    assert.equal(calcLocalPathEnding('XXXXXXXXXXzAzBzCzDzE'), '01234');
    assert.equal(calcLocalPathEnding('...abcdefghijAJBICHDGEF'), '98765');
  });

  it('AES-ECB: ida e volta e chave de 32 caracteres', () => {
    const key = generateAesKey();
    assert.equal(key.length, 32);
    const msg = '{"sdp":"áéí ✓ texto longo ' + 'x'.repeat(500) + '"}';
    assert.equal(aesDecrypt(aesEncrypt(msg, key), key), msg);
  });
});

// ───────────────────────── Interoperabilidade com o robô simulado ─────────────────────────

interface Mock {
  proc: ChildProcess;
  port: number;
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
}

async function startMock(data2: number, aesHex = ''): Promise<Mock> {
  const port = await freePort();
  const proc = spawn('python3', [path.join(__dirname, 'mock_robot.py'), String(port), REF as string, String(data2), aesHex], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    proc.stdout!.on('data', (d: Buffer) => {
      if (d.toString().includes('READY')) resolve();
    });
    proc.on('exit', (c) => reject(new Error(`mock saiu com código ${c}`)));
  });
  return { proc, port };
}

async function lastSdpSeenBy(mock: Mock): Promise<unknown> {
  const res = await fetch(`http://127.0.0.1:${mock.port}/last`);
  return res.json();
}

const mocks: Mock[] = [];
after(() => mocks.forEach((m) => m.proc.kill()));

describe('sinalização local x robô simulado', { skip: REF ? false : 'defina REF_ENCRYPTION_PY' }, () => {
  it('data2=2 (chave estática): troca de SDP completa', async () => {
    const mock = await startMock(2);
    mocks.push(mock);
    const answer = await sendSdpToLocalPeer(OFFER, {
      host: '127.0.0.1',
      ports: { modern: mock.port, legacy: 1 },
    });
    assert.deepEqual(JSON.parse(answer), { sdp: 'v=0\r\nmock-answer', type: 'answer' });
    assert.deepEqual(await lastSdpSeenBy(mock), JSON.parse(OFFER));
  });

  it('data2=1 (texto puro): troca de SDP completa', async () => {
    const mock = await startMock(1);
    mocks.push(mock);
    const answer = await sendSdpToLocalPeer(OFFER, { host: '127.0.0.1', ports: { modern: mock.port, legacy: 1 } });
    assert.equal(JSON.parse(answer).type, 'answer');
  });

  it('data2=3 (chave por dispositivo): aceita a chave certa', async () => {
    const hex = randomBytes(16).toString('hex');
    const mock = await startMock(3, hex);
    mocks.push(mock);
    const answer = await sendSdpToLocalPeer(OFFER, {
      host: '127.0.0.1',
      aesKeyHex: hex,
      ports: { modern: mock.port, legacy: 1 },
    });
    assert.equal(JSON.parse(answer).type, 'answer');
  });

  it('data2=3: sem chave → AesKeyRequiredError; chave errada → AesKeyRejectedError', async () => {
    const hex = randomBytes(16).toString('hex');
    const mock = await startMock(3, hex);
    mocks.push(mock);
    const ports = { modern: mock.port, legacy: 1 };
    await assert.rejects(sendSdpToLocalPeer(OFFER, { host: '127.0.0.1', ports }), AesKeyRequiredError);
    await assert.rejects(
      sendSdpToLocalPeer(OFFER, { host: '127.0.0.1', aesKeyHex: randomBytes(16).toString('hex'), ports }),
      AesKeyRejectedError
    );
  });
});

// ───────────────────────── Fallback e falhas de rede ─────────────────────────

describe('fallback legado e erros de rede', () => {
  it('porta moderna fechada → usa /offer na porta legada', async () => {
    const received: string[] = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        received.push(`${req.method} ${req.url} ${body}`);
        res.end(JSON.stringify({ sdp: 'legacy-answer', type: 'answer' }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const legacy = (server.address() as AddressInfo).port;
    const closedModern = await freePort();

    const answer = await sendSdpToLocalPeer(OFFER, {
      host: '127.0.0.1',
      ports: { modern: closedModern, legacy },
      timeoutMs: 1500,
    });
    server.close();
    assert.equal(JSON.parse(answer).sdp, 'legacy-answer');
    assert.equal(received[0], `POST /offer ${OFFER}`);
  });

  it('nenhuma porta responde → SignalingUnreachableError', async () => {
    const a = await freePort();
    const b = await freePort();
    await assert.rejects(
      sendSdpToLocalPeer(OFFER, { host: '127.0.0.1', ports: { modern: a, legacy: b }, timeoutMs: 800 }),
      SignalingUnreachableError
    );
  });
});
