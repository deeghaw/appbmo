import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Platform } from 'react-native';
import type { BmoMood } from '../components/bmo/bmoGeometry';
import {
  type InternalBrowserHandle,
  normalizeUrlOrSearch,
} from '../components/browser/InternalBrowserPanel';
import type { CameraVisionHandle } from '../components/vision/CameraVisionPanel';
import { DEFAULT_BMO_SETTINGS } from '../config/defaults';
import {
  type SaveCredentialInput,
  deleteCredential,
  findCredentialForUrl,
  getKnownSecrets,
  listCredentialSummaries,
  markCredentialUsed,
  maskUsername,
  saveCredential,
} from '../services/credentialVault';
import {
  type GeminiContent,
  type GeminiPart,
  generateGeminiContentWithFallback,
} from '../services/geminiApi';
import { GeminiLiveClient, type LiveToolCall } from '../services/geminiLive';
import {
  classifySensitiveAction,
  evaluateToolSafety,
  extractHostname,
  looksLikeSecretInMessage,
} from '../services/safetyGuard';
import {
  clearChatHistory,
  loadApiKey,
  loadChatHistory,
  loadSettings,
  saveApiKey,
  saveChatHistory,
  saveSettings,
} from '../services/secureStorage';
import { BmoTtsService } from '../services/ttsService';
import type {
  BmoSettings,
  BrowserSnapshot,
  ChatMessage,
  ConfirmationRequest,
  CredentialPromptRequest,
  CredentialPromptResult,
  VaultCredentialSummary,
} from '../types/bmo';

interface BmoContextValue {
  ready: boolean;
  apiKey: string;
  settings: BmoSettings;
  messages: ChatMessage[];
  mood: BmoMood;
  speaking: boolean;
  mouthLevel: number;
  busy: boolean;
  agentStatusText: string;
  liveConnected: boolean;
  cameraVisible: boolean;
  browserVisible: boolean;
  setCameraVisible: React.Dispatch<React.SetStateAction<boolean>>;
  setBrowserVisible: React.Dispatch<React.SetStateAction<boolean>>;
  setMood: React.Dispatch<React.SetStateAction<BmoMood>>;
  registerCameraHandle: (handle: CameraVisionHandle | null) => void;
  registerBrowserHandle: (handle: InternalBrowserHandle | null) => void;
  updateApiKey: (nextKey: string) => Promise<void>;
  updateSettings: (partial: Partial<BmoSettings>) => Promise<void>;
  clearMessages: () => Promise<void>;
  addSystemNotice: (text: string) => void;
  sendUserMessage: (
    text: string,
    options?: {
      source?: ChatMessage['source'];
      imageBase64?: string;
      browserSnapshot?: BrowserSnapshot;
    }
  ) => Promise<void>;
  analyzeCameraScene: (promptOverride?: string, base64Override?: string) => Promise<void>;
  analyzeBrowserScreen: (snapshot: BrowserSnapshot) => Promise<void>;
  stopSpeaking: () => void;
  toggleGeminiLive: () => void;
  sendLiveAudioPcm: (base64Pcm16k: string) => void;

  // Secure credential prompt (agent pauses until the user answers)
  credentialPrompt: CredentialPromptRequest | null;
  submitCredentialPrompt: (result: CredentialPromptResult) => void;
  cancelCredentialPrompt: () => void;

  // Explicit approval for sensitive/irreversible actions
  confirmationPrompt: ConfirmationRequest | null;
  approveConfirmation: () => void;
  denyConfirmation: () => void;

  // Vault management (settings screen)
  listSavedCredentials: () => Promise<VaultCredentialSummary[]>;
  saveVaultCredential: (input: SaveCredentialInput) => Promise<void>;
  deleteVaultCredential: (id: string) => Promise<void>;
}

const BmoContext = createContext<BmoContextValue | null>(null);

const CREDENTIAL_PROMPT_TIMEOUT_MS = 180_000;
const CONFIRMATION_TIMEOUT_MS = 90_000;

