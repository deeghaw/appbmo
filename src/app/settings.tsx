import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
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
import { useBmo } from '../context/BmoContext';
import { type GeminiModelInfo, listAvailableGeminiModels } from '../services/geminiApi';
import type { PersonalityPreset, VaultCredentialSummary } from '../types/bmo';

const PERSONALITY_OPTIONS: { id: PersonalityPreset; label: string; desc: string }[] = [
  { id: 'bmo_friend', label: 'Amigo BMO', desc: 'Simpático, curioso e brincalhão' },
  { id: 'helpful_assistant', label: 'Assistente', desc: 'Objetivo, prático e organizado' },
  { id: 'curious_explorer', label: 'Explorador', desc: 'Observa tudo e ensina curiosidades' },
  { id: 'custom', label: 'Customizado', desc: 'Usa seu próprio prompt abaixo' },
];

function modelPriority(modelId: string): number {
  const id = modelId.toLowerCase();
  if (id.includes('flash-lite')) return 0;
  if (id.includes('flash') || id.includes('hydrogen')) return 1;
  if (id.includes('pro') || id.includes('neon') || id.includes('carbon')) return 3;
  return 2;
}

function modelGuidance(modelId: string): string {
  const id = modelId.toLowerCase();
  if (id.includes('flash-lite')) {
    return 'Leve e rápido; costuma ser uma boa primeira tentativa para tarefas comuns.';
  }
  if (id.includes('flash') || id.includes('hydrogen')) {
    return 'Rápido e equilibrado para conversa, visão e uso geral.';
  }
  if (id.includes('pro') || id.includes('neon') || id.includes('carbon')) {
    return 'Focado em raciocínio mais profundo; pode ter limites menores ou exigir plano pago.';
  }
  return 'Consulte a descrição do Google e os limites ativos da sua conta.';
}

function modelDescription(model: GeminiModelInfo | undefined, modelId: string): string {
  return model?.description?.trim() || modelGuidance(modelId);
}

