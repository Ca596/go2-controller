import { useKeepAwake } from 'expo-keep-awake';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { MediaStream, RTCView } from 'react-native-webrtc';
import type { ClientState, Go2Client } from '../go2/Go2Client';
import { SPEED_LIMITS } from '../go2/constants';
import { Joystick } from './Joystick';

interface Props {
  client: Go2Client;
  clientState: ClientState;
  stream: MediaStream | null;
  battery: number | null;
  onDisconnect: () => void;
}

const SPEED_LEVELS = [
  { label: 'Lento', linear: 0.2, yaw: 0.6 },
  { label: 'Normal', linear: SPEED_LIMITS.defaultLinear, yaw: SPEED_LIMITS.defaultYaw },
  { label: 'Rápido', linear: 0.6, yaw: 1.2 },
] as const;

/** Intervalo de envio do comando de movimento enquanto um joystick está em uso. */
const MOVE_INTERVAL_MS = 100;
/** Sem resposta de heartbeat por este tempo → sinal considerado ruim. */
const LINK_STALE_MS = 6000;

export function ControlScreen({ client, clientState, stream, battery, onDisconnect }: Props) {
  useKeepAwake();

  const [level, setLevel] = useState(1);
  const [linkOk, setLinkOk] = useState(true);
  const [mode, setMode] = useState<string | null>(null);

  const left = useRef({ x: 0, y: 0 });
  const right = useRef({ x: 0, y: 0 });
  const moving = useRef(false);
  const linkOkRef = useRef(true);

  const connected = clientState === 'connected';

  // Velocidade máxima conforme o nível escolhido (sempre limitada pelo cliente).
  useEffect(() => {
    client.setSpeedLimits(SPEED_LEVELS[level].linear, SPEED_LEVELS[level].yaw);
  }, [client, level]);

  // Laço de controle: envia Move a 10 Hz enquanto houver entrada; StopMove ao soltar.
  useEffect(() => {
    if (!connected) return;
    const timer = setInterval(() => {
      const stale = Date.now() - client.lastHeartbeatAt > LINK_STALE_MS;
      if (stale !== !linkOkRef.current) {
        linkOkRef.current = !stale;
        setLinkOk(!stale);
      }

      const fwd = left.current.y;
      const strafe = -left.current.x; // esquerda do joystick = andar para a esquerda (y positivo no robô)
      const yaw = -right.current.x; // joystick para a direita = girar no sentido horário (z negativo)
      const active = fwd !== 0 || strafe !== 0 || yaw !== 0;

      if (active && !stale) {
        client.move(fwd, strafe, yaw);
        moving.current = true;
      } else if (moving.current) {
        client.stopMove();
        moving.current = false;
      }
    }, MOVE_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [client, connected]);

  // Segurança: ao ir para segundo plano, para o robô.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active' && client.isConnected) {
        left.current = { x: 0, y: 0 };
        right.current = { x: 0, y: 0 };
        client.stopMove();
        moving.current = false;
      }
    });
    return () => sub.remove();
  }, [client]);

  const onLeft = useCallback((x: number, y: number) => {
    left.current = { x, y };
  }, []);
  const onRight = useCallback((x: number, _y: number) => {
    right.current = { x, y: 0 };
  }, []);

  const refreshMode = useCallback(async () => {
    try {
      setMode(await client.getMotionMode());
    } catch {
      setMode(null);
    }
  }, [client]);

  useEffect(() => {
    if (connected) void refreshMode();
  }, [connected, refreshMode]);

  const confirmNormalMode = () =>
    Alert.alert(
      'Trocar para o modo "normal"?',
      'O robô pode se mexer durante a troca. Mantenha a área livre e o controle remoto à mão.',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Trocar',
          onPress: async () => {
            try {
              await client.setMotionMode('normal');
              setTimeout(() => void refreshMode(), 5000);
            } catch (e) {
              Alert.alert('Erro', e instanceof Error ? e.message : String(e));
            }
          },
        },
      ]
    );

  const controlsEnabled = connected && linkOk;

  return (
    <View style={styles.root}>
      {stream ? (
        <RTCView streamURL={stream.toURL()} style={StyleSheet.absoluteFill} objectFit="contain" />
      ) : (
        <View style={styles.noVideo}>
          <Text style={styles.noVideoText}>Aguardando vídeo…</Text>
        </View>
      )}

      {/* Barra superior */}
      <View style={styles.topBar}>
        <Text style={styles.badge}>
          {connected ? (linkOk ? '● Conectado' : '⚠ Sinal fraco') : `○ ${clientState}`}
        </Text>
        <Text style={styles.badge}>🔋 {battery !== null ? `${battery}%` : '—'}</Text>
        <Pressable onPress={mode === 'normal' ? refreshMode : confirmNormalMode}>
          <Text style={styles.badge}>Modo: {mode ?? '?'}{mode !== 'normal' ? ' (tocar p/ “normal”)' : ''}</Text>
        </Pressable>
        <Pressable onPress={() => setLevel((l) => (l + 1) % SPEED_LEVELS.length)}>
          <Text style={styles.badge}>Vel.: {SPEED_LEVELS[level].label}</Text>
        </Pressable>
        <Pressable onPress={onDisconnect}>
          <Text style={[styles.badge, styles.badgeDanger]}>Sair</Text>
        </Pressable>
      </View>

      {/* Joysticks */}
      <View style={styles.leftPad}>
        <Joystick onChange={onLeft} disabled={!controlsEnabled} />
        <Text style={styles.padLabel}>Andar</Text>
      </View>
      <View style={styles.rightPad}>
        <Joystick onChange={onRight} disabled={!controlsEnabled} axes="horizontal" />
        <Text style={styles.padLabel}>Girar</Text>
      </View>

      {/* Comandos */}
      <View style={styles.commands}>
        <Cmd label="Levantar" onPress={() => client.sport('StandUp')} disabled={!controlsEnabled} />
        <Cmd label="Deitar" onPress={() => client.sport('StandDown')} disabled={!controlsEnabled} />
        <Cmd label="Recuperar" onPress={() => client.sport('RecoveryStand')} disabled={!controlsEnabled} />
        <Cmd label="Sentar" onPress={() => client.sport('Sit')} disabled={!controlsEnabled} />
        <Cmd label="Em pé (sentado)" onPress={() => client.sport('RiseSit')} disabled={!controlsEnabled} />
        <Cmd label="Parar" onPress={() => client.stopMove()} disabled={!connected} />
      </View>

      {/* Emergência: sempre habilitado enquanto houver canal */}
      <Pressable style={styles.emergency} onPress={() => client.emergencyDamp()} disabled={!connected}>
        <Text style={styles.emergencyText}>EMERGÊNCIA</Text>
        <Text style={styles.emergencySub}>desativa motores</Text>
      </Pressable>
    </View>
  );
}

