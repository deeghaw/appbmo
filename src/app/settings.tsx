import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React, { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { PALETTE } from '../components/bmo/bmoGeometry';
import { DEFAULT_BMO_SETTINGS } from '../config/defaults';
import { useBmo } from '../context/BmoContext';
import { type GeminiModelInfo, listAvailableGeminiModels } from '../services/geminiApi';
import type { BmoSettings, PersonalityPreset } from '../types/bmo';

const PERSONALITY_OPTIONS: { id: PersonalityPreset; label: string; desc: string }[] = [
  { id: 'bmo_friend', label: 'Amigo BMO', desc: 'Simpático, curioso e brincalhão' },
  { id: 'helpful_assistant', label: 'Assistente', desc: 'Objetivo, prático e organizado' },
  { id: 'curious_explorer', label: 'Explorador', desc: 'Observa tudo e ensina curiosidades' },
  { id: 'custom', label: 'Customizado', desc: 'Usa seu próprio prompt abaixo' },
];

const GEMINI_VOICES: BmoSettings['geminiVoiceName'][] = [
  'Puck',
  'Kore',
  'Aoede',
  'Charon',
  'Fenrir',
];

export default function SettingsScreen() {
  const { apiKey, settings, updateApiKey, updateSettings, clearMessages } = useBmo();

  const [draftKey, setDraftKey] = useState(apiKey);
  const [showKey, setShowKey] = useState(false);
  const [testingKey, setTestingKey] = useState(false);
  const [keyStatusMsg, setKeyStatusMsg] = useState('');
  const [availableModels, setAvailableModels] = useState<GeminiModelInfo[]>([]);
  const [wakeWordsInput, setWakeWordsInput] = useState(settings.wakeWords.join(', '));
  const [saving, setSaving] = useState(false);

  const handleSaveApiKey = async () => {
    setSaving(true);
    try {
      await updateApiKey(draftKey);
      setKeyStatusMsg(
        draftKey.trim()
          ? Platform.OS === 'web'
            ? 'Chave salva na sessão do navegador.'
            : 'Chave salva com criptografia no dispositivo (SecureStore).'
          : 'Chave removida.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleTestAndLoadModels = async () => {
    const targetKey = draftKey.trim() || apiKey.trim();
    if (!targetKey) {
      setKeyStatusMsg('Digite sua API Key do Google AI primeiro.');
      return;
    }
    setTestingKey(true);
    setKeyStatusMsg('');
    try {
      await updateApiKey(targetKey);
      const models = await listAvailableGeminiModels(targetKey);
      const geminiModels = models.filter((m) => m.id.includes('gemini'));
      setAvailableModels(geminiModels);
      setKeyStatusMsg(`Conectado! ${geminiModels.length} modelos Gemini encontrados.`);
    } catch (err) {
      setKeyStatusMsg(err instanceof Error ? err.message : 'Falha ao validar chave.');
    } finally {
      setTestingKey(false);
    }
  };

  const handleWakeWordsBlur = () => {
    const parsed = wakeWordsInput
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length >= 2);
    void updateSettings({
      wakeWords: parsed.length > 0 ? parsed : DEFAULT_BMO_SETTINGS.wakeWords,
    });
  };

  const handleClearMemory = () => {
    if (Platform.OS === 'web') {
      void clearMessages();
      return;
    }
    Alert.alert('Limpar memória', 'Deseja apagar o histórico de conversa do BMO?', [
      { text: 'Cancelar', style: 'cancel' },
      {
        text: 'Limpar',
        style: 'destructive',
        onPress: () => void clearMessages(),
      },
    ]);
  };

  const textModels = availableModels.filter((m) =>
    m.supportedGenerationMethods.includes('generateContent')
  );
  const liveModels = availableModels.filter((m) =>
    m.supportedGenerationMethods.includes('bidiGenerateContent')
  );

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Pressable style={styles.backBtn} onPress={() => router.back()}>
          <Ionicons name="chevron-back" size={20} color={PALETTE.neon} />
          <Text style={styles.backText}>Voltar</Text>
        </Pressable>
        <Text style={styles.headerTitle}>Configurações do BMO</Text>
        <View style={styles.headerSpacer} />
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent}>
        {/* SECTION: GOOGLE AI API KEY */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Ionicons name="key-outline" size={18} color={PALETTE.neon} />
            <Text style={styles.cardTitle}>Chave da API do Google AI (Gemini)</Text>
          </View>
          <Text style={styles.helperText}>
            {Platform.OS === 'web'
              ? 'Na Web a chave fica apenas em sessionStorage (memória da aba). No Android/iOS é criptografada via Keystore/Keychain.'
              : 'Armazenada com criptografia nativa no dispositivo (Expo SecureStore).'}
          </Text>

          <View style={styles.keyRow}>
            <TextInput
              style={styles.inputFlex}
              value={draftKey}
              onChangeText={setDraftKey}
              placeholder="AIza..."
              placeholderTextColor="#547f69"
              secureTextEntry={!showKey}
              autoCapitalize="none"
              autoCorrect={false}
            />
            <Pressable style={styles.eyeBtn} onPress={() => setShowKey((s) => !s)}>
              <Ionicons name={showKey ? 'eye-off-outline' : 'eye-outline'} size={18} color="#d9fceb" />
            </Pressable>
          </View>

          <View style={styles.btnRow}>
            <Pressable style={styles.primaryBtn} onPress={() => void handleSaveApiKey()} disabled={saving}>
              <Text style={styles.primaryBtnText}>{saving ? 'Salvando...' : 'Salvar Chave'}</Text>
            </Pressable>
            <Pressable
              style={styles.secondaryBtn}
              onPress={() => void handleTestAndLoadModels()}
              disabled={testingKey}
            >
              {testingKey ? (
                <ActivityIndicator size="small" color={PALETTE.neon} />
              ) : (
                <Text style={styles.secondaryBtnText}>Testar & Listar Modelos</Text>
              )}
            </Pressable>
          </View>

          {!!keyStatusMsg && <Text style={styles.statusBanner}>{keyStatusMsg}</Text>}

          <Text style={styles.fieldLabel}>Modelo Texto / Visão (REST)</Text>
          <TextInput
            style={styles.input}
            value={settings.textVisionModel}
            onChangeText={(v) => void updateSettings({ textVisionModel: v })}
            autoCapitalize="none"
            autoCorrect={false}
          />
          {textModels.length > 0 && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipScroll}>
              {textModels.slice(0, 10).map((m) => (
                <Pressable
                  key={m.id}
                  style={[
                    styles.chip,
                    settings.textVisionModel === m.id && styles.chipActive,
                  ]}
                  onPress={() => void updateSettings({ textVisionModel: m.id })}
                >
                  <Text
                    style={[
                      styles.chipText,
                      settings.textVisionModel === m.id && styles.chipTextActive,
                    ]}
                  >
                    {m.id}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          )}

          <Text style={styles.fieldLabel}>Modelo Gemini Live (Tempo Real WebSocket)</Text>
          <TextInput
            style={styles.input}
            value={settings.liveModel}
            onChangeText={(v) => void updateSettings({ liveModel: v })}
            autoCapitalize="none"
            autoCorrect={false}
          />
          {liveModels.length > 0 && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipScroll}>
              {liveModels.slice(0, 8).map((m) => (
                <Pressable
                  key={m.id}
                  style={[styles.chip, settings.liveModel === m.id && styles.chipActive]}
                  onPress={() => void updateSettings({ liveModel: m.id })}
                >
                  <Text
                    style={[
                      styles.chipText,
                      settings.liveModel === m.id && styles.chipTextActive,
                    ]}
                  >
                    {m.id}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          )}
        </View>

        {/* SECTION: BEHAVIOR & WAKE WORD */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Ionicons name="happy-outline" size={18} color={PALETTE.neon} />
            <Text style={styles.cardTitle}>Comportamento & Wake Word</Text>
          </View>

          <Text style={styles.fieldLabel}>Palavras de ativação (separadas por vírgula)</Text>
          <TextInput
            style={styles.input}
            value={wakeWordsInput}
            onChangeText={setWakeWordsInput}
            onBlur={handleWakeWordsBlur}
            placeholder="BMO, Bimo, Beemo"
            placeholderTextColor="#547f69"
          />

          <Text style={styles.fieldLabel}>Personalidade</Text>
          <View style={styles.gridOptions}>
            {PERSONALITY_OPTIONS.map((opt) => (
              <Pressable
                key={opt.id}
                style={[
                  styles.optionCard,
                  settings.personality === opt.id && styles.optionCardActive,
                ]}
                onPress={() => void updateSettings({ personality: opt.id })}
              >
                <Text
                  style={[
                    styles.optionTitle,
                    settings.personality === opt.id && styles.optionTitleActive,
                  ]}
                >
                  {opt.label}
                </Text>
                <Text style={styles.optionDesc}>{opt.desc}</Text>
              </Pressable>
            ))}
          </View>

          {settings.personality === 'custom' && (
            <>
              <Text style={styles.fieldLabel}>Prompt de Sistema Personalizado</Text>
              <TextInput
                style={[styles.input, styles.multiline]}
                value={settings.customSystemPrompt}
                onChangeText={(v) => void updateSettings({ customSystemPrompt: v })}
                multiline
                placeholder="Descreva como o BMO deve agir..."
                placeholderTextColor="#547f69"
              />
            </>
          )}

          <Text style={styles.fieldLabel}>Idioma</Text>
          <View style={styles.chipRow}>
            {(['pt-BR', 'en-US', 'es-ES'] as const).map((lang) => (
              <Pressable
                key={lang}
                style={[styles.chip, settings.language === lang && styles.chipActive]}
                onPress={() => void updateSettings({ language: lang })}
              >
                <Text
                  style={[styles.chipText, settings.language === lang && styles.chipTextActive]}
                >
                  {lang}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>

        {/* SECTION: VOICE & TTS */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Ionicons name="volume-high-outline" size={18} color={PALETTE.neon} />
            <Text style={styles.cardTitle}>Voz, Transcrição & TTS</Text>
          </View>

          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Fala por Voz (TTS)</Text>
            <Switch
              value={settings.ttsEnabled}
              onValueChange={(v) => void updateSettings({ ttsEnabled: v })}
              trackColor={{ false: '#1b3d2c', true: PALETTE.neon }}
              thumbColor="#05150c"
            />
          </View>

          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>
              Detectar Wake Word (&ldquo;BMO&rdquo;/&ldquo;Bimo&rdquo;)
            </Text>
            <Switch
              value={settings.wakeWordEnabled}
              onValueChange={(v) => void updateSettings({ wakeWordEnabled: v })}
              trackColor={{ false: '#1b3d2c', true: PALETTE.neon }}
              thumbColor="#05150c"
            />
          </View>

          <Text style={styles.fieldLabel}>Voz Gemini Live</Text>
          <View style={styles.chipRow}>
            {GEMINI_VOICES.map((voice) => (
              <Pressable
                key={voice}
                style={[styles.chip, settings.geminiVoiceName === voice && styles.chipActive]}
                onPress={() => void updateSettings({ geminiVoiceName: voice })}
              >
                <Text
                  style={[
                    styles.chipText,
                    settings.geminiVoiceName === voice && styles.chipTextActive,
                  ]}
                >
                  {voice}
                </Text>
              </Pressable>
            ))}
          </View>

          <View style={styles.stepperRow}>
            <Text style={styles.switchLabel}>Tom do TTS (Pitch): {settings.ttsPitch.toFixed(2)}</Text>
            <View style={styles.stepperBtns}>
              <Pressable
                style={styles.stepBtn}
                onPress={() =>
                  void updateSettings({
                    ttsPitch: Math.max(0.7, Number((settings.ttsPitch - 0.05).toFixed(2))),
                  })
                }
              >
                <Text style={styles.stepBtnText}>-</Text>
              </Pressable>
              <Pressable
                style={styles.stepBtn}
                onPress={() =>
                  void updateSettings({
                    ttsPitch: Math.min(1.6, Number((settings.ttsPitch + 0.05).toFixed(2))),
                  })
                }
              >
                <Text style={styles.stepBtnText}>+</Text>
              </Pressable>
            </View>
          </View>

          <View style={styles.stepperRow}>
            <Text style={styles.switchLabel}>Velocidade TTS: {settings.ttsRate.toFixed(2)}x</Text>
            <View style={styles.stepperBtns}>
              <Pressable
                style={styles.stepBtn}
                onPress={() =>
                  void updateSettings({
                    ttsRate: Math.max(0.7, Number((settings.ttsRate - 0.05).toFixed(2))),
                  })
                }
              >
                <Text style={styles.stepBtnText}>-</Text>
              </Pressable>
              <Pressable
                style={styles.stepBtn}
                onPress={() =>
                  void updateSettings({
                    ttsRate: Math.min(1.5, Number((settings.ttsRate + 0.05).toFixed(2))),
                  })
                }
              >
                <Text style={styles.stepBtnText}>+</Text>
              </Pressable>
            </View>
          </View>
        </View>

        {/* SECTION: CAMERA & BROWSER INTEGRATIONS */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Ionicons name="eye-outline" size={18} color={PALETTE.neon} />
            <Text style={styles.cardTitle}>Visão & Navegador Interno</Text>
          </View>

          <Text style={styles.fieldLabel}>Câmera Padrão</Text>
          <View style={styles.chipRow}>
            {(['back', 'front'] as const).map((face) => (
              <Pressable
                key={face}
                style={[styles.chip, settings.defaultCameraFacing === face && styles.chipActive]}
                onPress={() => void updateSettings({ defaultCameraFacing: face })}
              >
                <Text
                  style={[
                    styles.chipText,
                    settings.defaultCameraFacing === face && styles.chipTextActive,
                  ]}
                >
                  {face === 'back' ? 'Traseira' : 'Frontal'}
                </Text>
              </Pressable>
            ))}
          </View>

          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Comentários automáticos na câmera</Text>
            <Switch
              value={settings.cameraAutoComment}
              onValueChange={(v) => void updateSettings({ cameraAutoComment: v })}
              trackColor={{ false: '#1b3d2c', true: PALETTE.neon }}
              thumbColor="#05150c"
            />
          </View>

          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Navegador Interno habilitado</Text>
            <Switch
              value={settings.browserEnabled}
              onValueChange={(v) => void updateSettings({ browserEnabled: v })}
              trackColor={{ false: '#1b3d2c', true: PALETTE.neon }}
              thumbColor="#05150c"
            />
          </View>

          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Agente autônomo no navegador</Text>
            <Switch
              value={settings.browserAutonomousMode}
              onValueChange={(v) => void updateSettings({ browserAutonomousMode: v })}
              trackColor={{ false: '#1b3d2c', true: PALETTE.neon }}
              thumbColor="#05150c"
            />
          </View>

          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Confirmar ações sensíveis (compras/excluir)</Text>
            <Switch
              value={settings.requireConfirmSensitiveActions}
              onValueChange={(v) =>
                void updateSettings({ requireConfirmSensitiveActions: v })
              }
              trackColor={{ false: '#1b3d2c', true: PALETTE.neon }}
              thumbColor="#05150c"
            />
          </View>

          <Text style={styles.fieldLabel}>Página Inicial do Navegador</Text>
          <TextInput
            style={styles.input}
            value={settings.browserHomeUrl}
            onChangeText={(v) => void updateSettings({ browserHomeUrl: v })}
            autoCapitalize="none"
            autoCorrect={false}
          />
        </View>

        {/* SECTION: EXTRA INTEGRATIONS */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Ionicons name="git-network-outline" size={18} color={PALETTE.neon} />
            <Text style={styles.cardTitle}>Integrações Externas</Text>
          </View>

          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Ponte WebSocket Overlay (Chatube)</Text>
            <Switch
              value={settings.externalWsEnabled}
              onValueChange={(v) => void updateSettings({ externalWsEnabled: v })}
              trackColor={{ false: '#1b3d2c', true: PALETTE.neon }}
              thumbColor="#05150c"
            />
          </View>

          {settings.externalWsEnabled && (
            <TextInput
              style={styles.input}
              value={settings.externalWsUrl}
              onChangeText={(v) => void updateSettings({ externalWsUrl: v })}
              placeholder="ws://192.168.0.10:8080"
              placeholderTextColor="#547f69"
              autoCapitalize="none"
              autoCorrect={false}
            />
          )}

          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Webhook de Automação (Ferramenta IA)</Text>
            <Switch
              value={settings.webhookEnabled}
              onValueChange={(v) => void updateSettings({ webhookEnabled: v })}
              trackColor={{ false: '#1b3d2c', true: PALETTE.neon }}
              thumbColor="#05150c"
            />
          </View>

          {settings.webhookEnabled && (
            <TextInput
              style={styles.input}
              value={settings.webhookUrl}
              onChangeText={(v) => void updateSettings({ webhookUrl: v })}
              placeholder="https://seu-endpoint.local/webhook"
              placeholderTextColor="#547f69"
              autoCapitalize="none"
              autoCorrect={false}
            />
          )}

          <Pressable style={styles.dangerBtn} onPress={handleClearMemory}>
            <Ionicons name="trash-outline" size={16} color="#ff9e9e" />
            <Text style={styles.dangerBtnText}>Limpar Memória de Conversa</Text>
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#040d09',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 12,
    backgroundColor: '#081a12',
    borderBottomWidth: 1,
    borderBottomColor: '#153b29',
  },
  backBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  backText: {
    color: PALETTE.neon,
    fontSize: 14,
    fontWeight: '700',
  },
  headerTitle: {
    color: '#ebfff4',
    fontSize: 16,
    fontWeight: '800',
  },
  headerSpacer: {
    width: 60,
  },
  scrollContent: {
    padding: 14,
    gap: 14,
    paddingBottom: 40,
  },
  card: {
    backgroundColor: '#081a12',
    borderWidth: 1,
    borderColor: '#184430',
    borderRadius: 16,
    padding: 14,
    gap: 10,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  cardTitle: {
    color: PALETTE.neon,
    fontSize: 15,
    fontWeight: '800',
  },
  helperText: {
    color: '#8cc9ab',
    fontSize: 12,
    lineHeight: 17,
  },
  fieldLabel: {
    color: '#b7ebd0',
    fontSize: 12,
    fontWeight: '700',
    marginTop: 4,
  },
  keyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  inputFlex: {
    flex: 1,
    height: 42,
    backgroundColor: '#040e09',
    borderWidth: 1,
    borderColor: '#1e543b',
    borderRadius: 10,
    paddingHorizontal: 12,
    color: '#ebfff4',
    fontSize: 13,
  },
  input: {
    height: 42,
    backgroundColor: '#040e09',
    borderWidth: 1,
    borderColor: '#1e543b',
    borderRadius: 10,
    paddingHorizontal: 12,
    color: '#ebfff4',
    fontSize: 13,
  },
  multiline: {
    height: 92,
    textAlignVertical: 'top',
    paddingTop: 10,
  },
  eyeBtn: {
    width: 42,
    height: 42,
    borderRadius: 10,
    backgroundColor: '#0f2d1f',
    borderWidth: 1,
    borderColor: '#1e543b',
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnRow: {
    flexDirection: 'row',
    gap: 8,
  },
  primaryBtn: {
    flex: 1,
    height: 40,
    borderRadius: 10,
    backgroundColor: PALETTE.neon,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: {
    color: '#06150f',
    fontWeight: '800',
    fontSize: 13,
  },
  secondaryBtn: {
    flex: 1.2,
    height: 40,
    borderRadius: 10,
    backgroundColor: '#0e2c1e',
    borderWidth: 1,
    borderColor: PALETTE.neon,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: {
    color: PALETTE.neon,
    fontWeight: '700',
    fontSize: 12,
  },
  statusBanner: {
    color: '#c9ffe3',
    backgroundColor: '#0e2d1f',
    padding: 8,
    borderRadius: 8,
    fontSize: 12,
  },
  chipScroll: {
    flexGrow: 0,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: '#0c261a',
    borderWidth: 1,
    borderColor: '#1f543b',
    marginRight: 6,
  },
  chipActive: {
    backgroundColor: PALETTE.neon,
    borderColor: PALETTE.neon,
  },
  chipText: {
    color: '#bdecd4',
    fontSize: 12,
    fontWeight: '700',
  },
  chipTextActive: {
    color: '#05150c',
  },
  gridOptions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  optionCard: {
    width: '48%',
    backgroundColor: '#0a2117',
    borderWidth: 1,
    borderColor: '#1c4d36',
    borderRadius: 12,
    padding: 10,
  },
  optionCardActive: {
    borderColor: PALETTE.neon,
    backgroundColor: '#113726',
  },
  optionTitle: {
    color: '#e5fff2',
    fontSize: 13,
    fontWeight: '800',
    marginBottom: 2,
  },
  optionTitleActive: {
    color: PALETTE.neon,
  },
  optionDesc: {
    color: '#8bc4a7',
    fontSize: 11,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  switchLabel: {
    color: '#dffef0',
    fontSize: 13,
    flex: 1,
    paddingRight: 10,
  },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  stepperBtns: {
    flexDirection: 'row',
    gap: 8,
  },
  stepBtn: {
    width: 34,
    height: 30,
    borderRadius: 8,
    backgroundColor: '#0f2d1f',
    borderWidth: 1,
    borderColor: PALETTE.neon,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepBtnText: {
    color: PALETTE.neon,
    fontSize: 16,
    fontWeight: '800',
  },
  dangerBtn: {
    marginTop: 6,
    height: 40,
    borderRadius: 10,
    backgroundColor: '#291111',
    borderWidth: 1,
    borderColor: '#7a2b2b',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  dangerBtnText: {
    color: '#ffb0b0',
    fontWeight: '700',
    fontSize: 13,
  },
});
