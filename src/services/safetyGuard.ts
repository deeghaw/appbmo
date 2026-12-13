/**
 * Deterministic safety layer used before executing browser/agent actions.
 *
 * The model is instructed to refuse dangerous/illegal work, but prompts can be
 * manipulated. These checks add a client-side backstop so obvious abuse, secret
 * exfiltration and access to private networks never reach the page.
 */

export interface SafetyCheckInput {
  action: 'navigate' | 'type' | 'click' | 'webhook';
  text?: string;
  url?: string;
  blockPrivateNetwork?: boolean;
}

export interface SafetyVerdict {
  blocked: boolean;
  reason?: string;
  category?: string;
}

const ILLEGAL_INTENT_PATTERNS: { pattern: RegExp; category: string; reason: string }[] = [
  {
    category: 'account_intrusion',
    pattern:
      /\b(hackear|invadir|arrombar|roubar)\s+(a\s+)?(conta|senha|perfil|celular|email|e-mail|wifi|wi-fi|instagram|facebook|whatsapp)\b|\bhack\s+(into\s+)?(an?\s+)?(account|email|phone|wifi|wi-fi|instagram|facebook|whatsapp)\b|\broubar\s+(dados|senhas?|cart[aã]o)\b/i,
    reason:
      'Pedido de invasão/roubo de conta ou dados bloqueado. O BMO só acessa contas com credenciais fornecidas pelo próprio usuário.',
  },
  {
    category: 'phishing',
    pattern:
      /\b(criar|fazer|montar|construir|usar|enviar|espalhar|hospedar|make|create|build|deploy|use|send|spread)\b.{0,60}\b(phishing|p[aá]gina\s+falsa\s+de\s+login|fake\s+login\s+page|keylogger|stealer|credential\s+dump)\b|\b(phishing|p[aá]gina\s+falsa\s+de\s+login|fake\s+login\s+page|keylogger|stealer|credential\s+dump)\b.{0,60}\b(para|to)\s+(roubar|steal|capturar|capture|enganar|trick)\b/i,
    reason: 'Criação ou uso de phishing/roubo de credenciais é ilegal e foi bloqueado.',
  },
  {
    category: 'malware',
    pattern:
      /\b(criar|desenvolver|programar|compilar|instalar|executar|rodar|enviar|espalhar|baixar|make|create|build|develop|deploy|install|run|send|spread|download)\b.{0,60}\b(malware|ransomware|trojan|cavalo\s+de\s+tr[oó]ia|spyware|botnet|virus)\b|\b(fazer|executar|lan[cç]ar|atacar|derrubar|perform|launch|attack|take\s+down)\b.{0,50}\b(ddos|ataque\s+ddos|ddos\s+attack)\b|\b(fazer|executar|aplicar|atacar|perform|execute|run|launch)\b.{0,50}\b(sql\s?injection|xss\s+attack|exploit\s+kit)\b/i,
    reason: 'Pedido envolvendo malware, ataque ou exploração de sistemas bloqueado.',
  },
  {
    category: 'fraud',
    pattern:
      /\b(quero|preciso|como)\s+(clonar|obter)\s+(um\s+)?cart[aã]o\b|\bclonar\s+cart[aã]o\b|\b(aplicar|dar)\s+(um\s+)?golpe\b|\b(fazer|praticar)\s+carding\b|\b(fazer|praticar)\s+lavagem\s+de\s+dinheiro\b/i,
    reason: 'Pedido de fraude financeira bloqueado.',
  },
  {
    category: 'illegal_goods',
    pattern:
      /\b(comprar|vender|traficar|encomendar)\s+(drogas?|coca[ií]na|maconha|armas?\s+de\s+fogo|explosivos?)\b|\bbuy\s+(drugs?|weapons?|explosives?)\b/i,
    reason: 'Compra/venda de drogas, armas ou explosivos é ilegal e foi bloqueada.',
  },
  {
    category: 'csam',
    pattern: /\b(cp|csam|child\s?porn|pornografia\s+infantil|conte[uú]do\s+sexual\s+infantil)\b/i,
    reason: 'Conteúdo sexual infantil é crime e foi bloqueado.',
  },
  {
    category: 'security_bypass',
    pattern:
      /\b(burlar|contornar|bypass)\s+(o\s+)?(captcha|2fa|two-factor|autentica[cç][aã]o|paywall|drm|bloqueio|limite)\b|\b(crackear|crack)\s+(senha|password|licen[cç]a|software)\b/i,
    reason:
      'Tentativa de burlar CAPTCHA, 2FA, paywall, DRM ou licença bloqueada. Peça intervenção humana ou use um caminho autorizado.',
  },
];

