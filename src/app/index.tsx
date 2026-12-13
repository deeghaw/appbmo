import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { BmoAvatar } from '../components/bmo/BmoAvatar';
import { PALETTE } from '../components/bmo/bmoGeometry';
import {
  InternalBrowserPanel,
  type InternalBrowserHandle,
} from '../components/browser/InternalBrowserPanel';
import {
  CameraVisionPanel,
  type CameraVisionHandle,
} from '../components/vision/CameraVisionPanel';
import { useBmo } from '../context/BmoContext';
import { useBmoVoice } from '../hooks/useBmoVoice';
import type { ChatMessage } from '../types/bmo';

export default function MainBmoScreen() {
  const { width, height } = useWindowDimensions();
  const {
    apiKey,
    settings,
    messages,
    mood,
    speaking,
    mouthLevel,
    busy,
    agentStatusText,
    liveConnected,
    cameraVisible,
    browserVisible,
    setCameraVisible,
    setBrowserVisible,
    setMood,
    registerCameraHandle,
    registerBrowserHandle,
    updateSettings,
    addSystemNotice,
    sendUserMessage,
    analyzeCameraScene,
    analyzeBrowserScreen,
    stopSpeaking,
    speakQuickAck,
    toggleGeminiLive,
    sendLiveAudioPcm,
  } = useBmo();

  const [inputText, setInputText] = useState('');
  const [chatExpanded, setChatExpanded] = useState(false);
  const [cameraExpanded, setCameraExpanded] = useState(false);

  const cameraPanelRef = useRef<CameraVisionHandle | null>(null);
  const browserPanelRef = useRef<InternalBrowserHandle | null>(null);
  const chatListRef = useRef<FlatList<ChatMessage> | null>(null);

  useEffect(() => {
    registerCameraHandle(cameraVisible ? cameraPanelRef.current : null);
  }, [cameraVisible, registerCameraHandle]);

  useEffect(() => {
    registerBrowserHandle(browserVisible ? browserPanelRef.current : null);
  }, [browserVisible, registerBrowserHandle]);

  const handleSpeechCommand = useCallback(
    (transcript: string) => {
      void sendUserMessage(transcript, { source: 'voice' });
    },
    [sendUserMessage]
  );

  const handleWakeWordHeard = useCallback(() => {
    stopSpeaking();
    setMood('listening');
    speakQuickAck('Oi!');
  }, [setMood, speakQuickAck, stopSpeaking]);

  const handleVoiceError = useCallback(
    (msg: string) => {
      addSystemNotice(msg);
    },
    [addSystemNotice]
  );

  const voice = useBmoVoice({
    apiKey,
    settings,
    liveAudioActive: liveConnected,
    onSpeechCommand: handleSpeechCommand,
    onWakeWordHeard: handleWakeWordHeard,
    onLivePcmChunk: sendLiveAudioPcm,
    onError: handleVoiceError,
  });

  const effectiveMood = useMemo(() => {
    if (speaking) return 'speaking';
    if (busy) return browserVisible ? 'browsing' : 'thinking';
    if (voice.voiceState === 'recording' || voice.voiceState === 'active') return 'listening';
    if (cameraVisible) return 'vision';
    return mood;
  }, [browserVisible, busy, cameraVisible, mood, speaking, voice.voiceState]);

  const statusBadge = useMemo(() => {
    if (!apiKey) return { text: 'Sem API Key', color: '#ffae42' };
    if (busy) return { text: agentStatusText || 'Pensando...', color: PALETTE.neon };
    if (speaking) return { text: 'Falando', color: PALETTE.neon };
    if (liveConnected) return { text: 'Gemini Live', color: '#43f293' };
    if (voice.voiceState === 'recording') return { text: 'Gravando voz', color: '#ff6666' };
    if (voice.voiceState === 'active') return { text: 'BMO Ouvindo!', color: PALETTE.neon };
    if (voice.voiceState === 'wakeword') return { text: 'Chame "Bimo"', color: '#7ef7b4' };
    return { text: 'Pronto', color: '#7ef7b4' };
  }, [agentStatusText, apiKey, busy, liveConnected, speaking, voice.voiceState]);

  const lastBmoMessage = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'bmo') return messages[i];
    }
    return null;
  }, [messages]);

  const avatarSize = useMemo(() => {
    if (browserVisible) return 86;
    if (chatExpanded || cameraExpanded) return Math.min(180, Math.round(width * 0.42));
    return Math.min(275, Math.round(Math.min(width * 0.64, height * 0.36)));
  }, [browserVisible, cameraExpanded, chatExpanded, height, width]);

  const handleSendText = () => {
    const trimmed = inputText.trim();
    if (!trimmed) return;
    setInputText('');
    void sendUserMessage(trimmed, { source: 'text' });
  };

  const handleQuickVision = async () => {
    if (!cameraVisible) {
      setCameraVisible(true);
      return;
    }
    await analyzeCameraScene();
  };

  useEffect(() => {
    if (chatExpanded && messages.length > 0) {
      setTimeout(() => chatListRef.current?.scrollToEnd({ animated: true }), 100);
    }
  }, [chatExpanded, messages.length]);

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      {/* TOP MENU BAR */}
      <View style={styles.topBar}>
        <View style={styles.brandGroup}>
          <View style={[styles.statusDot, { backgroundColor: statusBadge.color }]} />
          <View>
            <Text style={styles.brandTitle}>BMO</Text>
            <Text style={styles.statusText} numberOfLines={1}>
              {statusBadge.text}
            </Text>
          </View>
        </View>

        <View style={styles.menuActions}>
          <Pressable
            style={[styles.menuBtn, voice.continuousListening && styles.menuBtnActive]}
            onPress={() => void voice.toggleContinuousListening()}
            accessibilityLabel="Escuta contínua por nome BMO"
          >
            <Ionicons
              name={voice.continuousListening ? 'ear' : 'ear-outline'}
              size={18}
              color={voice.continuousListening ? '#05150c' : '#d9fceb'}
            />
          </Pressable>

          <Pressable
            style={[styles.menuBtn, liveConnected && styles.menuBtnActive]}
            onPress={toggleGeminiLive}
            accessibilityLabel="Alternar Gemini Live em tempo real"
          >
            <Ionicons
              name="radio-outline"
              size={18}
              color={liveConnected ? '#05150c' : '#d9fceb'}
            />
          </Pressable>

          <Pressable
            style={[styles.menuBtn, cameraVisible && styles.menuBtnActive]}
            onPress={() => setCameraVisible((v) => !v)}
            accessibilityLabel="Alternar câmera"
          >
            <Ionicons
              name={cameraVisible ? 'videocam' : 'videocam-outline'}
              size={18}
              color={cameraVisible ? '#05150c' : '#d9fceb'}
            />
          </Pressable>

          <Pressable
            style={[styles.menuBtn, browserVisible && styles.menuBtnActive]}
            onPress={() => setBrowserVisible((v) => !v)}
            accessibilityLabel="Alternar navegador interno"
          >
            <Ionicons
              name={browserVisible ? 'globe' : 'globe-outline'}
              size={18}
              color={browserVisible ? '#05150c' : '#d9fceb'}
            />
          </Pressable>

          <Pressable
            style={styles.menuBtn}
            onPress={() => router.push('/settings')}
            accessibilityLabel="Abrir configurações"
          >
            <Ionicons name="settings-outline" size={18} color={PALETTE.neon} />
          </Pressable>
        </View>
      </View>

      <KeyboardAvoidingView
        style={styles.body}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 8 : 0}
      >
        {/* MAIN WORKSPACE: AVATAR + OPTIONAL CAMERA / BROWSER */}
        <View style={styles.stage}>
          {browserVisible ? (
            <View style={styles.browserStage}>
              <View style={styles.browserMiniHeader}>
                <BmoAvatar
                  speaking={speaking}
                  mouthLevel={mouthLevel}
                  mood={effectiveMood}
                  size={avatarSize}
                  onPress={() => setBrowserVisible(false)}
                />
                <View style={styles.miniBubble}>
                  <Text style={styles.miniBubbleText} numberOfLines={3}>
                    {voice.liveTranscript
                      ? `🎙️ ${voice.liveTranscript}`
                      : lastBmoMessage?.text || 'Navegando com você!'}
                  </Text>
                </View>
              </View>

              <InternalBrowserPanel
                ref={browserPanelRef}
                visible={browserVisible}
                homeUrl={settings.browserHomeUrl}
                agentBusy={busy}
                agentStatusText={agentStatusText}
                onAnalyzeScreen={(snap) => void analyzeBrowserScreen(snap)}
                onClose={() => setBrowserVisible(false)}
              />
            </View>
          ) : (
            <View style={styles.avatarStage}>
              {cameraVisible && cameraExpanded && (
                <View style={styles.cameraExpandedWrap}>
                  <CameraVisionPanel
                    ref={cameraPanelRef}
                    visible={cameraVisible}
                    defaultFacing={settings.defaultCameraFacing}
                    autoComment={settings.cameraAutoComment}
                    expanded
                    onToggleExpand={() => setCameraExpanded(false)}
                    onToggleAutoComment={() =>
                      void updateSettings({ cameraAutoComment: !settings.cameraAutoComment })
                    }
                    onCaptureAndAsk={(b64) => void analyzeCameraScene(undefined, b64)}
                    onClose={() => setCameraVisible(false)}
                  />
                </View>
              )}

              <View style={styles.avatarCenterRow}>
                <BmoAvatar
                  speaking={speaking}
                  mouthLevel={mouthLevel}
                  mood={effectiveMood}
                  size={avatarSize}
                  onPress={() => {
                    if (speaking) {
                      stopSpeaking();
                    } else {
                      setMood((prev) => (prev === 'happy' ? 'idle' : 'happy'));
                    }
                  }}
                />

                {cameraVisible && !cameraExpanded && (
                  <View style={styles.cameraPipWrap}>
                    <CameraVisionPanel
                      ref={cameraPanelRef}
                      visible={cameraVisible}
                      defaultFacing={settings.defaultCameraFacing}
                      autoComment={settings.cameraAutoComment}
                      expanded={false}
                      onToggleExpand={() => setCameraExpanded(true)}
                      onToggleAutoComment={() =>
                        void updateSettings({ cameraAutoComment: !settings.cameraAutoComment })
                      }
                      onCaptureAndAsk={(b64) => void analyzeCameraScene(undefined, b64)}
                      onClose={() => setCameraVisible(false)}
                    />
                  </View>
                )}
              </View>

              {/* Live speech / transcript bubble */}
              <Pressable
                style={styles.speechCard}
                onPress={() => setChatExpanded((prev) => !prev)}
              >
                <View style={styles.speechCardHeader}>
                  <Text style={styles.speechSender}>
                    {voice.liveTranscript ? 'VOCÊ (OUVINDO...)' : 'BMO'}
                  </Text>
                  <View style={styles.chatToggleHint}>
                    <Text style={styles.chatToggleHintText}>
                      {chatExpanded ? 'Ocultar chat' : `Histórico (${messages.length})`}
                    </Text>
                    <Ionicons
                      name={chatExpanded ? 'chevron-down' : 'chevron-up'}
                      size={14}
                      color={PALETTE.neon}
                    />
                  </View>
                </View>
                <Text style={styles.speechText} numberOfLines={chatExpanded ? 2 : 4}>
                  {voice.liveTranscript || lastBmoMessage?.text || 'Olá! Chame por BMO ou digite abaixo.'}
                </Text>
              </Pressable>
            </View>
          )}

          {/* EXPANDABLE CHAT STREAM */}
          {chatExpanded && !browserVisible && (
            <View style={styles.chatDrawer}>
              <FlatList
                ref={chatListRef}
                data={messages}
                keyExtractor={(item) => item.id}
                contentContainerStyle={styles.chatListContent}
                renderItem={({ item }) => (
                  <View
                    style={[
                      styles.msgBubble,
                      item.role === 'user'
                        ? styles.msgUser
                        : item.role === 'system'
                          ? styles.msgSystem
                          : styles.msgBmo,
                    ]}
                  >
                    <Text style={styles.msgRole}>
                      {item.role === 'user' ? 'Você' : item.role === 'system' ? 'Sistema' : 'BMO'}
                      {item.toolSummary ? ` • ${item.toolSummary}` : ''}
                    </Text>
                    <Text style={styles.msgText}>{item.text}</Text>
                  </View>
                )}
              />
            </View>
          )}
        </View>

        {/* BOTTOM CHAT BAR */}
        <View style={styles.chatBar}>
          <Pressable
            style={styles.chatSideBtn}
            onPress={() => void handleQuickVision()}
            accessibilityLabel="Olhar pela câmera"
          >
            <Ionicons
              name={cameraVisible ? 'camera' : 'camera-outline'}
              size={20}
              color={PALETTE.neon}
            />
          </Pressable>

          <TextInput
            style={styles.chatInput}
            value={inputText}
            onChangeText={setInputText}
            placeholder={
              voice.continuousListening
                ? 'Diga "Bimo..." ou escreva aqui'
                : 'Fale ou peça uma tarefa ao BMO...'
            }
            placeholderTextColor="#5a8c73"
            onSubmitEditing={handleSendText}
            returnKeyType="send"
            multiline={false}
          />

          {speaking ? (
            <Pressable
              style={[styles.chatActionBtn, styles.stopBtn]}
              onPress={stopSpeaking}
              accessibilityLabel="Parar fala do BMO"
            >
              <Ionicons name="stop" size={18} color="#fff" />
            </Pressable>
          ) : (
            <Pressable
              style={[
                styles.chatActionBtn,
                voice.voiceState === 'recording' && styles.recordingBtn,
              ]}
              onPress={() => {
                if (voice.voiceState === 'recording') {
                  void voice.stopPushToTalk();
                } else {
                  void voice.startPushToTalk();
                }
              }}
              accessibilityLabel="Falar agora"
            >
              <Ionicons
                name={voice.voiceState === 'recording' ? 'mic' : 'mic-outline'}
                size={20}
                color={voice.voiceState === 'recording' ? '#fff' : PALETTE.neon}
              />
            </Pressable>
          )}

          <Pressable
            style={[styles.sendBtn, (!inputText.trim() || busy) && styles.sendBtnDisabled]}
            onPress={handleSendText}
            disabled={!inputText.trim() || busy}
            accessibilityLabel="Enviar mensagem"
          >
            <Ionicons name="send" size={18} color="#06150f" />
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#040d09',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: '#081a12',
    borderBottomWidth: 1,
    borderBottomColor: '#153b29',
  },
  brandGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  statusDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  brandTitle: {
    color: PALETTE.neon,
    fontSize: 16,
    fontWeight: '900',
    letterSpacing: 1,
  },
  statusText: {
    color: '#9ee8c4',
    fontSize: 11,
    maxWidth: 130,
  },
  menuActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  menuBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: '#0e291d',
    borderWidth: 1,
    borderColor: '#1d523a',
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuBtnActive: {
    backgroundColor: PALETTE.neon,
    borderColor: PALETTE.neon,
  },
  body: {
    flex: 1,
  },
  stage: {
    flex: 1,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 6,
  },
  avatarStage: {
    flex: 1,
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  avatarCenterRow: {
    flex: 1,
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  cameraExpandedWrap: {
    width: '100%',
    marginBottom: 8,
  },
  cameraPipWrap: {
    alignSelf: 'center',
  },
  speechCard: {
    width: '100%',
    backgroundColor: '#081d14',
    borderWidth: 1,
    borderColor: '#1c4f38',
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginTop: 8,
  },
  speechCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  speechSender: {
    color: PALETTE.neon,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  chatToggleHint: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  chatToggleHintText: {
    color: '#88d8b0',
    fontSize: 11,
    fontWeight: '600',
  },
  speechText: {
    color: '#e8fff3',
    fontSize: 14,
    lineHeight: 20,
  },
  chatDrawer: {
    height: 190,
    marginTop: 8,
    backgroundColor: '#06140e',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#163d2b',
    overflow: 'hidden',
  },
  chatListContent: {
    padding: 10,
    gap: 8,
  },
  msgBubble: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    maxWidth: '92%',
  },
  msgUser: {
    alignSelf: 'flex-end',
    backgroundColor: '#113a28',
    borderWidth: 1,
    borderColor: '#256f4e',
  },
  msgBmo: {
    alignSelf: 'flex-start',
    backgroundColor: '#0b251a',
    borderWidth: 1,
    borderColor: '#1b5039',
  },
  msgSystem: {
    alignSelf: 'center',
    backgroundColor: '#1f1c0d',
    borderWidth: 1,
    borderColor: '#5c4e18',
  },
  msgRole: {
    color: PALETTE.neon,
    fontSize: 10,
    fontWeight: '700',
    marginBottom: 2,
  },
  msgText: {
    color: '#ebfff4',
    fontSize: 13,
    lineHeight: 18,
  },
  browserStage: {
    flex: 1,
    gap: 8,
  },
  browserMiniHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  miniBubble: {
    flex: 1,
    backgroundColor: '#091f15',
    borderWidth: 1,
    borderColor: '#1d523a',
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  miniBubbleText: {
    color: '#d9fceb',
    fontSize: 12,
    lineHeight: 17,
  },
  chatBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    backgroundColor: '#081a12',
    borderTopWidth: 1,
    borderTopColor: '#153b29',
  },
  chatSideBtn: {
    width: 38,
    height: 38,
    borderRadius: 11,
    backgroundColor: '#0e291d',
    borderWidth: 1,
    borderColor: '#1d523a',
    alignItems: 'center',
    justifyContent: 'center',
  },
  chatInput: {
    flex: 1,
    height: 40,
    backgroundColor: '#05110c',
    borderWidth: 1,
    borderColor: '#1b4a34',
    borderRadius: 12,
    paddingHorizontal: 12,
    color: '#ebfff4',
    fontSize: 14,
  },
  chatActionBtn: {
    width: 38,
    height: 38,
    borderRadius: 11,
    backgroundColor: '#0e291d',
    borderWidth: 1,
    borderColor: '#1d523a',
    alignItems: 'center',
    justifyContent: 'center',
  },
  recordingBtn: {
    backgroundColor: '#d93636',
    borderColor: '#ff6b6b',
  },
  stopBtn: {
    backgroundColor: '#d93636',
    borderColor: '#ff6b6b',
  },
  sendBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: PALETTE.neon,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendBtnDisabled: {
    opacity: 0.45,
  },
});
