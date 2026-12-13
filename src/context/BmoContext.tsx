import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { BmoMood } from '../components/bmo/bmoGeometry';
import type { InternalBrowserHandle } from '../components/browser/InternalBrowserPanel';
import type { CameraVisionHandle } from '../components/vision/CameraVisionPanel';
import { DEFAULT_BMO_SETTINGS } from '../config/defaults';
import {
  type GeminiContent,
  type GeminiPart,
  generateGeminiContent,
} from '../services/geminiApi';
import { GeminiLiveClient, type LiveToolCall } from '../services/geminiLive';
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
import type { BmoSettings, BrowserSnapshot, ChatMessage } from '../types/bmo';

interface BmoContextValue {
  ready: boolean;
  apiKey: string;
  settings: BmoSettings;
  messages: ChatMessage[];
  mood: BmoMood;
  speaking: boolean;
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
  speakQuickAck: (text: string) => void;
  toggleGeminiLive: () => void;
  sendLiveAudioPcm: (base64Pcm16k: string) => void;
}

const BmoContext = createContext<BmoContextValue | null>(null);

const SENSITIVE_ACTION_PATTERN =
  /\b(comprar|finalizar compra|pagar|checkout|buy now|place order|confirmar pagamento|excluir conta|deletar|delete account|transferir|pix)\b/i;

