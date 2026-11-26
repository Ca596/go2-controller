import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import { SafeAreaView, StyleSheet } from 'react-native';
import type { MediaStream } from 'react-native-webrtc';
import { ClientState, ConnectOptions, Go2Client } from './src/go2/Go2Client';
import { ConnectScreen } from './src/ui/ConnectScreen';
import { ControlScreen } from './src/ui/ControlScreen';

export default function App() {
  const client = useRef(new Go2Client()).current;

  const [state, setState] = useState<ClientState>('idle');
  const [detail, setDetail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [battery, setBattery] = useState<number | null>(null);

  useEffect(() => {
    client.setEvents({
      onState: (s, d) => {
        setState(s);
        setDetail(d ?? '');
      },
      onVideoStream: setStream,
      onBattery: setBattery,
    });
    return () => {
      void client.disconnect();
    };
  }, [client]);

  const connect = useCallback(
    async (options: ConnectOptions) => {
      setError(null);
      try {
        await client.connect(options);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [client]
  );

  const disconnect = useCallback(async () => {
    await client.disconnect();
    setBattery(null);
  }, [client]);

  const inSession = state === 'connected';
  const busy = state === 'signaling' || state === 'connecting' || state === 'validating';

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar hidden={inSession} style="light" />
      {inSession ? (
        <ControlScreen
          client={client}
          clientState={state}
          stream={stream}
          battery={battery}
          onDisconnect={disconnect}
        />
      ) : (
        <ConnectScreen busy={busy} statusText={detail} error={error} onConnect={connect} />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0e1220' },
});