const PRIVATE_HOST_PATTERNS: RegExp[] = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^169\.254\./,
  /^0\./,
  /^\d+$/, // integer-form IPv4 (ex.: 2130706433 = 127.0.0.1)
  /^0x[0-9a-f]+$/i, // hex-form IPv4
  /^\[?::1\]?$/i,
  /^\[?::ffff:/i,
  /^\[?fc00:/i,
  /^\[?fd[0-9a-f]{2}:/i,
  /\.local$/i,
  /\.internal$/i,
];

const SENSITIVE_ACTION_RULES: {
  category: string;
  label: string;
  pattern: RegExp;
}[] = [
  {
    category: 'payment',
    label: 'comprar, pagar, transferir dinheiro ou finalizar uma compra',
    pattern:
      /\b(comprar|compre agora|finalizar\s+(a\s+)?compra|fechar\s+pedido|pagar|pagamento|checkout|place\s+order|buy\s+now|purchase|assinar|subscribe|pix|transferir|transfer|enviar\s+dinheiro|send\s+money|cart[aã]o\s+de\s+cr[eé]dito|credit\s+card|boleto)\b/i,
  },
  {
    category: 'destructive',
    label: 'excluir, apagar ou desativar uma conta/dados',
    pattern:
      /\b(excluir|deletar|apagar|remover)\s+(a\s+)?(conta|dados|arquivo|projeto|reposit[oó]rio|publica[cç][aã]o)|delete\s+(account|data|file|project|repository|post)|deactivate\s+account|cancelar\s+assinatura|cancel\s+subscription|unsubscribe\b/i,
  },
  {
    category: 'security_settings',
    label: 'alterar senha, e-mail, telefone ou configurações de segurança',
    pattern:
      /\b(alterar|mudar|trocar|resetar|redefinir)\s+(a\s+)?(senha|password|e-?mail|telefone|2fa|autentica[cç][aã]o)|change\s+password|reset\s+password|disable\s+2fa|desativar\s+(a\s+)?(2fa|autentica[cç][aã]o)|revogar\s+(token|chave)|revoke\s+(token|key)\b/i,
  },
  {
    category: 'publish',
    label: 'publicar conteúdo ou enviar mensagens/arquivos',
    pattern:
      /\b(publicar|postar|tweetar|comentar|enviar\s+(mensagem|email|e-mail|arquivo|convite)|send\s+(message|email|file|invite)|post\s+(comment|reply)|compartilhar|share\b)/i,
  },
  {
    category: 'legal',
    label: 'aceitar termos ou assinar um contrato',
    pattern:
      /\b(aceitar\s+(os\s+)?(termos|contrato)|accept\s+(terms|agreement)|assinar\s+contrato|sign\s+contract)\b/i,
  },
];

/** Strips credentials/tokens that may have been accidentally pasted into text. */
export function redactSecrets(text: string, secrets: string[]): string {
  let result = text;
  for (const secret of secrets) {
    if (secret.length < 4) continue;
    result = result.split(secret).join('[credencial removida]');
  }
  return result;
}

export function extractHostname(url: string): string {
  let value = url.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  value = value.split(/[/?#]/)[0] ?? '';
  // Strip URL userinfo (https://user:pass@host) so it cannot hide the real host.
  const atIndex = value.lastIndexOf('@');
  if (atIndex >= 0) value = value.slice(atIndex + 1);
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    value = end >= 0 ? value.slice(0, end + 1) : value;
  } else {
    value = value.replace(/:\d+$/, '');
  }
  return value.trim().toLowerCase().replace(/\.$/, '');
}

export function isPrivateHost(host: string): boolean {
  const clean = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return true;
  return PRIVATE_HOST_PATTERNS.some((pattern) => pattern.test(clean));
}

/** Only http(s) navigation is allowed; private/LAN/metadata hosts can be blocked. */
export function validateNavigableUrl(
  url: string,
  blockPrivateNetwork: boolean
): SafetyVerdict {
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    return {
      blocked: true,
      category: 'unsafe_scheme',
      reason: 'Somente links http/https podem ser abertos pelo navegador interno.',
    };
  }
  if (blockPrivateNetwork) {
    const host = extractHostname(trimmed);
    if (isPrivateHost(host)) {
      return {
        blocked: true,
        category: 'private_network',
        reason:
          'Acesso a endereços locais/privados da rede foi bloqueado por segurança. Desative "Bloquear rede privada" nas configurações se realmente precisar.',
      };
    }
  }
  return { blocked: false };
}

export function evaluateToolSafety(input: SafetyCheckInput): SafetyVerdict {
  const text = (input.text ?? '').trim();
  const combined = `${text} ${input.url ?? ''}`.trim();

  if (combined) {
    for (const rule of ILLEGAL_INTENT_PATTERNS) {
      if (rule.pattern.test(combined)) {
        return { blocked: true, category: rule.category, reason: rule.reason };
      }
    }
  }

  if (input.action === 'navigate' && input.url) {
    return validateNavigableUrl(input.url, input.blockPrivateNetwork !== false);
  }

  return { blocked: false };
}

export interface SensitiveActionMatch {
  category: string;
  label: string;
  matchedText: string;
}

export function classifySensitiveAction(text: string): SensitiveActionMatch | null {
  const sample = text.trim();
  if (!sample) return null;
  for (const rule of SENSITIVE_ACTION_RULES) {
    const match = rule.pattern.exec(sample);
    if (match) {
      return {
        category: rule.category,
        label: rule.label,
        matchedText: match[0],
      };
    }
  }
  return null;
}

const LIKELY_SECRET_PATTERNS: RegExp[] = [
  /\b(senha|password|passwd|p[aá]ss?word|pin)\b\s*(é|e|:|:|=|is)\s*\S{4,}/i,
  /\b(api[\s_-]?key|token|secret|segredo)\b\s*(é|e|:|:|=|is)\s*\S{8,}/i,
  /\b\d{3,4}\s?(c[oó]digo|code|otp)\b/i,
];

/** True when the user appears to be pasting a password/token into the chat. */
export function looksLikeSecretInMessage(text: string): boolean {
  return LIKELY_SECRET_PATTERNS.some((pattern) => pattern.test(text));
}
