/**
 * Testes do Go2Client com um data channel falso (sem WebRTC nativo):
 * formato das mensagens, limites de velocidade, paradas e validação.
 */
import assert from 'node:assert/strict';
import Module from 'node:module';
import { describe, it } from 'node:test';

// O módulo nativo não existe no Node: substitui por um stub antes de importar o cliente.
const stub = {
  MediaStream: class {},
  RTCPeerConnection: class {},
  RTCSessionDescription: class {},
};
const mod = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
const originalLoad = mod._load;
mod._load = function (request: string, ...rest: unknown[]) {
  if (request === 'react-native-webrtc') return stub;
  return originalLoad.call(this, request, ...rest);
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Go2Client } = require('../src/go2/Go2Client') as typeof import('../src/go2/Go2Client');

type Sent = { type: string; topic: string; data?: any };

function makeClient() {
  const client = new Go2Client();
  const sent: Sent[] = [];
  const internals = client as unknown as {
    channel: { readyState: string; send: (s: string) => void };
    state: string;
    handleMessage: (m: unknown) => void;
  };
  internals.channel = { readyState: 'open', send: (s) => sent.push(JSON.parse(s)) };
  internals.state = 'connected';
  return { client, sent, internals };
}

const apiId = (m: Sent) => m.data.header.identity.api_id as number;

describe('Go2Client — comandos', () => {
  it('move: formato do pedido e parâmetro como JSON em string', () => {
    const { client, sent } = makeClient();
    client.move(1, 0, 0);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].type, 'req');
    assert.equal(sent[0].topic, 'rt/api/sport/request');
    assert.equal(apiId(sent[0]), 1008);
    assert.equal(typeof sent[0].data.header.identity.id, 'number');
    assert.deepEqual(JSON.parse(sent[0].data.parameter), { x: 0.3, y: 0, z: 0 });
  });

  it('move: entradas são limitadas a [-1, 1] e ao teto de segurança', () => {
    const { client, sent } = makeClient();
    client.setSpeedLimits(99, 99); // pede além do teto
    client.move(5, -5, 9);
    assert.deepEqual(JSON.parse(sent[0].data.parameter), { x: 0.8, y: -0.8, z: 1.5 });
  });

  it('move: eixos independentes e valores negativos', () => {
    const { client, sent } = makeClient();
    client.setSpeedLimits(0.5, 1);
    client.move(-0.5, 0.2, -1);
    assert.deepEqual(JSON.parse(sent[0].data.parameter), { x: -0.25, y: 0.1, z: -1 });
  });

  it('stopMove usa api 1003; emergência envia StopMove (1003) e depois Damp (1001)', () => {
    const { client, sent } = makeClient();
    client.stopMove();
    client.emergencyDamp();
    assert.deepEqual(sent.map(apiId), [1003, 1003, 1001]);
  });

  it('comandos básicos usam os ids corretos e não há manobras acrobáticas', () => {
    const { client, sent } = makeClient();
    (['StandUp', 'StandDown', 'RecoveryStand', 'Sit', 'RiseSit'] as const).forEach((c) => client.sport(c));
    assert.deepEqual(sent.map(apiId), [1004, 1005, 1006, 1009, 1010]);
  });

  it('sem canal aberto, nada é enviado e nada quebra', () => {
    const { client, sent, internals } = makeClient();
    internals.channel.readyState = 'closed';
    client.move(1, 1, 1);
    client.stopMove();
    assert.equal(sent.length, 0);
  });
});

describe('Go2Client — canal de dados', () => {
  it('validação: responde ao desafio com base64(md5("UnitreeGo2_" + chave))', () => {
    const { sent, internals } = makeClient();
    internals.handleMessage({ type: 'validation', data: 'abc' });
    assert.deepEqual(sent[0], { type: 'validation', topic: '', data: '4abXPNYxcgdRuaRNpcKTtg==' });
  });

  it('"Validation Needed." reenvia a resposta de validação', () => {
    const { sent, internals } = makeClient();
    internals.handleMessage({ type: 'validation', data: 'abc' });
    internals.handleMessage({ type: 'err', info: 'Validation Needed.' });
    assert.equal(sent.length, 2);
    assert.equal(sent[1].data, '4abXPNYxcgdRuaRNpcKTtg==');
  });

  it('getMotionMode: casa a resposta pelo id do pedido', async () => {
    const { client, sent, internals } = makeClient();
    const promise = client.getMotionMode();
    const id = sent[0].data.header.identity.id;
    assert.equal(apiId(sent[0]), 1001);
    assert.equal(sent[0].topic, 'rt/api/motion_switcher/request');
    internals.handleMessage({
      type: 'res',
      topic: 'rt/api/motion_switcher/request',
      data: { header: { identity: { id, api_id: 1001 }, status: { code: 0 } }, data: '{"name":"normal"}' },
    });
    assert.equal(await promise, 'normal');
  });

  it('bateria: lê bms_state.soc do lowstate', () => {
    const { client, internals } = makeClient();
    let soc: number | null = null;
    client.setEvents({ onBattery: (v) => (soc = v) });
    internals.handleMessage({ type: 'msg', topic: 'rt/lf/lowstate', data: { bms_state: { soc: 87 } } });
    assert.equal(soc, 87);
  });

  it('heartbeat do robô atualiza lastHeartbeatAt', () => {
    const { client, internals } = makeClient();
    const before = client.lastHeartbeatAt;
    internals.handleMessage({ type: 'heartbeat', data: {} });
    assert.ok(client.lastHeartbeatAt > before);
  });
});
