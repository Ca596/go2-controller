/**
 * Cliente WebRTC do Unitree Go2 para React Native.
 *
 * Fluxo (modos AP e STA-L, firmware ≤ 1.1.14 ou com chave AES informada):
 *  1. cria o PeerConnection com um data channel "data", vídeo recvonly e áudio sendrecv;
 *  2. espera a coleta de candidatos ICE (o robô não faz trickle ICE);
 *  3. troca offer/answer por HTTP (ver signaling.ts);
 *  4. responde ao desafio de validação no data channel;
 *  5. liga o vídeo, inicia o heartbeat e passa a aceitar comandos.
 *
 * Portado do driver MIT "unitree_webrtc_connect" (veja NOTICE).
 */
import { MediaStream, RTCPeerConnection, RTCSessionDescription } from 'react-native-webrtc';
import type { MediaStreamTrack } from 'react-native-webrtc';
import {
  AP_MODE_IP,
  DATA_CHANNEL_TYPE,
  MOTION_SWITCHER_API,
  RTC_TOPIC,
  SPEED_LIMITS,
  SPORT_CMD,
} from './constants';
import { validationResponse } from './crypto';
import { Go2Error, NoSdpAnswerError, RobotBusyError, sendSdpToLocalPeer } from './signaling';

// ───────────────────────── Tipos ─────────────────────────

export type ConnectionMode = 'AP' | 'STA';

export type ClientState =
  | 'idle'
  | 'signaling'
  | 'connecting'
  | 'validating'
  | 'connected'
  | 'failed'
  | 'closed';

export interface ConnectOptions {
  mode: ConnectionMode;
  /** Obrigatório no modo STA; ignorado no modo AP (usa 192.168.12.1). */
  ip?: string;
  /** Chave AES-128 do dispositivo (32 hex) — só firmware ≥ 1.1.15. */
  aesKeyHex?: string;
}

export interface Go2Events {
  onState?: (state: ClientState, detail?: string) => void;
  onVideoStream?: (stream: MediaStream | null) => void;
  onBattery?: (percent: number) => void;
  onLog?: (line: string) => void;
}

interface RtcMessage {
  type?: string;
  topic?: string;
  data?: unknown;
  info?: unknown;
}

export class DataChannelTimeoutError extends Go2Error {
  constructor(seconds: number, peer: string, ice: string, channel: string) {
    let hint: string;
    if (peer !== 'connected') {
      hint =
        'A conexão WebRTC não chegou ao estado "connected" (ICE/DTLS falhou). Outro cliente pode estar ocupando o robô, ' +
        'ou a rede está instável. Espere 10–20 s e tente de novo.';
    } else if (channel !== 'open') {
      hint = 'O par conectou, mas o data channel não abriu. Tente reconectar.';
    } else {
      hint = 'O canal abriu, mas a validação não terminou. Tente reconectar.';
    }
    super(`Tempo esgotado (${seconds}s) ao preparar o canal de dados (peer=${peer}, ice=${ice}). ${hint}`);
  }
}

// ───────────────────────── Utilidades ─────────────────────────

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function formatDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function waitIceGatheringComplete(pc: RTCPeerConnection, timeoutMs: number): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, timeoutMs);
    function done() {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', onChange);
      resolve();
    }
    function onChange() {
      if (pc.iceGatheringState === 'complete') done();
    }
    pc.addEventListener('icegatheringstatechange', onChange);
  });
}

/** Decodifica mensagens binárias (cabeçalho <HH + JSON + payload). Lidar não é suportado. */
function parseBinaryMessage(buffer: ArrayBuffer): RtcMessage | null {
  const view = new DataView(buffer);
  if (buffer.byteLength < 4) return null;
  const h1 = view.getUint16(0, true);
  const h2 = view.getUint16(2, true);
  if (h1 === 2 && h2 === 0) return null; // nuvem de pontos do lidar: ignorada
  const jsonBytes = new Uint8Array(buffer, 4, h1);
  try {
    const text = new TextDecoder('utf-8').decode(jsonBytes);
    return JSON.parse(text) as RtcMessage;
  } catch {
    return null;
  }
}

