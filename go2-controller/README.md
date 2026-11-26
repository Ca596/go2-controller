# Go2 Controller

App em **React Native (Expo)** para conectar ao **Unitree Go2 EDU** pelo celular Android, sem usar o Bluetooth do app oficial:

- conecta pelo **Wi-Fi do próprio robô (modo AP)** ou pela mesma rede local (**STA-L**);
- mostra o **vídeo** da câmera do robô;
- **joysticks** para andar e girar;
- comandos básicos: levantar, deitar, recuperar, sentar, parar;
- botão de **emergência** (desativa os motores) e limite de velocidade.

> Cliente **não oficial**, independente da Unitree. Veja `NOTICE`.

## Por que isto evita o problema de “não encontra o cachorro”

O app oficial procura o robô por **Bluetooth** e dá timeout. Este app não usa Bluetooth: o celular entra no Wi-Fi do robô e o app fala direto com ele em `192.168.12.1` por WebRTC (o mesmo protocolo que o app oficial usa).

## ⚠️ Segurança — leia antes de testar

- Teste **sempre com o robô em área livre e plana**, no chão, sem pessoas por perto.
- Mantenha o **controle remoto físico à mão**: ele é a parada de emergência principal.
- O botão **EMERGÊNCIA** do app envia `StopMove` + `Damp`: os motores são desativados e o robô deita/cai. Use quando preciso.
- O app limita a velocidade (padrão 0,3 m/s) e envia `StopMove` ao soltar os joysticks, ao ir para segundo plano e ao desconectar. Mesmo assim, comece pelo nível **Lento**.
- **Não foi testado com um robô real** (veja “Status dos testes”). Faça o primeiro teste com o robô apoiado/suspenso ou com muito espaço, e confirme se as direções dos joysticks estão certas antes de acelerar.
- Só **um cliente** conecta por vez: feche o app oficial.

## Requisitos

- Node 20+ e um computador com Android Studio/SDK (para o build) **ou** conta Expo (EAS Build).
- Celular Android com **depuração USB** (para instalar o build de desenvolvimento).
- Go2 EDU com firmware **até 1.1.14** (chave estática). Firmware **1.1.15 ou superior** exige a chave AES-128 do dispositivo, que pode ser informada em *Avançado* (o app não a obtém sozinho).

> O `react-native-webrtc` tem código nativo: **não roda no Expo Go**. É preciso um *development build*.

## Como rodar

```bash
npm install

# Opção A — build local (precisa de Android SDK, JDK 17 e celular com depuração USB)
npx expo run:android

# Opção B — build na nuvem da Expo
npx eas-cli@latest build --profile development --platform android
```

Depois de instalado o build de desenvolvimento, `npx expo start --dev-client` abre o app com recarga rápida.

### Conectando

1. Ligue o robô e aguarde ele terminar de iniciar.
2. No celular, conecte ao **Wi-Fi do robô** (nome parecido com `Go2_…`).
3. **Desligue os dados móveis (4G/5G)**. Se o Android perguntar sobre manter o Wi-Fi sem internet, escolha **manter**.
4. Abra o app, escolha **AP**, marque o aviso e toque em **Conectar**.
5. Com o robô no modo `normal`, use os joysticks. Se o app mostrar outro modo, toque nele para trocar para `normal` (o robô pode se mexer durante a troca).

## Estrutura

```
src/go2/constants.ts    constantes do protocolo, comandos e limites de velocidade
src/go2/crypto.ts       AES-ECB, AES-GCM, RSA PKCS#1 v1.5 e validação (node-forge)
src/go2/signaling.ts    troca de SDP em HTTP (porta 9991 e fallback na 8081)
src/go2/Go2Client.ts    PeerConnection, data channel, heartbeat, vídeo e comandos
src/ui/                 telas de conexão e controle, joystick
src/polyfills.ts        fonte de aleatoriedade segura (expo-crypto)
tests/                  testes da criptografia e da sinalização
```

## Status dos testes

| O que | Estado |
|---|---|
| Tipos (`npm run typecheck`) | ✅ passa |
| Empacotamento Metro/Hermes (Android) | ✅ passa |
| Criptografia e sinalização contra um robô **simulado** (`npm test` com `REF_ENCRYPTION_PY`) | ✅ 9/9 — inclui interoperabilidade com a implementação Python de referência (sem a variável, os 4 testes de interoperabilidade são pulados) |
| Cliente com canal de dados falso: formato dos comandos, limites de velocidade, paradas, validação, bateria (11 testes) | ✅ passa |
| Geração do projeto nativo (`expo prebuild`) | ✅ plugins aplicados (HTTP local liberado, minSdk 24) |
| Build nativo Android | ⚠️ não executado (precisa de Android SDK) |
| Conexão WebRTC, vídeo e comandos com **robô real** | ⚠️ **não testado** |

Pontos que podem precisar de ajuste no primeiro teste real:

- **Versão do `react-native-webrtc`.** A tabela oficial do config plugin só vai até o Expo SDK 56 (`react-native-webrtc` 124.0.7 + plugin 15.0.0). Este projeto usa o SDK 58 com `react-native-webrtc` 155.0.1 e plugin 15.0.2. Se o build nativo falhar, tente essa combinação mais antiga.
- **Direção dos joysticks.** Esquerda: frente/trás e lateral. Direita: giro. Se algum eixo estiver invertido, ajuste os sinais em `src/ui/ControlScreen.tsx` (laço de controle).
- **Áudio.** O app abre uma faixa de áudio `sendrecv` sem microfone, como o driver de referência. Se a negociação falhar, essa é a primeira linha a revisar em `Go2Client.connect`.
- **Candidatos ICE.** O robô não usa *trickle ICE*; o app espera a coleta terminar (até 3 s) antes de enviar a offer.

## Testes

```bash
npm test                     # vetores fixos + cenários de erro/fallback
npm run typecheck

# Testes de interoperabilidade com o robô simulado (opcionais):
git clone https://github.com/legion1581/unitree_webrtc_connect ../ref
pip install pycryptodome cryptography
REF_ENCRYPTION_PY=../ref/unitree_webrtc_connect/encryption.py npm test
```

## Fora do escopo desta versão

- Provisionamento por Bluetooth (configurar o Wi-Fi do robô pelo celular). Em AP não é necessário.
- Modo remoto (STA-T) pela nuvem da Unitree.
- Lidar, áudio, manobras acrobáticas (de propósito).

## Licença e créditos

O protocolo foi portado do projeto MIT [`unitree_webrtc_connect`](https://github.com/legion1581/unitree_webrtc_connect) (Konstantin Severov). Veja `NOTICE`. Os arquivos gerados pelo template do Expo seguem `LICENSE-expo-template`.
