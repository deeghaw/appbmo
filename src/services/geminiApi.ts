import { buildSystemInstruction } from '../config/defaults';
import type { BmoSettings } from '../types/bmo';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

export interface GeminiPart {
  text?: string;
  inlineData?: {
    mimeType: string;
    data: string;
  };
  functionCall?: {
    name: string;
    args?: Record<string, unknown>;
  };
  functionResponse?: {
    name: string;
    response: Record<string, unknown>;
  };
}

export interface GeminiContent {
  role: 'user' | 'model' | 'function';
  parts: GeminiPart[];
}

export interface GeminiModelInfo {
  name: string;
  id: string;
  displayName: string;
  description?: string;
  inputTokenLimit?: number;
  outputTokenLimit?: number;
  supportedGenerationMethods: string[];
}

class GeminiApiError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = 'GeminiApiError';
  }
}

async function tryModelsSequentially<T>(
  models: string[],
  request: (model: string) => Promise<T>,
  isSuccessful: (result: T) => boolean = () => true
): Promise<T> {
  const orderedModels = Array.from(
    new Set(models.map((model) => model.replace(/^models\//, '').trim()).filter(Boolean))
  );
  if (orderedModels.length === 0) {
    throw new Error('Selecione ao menos um modelo Gemini nas configurações.');
  }

  const failures: string[] = [];
  for (const model of orderedModels) {
    try {
      const result = await request(model);
      if (isSuccessful(result)) return result;
      failures.push(`${model}: resposta vazia`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'falha desconhecida';
      failures.push(`${model}: ${message}`);
      if (error instanceof GeminiApiError && error.status === 401) throw error;
    }
  }

  throw new Error(`Todos os modelos selecionados falharam. ${failures.join(' | ')}`);
}

export function getBmoToolDeclarations(settings: BmoSettings) {
  const declarations: Record<string, unknown>[] = [
    {
      name: 'camera_look',
      description:
        'Captura uma imagem em tempo real da câmera do dispositivo (frontal ou traseira) para ver o mundo ao redor e responder ou comentar sobre o ambiente.',
      parameters: {
        type: 'OBJECT',
        properties: {
          reason: {
            type: 'STRING',
            description: 'O que o BMO quer observar na câmera.',
          },
        },
        required: ['reason'],
      },
    },
  ];

  if (settings.browserEnabled) {
    declarations.push(
      {
        name: 'browser_navigate',
        description:
          'Abre uma URL http/https no navegador interno do app ou faz uma pesquisa no Google (se receber um termo de busca ou URL). Endereços locais/privados podem ser bloqueados por segurança.',
        parameters: {
          type: 'OBJECT',
          properties: {
            urlOrQuery: {
              type: 'STRING',
              description: 'URL completa (https://...) ou termo de busca para pesquisar no Google.',
            },
          },
          required: ['urlOrQuery'],
        },
      },
      {
        name: 'browser_observe',
        description:
          'Captura a visão computacional da tela atual do navegador interno (screenshot + elementos clicáveis e texto visível) para enxergar o que está na página.',
        parameters: {
          type: 'OBJECT',
          properties: {
            reason: {
              type: 'STRING',
              description: 'Motivo da inspeção visual da tela do navegador.',
            },
          },
          required: ['reason'],
        },
      },
      {
        name: 'browser_click',
        description:
          'Clica em um elemento interativo da página aberta no navegador interno usando o seletor CSS ou texto visível do botão/link.',
        parameters: {
          type: 'OBJECT',
          properties: {
            target: {
              type: 'STRING',
              description: 'Seletor CSS (ex: "#btn", "a.link") ou texto visível exato do botão/link.',
            },
          },
          required: ['target'],
        },
      },
      {
        name: 'browser_type',
        description:
          'Digita texto em um campo de busca ou formulário no navegador interno e opcionalmente envia.',
        parameters: {
          type: 'OBJECT',
          properties: {
            target: {
              type: 'STRING',
              description: 'Seletor CSS, placeholder ou aria-label do campo de texto.',
            },
            text: {
              type: 'STRING',
              description: 'Texto a digitar no campo.',
            },
            submit: {
              type: 'BOOLEAN',
              description: 'Se deve pressionar Enter / enviar o formulário após digitar.',
            },
          },
          required: ['target', 'text'],
        },
      },
      {
        name: 'browser_scroll',
        description: 'Rola a página do navegador interno para cima ou para baixo.',
        parameters: {
          type: 'OBJECT',
          properties: {
            direction: {
              type: 'STRING',
              enum: ['down', 'up'],
              description: 'Direção da rolagem.',
            },
          },
          required: ['direction'],
        },
      },
      {
        name: 'browser_press_key',
        description:
          'Envia uma tecla para o elemento focado na página (útil para Enter, Tab, Escape ou navegação por teclado).',
        parameters: {
          type: 'OBJECT',
          properties: {
            key: {
              type: 'STRING',
              enum: ['Enter', 'Tab', 'Escape', 'ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Backspace'],
              description: 'Tecla a enviar.',
            },
          },
          required: ['key'],
        },
      },
      {
        name: 'browser_wait',
        description:
          'Aguarda um curto período para a página terminar de carregar ou uma animação terminar, e então devolve uma nova captura da tela.',
        parameters: {
          type: 'OBJECT',
          properties: {
            milliseconds: {
              type: 'NUMBER',
              description: 'Tempo de espera entre 250 e 5000 ms.',
            },
          },
          required: ['milliseconds'],
        },
      },
      {
        name: 'browser_back',
        description: 'Volta para a página anterior no histórico do navegador interno e captura a tela.',
        parameters: { type: 'OBJECT', properties: {} },
      },
      {
        name: 'browser_forward',
        description: 'Avança para a próxima página no histórico do navegador interno e captura a tela.',
        parameters: { type: 'OBJECT', properties: {} },
      },
      {
        name: 'browser_reload',
        description: 'Recarrega a página atual do navegador interno e captura a tela.',
        parameters: { type: 'OBJECT', properties: {} },
      }
    );

    if (settings.credentialsEnabled) {
      declarations.push(
        {
          name: 'browser_login',
          description:
            'Faz login na página atual usando o cofre criptografado do dispositivo. Se não houver credencial salva para o site, abre um formulário seguro para o próprio usuário digitar usuário e senha (a senha nunca é enviada ao modelo). Nunca peça senha no chat: use esta ferramenta.',
          parameters: {
            type: 'OBJECT',
            properties: {
              reason: {
                type: 'STRING',
                description: 'Por que o login é necessário para concluir a tarefa.',
              },
              submit: {
                type: 'BOOLEAN',
                description: 'Se deve enviar o formulário de login após preencher (padrão: true).',
              },
            },
            required: ['reason'],
          },
        },
        {
          name: 'browser_enter_verification_code',
          description:
            'Solicita ao usuário, em formulário seguro, o código de verificação/2FA exibido por SMS, e-mail ou app autenticador e preenche o campo OTP da página. O código não é armazenado.',
          parameters: {
            type: 'OBJECT',
            properties: {
              reason: {
                type: 'STRING',
                description: 'Motivo do código (ex.: confirmação em duas etapas do site).',
              },
            },
            required: ['reason'],
          },
        },
        {
          name: 'browser_list_credentials',
          description:
            'Lista apenas os sites e usuários (mascarados) salvos no cofre criptografado, para saber onde já existe login disponível. Nunca retorna senhas.',
          parameters: { type: 'OBJECT', properties: {} },
        }
      );
    }
  }

  if (settings.webhookEnabled && settings.webhookUrl.trim()) {
    declarations.push({
      name: 'send_webhook',
      description: 'Envia um evento JSON para o webhook de automação configurado pelo usuário.',
      parameters: {
        type: 'OBJECT',
        properties: {
          event: { type: 'STRING', description: 'Nome do evento' },
          payloadJson: { type: 'STRING', description: 'Objeto JSON serializado com os dados' },
        },
        required: ['event', 'payloadJson'],
      },
    });
  }

  return [{ functionDeclarations: declarations }];
}

/**
 * Fetches available Gemini models using header authentication (avoids leaking key in URL logs).
 */
export async function listAvailableGeminiModels(apiKey: string): Promise<GeminiModelInfo[]> {
  const key = apiKey.trim();
  if (!key) {
    throw new Error('Informe uma chave de API do Google AI.');
  }

  const res = await fetch(`${GEMINI_API_BASE}/models?pageSize=100`, {
    method: 'GET',
    headers: {
      'x-goog-api-key': key,
    },
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Erro ${res.status} ao validar API Key: ${errText.slice(0, 180)}`);
  }

  const json = (await res.json()) as {
    models?: {
      name?: string;
      displayName?: string;
      description?: string;
      inputTokenLimit?: number;
      outputTokenLimit?: number;
      supportedGenerationMethods?: string[];
    }[];
  };

  return (json.models ?? [])
    .filter((m) => typeof m.name === 'string')
    .map((m) => {
      const fullName = m.name ?? '';
      return {
        name: fullName,
        id: fullName.replace(/^models\//, ''),
        displayName: m.displayName || fullName.replace(/^models\//, ''),
        description: m.description,
        inputTokenLimit: m.inputTokenLimit,
        outputTokenLimit: m.outputTokenLimit,
        supportedGenerationMethods: m.supportedGenerationMethods ?? [],
      };
    });
}

export interface GenerateContentResponse {
  text: string;
  functionCalls: { name: string; args: Record<string, unknown> }[];
  rawModelContent?: GeminiContent;
}

export async function generateGeminiContentWithFallback(params: {
  apiKey: string;
  models: string[];
  settings: BmoSettings;
  contents: GeminiContent[];
  includeTools?: boolean;
}): Promise<GenerateContentResponse> {
  const { models, ...requestParams } = params;
  return tryModelsSequentially(
    models,
    (model) => generateGeminiContent({ ...requestParams, model }),
    (result) => Boolean(result.text || result.functionCalls.length > 0)
  );
}

export async function generateGeminiContent(params: {
  apiKey: string;
  model: string;
  settings: BmoSettings;
  contents: GeminiContent[];
  includeTools?: boolean;
}): Promise<GenerateContentResponse> {
  const { apiKey, model, settings, contents, includeTools = true } = params;
  const cleanModel = model.replace(/^models\//, '').trim() || 'gemini-2.5-flash';

  const body: Record<string, unknown> = {
    systemInstruction: {
      parts: [{ text: buildSystemInstruction(settings) }],
    },
    contents,
    generationConfig: {
      temperature: 0.75,
      maxOutputTokens: 1024,
    },
  };

  if (includeTools) {
    body.tools = getBmoToolDeclarations(settings);
  }

  const res = await fetch(`${GEMINI_API_BASE}/models/${encodeURIComponent(cleanModel)}:generateContent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey.trim(),
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new GeminiApiError(
      res.status,
      `Gemini API (${res.status}): ${errText.slice(0, 220)}`
    );
  }

  const data = (await res.json()) as {
    candidates?: {
      content?: {
        role?: string;
        parts?: GeminiPart[];
      };
    }[];
  };

  const parts = data.candidates?.[0]?.content?.parts ?? [];
  const textParts: string[] = [];
  const functionCalls: { name: string; args: Record<string, unknown> }[] = [];

  for (const part of parts) {
    if (part.text) textParts.push(part.text);
    if (part.functionCall?.name) {
      functionCalls.push({
        name: part.functionCall.name,
        args: part.functionCall.args ?? {},
      });
    }
  }

  return {
    text: textParts.join('\n').trim(),
    functionCalls,
    rawModelContent: parts.length > 0 ? { role: 'model', parts } : undefined,
  };
}

/**
 * Helper to transcribe & interpret a recorded audio clip via Gemini Multimodal when native STT is unavailable.
 */
export async function transcribeAudioWithGemini(params: {
  apiKey: string;
  model: string;
  audioBase64: string;
  mimeType: string;
  language: string;
}): Promise<string> {
  const cleanModel = params.model.replace(/^models\//, '').trim() || 'gemini-2.5-flash';
  const res = await fetch(`${GEMINI_API_BASE}/models/${encodeURIComponent(cleanModel)}:generateContent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': params.apiKey.trim(),
    },
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: `Transcreva exatamente o que foi falado neste áudio (idioma provável: ${params.language}). Retorne APENAS a transcrição limpa, sem comentários extras. Se houver apenas silêncio ou ruído ininteligível, retorne string vazia.`,
            },
            {
              inlineData: {
                mimeType: params.mimeType,
                data: params.audioBase64,
              },
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.0,
        maxOutputTokens: 256,
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new GeminiApiError(
      res.status,
      `Gemini API (${res.status}): ${errText.slice(0, 220)}`
    );
  }

  const data = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
  };

  return (data.candidates?.[0]?.content?.parts ?? [])
    .map((p) => p.text ?? '')
    .join(' ')
    .trim();
}

export async function transcribeAudioWithFallback(params: {
  apiKey: string;
  models: string[];
  audioBase64: string;
  mimeType: string;
  language: string;
}): Promise<string> {
  const { models, ...transcriptionParams } = params;
  return tryModelsSequentially(models, (model) =>
    transcribeAudioWithGemini({ ...transcriptionParams, model })
  );
}