export default function SettingsScreen() {
  const {
    apiKey,
    settings,
    updateApiKey,
    updateSettings,
    clearMessages,
    listSavedCredentials,
    saveVaultCredential,
    deleteVaultCredential,
  } = useBmo();

  const [draftKey, setDraftKey] = useState(apiKey);
  const [showKey, setShowKey] = useState(false);
  const [testingKey, setTestingKey] = useState(false);
  const [keyStatusMsg, setKeyStatusMsg] = useState('');
  const [availableModels, setAvailableModels] = useState<GeminiModelInfo[]>([]);
  const [showTextModelCatalog, setShowTextModelCatalog] = useState(false);
  const [showLiveModelCatalog, setShowLiveModelCatalog] = useState(false);
  const [saving, setSaving] = useState(false);

  const [vaultItems, setVaultItems] = useState<VaultCredentialSummary[]>([]);
  const [vaultLoading, setVaultLoading] = useState(true);
  const [vaultBusy, setVaultBusy] = useState(false);
  const [vaultMsg, setVaultMsg] = useState('');
  const [newSite, setNewSite] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [newUsername, setNewUsername] = useState('');
  const [newSecret, setNewSecret] = useState('');
  const [showVaultSecret, setShowVaultSecret] = useState(false);

  const refreshVault = useCallback(async () => {
    setVaultLoading(true);
    try {
      setVaultItems(await listSavedCredentials());
    } catch {
      setVaultMsg('Não foi possível ler o cofre neste dispositivo.');
    } finally {
      setVaultLoading(false);
    }
  }, [listSavedCredentials]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const items = await listSavedCredentials();
        if (!cancelled) setVaultItems(items);
      } catch {
        if (!cancelled) setVaultMsg('Não foi possível ler o cofre neste dispositivo.');
      } finally {
        if (!cancelled) setVaultLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [listSavedCredentials]);

  const handleAddCredential = async () => {
    setVaultBusy(true);
    setVaultMsg('');
    try {
      await saveVaultCredential({
        site: newSite,
        label: newLabel,
        username: newUsername,
        secret: newSecret,
      });
      setNewSite('');
      setNewLabel('');
      setNewUsername('');
      setNewSecret('');
      setShowVaultSecret(false);
      setVaultMsg(
        Platform.OS === 'web'
          ? 'Credencial criptografada na sessão do navegador. Ela é descartada ao fechar a aba.'
          : 'Credencial salva no cofre criptografado do dispositivo (Keystore/Keychain).'
      );
      await refreshVault();
    } catch (err) {
      setVaultMsg(err instanceof Error ? err.message : 'Falha ao salvar a credencial.');
    } finally {
      setVaultBusy(false);
    }
  };

  const performDeleteCredential = async (id: string) => {
    try {
      await deleteVaultCredential(id);
      setVaultMsg('Credencial removida do cofre.');
      await refreshVault();
    } catch {
      setVaultMsg('Não foi possível remover a credencial.');
    }
  };

  const handleDeleteCredential = (item: VaultCredentialSummary) => {
    if (Platform.OS === 'web') {
      void performDeleteCredential(item.id);
      return;
    }
    Alert.alert(
      'Remover credencial',
      `Apagar o login salvo de ${item.site} (${item.usernameMasked})?`,
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Remover',
          style: 'destructive',
          onPress: () => void performDeleteCredential(item.id),
        },
      ]
    );
  };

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
  ).sort((a, b) => modelPriority(a.id) - modelPriority(b.id));
  const liveModels = availableModels.filter((m) =>
    m.supportedGenerationMethods.includes('bidiGenerateContent')
  );

  const addTextModel = (modelId: string) => {
    if (settings.textVisionModels.includes(modelId)) return;
    void updateSettings({ textVisionModels: [...settings.textVisionModels, modelId] });
  };

  const removeTextModel = (modelId: string) => {
    if (settings.textVisionModels.length <= 1) return;
    void updateSettings({
      textVisionModels: settings.textVisionModels.filter((id) => id !== modelId),
    });
  };

  const moveTextModel = (index: number, offset: -1 | 1) => {
    const targetIndex = index + offset;
    if (targetIndex < 0 || targetIndex >= settings.textVisionModels.length) return;
    const nextModels = [...settings.textVisionModels];
    [nextModels[index], nextModels[targetIndex]] = [nextModels[targetIndex], nextModels[index]];
    void updateSettings({ textVisionModels: nextModels });
  };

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

          <Text style={styles.fieldLabel}>Modelos de conversa e visão — ordem de tentativa</Text>
          <Text style={styles.helperText}>
            Se um modelo falhar ou atingir a cota, o próximo será tentado. Flash-Lite aparece primeiro
            como sugestão econômica; a cota real depende do modelo, projeto e plano da sua conta e não
            é informada pela lista da API. Essa sequência também transcreve clipes gravados quando o
            reconhecimento nativo não está disponível.
          </Text>

          <View style={styles.modelList}>
            {settings.textVisionModels.map((modelId, index) => {
              const model = textModels.find((item) => item.id === modelId);
              return (
                <View key={modelId} style={styles.modelRow}>
                  <View style={styles.modelOrderBadge}>
                    <Text style={styles.modelOrderText}>{index + 1}</Text>
                  </View>
                  <View style={styles.modelInfo}>
                    <Text style={styles.modelName}>{model?.displayName ?? modelId}</Text>
                    <Text style={styles.modelId}>{modelId}</Text>
                    <Text style={styles.modelDescription}>
                      {modelDescription(model, modelId)}
                    </Text>
                    {model?.inputTokenLimit && (
                      <Text style={styles.modelLimits}>
                        Contexto: {model.inputTokenLimit.toLocaleString('pt-BR')} tokens
                        {model.outputTokenLimit
                          ? ` · Saída: ${model.outputTokenLimit.toLocaleString('pt-BR')}`
                          : ''}
                      </Text>
                    )}
                  </View>
                  <View style={styles.modelControls}>
                    <Pressable
                      style={[styles.modelIconButton, index === 0 && styles.modelIconButtonDisabled]}
                      onPress={() => moveTextModel(index, -1)}
                      disabled={index === 0}
                      accessibilityLabel={`Mover ${modelId} para cima na ordem`}
                    >
                      <Ionicons name="chevron-up" size={18} color={index === 0 ? '#466653' : PALETTE.neon} />
                    </Pressable>
                    <Pressable
                      style={[
                        styles.modelIconButton,
                        index === settings.textVisionModels.length - 1 && styles.modelIconButtonDisabled,
                      ]}
                      onPress={() => moveTextModel(index, 1)}
                      disabled={index === settings.textVisionModels.length - 1}
                      accessibilityLabel={`Mover ${modelId} para baixo na ordem`}
                    >
                      <Ionicons
                        name="chevron-down"
                        size={18}
                        color={index === settings.textVisionModels.length - 1 ? '#466653' : PALETTE.neon}
                      />
                    </Pressable>
                    <Pressable
                      style={[
                        styles.modelIconButton,
                        settings.textVisionModels.length <= 1 && styles.modelIconButtonDisabled,
                      ]}
                      onPress={() => removeTextModel(modelId)}
                      disabled={settings.textVisionModels.length <= 1}
                      accessibilityLabel={`Remover ${modelId} da lista`}
                    >
                      <Ionicons
                        name="close"
                        size={18}
                        color={settings.textVisionModels.length <= 1 ? '#466653' : '#ff9999'}
                      />
                    </Pressable>
                  </View>
                </View>
              );
            })}
          </View>

          {textModels.length > 0 ? (
            <>
              <Pressable
                style={styles.modelListToggle}
                onPress={() => setShowTextModelCatalog((expanded) => !expanded)}
                accessibilityRole="button"
                accessibilityLabel={
                  showTextModelCatalog
                    ? 'Recolher modelos disponíveis'
                    : 'Expandir modelos disponíveis'
                }
              >
                <Text style={styles.modelListToggleText}>
                  Modelos disponíveis ({textModels.length})
                </Text>
                <Ionicons
                  name={showTextModelCatalog ? 'chevron-up' : 'chevron-down'}
                  size={20}
                  color={PALETTE.neon}
                />
              </Pressable>
              {showTextModelCatalog && (
                <View style={styles.modelList}>
                  {textModels
                    .filter((model) => !settings.textVisionModels.includes(model.id))
                    .map((model) => (
                      <View key={model.id} style={styles.modelRow}>
                        <View style={styles.modelInfo}>
                          <Text style={styles.modelName}>{model.displayName}</Text>
                          <Text style={styles.modelId}>{model.id}</Text>
                          <Text style={styles.modelDescription}>
                            {modelDescription(model, model.id)}
                          </Text>
                          {model.inputTokenLimit && (
                            <Text style={styles.modelLimits}>
                              Contexto: {model.inputTokenLimit.toLocaleString('pt-BR')} tokens
                              {model.outputTokenLimit
                                ? ` · Saída: ${model.outputTokenLimit.toLocaleString('pt-BR')}`
                                : ''}
                            </Text>
                          )}
                        </View>
                        <Pressable
                          style={styles.modelAddButton}
                          onPress={() => addTextModel(model.id)}
                          accessibilityLabel={`Adicionar ${model.displayName} como fallback`}
                        >
                          <Ionicons name="add" size={18} color="#05150c" />
                        </Pressable>
                      </View>
                    ))}
                  {textModels.every((model) => settings.textVisionModels.includes(model.id)) && (
                    <Text style={styles.helperText}>Todos os modelos disponíveis já foram adicionados.</Text>
                  )}
                </View>
              )}
            </>
          ) : (
            <Text style={styles.helperText}>
              Teste a chave da API para carregar os modelos disponíveis para sua conta.
            </Text>
          )}

          <Text style={styles.fieldLabel}>Modelo de voz em tempo real (Gemini Live)</Text>
          <Text style={styles.helperText}>
            Este modelo processa áudio em uma sessão ao vivo por WebSocket; não transcreve clipes
            gravados. O modo Live aceita um modelo por conexão e não usa a lista de fallback acima.
          </Text>
          <TextInput
            style={styles.input}
            value={settings.liveModel}
            onChangeText={(v) => void updateSettings({ liveModel: v })}
            autoCapitalize="none"
            autoCorrect={false}
          />
          {liveModels.length > 0 && (
            <>
              <Pressable
                style={styles.modelListToggle}
                onPress={() => setShowLiveModelCatalog((expanded) => !expanded)}
                accessibilityRole="button"
                accessibilityLabel={
                  showLiveModelCatalog
                    ? 'Recolher modelos Gemini Live'
                    : 'Expandir modelos Gemini Live'
                }
              >
                <Text style={styles.modelListToggleText}>
                  Modelos Gemini Live disponíveis ({liveModels.length})
                </Text>
                <Ionicons
                  name={showLiveModelCatalog ? 'chevron-up' : 'chevron-down'}
                  size={20}
                  color={PALETTE.neon}
                />
              </Pressable>
              {showLiveModelCatalog && (
                <View style={styles.modelList}>
                  {liveModels.map((model) => (
                    <View key={model.id} style={styles.modelRow}>
                      <View style={styles.modelInfo}>
                        <Text style={styles.modelName}>{model.displayName}</Text>
                        <Text style={styles.modelId}>{model.id}</Text>
                        <Text style={styles.modelDescription}>
                          {modelDescription(model, model.id)}
                        </Text>
                      </View>
                      <Pressable
                        style={[
                          styles.modelAddButton,
                          settings.liveModel === model.id && styles.modelSelectedButton,
                        ]}
                        onPress={() => void updateSettings({ liveModel: model.id })}
                        accessibilityLabel={`Selecionar ${model.displayName} para Gemini Live`}
                      >
                        <Ionicons
                          name={settings.liveModel === model.id ? 'checkmark' : 'add'}
                          size={18}
                          color="#05150c"
                        />
                      </Pressable>
                    </View>
                  ))}
                </View>
              )}
            </>
          )}
        </View>

        {/* SECTION: PERSONALITY */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Ionicons name="happy-outline" size={18} color={PALETTE.neon} />
            <Text style={styles.cardTitle}>Personalidade do BMO</Text>
          </View>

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
            <Text style={styles.cardTitle}>Voz & Transcrição</Text>
          </View>
          <Text style={styles.helperText}>
            O BMO utiliza o sintetizador de voz (TTS) nativo do dispositivo para falar.
          </Text>

          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Fala por Voz (TTS)</Text>
            <Switch
              value={settings.ttsEnabled}
              onValueChange={(v) => void updateSettings({ ttsEnabled: v })}
              trackColor={{ false: '#1b3d2c', true: PALETTE.neon }}
              thumbColor="#05150c"
            />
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

          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Bloquear acesso à rede local e endereços privados</Text>
            <Switch
              value={settings.browserBlockPrivateNetwork}
              onValueChange={(v) => void updateSettings({ browserBlockPrivateNetwork: v })}
              trackColor={{ false: '#1b3d2c', true: PALETTE.neon }}
              thumbColor="#05150c"
            />
          </View>

          <View style={styles.stepperRow}>
            <Text style={styles.switchLabel}>Máximo de passos autônomos por tarefa</Text>
            <View style={styles.stepperBtns}>
              <Pressable
                style={styles.stepBtn}
                onPress={() =>
                  void updateSettings({
                    browserMaxSteps: Math.max(1, settings.browserMaxSteps - 1),
                  })
                }
                accessibilityLabel="Diminuir passos autônomos"
              >
                <Text style={styles.stepBtnText}>−</Text>
              </Pressable>
              <Text style={styles.stepValue}>{settings.browserMaxSteps}</Text>
              <Pressable
                style={styles.stepBtn}
                onPress={() =>
                  void updateSettings({
                    browserMaxSteps: Math.min(20, settings.browserMaxSteps + 1),
                  })
                }
                accessibilityLabel="Aumentar passos autônomos"
              >
                <Text style={styles.stepBtnText}>+</Text>
              </Pressable>
            </View>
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

        {/* SECTION: ENCRYPTED CREDENTIAL VAULT */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Ionicons name="lock-closed-outline" size={18} color={PALETTE.neon} />
            <Text style={styles.cardTitle}>Cofre de Credenciais (Logins)</Text>
          </View>

          <Text style={styles.helperText}>
            {Platform.OS === 'web'
              ? 'Na Web o cofre usa AES-GCM com uma chave que existe apenas nesta aba. As credenciais são descartadas ao fechar o navegador.'
              : 'Cada credencial é criptografada pelo Keystore/Keychain do aparelho (Expo SecureStore). O BMO preenche o login direto na página e nunca recebe a senha.'}
          </Text>

          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Permitir login automático seguro</Text>
            <Switch
              value={settings.credentialsEnabled}
              onValueChange={(v) => void updateSettings({ credentialsEnabled: v })}
              trackColor={{ false: '#1b3d2c', true: PALETTE.neon }}
              thumbColor="#05150c"
            />
          </View>

          <Text style={styles.fieldLabel}>Logins salvos</Text>
          {vaultLoading ? (
            <ActivityIndicator size="small" color={PALETTE.neon} />
          ) : vaultItems.length === 0 ? (
            <Text style={styles.helperText}>
              Nenhuma credencial salva ainda. O BMO também pode pedir o login em um formulário
              seguro quando um site exigir.
            </Text>
          ) : (
            <View style={styles.vaultList}>
              {vaultItems.map((item) => (
                <View key={item.id} style={styles.vaultRow}>
                  <View style={styles.vaultInfo}>
                    <Text style={styles.vaultSite}>{item.label || item.site}</Text>
                    <Text style={styles.vaultMeta}>
                      {item.site} · {item.usernameMasked}
                    </Text>
                    {item.lastUsedAt ? (
                      <Text style={styles.vaultMeta}>
                        Último uso: {new Date(item.lastUsedAt).toLocaleString('pt-BR')}
                      </Text>
                    ) : null}
                  </View>
                  <Pressable
                    style={styles.vaultDeleteBtn}
                    onPress={() => handleDeleteCredential(item)}
                    accessibilityLabel={`Remover credencial de ${item.site}`}
                  >
                    <Ionicons name="trash-outline" size={16} color="#ff9e9e" />
                  </Pressable>
                </View>
              ))}
            </View>
          )}

          <Text style={styles.fieldLabel}>Adicionar credencial manualmente</Text>
          <TextInput
            style={styles.input}
            value={newSite}
            onChangeText={setNewSite}
            placeholder="Site (ex.: github.com)"
            placeholderTextColor="#547f69"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
          />
          <TextInput
            style={styles.input}
            value={newLabel}
            onChangeText={setNewLabel}
            placeholder="Nome amigável (opcional)"
            placeholderTextColor="#547f69"
            autoCorrect={false}
          />
          <TextInput
            style={styles.input}
            value={newUsername}
            onChangeText={setNewUsername}
            placeholder="Usuário ou e-mail"
            placeholderTextColor="#547f69"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="username"
          />
          <View style={styles.keyRow}>
            <TextInput
              style={styles.inputFlex}
              value={newSecret}
              onChangeText={setNewSecret}
              placeholder="Senha ou token"
              placeholderTextColor="#547f69"
              secureTextEntry={!showVaultSecret}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="current-password"
            />
            <Pressable
              style={styles.eyeBtn}
              onPress={() => setShowVaultSecret((value) => !value)}
              accessibilityLabel={showVaultSecret ? 'Ocultar senha' : 'Mostrar senha'}
            >
              <Ionicons
                name={showVaultSecret ? 'eye-off-outline' : 'eye-outline'}
                size={18}
                color="#d9fceb"
              />
            </Pressable>
          </View>

          <Pressable
            style={[styles.primaryBtn, (vaultBusy || !newSite || !newUsername || !newSecret) && styles.modelIconButtonDisabled]}
            onPress={() => void handleAddCredential()}
            disabled={vaultBusy || !newSite || !newUsername || !newSecret}
          >
            <Text style={styles.primaryBtnText}>
              {vaultBusy ? 'Salvando...' : 'Salvar no cofre'}
            </Text>
          </Pressable>

          {!!vaultMsg && <Text style={styles.statusBanner}>{vaultMsg}</Text>}

          <Text style={styles.helperText}>
            O BMO só preenche credenciais no domínio exato (ou subdomínio) salvo aqui. Ele nunca
            envia senhas para a IA, para webhooks ou para outros sites.
          </Text>
        </View>

        {/* SECTION: EXTRA INTEGRATIONS */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Ionicons name="git-network-outline" size={18} color={PALETTE.neon} />
            <Text style={styles.cardTitle}>Integrações & Memória</Text>
          </View>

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
  modelList: {
    gap: 8,
  },
  modelListToggle: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: '#0c261a',
    borderWidth: 1,
    borderColor: '#1f543b',
  },
  modelListToggleText: {
    color: PALETTE.neon,
    fontSize: 12,
    fontWeight: '700',
  },
  modelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 10,
    borderRadius: 10,
    backgroundColor: '#06150e',
    borderWidth: 1,
    borderColor: '#1e543b',
  },
  modelInfo: {
    flex: 1,
    gap: 3,
  },
  modelOrderBadge: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: PALETTE.neon,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modelOrderText: {
    color: '#05150c',
    fontSize: 12,
    fontWeight: '800',
  },
  modelName: {
    color: '#ebfff4',
    fontSize: 13,
    fontWeight: '800',
  },
  modelId: {
    color: '#70b18e',
    fontSize: 10,
  },
  modelDescription: {
    color: '#b7ebd0',
    fontSize: 11,
    lineHeight: 15,
  },
  modelLimits: {
    color: '#7fae94',
    fontSize: 10,
  },
  modelControls: {
    gap: 4,
  },
  modelIconButton: {
    width: 30,
    height: 30,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#0f2d1f',
    borderWidth: 1,
    borderColor: '#1e543b',
  },
  modelIconButtonDisabled: {
    opacity: 0.45,
  },
  modelAddButton: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: PALETTE.neon,
  },
  modelSelectedButton: {
    backgroundColor: '#79e9a1',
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
  stepValue: {
    minWidth: 28,
    textAlign: 'center',
    color: '#ebfff4',
    fontSize: 14,
    fontWeight: '800',
  },
  vaultList: {
    gap: 8,
  },
  vaultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 10,
    borderRadius: 10,
    backgroundColor: '#06150e',
    borderWidth: 1,
    borderColor: '#1e543b',
  },
  vaultInfo: {
    flex: 1,
    gap: 3,
  },
  vaultSite: {
    color: '#ebfff4',
    fontSize: 13,
    fontWeight: '800',
  },
  vaultMeta: {
    color: '#7fae94',
    fontSize: 11,
  },
  vaultDeleteBtn: {
    width: 34,
    height: 34,
    borderRadius: 9,
    backgroundColor: '#291111',
    borderWidth: 1,
    borderColor: '#7a2b2b',
    alignItems: 'center',
    justifyContent: 'center',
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
