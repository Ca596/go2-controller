/**
 * Constantes do protocolo local do Unitree Go2 (WebRTC).
 *
 * Os valores abaixo foram portados do driver aberto da comunidade
 * "unitree_webrtc_connect" (Konstantin Severov, licença MIT):
 * https://github.com/legion1581/unitree_webrtc_connect
 * Veja o arquivo NOTICE na raiz do projeto.
 */

/** IP fixo do robô quando o celular está no Wi-Fi do próprio robô (modo AP). */
export const AP_MODE_IP = '192.168.12.1';

/** Porta do fluxo de sinalização "novo" (con_notify) e do fluxo legado (/offer). */
export const SIGNALING_PORT_NEW = 9991;
export const SIGNALING_PORT_LEGACY = 8081;

/** Tipos de mensagem trafegados no data channel "data". */
export const DATA_CHANNEL_TYPE = {
  VALIDATION: 'validation',
  SUBSCRIBE: 'subscribe',
  UNSUBSCRIBE: 'unsubscribe',
  MSG: 'msg',
  REQUEST: 'req',
  RESPONSE: 'res',
  VID: 'vid',
  AUD: 'aud',
  ERR: 'err',
  HEARTBEAT: 'heartbeat',
  RTC_INNER_REQ: 'rtc_inner_req',
  RTC_REPORT: 'rtc_report',
  ADD_ERROR: 'add_error',
  RM_ERROR: 'rm_error',
  ERRORS: 'errors',
} as const;

/** Tópicos usados por este app. */
export const RTC_TOPIC = {
  LOW_STATE: 'rt/lf/lowstate',
  SPORT_MOD: 'rt/api/sport/request',
  MOTION_SWITCHER: 'rt/api/motion_switcher/request',
} as const;

/**
 * Comandos do modo esportivo ("sport mode") usados pelo app.
 * Propositalmente NÃO incluímos manobras acrobáticas (flips, saltos etc.).
 */
export const SPORT_CMD = {
  Damp: 1001,
  BalanceStand: 1002,
  StopMove: 1003,
  StandUp: 1004,
  StandDown: 1005,
  RecoveryStand: 1006,
  Move: 1008,
  Sit: 1009,
  RiseSit: 1010,
  Hello: 1016,
} as const;

/** api_ids do motion switcher (consulta/troca do modo de movimento). */
export const MOTION_SWITCHER_API = {
  GET_MODE: 1001,
  SET_MODE: 1002,
} as const;

/**
 * Chave AES-GCM estática usada na sinalização local quando o robô responde
 * `data2 === 2` (Go2 com firmware até 1.1.14). Valor publicado pelo driver
 * MIT citado acima.
 */
export const LEGACY_GCM_KEY_BYTES: readonly number[] = [
  232, 86, 130, 189, 22, 84, 155, 0, 142, 4, 166, 104, 43, 179, 235, 227,
];

/** Prefixo usado na resposta de validação do data channel. */
export const VALIDATION_PREFIX = 'UnitreeGo2_';

/** Limites de velocidade aplicados pelo app (m/s e rad/s). */
export const SPEED_LIMITS = {
  /** Teto absoluto que o app aceita enviar, mesmo que a UI peça mais. */
  maxLinear: 0.8,
  maxYaw: 1.5,
  /** Valores iniciais, conservadores. */
  defaultLinear: 0.3,
  defaultYaw: 0.8,
} as const;