function Cmd({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable style={[styles.cmd, disabled && styles.cmdDisabled]} onPress={onPress} disabled={disabled}>
      <Text style={styles.cmdText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  noVideo: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  noVideoText: { color: '#778', fontSize: 16 },
  topBar: {
    position: 'absolute',
    top: 8,
    left: 8,
    right: 8,
    flexDirection: 'row',
    gap: 8,
    flexWrap: 'wrap',
  },
  badge: {
    color: '#fff',
    backgroundColor: 'rgba(0,0,0,0.55)',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    overflow: 'hidden',
    fontSize: 13,
  },
  badgeDanger: { backgroundColor: 'rgba(160,30,30,0.7)' },
  leftPad: { position: 'absolute', left: 28, bottom: 24, alignItems: 'center', gap: 4 },
  rightPad: { position: 'absolute', right: 28, bottom: 24, alignItems: 'center', gap: 4 },
  padLabel: { color: '#fff', opacity: 0.7, fontSize: 12 },
  commands: {
    position: 'absolute',
    bottom: 24,
    alignSelf: 'center',
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
    maxWidth: '38%',
  },
  cmd: { backgroundColor: 'rgba(47,75,216,0.85)', paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10 },
  cmdDisabled: { opacity: 0.35 },
  cmdText: { color: '#fff', fontWeight: '600', fontSize: 13 },
  emergency: {
    position: 'absolute',
    top: 48,
    right: 12,
    backgroundColor: '#c81e1e',
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
    alignItems: 'center',
  },
  emergencyText: { color: '#fff', fontWeight: '800', fontSize: 15 },
  emergencySub: { color: '#ffd6d6', fontSize: 10 },
});