// ───────────────────────── Cliente ─────────────────────────

export class Go2Client {
  private pc: RTCPeerConnection | null = null;
  private channel: ReturnType<RTCPeerConnection['createDataChannel']> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private validationKey = '';
  private validated: { resolve: () => void } | null = null;
  private pending = new Map<string, (msg: RtcMessage) => void>();
  private idCounter = 0;

  private state: ClientState = 'idle';
  private maxLinear: number = SPEED_LIMITS.defaultLinear;
  private maxYaw: number = SPEED_LIMITS.defaultYaw;

  /** Instante (ms) da última resposta de heartbeat do robô. */
  lastHeartbeatAt = 0;

  constructor(private events: Go2Events = {}) {}

  get currentState(): ClientState {
    return this.state;
  }

  get isConnected(): boolean {
    return this.state === 'connected' && this.channel?.readyState === 'open';
  }

  setEvents(events: Go2Events): void {
    this.events = events;
  }

  /** Define as velocidades máximas, sempre limitadas pelo teto de segurança. */
  setSpeedLimits(linear: number, yaw: number): void {
    this.maxLinear = clamp(linear, 0, SPEED_LIMITS.maxLinear);
    this.maxYaw = clamp(yaw, 0, SPEED_LIMITS.maxYaw);
  }

  // ─────────── Conexão ───────────

