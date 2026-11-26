import { useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { ConnectionMode, ConnectOptions } from '../go2/Go2Client';
import { AP_MODE_IP } from '../go2/constants';

interface Props {
  busy: boolean;
  statusText: string;
  error: string | null;
  onConnect: (options: ConnectOptions) => void;
}

export function ConnectScreen({ busy, statusText, error, onConnect }: Props) {
  const [mode, setMode] = useState<ConnectionMode>('AP');
  const [ip, setIp] = useState('');
  const [aesKey, setAesKey] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);

  const canConnect = acknowledged && !busy && (mode === 'AP' || ip.trim().length > 0);

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.container}>
        <Text style={styles.title}>Go2 Controller</Text>
        <Text style={styles.subtitle}>Cliente não oficial para o Unitree Go2 EDU</Text>

        <View style={styles.card}>
          <Text style={styles.label}>Modo de conexão</Text>
          <View style={styles.row}>
            <Segment label="AP (Wi-Fi do robô)" active={mode === 'AP'} onPress={() => setMode('AP')} />
            <Segment label="STA-L (mesma rede)" active={mode === 'STA'} onPress={() => setMode('STA')} />
          </View>

          {mode === 'AP' ? (
            <Text style={styles.hint}>
              Conecte o celular à rede Wi-Fi do robô (nome parecido com “Go2_…”). O app fala com {AP_MODE_IP}. Não precisa
              de Bluetooth.
            </Text>
          ) : (
            <>
              <Text style={styles.label}>IP do robô na rede</Text>
              <TextInput
                style={styles.input}
                value={ip}
                onChangeText={setIp}
                placeholder="ex.: 192.168.1.50"
                placeholderTextColor="#778"
                keyboardType="numbers-and-punctuation"
                autoCapitalize="none"
                autoCorrect={false}
              />
            </>
          )}

          <Pressable onPress={() => setShowAdvanced((v) => !v)}>
            <Text style={styles.link}>{showAdvanced ? '▾' : '▸'} Avançado (firmware 1.1.15 ou superior)</Text>
          </Pressable>
          {showAdvanced && (
            <>
              <Text style={styles.hint}>
                Firmware mais novo exige a chave AES-128 do dispositivo (32 caracteres hexadecimais). Para firmware até
                1.1.14, deixe em branco.
              </Text>
              <TextInput
                style={styles.input}
                value={aesKey}
                onChangeText={setAesKey}
                placeholder="chave AES (32 hex)"
                placeholderTextColor="#778"
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={32}
              />
            </>
          )}
        </View>

        <View style={styles.card}>
          <Text style={styles.label}>Antes de conectar</Text>
          <Text style={styles.hint}>
            • Feche o app oficial da Unitree: o robô aceita um cliente por vez.{'\n'}• Desligue os dados móveis (4G/5G) para o
            Android não desviar o tráfego do Wi-Fi do robô.{'\n'}• Deixe o robô em área livre e plana, com o controle remoto
            à mão. O controle remoto é a parada de emergência principal.{'\n'}• O botão “Emergência” do app desativa os
            motores e o robô deita.
          </Text>
          <View style={styles.switchRow}>
            <Switch value={acknowledged} onValueChange={setAcknowledged} />
            <Text style={styles.switchLabel}>Li os avisos e a área ao redor está livre</Text>
          </View>
        </View>

        {error && <Text style={styles.error}>{error}</Text>}
        {busy && (
          <View style={styles.row}>
            <ActivityIndicator color="#fff" />
            <Text style={styles.status}>{statusText}</Text>
          </View>
        )}

        <Pressable
          style={[styles.button, !canConnect && styles.buttonDisabled]}
          disabled={!canConnect}
          onPress={() =>
            onConnect({
              mode,
              ip: mode === 'STA' ? ip : undefined,
              aesKeyHex: aesKey.trim() || undefined,
            })
          }
        >
          <Text style={styles.buttonText}>{busy ? 'Conectando…' : 'Conectar'}</Text>
        </Pressable>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function Segment({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable style={[styles.segment, active && styles.segmentActive]} onPress={onPress}>
      <Text style={[styles.segmentText, active && styles.segmentTextActive]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: '#0e1220' },
  container: { padding: 20, gap: 14 },
  title: { color: '#fff', fontSize: 26, fontWeight: '700' },
  subtitle: { color: '#9aa3c0', marginBottom: 4 },
  card: { backgroundColor: '#171c30', borderRadius: 12, padding: 14, gap: 10 },
  label: { color: '#dfe4ff', fontWeight: '600' },
  hint: { color: '#9aa3c0', lineHeight: 20 },
  row: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  input: {
    backgroundColor: '#0e1220',
    color: '#fff',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: '#2a3150',
  },
  link: { color: '#7ea6ff', paddingVertical: 4 },
  segment: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#2a3150',
    alignItems: 'center',
  },
  segmentActive: { backgroundColor: '#2f4bd8', borderColor: '#2f4bd8' },
  segmentText: { color: '#9aa3c0' },
  segmentTextActive: { color: '#fff', fontWeight: '600' },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  switchLabel: { color: '#dfe4ff', flex: 1 },
  error: { color: '#ff8a8a', backgroundColor: '#3a1d24', padding: 12, borderRadius: 8, lineHeight: 20 },
  status: { color: '#dfe4ff' },
  button: { backgroundColor: '#2f4bd8', borderRadius: 10, paddingVertical: 14, alignItems: 'center' },
  buttonDisabled: { backgroundColor: '#2a3150' },
  buttonText: { color: '#fff', fontWeight: '700', fontSize: 16 },
});