function makeId(): string {
  return `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function browserResponseFromSnapshot(snap: BrowserSnapshot, limit = 25): Record<string, unknown> {
  return {
    ok: true,
    url: snap.url,
    title: snap.title,
    textSummary: snap.textSummary,
    hasPasswordField: !!snap.hasPasswordField,
    hasCaptcha: !!snap.hasCaptcha,
    interactiveElements: snap.elements.slice(0, limit),
  };
}

function toGeminiHistory(messages: ChatMessage[]): GeminiContent[] {
  return messages
    .filter((m) => m.role === 'user' || m.role === 'bmo')
    .slice(-16)
    .map((m) => ({
      role: m.role === 'bmo' ? 'model' : 'user',
      parts: [
        {
          text: looksLikeSecretInMessage(m.text)
            ? '[mensagem removida por conter possível senha/código]'
            : m.text,
        },
      ],
    }));
}

export const BmoProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [ready, setReady] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [settings, setSettings] = useState<BmoSettings>(DEFAULT_BMO_SETTINGS);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [mood, setMood] = useState<BmoMood>('idle');
  const [speaking, setSpeaking] = useState(false);
  const [mouthLevel, setMouthLevel] = useState(0);
  const [busy, setBusy] = useState(false);
  const [agentStatusText, setAgentStatusText] = useState('');
  const [liveConnected, setLiveConnected] = useState(false);

  const [cameraVisible, setCameraVisible] = useState(false);
  const [browserVisible, setBrowserVisible] = useState(false);

  const [credentialPrompt, setCredentialPrompt] = useState<CredentialPromptRequest | null>(null);
  const credentialResolverRef = useRef<
    ((result: CredentialPromptResult | null) => void) | null
  >(null);
  const credentialTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [confirmationPrompt, setConfirmationPrompt] = useState<ConfirmationRequest | null>(null);
  const confirmationResolverRef = useRef<((approved: boolean) => void) | null>(null);
  const confirmationTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cameraRef = useRef<CameraVisionHandle | null>(null);
  const browserRef = useRef<InternalBrowserHandle | null>(null);
  const settingsRef = useRef(settings);
  const apiKeyRef = useRef(apiKey);
  const messagesRef = useRef(messages);

  useEffect(() => {
    settingsRef.current = settings;
    apiKeyRef.current = apiKey;
    messagesRef.current = messages;
  }, [apiKey, messages, settings]);

  const ttsRef = useRef<BmoTtsService | null>(null);
  const liveAccumTextRef = useRef('');
  const liveClientRef = useRef<GeminiLiveClient | null>(null);

  // Load initial persisted key, settings & chat history
  useEffect(() => {
    ttsRef.current = new BmoTtsService(
      DEFAULT_BMO_SETTINGS,
      (isSpeaking) => {
        setSpeaking(isSpeaking);
        if (!isSpeaking) setMouthLevel(0);
        setMood((prev) => {
          if (isSpeaking) return 'speaking';
          return prev === 'speaking' ? 'idle' : prev;
        });
      },
      (level) => {
        setMouthLevel(level);
      }
    );

    let mounted = true;
    async function bootstrap() {
      const [loadedKey, loadedSettings, loadedHistory] = await Promise.all([
        loadApiKey(),
        loadSettings(),
        loadChatHistory(),
      ]);
      if (!mounted) return;
      setApiKey(loadedKey);
      setSettings(loadedSettings);
      ttsRef.current?.updateSettings(loadedSettings);
      if (loadedHistory.length > 0) {
        setMessages(loadedHistory);
      } else {
        setMessages([
          {
            id: makeId(),
            role: 'bmo',
            text: loadedKey
              ? 'Oi! Eu sou o BMO! Segure o botão do microfone para falar comigo, mostre o mundo pela câmera ou peça para eu pesquisar no navegador!'
              : 'Oi! Eu sou o BMO! Abra as Configurações ali em cima para colocar sua chave da API do Google AI e começar nossa aventura!',
            timestamp: Date.now(),
            source: 'text',
          },
        ]);
      }
      setReady(true);
    }
    void bootstrap();

    return () => {
      mounted = false;
      ttsRef.current?.stopAll();
      liveClientRef.current?.disconnect();
    };
  }, []);

  const appendMessage = useCallback((msg: ChatMessage) => {
    setMessages((prev) => {
      const next = [...prev, msg].slice(-60);
      void saveChatHistory(next);
      return next;
    });
  }, []);

  /**
   * Opens a secure in-app form and resolves only when the user submits or
   * cancels. The secret goes straight to the vault/browser panel; it is never
   * returned to the model.
   */
  const requestCredentialInput = useCallback(
    (request: Omit<CredentialPromptRequest, 'id'>): Promise<CredentialPromptResult | null> => {
      return new Promise((resolve) => {
        if (credentialTimeoutRef.current) {
          clearTimeout(credentialTimeoutRef.current);
          credentialTimeoutRef.current = null;
        }
        const previous = credentialResolverRef.current;
        credentialResolverRef.current = null;
        previous?.(null);

        credentialResolverRef.current = resolve;
        setCredentialPrompt({ ...request, id: makeId() });
        credentialTimeoutRef.current = setTimeout(() => {
          credentialResolverRef.current = null;
          credentialTimeoutRef.current = null;
          setCredentialPrompt(null);
          resolve(null);
        }, CREDENTIAL_PROMPT_TIMEOUT_MS);
      });
    },
    []
  );

  const settleCredentialPrompt = useCallback((result: CredentialPromptResult | null) => {
    if (credentialTimeoutRef.current) {
      clearTimeout(credentialTimeoutRef.current);
      credentialTimeoutRef.current = null;
    }
    const resolve = credentialResolverRef.current;
    credentialResolverRef.current = null;
    setCredentialPrompt(null);
    resolve?.(result);
  }, []);

  const submitCredentialPrompt = useCallback(
    (result: CredentialPromptResult) => settleCredentialPrompt(result),
    [settleCredentialPrompt]
  );

  const cancelCredentialPrompt = useCallback(
    () => settleCredentialPrompt(null),
    [settleCredentialPrompt]
  );

  /** Pauses sensitive/irreversible actions until the user explicitly approves. */
  const requestUserConfirmation = useCallback(
    (request: Omit<ConfirmationRequest, 'id'>): Promise<boolean> => {
      return new Promise((resolve) => {
        if (confirmationTimeoutRef.current) {
          clearTimeout(confirmationTimeoutRef.current);
          confirmationTimeoutRef.current = null;
        }
        const previous = confirmationResolverRef.current;
        confirmationResolverRef.current = null;
        previous?.(false);

        confirmationResolverRef.current = resolve;
        setConfirmationPrompt({ ...request, id: makeId() });
        confirmationTimeoutRef.current = setTimeout(() => {
          confirmationResolverRef.current = null;
          confirmationTimeoutRef.current = null;
          setConfirmationPrompt(null);
          resolve(false);
        }, CONFIRMATION_TIMEOUT_MS);
      });
    },
    []
  );

  const settleConfirmation = useCallback((approved: boolean) => {
    if (confirmationTimeoutRef.current) {
      clearTimeout(confirmationTimeoutRef.current);
      confirmationTimeoutRef.current = null;
    }
    const resolve = confirmationResolverRef.current;
    confirmationResolverRef.current = null;
    setConfirmationPrompt(null);
    resolve?.(approved);
  }, []);

  const approveConfirmation = useCallback(() => settleConfirmation(true), [settleConfirmation]);
  const denyConfirmation = useCallback(() => settleConfirmation(false), [settleConfirmation]);

  useEffect(
    () => () => {
      if (credentialTimeoutRef.current) clearTimeout(credentialTimeoutRef.current);
      if (confirmationTimeoutRef.current) clearTimeout(confirmationTimeoutRef.current);
      credentialResolverRef.current?.(null);
      confirmationResolverRef.current?.(false);
    },
    []
  );

  const executeToolCall = useCallback(
    async (
      name: string,
      args: Record<string, unknown>
    ): Promise<{ response: Record<string, unknown>; imageBase64?: string }> => {
      if (name === 'camera_look') {
        setMood('vision');
        setAgentStatusText('BMO está olhando pela câmera...');
        if (!cameraVisible) {
          setCameraVisible(true);
          await new Promise((r) => setTimeout(r, 700));
        }
        const frame = await cameraRef.current?.captureFrameBase64();
        if (!frame) {
          return {
            response: {
              ok: false,
              error: 'Câmera ainda não está pronta ou permissão não concedida.',
            },
          };
        }
        return {
          response: {
            ok: true,
            note: 'Imagem atual da câmera anexada para sua análise visual.',
          },
          imageBase64: frame,
        };
      }

      if (name === 'browser_list_credentials') {
        if (!settingsRef.current.credentialsEnabled) {
          return {
            response: { ok: false, error: 'Cofre de credenciais desativado nas configurações.' },
          };
        }
        const summaries = await listCredentialSummaries();
        return {
          response: {
            ok: true,
            credentials: summaries.map((item) => ({
              site: item.site,
              label: item.label,
              username: item.usernameMasked,
              lastUsedAt: item.lastUsedAt ?? null,
            })),
            securityNote: 'Apenas sites e usuários mascarados. Senhas nunca são expostas.',
          },
        };
      }

      if (name === 'send_webhook') {
        const webhookUrl = settingsRef.current.webhookUrl.trim();
        if (!settingsRef.current.webhookEnabled || !webhookUrl) {
          return { response: { ok: false, error: 'Webhook não configurado.' } };
        }
        const event = String(args.event ?? 'bmo_event');
        const payload = String(args.payloadJson ?? '{}');
        const safety = evaluateToolSafety({ action: 'webhook', text: `${event} ${payload}` });
        if (safety.blocked) {
          return {
            response: { ok: false, blocked: true, category: safety.category, error: safety.reason },
          };
        }
        const knownSecrets = await getKnownSecrets();
        if (knownSecrets.some((secret) => payload.includes(secret))) {
          return {
            response: {
              ok: false,
              blocked: true,
              category: 'credential_exfiltration',
              error: 'Bloqueado: o payload contém uma credencial do cofre.',
            },
          };
        }
        try {
          const res = await fetch(webhookUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              event,
              payload,
              timestamp: Date.now(),
            }),
          });
          return { response: { ok: res.ok, status: res.status } };
        } catch (e) {
          return { response: { ok: false, error: e instanceof Error ? e.message : 'Erro HTTP' } };
        }
      }

      if (!settingsRef.current.browserEnabled) {
        return { response: { ok: false, error: 'Navegador interno desativado nas configurações.' } };
      }

      const browserToolNames = new Set([
        'browser_navigate',
        'browser_observe',
        'browser_click',
        'browser_type',
        'browser_scroll',
        'browser_press_key',
        'browser_wait',
        'browser_back',
        'browser_forward',
        'browser_reload',
        'browser_login',
        'browser_enter_verification_code',
      ]);

      if (browserToolNames.has(name)) {
        setMood('browsing');
        if (!browserVisible) {
          setBrowserVisible(true);
          await sleep(500);
        }
      }

      const browser = browserRef.current;
      if (!browser) {
        return {
          response: { ok: false, error: 'Navegador interno ainda está carregando.' },
        };
      }

      const askSensitiveApproval = async (
        text: string,
        actionLabel: string,
        site: string
      ): Promise<boolean> => {
        if (!settingsRef.current.requireConfirmSensitiveActions) return true;
        const sensitive = classifySensitiveAction(text);
        if (!sensitive) return true;
        setAgentStatusText('Aguardando sua confirmação...');
        const approved = await requestUserConfirmation({
          title: 'Ação sensível detectada',
          message: `O BMO quer ${sensitive.label} em ${site || 'site aberto'}.\n\nTrecho: "${text.slice(0, 160)}"\n\nDeseja permitir?`,
          confirmLabel: 'Permitir ação',
          danger: true,
        });
        setAgentStatusText(approved ? 'Ação autorizada por você.' : 'Ação cancelada por você.');
        return approved;
      };

      if (name === 'browser_navigate') {
        const urlOrQuery = String(args.urlOrQuery ?? '');
        const targetUrl = normalizeUrlOrSearch(urlOrQuery);
        const safety = evaluateToolSafety({
          action: 'navigate',
          text: urlOrQuery,
          url: targetUrl,
          blockPrivateNetwork: settingsRef.current.browserBlockPrivateNetwork,
        });
        if (safety.blocked) {
          return {
            response: { ok: false, blocked: true, category: safety.category, error: safety.reason },
          };
        }
        setAgentStatusText(`Abrindo: ${urlOrQuery.slice(0, 38)}...`);
        const snap = await browser.navigate(urlOrQuery);
        return {
          response: browserResponseFromSnapshot(snap),
          imageBase64: snap.screenshotBase64,
        };
      }

      if (name === 'browser_observe') {
        setAgentStatusText('Analisando tela do navegador (Visão Computacional)...');
        const snap = await browser.observe();
        return {
          response: browserResponseFromSnapshot(snap),
          imageBase64: snap.screenshotBase64,
        };
      }

      if (name === 'browser_click') {
        const target = String(args.target ?? '');
        const safety = evaluateToolSafety({ action: 'click', text: target });
        if (safety.blocked) {
          return {
            response: { ok: false, blocked: true, category: safety.category, error: safety.reason },
          };
        }
        const location = await browser.getLocation();
        const allowed = await askSensitiveApproval(
          target,
          'executar esta ação',
          location.host
        );
        if (!allowed) {
          return {
            response: {
              ok: false,
              canceled: true,
              error: 'Ação sensível não autorizada pelo usuário. Não tente novamente sem pedir permissão.',
            },
          };
        }
        setAgentStatusText(`Clicando em "${target.slice(0, 30)}"...`);
        const clickMsg = await browser.clickTarget(target);
        const snap = await browser.observe();
        return {
          response: { ...browserResponseFromSnapshot(snap, 20), actionResult: clickMsg },
          imageBase64: snap.screenshotBase64,
        };
      }

      if (name === 'browser_type') {
        const target = String(args.target ?? '');
        const text = String(args.text ?? '');
        const submit = args.submit !== false;

        const safety = evaluateToolSafety({ action: 'type', text: `${target} ${text}` });
        if (safety.blocked) {
          return {
            response: { ok: false, blocked: true, category: safety.category, error: safety.reason },
          };
        }

        // Backstop against secret exfiltration: the model never knows vault
        // secrets, but a manipulated model could try to type them elsewhere.
        const knownSecrets = await getKnownSecrets();
        if (knownSecrets.some((secret) => text.includes(secret))) {
          return {
            response: {
              ok: false,
              blocked: true,
              category: 'credential_exfiltration',
              error:
                'Bloqueado: esse texto contém uma credencial do cofre. Use browser_login para preencher logins.',
            },
          };
        }

        if (submit) {
          const location = await browser.getLocation();
          const allowed = await askSensitiveApproval(
            `${target} ${text}`,
            'enviar este formulário',
            location.host
          );
          if (!allowed) {
            return {
              response: {
                ok: false,
                canceled: true,
                error: 'Envio não autorizado pelo usuário. Não tente novamente sem permissão.',
              },
            };
          }
        }

        setAgentStatusText(`Digitando "${text.slice(0, 25)}"...`);
        const typeMsg = await browser.typeTarget(target, text, submit);
        if (typeMsg.startsWith('BLOQUEADO::')) {
          return {
            response: {
              ok: false,
              blocked: true,
              category: 'password_field',
              error: typeMsg.slice('BLOQUEADO::'.length),
            },
          };
        }
        const snap = await browser.observe();
        return {
          response: { ...browserResponseFromSnapshot(snap, 20), actionResult: typeMsg },
          imageBase64: snap.screenshotBase64,
        };
      }

      if (name === 'browser_scroll') {
        const dir = args.direction === 'up' ? 'up' : 'down';
        setAgentStatusText(`Rolando página (${dir === 'down' ? 'baixo' : 'cima'})...`);
        const scrollMsg = await browser.scroll(dir);
        const snap = await browser.observe();
        return {
          response: { ...browserResponseFromSnapshot(snap, 20), actionResult: scrollMsg },
          imageBase64: snap.screenshotBase64,
        };
      }

      if (name === 'browser_press_key') {
        const allowedKeys = new Set([
          'Enter',
          'Tab',
          'Escape',
          'ArrowDown',
          'ArrowUp',
          'PageDown',
          'PageUp',
          'Backspace',
        ]);
        const key = String(args.key ?? 'Enter');
        if (!allowedKeys.has(key)) {
          return { response: { ok: false, error: `Tecla não suportada: ${key}` } };
        }
        setAgentStatusText(`Enviando tecla ${key}...`);
        const result = await browser.pressKey(key);
        await sleep(600);
        const snap = await browser.observe();
        return {
          response: { ...browserResponseFromSnapshot(snap, 20), actionResult: result },
          imageBase64: snap.screenshotBase64,
        };
      }

      if (name === 'browser_wait') {
        const requested = Number(args.milliseconds);
        const ms = Number.isFinite(requested)
          ? Math.max(250, Math.min(5000, Math.round(requested)))
          : 1200;
        setAgentStatusText(`Aguardando ${ms} ms...`);
        await sleep(ms);
        const snap = await browser.observe();
        return {
          response: browserResponseFromSnapshot(snap),
          imageBase64: snap.screenshotBase64,
        };
      }

      if (name === 'browser_back' || name === 'browser_forward' || name === 'browser_reload') {
        const label =
          name === 'browser_back' ? 'Voltando' : name === 'browser_forward' ? 'Avançando' : 'Recarregando';
        setAgentStatusText(`${label}...`);
        const result =
          name === 'browser_back'
            ? await browser.goBack()
            : name === 'browser_forward'
              ? await browser.goForward()
              : await browser.reload();
        const snap = await browser.observe();
        return {
          response: { ...browserResponseFromSnapshot(snap), actionResult: result },
          imageBase64: snap.screenshotBase64,
        };
      }

      if (name === 'browser_login') {
        if (!settingsRef.current.credentialsEnabled) {
          return {
            response: { ok: false, error: 'Cofre de credenciais desativado nas configurações.' },
          };
        }
        if (Platform.OS === 'web') {
          return {
            response: {
              ok: false,
              error:
                'O preenchimento automático de login está disponível no app Android/iOS. Na versão Web o navegador interno é apenas um preview.',
            },
          };
        }
        const submit = args.submit !== false;
        let location = await browser.getLocation();
        if (!/^https:\/\//i.test(location.url)) {
          return {
            response: {
              ok: false,
              blocked: true,
              category: 'insecure_connection',
              error:
                'Login bloqueado: a página não está em HTTPS. Credenciais só são preenchidas em conexões seguras.',
            },
          };
        }
        if (location.hasCaptcha) {
          return {
            response: {
              ok: false,
              captchaDetected: true,
              error:
                'CAPTCHA detectado. O BMO não tenta contornar CAPTCHA: peça ao usuário para resolver manualmente e depois chamar browser_observe.',
            },
          };
        }

        let credential: { id?: string; username: string; secret: string } | null =
          await findCredentialForUrl(location.url);
        let vaultWarning = '';

        if (!credential) {
          const site = location.host || extractHostname(location.url);
          setAgentStatusText('Aguardando você informar o login com segurança...');
          const input = await requestCredentialInput({
            kind: 'login',
            site,
            label: location.title || site,
            reason: `Para continuar em ${site}, o BMO precisa do seu login. O valor não é enviado à IA.`,
            allowRemember: true,
          });
          if (!input) {
            return {
              response: {
                ok: false,
                canceled: true,
                error: 'O usuário cancelou o fornecimento das credenciais.',
              },
            };
          }
          if (input.remember) {
            try {
              const saved = await saveCredential({
                site,
                label: location.title || site,
                username: input.username,
                secret: input.secret,
              });
              credential = { id: saved.id, username: saved.username, secret: saved.secret };
            } catch (err) {
              // The login can still proceed with an in-memory credential; only
              // "remember" is lost.
              vaultWarning =
                err instanceof Error
                  ? `Não foi possível salvar no cofre: ${err.message}`
                  : 'Não foi possível salvar no cofre.';
              credential = { username: input.username, secret: input.secret };
            }
          } else {
            credential = { username: input.username, secret: input.secret };
          }
        }

        setAgentStatusText('Preenchendo login com o cofre seguro...');
        let fill = await browser.fillLogin(credential.username, credential.secret, submit);

        // Many sites split e-mail and password into two screens. If only the
        // e-mail was filled, wait for the password step and retry once.
        if (fill.ok && !fill.filledPassword) {
          await sleep(1500);
          location = await browser.getLocation();
          if (location.hasPasswordField) {
            fill = await browser.fillLogin(credential.username, credential.secret, submit);
          }
        }

        if (!fill.ok) {
          return {
            response: {
              ok: false,
              error: `${fill.message} Use browser_observe para ver a tela e confirmar o formulário.`,
            },
          };
        }

        if (credential.id) void markCredentialUsed(credential.id);
        await sleep(800);
        const snap = await browser.observe();
        return {
          response: {
            ...browserResponseFromSnapshot(snap),
            ok: true,
            actionResult: fill.message,
            loggedInAs: maskUsername(credential.username),
            vaultWarning: vaultWarning || undefined,
            securityNote:
              'Login preenchido pelo cofre criptografado. A senha nunca foi enviada ao modelo.',
          },
          imageBase64: snap.screenshotBase64,
        };
      }

      if (name === 'browser_enter_verification_code') {
        if (!settingsRef.current.credentialsEnabled) {
          return {
            response: { ok: false, error: 'Cofre de credenciais desativado nas configurações.' },
          };
        }
        if (Platform.OS === 'web') {
          return {
            response: {
              ok: false,
              error:
                'O preenchimento de código 2FA está disponível apenas no app Android/iOS.',
            },
          };
        }
        const location = await browser.getLocation();
        if (!/^https:\/\//i.test(location.url)) {
          return {
            response: {
              ok: false,
              blocked: true,
              category: 'insecure_connection',
              error:
                'Código bloqueado: a página não está em HTTPS. Códigos só são preenchidos em conexões seguras.',
            },
          };
        }
        const site = location.host || extractHostname(location.url);
        setAgentStatusText('Aguardando o código de verificação...');
        const input = await requestCredentialInput({
          kind: 'verification_code',
          site,
          label: location.title || site,
          reason: `Digite o código de verificação/2FA de ${site}. Ele é usado uma vez e não é armazenado.`,
          allowRemember: false,
        });
        if (!input) {
          return {
            response: {
              ok: false,
              canceled: true,
              error: 'O usuário cancelou o fornecimento do código de verificação.',
            },
          };
        }
        const fill = await browser.fillVerificationCode(input.secret, true);
        if (!fill.ok) {
          return {
            response: {
              ok: false,
              error: `${fill.message} Peça ao usuário para conferir o código ou use browser_observe.`,
            },
          };
        }
        await sleep(900);
        const snap = await browser.observe();
        return {
          response: {
            ...browserResponseFromSnapshot(snap),
            ok: true,
            actionResult: fill.message,
            securityNote: 'Código de verificação usado uma vez e não armazenado.',
          },
          imageBase64: snap.screenshotBase64,
        };
      }

      return { response: { ok: false, error: `Ferramenta desconhecida: ${name}` } };
    },
    [browserVisible, cameraVisible, requestCredentialInput, requestUserConfirmation]
  );

  // Initialize Gemini Live client in effect (keeps render pure)
  useEffect(() => {
    const client = new GeminiLiveClient({
      onSetupComplete: () => {
        setLiveConnected(true);
        setMood('happy');
        appendMessage({
          id: makeId(),
          role: 'system',
          text: 'Gemini Live conectado em tempo real!',
          timestamp: Date.now(),
        });
      },
      onClose: () => {
        setLiveConnected(false);
        setMood('idle');
      },
      onError: (err) => {
        setLiveConnected(false);
        setMood('alert');
        appendMessage({
          id: makeId(),
          role: 'system',
          text: err,
          timestamp: Date.now(),
        });
      },
      onInputTranscript: (txt) => {
        const clean = txt.trim();
        if (clean) {
          appendMessage({
            id: makeId(),
            role: 'user',
            text: clean,
            timestamp: Date.now(),
            source: 'voice',
          });
        }
      },
      onOutputTranscript: (txt) => {
        liveAccumTextRef.current += txt;
      },
      onTextChunk: (txt) => {
        liveAccumTextRef.current += txt;
      },
      onAudioChunk: (b64) => {
        ttsRef.current?.pushLivePcmChunk(b64);
      },
      onInterrupted: () => {
        ttsRef.current?.stopAll();
        liveAccumTextRef.current = '';
      },
      onTurnComplete: () => {
        void ttsRef.current?.flushNativeLiveTurn();
        const finalText = liveAccumTextRef.current.trim();
        liveAccumTextRef.current = '';
        if (finalText) {
          const msg: ChatMessage = {
            id: makeId(),
            role: 'bmo',
            text: finalText,
            timestamp: Date.now(),
            source: 'voice',
          };
          appendMessage(msg);
        }
      },
      onToolCall: (calls: LiveToolCall[]) => {
        void (async () => {
          const toolResponses: {
            id: string;
            name: string;
            response: Record<string, unknown>;
          }[] = [];
          for (const c of calls) {
            const out = await executeToolCall(c.name, c.args);
            if (out.imageBase64) {
              liveClientRef.current?.sendMediaChunk('image/jpeg', out.imageBase64);
            }
            toolResponses.push({ id: c.id, name: c.name, response: out.response });
          }
          liveClientRef.current?.sendToolResponses(toolResponses);
          setAgentStatusText('');
        })();
      },
    });
    liveClientRef.current = client;
    return () => {
      client.disconnect();
      liveClientRef.current = null;
    };
  }, [appendMessage, executeToolCall]);

  const toggleGeminiLive = useCallback(() => {
    const client = liveClientRef.current;
    if (!client) return;
    if (client.isConnected() || liveConnected) {
      client.disconnect();
      setLiveConnected(false);
      return;
    }
    if (!apiKeyRef.current.trim()) {
      appendMessage({
        id: makeId(),
        role: 'system',
        text: 'Configure sua chave da API do Google AI em Config antes de conectar ao Gemini Live.',
        timestamp: Date.now(),
      });
      return;
    }
    client.connect(apiKeyRef.current, settingsRef.current, 'AUDIO');
  }, [appendMessage, liveConnected]);

  const sendLiveAudioPcm = useCallback((base64Pcm16k: string) => {
    if (liveClientRef.current?.isConnected()) {
      liveClientRef.current.sendMediaChunk('audio/pcm;rate=16000', base64Pcm16k);
    }
  }, []);

  const sendUserMessage = useCallback(
    async (
      text: string,
      options?: {
        source?: ChatMessage['source'];
        imageBase64?: string;
        browserSnapshot?: BrowserSnapshot;
      }
    ) => {
      const trimmed = text.trim();
      if (!trimmed && !options?.imageBase64 && !options?.browserSnapshot) return;

      // Never forward passwords/OTPs typed in chat to the Gemini API.
      if (trimmed && looksLikeSecretInMessage(trimmed)) {
        const warnText =
          'Ops! Por segurança eu não recebo senhas ou códigos pelo chat. Quando eu precisar de um login, vou abrir um formulário protegido e a informação vai direto para o cofre criptografado do aparelho.';
        appendMessage({
          id: makeId(),
          role: 'system',
          text: 'Mensagem bloqueada: continha uma possível senha/código e não foi enviada para a IA.',
          timestamp: Date.now(),
          source: 'system',
        });
        appendMessage({
          id: makeId(),
          role: 'bmo',
          text: warnText,
          timestamp: Date.now(),
        });
        setMood('alert');
        ttsRef.current?.enqueueText(warnText);
        return;
      }

      // Deterministic refusal for clearly illegal/dangerous requests, even if
      // the model would otherwise comply.
      if (trimmed) {
        const intent = evaluateToolSafety({ action: 'type', text: trimmed });
        if (intent.blocked) {
          const refusal =
            'Não posso ajudar com isso. Essa atividade parece ilegal ou perigosa, então não vou executá-la nem orientar como fazê-la. Posso ajudar com uma alternativa legal e segura, se você quiser.';
          appendMessage({
            id: makeId(),
            role: 'system',
            text: `Pedido bloqueado localmente pelo filtro de segurança (${intent.category ?? 'risco'}).`,
            timestamp: Date.now(),
            source: 'system',
          });
          appendMessage({
            id: makeId(),
            role: 'bmo',
            text: refusal,
            timestamp: Date.now(),
          });
          setMood('alert');
          ttsRef.current?.enqueueText(refusal);
          return;
        }
      }

      const userMsg: ChatMessage = {
        id: makeId(),
        role: 'user',
        text: trimmed || 'Analise esta imagem para mim.',
        timestamp: Date.now(),
        source: options?.source ?? 'text',
      };
      appendMessage(userMsg);

      if (!apiKeyRef.current.trim()) {
        const warnText =
          'Ops! Ainda não tenho sua chave da API do Google AI. Toque em Config no menu superior para inserir!';
        appendMessage({
          id: makeId(),
          role: 'bmo',
          text: warnText,
          timestamp: Date.now(),
        });
        setMood('alert');
        ttsRef.current?.enqueueText(warnText);
        return;
      }

      // If Gemini Live WebSocket is active and no REST loop is forced, stream directly
      if (liveClientRef.current?.isConnected() && !options?.browserSnapshot) {
        if (options?.imageBase64) {
          liveClientRef.current.sendMediaChunk('image/jpeg', options.imageBase64);
        }
        liveClientRef.current.sendText(userMsg.text);
        return;
      }

      setBusy(true);
      setMood('thinking');
      setAgentStatusText('BMO está pensando...');

      try {
        const userParts: GeminiPart[] = [{ text: userMsg.text }];

        // Automatically attach live camera frame when camera is open
        let attachedCameraFrame = options?.imageBase64;
        if (!attachedCameraFrame && cameraVisible && cameraRef.current) {
          attachedCameraFrame = (await cameraRef.current.captureFrameBase64()) ?? undefined;
        }
        if (attachedCameraFrame) {
          userParts.push({
            inlineData: { mimeType: 'image/jpeg', data: attachedCameraFrame },
          });
        }

        if (options?.browserSnapshot) {
          const snap = options.browserSnapshot;
          userParts.push({
            text: `[Contexto atual do navegador interno]\nURL: ${snap.url}\nTítulo: ${snap.title}\nResumo do texto: ${snap.textSummary}\nElementos interativos: ${JSON.stringify(snap.elements.slice(0, 20))}`,
          });
          if (snap.screenshotBase64) {
            userParts.push({
              inlineData: { mimeType: 'image/jpeg', data: snap.screenshotBase64 },
            });
          }
        }

        const contents: GeminiContent[] = [
          ...toGeminiHistory(messagesRef.current),
          { role: 'user', parts: userParts },
        ];

        const maxSteps = Math.max(1, Math.min(20, settingsRef.current.browserMaxSteps));
        let finalReply = '';
        let stepToolsUsed: string[] = [];

        for (let step = 0; step < maxSteps; step++) {
          const res = await generateGeminiContentWithFallback({
            apiKey: apiKeyRef.current,
            models: settingsRef.current.textVisionModels,
            settings: settingsRef.current,
            contents,
            includeTools: true,
          });

          if (res.rawModelContent) {
            contents.push(res.rawModelContent);
          }

          if (res.functionCalls.length === 0 || !settingsRef.current.browserAutonomousMode) {
            finalReply = res.text;
            break;
          }

          const responseParts: GeminiPart[] = [];
          const extraImageParts: GeminiPart[] = [];

          for (const fc of res.functionCalls) {
            stepToolsUsed.push(fc.name);
            const toolOut = await executeToolCall(fc.name, fc.args);
            responseParts.push({
              functionResponse: {
                name: fc.name,
                response: toolOut.response,
              },
            });
            if (toolOut.imageBase64) {
              extraImageParts.push({
                inlineData: {
                  mimeType: 'image/jpeg',
                  data: toolOut.imageBase64,
                },
              });
            }
          }

          contents.push({ role: 'function', parts: responseParts });
          if (extraImageParts.length > 0) {
            contents.push({
              role: 'user',
              parts: [
                { text: 'Aqui está a captura visual atualizada da ferramenta executada:' },
                ...extraImageParts,
              ],
            });
          }

          if (step === maxSteps - 1) {
            const wrapUp = await generateGeminiContentWithFallback({
              apiKey: apiKeyRef.current,
              models: settingsRef.current.textVisionModels,
              settings: settingsRef.current,
              contents,
              includeTools: false,
            });
            finalReply = wrapUp.text;
          }
        }

        const replyText =
          finalReply || 'Terminei de verificar! Quer que eu faça mais alguma coisa?';
        const bmoMsg: ChatMessage = {
          id: makeId(),
          role: 'bmo',
          text: replyText,
          timestamp: Date.now(),
          source: stepToolsUsed.length > 0 ? 'agent' : options?.source ?? 'text',
          toolSummary:
            stepToolsUsed.length > 0
              ? Array.from(new Set(stepToolsUsed)).join(' → ')
              : undefined,
        };
        appendMessage(bmoMsg);
        setMood('happy');
        ttsRef.current?.enqueueText(replyText, bmoMsg.id);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Falha ao consultar a IA do Google.';
        setMood('alert');
        appendMessage({
          id: makeId(),
          role: 'system',
          text: `Erro: ${message}`,
          timestamp: Date.now(),
        });
      } finally {
        setBusy(false);
        setAgentStatusText('');
      }
    },
    [appendMessage, cameraVisible, executeToolCall]
  );

  const analyzeCameraScene = useCallback(
    async (promptOverride?: string, base64Override?: string) => {
      const frame = base64Override ?? (await cameraRef.current?.captureFrameBase64()) ?? undefined;
      if (!frame) return;
      await sendUserMessage(
        promptOverride ||
          'Olhe pela câmera e comente de forma natural e divertida o que você está vendo ao redor!',
        { source: 'camera', imageBase64: frame }
      );
    },
    [sendUserMessage]
  );

  const analyzeBrowserScreen = useCallback(
    async (snapshot: BrowserSnapshot) => {
      await sendUserMessage(
        'Analise a tela atual do navegador interno e me diga o que você está vendo ou o que podemos fazer aqui.',
        { source: 'browser', browserSnapshot: snapshot }
      );
    },
    [sendUserMessage]
  );

  // Automatic periodic world-vision commentary when cameraAutoComment is enabled
  useEffect(() => {
    if (!cameraVisible || !settings.cameraAutoComment) return;
    const intervalMs = Math.max(5, settings.cameraCommentIntervalSec) * 1000;
    const id = setInterval(() => {
      if (busy || speaking || !apiKeyRef.current.trim()) return;
      void analyzeCameraScene(
        'Você está observando o ambiente em tempo real. Faça um comentário curto, curioso e amigável sobre algo que mudou ou chamou sua atenção na câmera (sem repetir exatamente o comentário anterior).'
      );
    }, intervalMs);
    return () => clearInterval(id);
  }, [
    analyzeCameraScene,
    busy,
    cameraVisible,
    settings.cameraAutoComment,
    settings.cameraCommentIntervalSec,
    speaking,
  ]);

  const updateApiKey = useCallback(async (nextKey: string) => {
    await saveApiKey(nextKey);
    setApiKey(nextKey.trim());
  }, []);

  const updateSettings = useCallback(async (partial: Partial<BmoSettings>) => {
    setSettings((prev) => {
      const merged = { ...prev, ...partial };
      ttsRef.current?.updateSettings(merged);
      void saveSettings(merged);
      return merged;
    });
  }, []);

  const clearMessages = useCallback(async () => {
    await clearChatHistory();
    setMessages([
      {
        id: makeId(),
        role: 'bmo',
        text: 'Memória limpa! O que vamos fazer agora?',
        timestamp: Date.now(),
      },
    ]);
  }, []);

  const addSystemNotice = useCallback(
    (text: string) => {
      appendMessage({
        id: makeId(),
        role: 'system',
        text,
        timestamp: Date.now(),
        source: 'system',
      });
    },
    [appendMessage]
  );

  const stopSpeaking = useCallback(() => {
    ttsRef.current?.stopAll();
  }, []);

  const listSavedCredentials = useCallback(() => listCredentialSummaries(), []);
  const saveVaultCredential = useCallback(async (input: SaveCredentialInput) => {
    await saveCredential(input);
  }, []);
  const deleteVaultCredential = useCallback(async (id: string) => {
    await deleteCredential(id);
  }, []);

  const value = useMemo<BmoContextValue>(
    () => ({
      ready,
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
      registerCameraHandle: (h) => {
        cameraRef.current = h;
      },
      registerBrowserHandle: (h) => {
        browserRef.current = h;
      },
      updateApiKey,
      updateSettings,
      clearMessages,
      addSystemNotice,
      sendUserMessage,
      analyzeCameraScene,
      analyzeBrowserScreen,
      stopSpeaking,
      toggleGeminiLive,
      sendLiveAudioPcm,
      credentialPrompt,
      submitCredentialPrompt,
      cancelCredentialPrompt,
      confirmationPrompt,
      approveConfirmation,
      denyConfirmation,
      listSavedCredentials,
      saveVaultCredential,
      deleteVaultCredential,
    }),
      [
        agentStatusText,
        addSystemNotice,
        analyzeBrowserScreen,
        analyzeCameraScene,
        apiKey,
        approveConfirmation,
        browserVisible,
        busy,
        cameraVisible,
        cancelCredentialPrompt,
        clearMessages,
        confirmationPrompt,
        credentialPrompt,
        deleteVaultCredential,
        denyConfirmation,
        listSavedCredentials,
        liveConnected,
        messages,
        mood,
        mouthLevel,
        ready,
        saveVaultCredential,
        sendLiveAudioPcm,
        sendUserMessage,
        settings,
        speaking,
        stopSpeaking,
        submitCredentialPrompt,
        toggleGeminiLive,
        updateApiKey,
        updateSettings,
      ]
  );

  return <BmoContext.Provider value={value}>{children}</BmoContext.Provider>;
};

export function useBmo(): BmoContextValue {
  const ctx = useContext(BmoContext);
  if (!ctx) {
    throw new Error('useBmo deve ser usado dentro de BmoProvider');
  }
  return ctx;
}