  async connect(options: ConnectOptions): Promise<void> {
    if (this.pc) await this.disconnect();

    const host = options.mode === 'AP' ? AP_MODE_IP : (options.ip ?? '').trim();
    if (!host) throw new Go2Error('Informe o IP do robô para o modo STA.');

    try {
      this.setState('signaling', `Preparando conexão com ${host}…`);
      const pc = new RTCPeerConnection({ iceServers: [] });
      this.pc = pc;

      const channel = pc.createDataChannel('data');
      this.channel = channel;
      this.attachChannelHandlers(channel);

      pc.addTransceiver('video', { direction: 'recvonly' });
      pc.addTransceiver('audio', { direction: 'sendrecv' });

      pc.addEventListener('track', (event) => {
        const track = event.track;
        if (!track || track.kind !== 'video') return;
        const stream = event.streams[0] ?? new MediaStream([track as MediaStreamTrack]);
        this.events.onVideoStream?.(stream);
      });
      pc.addEventListener('connectionstatechange', () => {
        this.log(`peer: ${pc.connectionState}`);
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          if (this.state === 'connected') this.setState('closed', 'Conexão encerrada.');
        }
      });

      const offer = await pc.createOffer({});
      await pc.setLocalDescription(offer);
      await waitIceGatheringComplete(pc, 3000);
      const local = pc.localDescription;
      if (!local?.sdp) throw new Go2Error('Não foi possível gerar a offer SDP local.');

      const offerJson = JSON.stringify({
        id: options.mode === 'STA' ? 'STA_localNetwork' : '',
        sdp: local.sdp,
        type: local.type,
        token: '',
      });

      this.log(`enviando offer para ${host}`);
      const answerText = await sendSdpToLocalPeer(offerJson, { host, aesKeyHex: options.aesKeyHex });

      let answer: { sdp?: string; type?: string };
      try {
        answer = JSON.parse(answerText);
      } catch {
        throw new NoSdpAnswerError('Resposta não é JSON.');
      }
      if (!answer.sdp || !answer.type) throw new NoSdpAnswerError();
      if (answer.sdp === 'reject') throw new RobotBusyError();

      this.setState('connecting', 'Negociando conexão…');
      await pc.setRemoteDescription(
        new RTCSessionDescription({ sdp: answer.sdp, type: answer.type as 'answer' })
      );

      this.setState('validating', 'Validando canal de dados…');
      await this.waitValidated(15000);

      this.startHeartbeat();
      this.publish(DATA_CHANNEL_TYPE.VID, 'on'); // liga o vídeo
      this.subscribe(RTC_TOPIC.LOW_STATE);
      this.setState('connected', 'Conectado.');
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await this.teardown();
      this.setState('failed', message);
      throw e;
    }
  }

  async disconnect(): Promise<void> {
    if (this.isConnected) {
      try {
        this.sendRequest(RTC_TOPIC.SPORT_MOD, { api_id: SPORT_CMD.StopMove });
      } catch {
        /* sem canal: nada a fazer */
      }
    }
    await this.teardown();
    this.setState('closed', 'Desconectado.');
  }

  private async teardown(): Promise<void> {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    this.pending.clear();
    this.validated = null;
    try {
      this.channel?.close();
    } catch {
      /* ignorado */
    }
    try {
      this.pc?.close();
    } catch {
      /* ignorado */
    }
    this.channel = null;
    this.pc = null;
    this.events.onVideoStream?.(null);
  }

  private waitValidated(timeoutMs: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.validated = null;
        reject(
          new DataChannelTimeoutError(
            timeoutMs / 1000,
            this.pc?.connectionState ?? '?',
            this.pc?.iceConnectionState ?? '?',
            this.channel?.readyState ?? '?'
          )
        );
      }, timeoutMs);
      this.validated = {
        resolve: () => {
          clearTimeout(timer);
          this.validated = null;
          resolve();
        },
      };
    });
  }

  // ─────────── Mensagens ───────────

  private attachChannelHandlers(channel: NonNullable<Go2Client['channel']>): void {
    channel.addEventListener('open', () => this.log('data channel aberto'));
    channel.addEventListener('close', () => {
      this.log('data channel fechado');
      if (this.state === 'connected') this.setState('closed', 'Canal de dados fechado.');
    });
    channel.addEventListener('message', (event) => {
      const raw = (event as unknown as { data: string | ArrayBuffer }).data;
      let msg: RtcMessage | null = null;
      try {
        msg = typeof raw === 'string' ? (JSON.parse(raw) as RtcMessage) : parseBinaryMessage(raw);
      } catch {
        msg = null;
      }
      if (msg) this.handleMessage(msg);
    });
  }

  private handleMessage(msg: RtcMessage): void {
    switch (msg.type) {
      case DATA_CHANNEL_TYPE.VALIDATION: {
        if (msg.data === 'Validation Ok.') {
          this.validated?.resolve();
        } else if (typeof msg.data === 'string') {
          this.validationKey = msg.data;
          this.publish(DATA_CHANNEL_TYPE.VALIDATION, validationResponse(this.validationKey));
        }
        break;
      }
      case DATA_CHANNEL_TYPE.ERR: {
        if (msg.info === 'Validation Needed.' && this.validationKey) {
          this.publish(DATA_CHANNEL_TYPE.VALIDATION, validationResponse(this.validationKey));
        }
        break;
      }
      case DATA_CHANNEL_TYPE.HEARTBEAT:
        this.lastHeartbeatAt = Date.now();
        break;
      case DATA_CHANNEL_TYPE.RESPONSE: {
        const id = (msg.data as { header?: { identity?: { id?: number | string } } } | undefined)?.header
          ?.identity?.id;
        if (id !== undefined) {
          const resolver = this.pending.get(String(id));
          if (resolver) {
            this.pending.delete(String(id));
            resolver(msg);
          }
        }
        break;
      }
      case DATA_CHANNEL_TYPE.MSG: {
        if (msg.topic === RTC_TOPIC.LOW_STATE) {
          const soc = (msg.data as { bms_state?: { soc?: number } } | undefined)?.bms_state?.soc;
          if (typeof soc === 'number') this.events.onBattery?.(soc);
        }
        break;
      }
      default:
        break;
    }
  }

  private publish(type: string, data?: unknown, topic = ''): boolean {
    if (!this.channel || this.channel.readyState !== 'open') return false;
    const message: RtcMessage = { type, topic };
    if (data !== undefined) message.data = data;
    this.channel.send(JSON.stringify(message));
    return true;
  }

  private subscribe(topic: string): void {
    this.publish(DATA_CHANNEL_TYPE.SUBSCRIBE, undefined, topic);
  }

  private nextId(): number {
    this.idCounter = (this.idCounter + 1) % 1000;
    return (Date.now() % 2147483648) + this.idCounter;
  }

  /** Envia um pedido ("req"). Se `awaitResponse`, resolve com a resposta do robô. */
  private sendRequest(
    topic: string,
    options: { api_id: number; parameter?: unknown },
    awaitResponse = false,
    timeoutMs = 5000
  ): Promise<RtcMessage | null> {
    const id = this.nextId();
    const payload = {
      header: { identity: { id, api_id: options.api_id } },
      parameter:
        options.parameter === undefined
          ? ''
          : typeof options.parameter === 'string'
            ? options.parameter
            : JSON.stringify(options.parameter),
    };

    if (!awaitResponse) {
      this.publish(DATA_CHANNEL_TYPE.REQUEST, payload, topic);
      return Promise.resolve(null);
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(String(id));
        reject(new Go2Error('O robô não respondeu ao comando a tempo.'));
      }, timeoutMs);
      this.pending.set(String(id), (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      if (!this.publish(DATA_CHANNEL_TYPE.REQUEST, payload, topic)) {
        clearTimeout(timer);
        this.pending.delete(String(id));
        reject(new Go2Error('Canal de dados fechado.'));
      }
    });
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.lastHeartbeatAt = Date.now();
    this.heartbeatTimer = setInterval(() => {
      const now = new Date();
      this.publish(DATA_CHANNEL_TYPE.HEARTBEAT, {
        timeInStr: formatDate(now),
        timeInNum: Math.floor(now.getTime() / 1000),
      });
    }, 2000);
  }

  // ─────────── Comandos ───────────

  /** Envia um comando simples do modo esportivo (levantar, deitar etc.). */
  sport(command: keyof typeof SPORT_CMD): void {
    this.sendRequest(RTC_TOPIC.SPORT_MOD, { api_id: SPORT_CMD[command] });
  }

  /**
   * Movimento contínuo. x = frente/trás, y = esquerda/direita, yaw = giro.
   * Entradas normalizadas em [-1, 1]; o cliente aplica os limites de velocidade.
   */
  move(x: number, y: number, yaw: number): void {
    const vx = clamp(x, -1, 1) * this.maxLinear;
    const vy = clamp(y, -1, 1) * this.maxLinear;
    const vz = clamp(yaw, -1, 1) * this.maxYaw;
    this.sendRequest(RTC_TOPIC.SPORT_MOD, {
      api_id: SPORT_CMD.Move,
      parameter: { x: round2(vx), y: round2(vy), z: round2(vz) },
    });
  }

  stopMove(): void {
    this.sendRequest(RTC_TOPIC.SPORT_MOD, { api_id: SPORT_CMD.StopMove });
  }

  /** Parada de emergência por software: desativa os motores (o robô deita). */
  emergencyDamp(): void {
    this.sendRequest(RTC_TOPIC.SPORT_MOD, { api_id: SPORT_CMD.StopMove });
    this.sendRequest(RTC_TOPIC.SPORT_MOD, { api_id: SPORT_CMD.Damp });
  }

  /** Consulta o modo de movimento atual ("normal", "ai"…). */
  async getMotionMode(): Promise<string | null> {
    const res = await this.sendRequest(RTC_TOPIC.MOTION_SWITCHER, { api_id: MOTION_SWITCHER_API.GET_MODE }, true);
    const data = (res?.data as { data?: string } | undefined)?.data;
    if (!data) return null;
    try {
      return (JSON.parse(data) as { name?: string }).name ?? null;
    } catch {
      return null;
    }
  }

  /** Troca o modo de movimento. Atenção: o robô pode se mexer durante a troca. */
  async setMotionMode(name: 'normal' | 'ai'): Promise<void> {
    await this.sendRequest(
      RTC_TOPIC.MOTION_SWITCHER,
      { api_id: MOTION_SWITCHER_API.SET_MODE, parameter: { name } },
      true,
      10000
    );
  }

  // ─────────── Estado / log ───────────

  private setState(state: ClientState, detail?: string): void {
    this.state = state;
    this.events.onState?.(state, detail);
  }

  private log(line: string): void {
    this.events.onLog?.(line);
  }
}

const round2 = (v: number) => Math.round(v * 100) / 100;