function makeId(): string {
  return `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function toGeminiHistory(messages: ChatMessage[]): GeminiContent[] {
  return messages
    .filter((m) => m.role === 'user' || m.role === 'bmo')
    .slice(-16)
    .map((m) => ({
      role: m.role === 'bmo' ? 'model' : 'user',
      parts: [{ text: m.text }],
    }));
}

export const BmoProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [ready, setReady] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [settings, setSettings] = useState<BmoSettings>(DEFAULT_BMO_SETTINGS);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [mood, setMood] = useState<BmoMood>('idle');
  const [speaking, setSpeaking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [agentStatusText, setAgentStatusText] = useState('');
  const [liveConnected, setLiveConnected] = useState(false);

  const [cameraVisible, setCameraVisible] = useState(false);
  const [browserVisible, setBrowserVisible] = useState(false);

  const cameraRef = useRef<CameraVisionHandle | null>(null);
  const browserRef = useRef<InternalBrowserHandle | null>(null);
  const externalWsRef = useRef<WebSocket | null>(null);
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
    ttsRef.current = new BmoTtsService(DEFAULT_BMO_SETTINGS, (isSpeaking) => {
      setSpeaking(isSpeaking);
      setMood((prev) => {
        if (isSpeaking) return 'speaking';
        return prev === 'speaking' ? 'idle' : prev;
      });
    });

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
              ? 'Oi! Eu sou o BMO! Pode me chamar de "Bimo" pelo microfone, mostrar o mundo pela câmera ou pedir pra eu pesquisar coisas no navegador!'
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

  // Optional external WebSocket bridge (compatible with chatube overlay protocol)
  useEffect(() => {
    if (!settings.externalWsEnabled || !settings.externalWsUrl.trim()) {
      if (externalWsRef.current) {
        externalWsRef.current.close();
        externalWsRef.current = null;
      }
      return;
    }

    try {
      const ws = new WebSocket(settings.externalWsUrl.trim());
      externalWsRef.current = ws;
      return () => {
        ws.close();
        externalWsRef.current = null;
      };
    } catch {
      return undefined;
    }
  }, [settings.externalWsEnabled, settings.externalWsUrl]);

  const appendMessage = useCallback((msg: ChatMessage) => {
    setMessages((prev) => {
      const next = [...prev, msg].slice(-60);
      void saveChatHistory(next);
      return next;
    });
  }, []);

  const forwardExternalOverlay = useCallback((msg: ChatMessage) => {
    const ws = externalWsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(
          JSON.stringify({
            event: 'messages',
            data: [{ id: msg.id, message: msg.text }],
          })
        );
      } catch {
        // Ignore bridge send error
      }
    }
  }, []);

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

      if (!settingsRef.current.browserEnabled) {
        return { response: { ok: false, error: 'Navegador interno desativado nas configurações.' } };
      }

      if (
        name === 'browser_navigate' ||
        name === 'browser_observe' ||
        name === 'browser_click' ||
        name === 'browser_type' ||
        name === 'browser_scroll'
      ) {
        setMood('browsing');
        if (!browserVisible) {
          setBrowserVisible(true);
          await new Promise((r) => setTimeout(r, 500));
        }
      }

      const browser = browserRef.current;
      if (!browser) {
        return {
          response: { ok: false, error: 'Navegador interno ainda está carregando.' },
        };
      }

      if (name === 'browser_navigate') {
        const urlOrQuery = String(args.urlOrQuery ?? '');
        setAgentStatusText(`Abrindo: ${urlOrQuery.slice(0, 38)}...`);
        const snap = await browser.navigate(urlOrQuery);
        return {
          response: {
            ok: true,
            url: snap.url,
            title: snap.title,
            textSummary: snap.textSummary,
            interactiveElements: snap.elements.slice(0, 25),
          },
          imageBase64: snap.screenshotBase64,
        };
      }

      if (name === 'browser_observe') {
        setAgentStatusText('Analisando tela do navegador (Visão Computacional)...');
        const snap = await browser.observe();
        return {
          response: {
            ok: true,
            url: snap.url,
            title: snap.title,
            textSummary: snap.textSummary,
            interactiveElements: snap.elements.slice(0, 25),
          },
          imageBase64: snap.screenshotBase64,
        };
      }

      if (name === 'browser_click') {
        const target = String(args.target ?? '');
        if (
          settingsRef.current.requireConfirmSensitiveActions &&
          SENSITIVE_ACTION_PATTERN.test(target)
        ) {
          return {
            response: {
              ok: false,
              requiresUserConfirmation: true,
              error: `Ação sensível bloqueada ("${target}"). Peça confirmação explícita ao usuário antes de prosseguir.`,
            },
          };
        }
        setAgentStatusText(`Clicando em "${target.slice(0, 30)}"...`);
        const clickMsg = await browser.clickTarget(target);
        const snap = await browser.observe();
        return {
          response: {
            ok: true,
            actionResult: clickMsg,
            url: snap.url,
            title: snap.title,
            textSummary: snap.textSummary,
            interactiveElements: snap.elements.slice(0, 20),
          },
          imageBase64: snap.screenshotBase64,
        };
      }

      if (name === 'browser_type') {
        const target = String(args.target ?? '');
        const text = String(args.text ?? '');
        const submit = args.submit !== false;
        setAgentStatusText(`Digitando "${text.slice(0, 25)}"...`);
        const typeMsg = await browser.typeTarget(target, text, submit);
        const snap = await browser.observe();
        return {
          response: {
            ok: true,
            actionResult: typeMsg,
            url: snap.url,
            title: snap.title,
            textSummary: snap.textSummary,
            interactiveElements: snap.elements.slice(0, 20),
          },
          imageBase64: snap.screenshotBase64,
        };
      }

      if (name === 'browser_scroll') {
        const dir = args.direction === 'up' ? 'up' : 'down';
        setAgentStatusText(`Rolando página (${dir === 'down' ? 'baixo' : 'cima'})...`);
        const scrollMsg = await browser.scroll(dir);
        const snap = await browser.observe();
        return {
          response: {
            ok: true,
            actionResult: scrollMsg,
            url: snap.url,
            textSummary: snap.textSummary,
            interactiveElements: snap.elements.slice(0, 20),
          },
          imageBase64: snap.screenshotBase64,
        };
      }

      if (name === 'send_webhook') {
        const webhookUrl = settingsRef.current.webhookUrl.trim();
        if (!settingsRef.current.webhookEnabled || !webhookUrl) {
          return { response: { ok: false, error: 'Webhook não configurado.' } };
        }
        try {
          const res = await fetch(webhookUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              event: String(args.event ?? 'bmo_event'),
              payload: String(args.payloadJson ?? '{}'),
              timestamp: Date.now(),
            }),
          });
          return { response: { ok: res.ok, status: res.status } };
        } catch (e) {
          return { response: { ok: false, error: e instanceof Error ? e.message : 'Erro HTTP' } };
        }
      }

      return { response: { ok: false, error: `Ferramenta desconhecida: ${name}` } };
    },
    [browserVisible, cameraVisible]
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
          forwardExternalOverlay(msg);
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
  }, [appendMessage, executeToolCall, forwardExternalOverlay]);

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

        const maxSteps = Math.max(1, Math.min(12, settingsRef.current.browserMaxSteps));
        let finalReply = '';
        let stepToolsUsed: string[] = [];

        for (let step = 0; step < maxSteps; step++) {
          const res = await generateGeminiContent({
            apiKey: apiKeyRef.current,
            model: settingsRef.current.textVisionModel,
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
            const wrapUp = await generateGeminiContent({
              apiKey: apiKeyRef.current,
              model: settingsRef.current.textVisionModel,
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
        forwardExternalOverlay(bmoMsg);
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
    [appendMessage, cameraVisible, executeToolCall, forwardExternalOverlay]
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

  const speakQuickAck = useCallback((text: string) => {
    ttsRef.current?.stopAll();
    ttsRef.current?.enqueueText(text);
  }, []);

  const value = useMemo<BmoContextValue>(
    () => ({
      ready,
      apiKey,
      settings,
      messages,
      mood,
      speaking,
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
      speakQuickAck,
      toggleGeminiLive,
      sendLiveAudioPcm,
    }),
      [
        agentStatusText,
        addSystemNotice,
        analyzeBrowserScreen,
        analyzeCameraScene,
        apiKey,
        browserVisible,
        busy,
        cameraVisible,
        clearMessages,
        liveConnected,
        messages,
        mood,
        ready,
        sendLiveAudioPcm,
        sendUserMessage,
        settings,
        speakQuickAck,
        speaking,
        stopSpeaking,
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
