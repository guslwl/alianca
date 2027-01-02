import { getAuthEnv } from "@/infra/env";
import nodemailer from "nodemailer";
import { type AppErrorOptions, ServiceError } from "@/infra/errors";

export interface SendEmailInput {
  to: string;
  subject: string;
  text: string;
  html: string;
  idempotencyKey?: string;
}

interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

export type OutboxEventType =
  | "cycle_open"
  | "cycle_grace"
  | "cycle_missed_digest"
  | "cycle_zero_submissions"
  | "help_request";

interface CycleOpenPayload {
  group_name: string;
  cycle_number: number;
  closes_at: string;
  timezone: string;
}

interface CycleGracePayload {
  group_name: string;
  cycle_number: number;
  grace_ends_at: string;
  timezone: string;
}

interface CycleMissedDigestPayload {
  group_name: string;
  cycle_number: number;
  missed_names: string[];
}

interface CycleZeroSubmissionsPayload {
  group_name: string;
  cycle_number: number;
  next_opens_at: string | null;
  timezone: string;
}

interface HelpRequestPayload {
  requester_name: string;
  group_name: string;
}

export interface OutboxPayloadMap {
  cycle_open: CycleOpenPayload;
  cycle_grace: CycleGracePayload;
  cycle_missed_digest: CycleMissedDigestPayload;
  cycle_zero_submissions: CycleZeroSubmissionsPayload;
  help_request: HelpRequestPayload;
}

const DEFAULT_MEMBER_NAME = "Alguém do grupo";

export class EmailDeliveryError extends ServiceError {
  public readonly retryable: boolean;
  public readonly reason: string;
  public readonly retryAfterSeconds: number | undefined;

  constructor({
    retryable,
    reason,
    retryAfterSeconds,
    ...options
  }: AppErrorOptions & {
    retryable: boolean;
    reason: string;
    retryAfterSeconds?: number;
  }) {
    super(options);
    this.name = "EmailDeliveryError";
    this.retryable = retryable;
    this.reason = reason;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function parseRetryAfterSeconds(header: string | null): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return undefined;
  return Math.min(3600, Math.max(60, parsed));
}

async function sendViaSmtp(
  input: SendEmailInput,
  from: string,
  host: string,
  port: number,
): Promise<void> {
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: false,
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 10000,
  });

  try {
    await transporter.sendMail({
      from,
      to: input.to,
      subject: input.subject,
      text: input.text,
      html: input.html,
    });
  } catch (error) {
    throw new EmailDeliveryError({
      retryable: true,
      reason: "smtp_error",
      message: "Não foi possível enviar o e-mail.",
      cause: error,
    });
  } finally {
    transporter.close();
  }
}

async function sendViaResend(
  input: SendEmailInput,
  from: string,
  apiKey: string,
): Promise<void> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };

  if (input.idempotencyKey) {
    headers["Idempotency-Key"] = input.idempotencyKey;
  }

  let response: Response;
  try {
    response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(8_000),
      body: JSON.stringify({
        from,
        to: [input.to],
        subject: input.subject,
        text: input.text,
        html: input.html,
      }),
    });
  } catch (error) {
    const isTimeout =
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError");
    throw new EmailDeliveryError({
      retryable: true,
      reason: isTimeout ? "resend_timeout" : "resend_network_error",
      message: "Não foi possível conectar ao serviço de e-mail.",
      cause: error,
    });
  }

  if (!response.ok) {
    const responseText = await response.text().catch(() => "");
    const retryable =
      response.status === 408 ||
      response.status === 429 ||
      response.status >= 500;
    const retryAfterSeconds =
      response.status === 429
        ? parseRetryAfterSeconds(response.headers.get("retry-after"))
        : undefined;
    throw new EmailDeliveryError({
      retryable,
      reason: `resend_http_${response.status}`,
      retryAfterSeconds,
      message: "O provedor de e-mail recusou o envio.",
      cause: new Error(`Resend HTTP ${response.status}: ${responseText}`),
    });
  }
}

export async function sendEmail(input: SendEmailInput): Promise<void> {
  const { from, transport } = getAuthEnv();
  if (transport.kind === "smtp") {
    return sendViaSmtp(input, from, transport.host, transport.port);
  }
  return sendViaResend(input, from, transport.apiKey);
}

export async function sendMagicLinkEmail({
  to,
  verifyUrl,
  idempotencyKey,
}: {
  to: string;
  verifyUrl: string;
  idempotencyKey?: string;
}): Promise<void> {
  const subject = "Seu link de acesso ao Aliança";
  const text = [
    "Use o link abaixo para entrar no Aliança.",
    "Ele vale por 15 minutos e pode ser usado uma única vez.",
    "",
    verifyUrl,
    "",
    "Se você não pediu este acesso, pode ignorar esta mensagem.",
  ].join("\n");

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #1C1917; max-width: 480px; margin: 0 auto; padding: 24px;">
      <p style="font-size: 16px; line-height: 1.5; margin: 0 0 16px;">
        Use o botão abaixo para entrar no Aliança. O link vale por 15 minutos e funciona uma única vez.
      </p>
      <p style="margin: 0 0 24px;">
        <a href="${verifyUrl}" style="display: inline-block; background-color: #2D5A47; color: #FAF7F2; text-decoration: none; padding: 12px 20px; border-radius: 8px; font-weight: 600;">
          Abrir link de acesso
        </a>
      </p>
      <p style="font-size: 13px; color: #57534E; line-height: 1.5; margin: 0;">
        Se você não pediu este acesso, pode ignorar esta mensagem.
      </p>
    </div>
  `.trim();

  await sendEmail({
    to,
    subject,
    text,
    html,
    idempotencyKey,
  });
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function sanitizeDisplayText(value: string, fallback = ""): string {
  const cleaned = value
    .replace(
      /[\p{Cc}\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]+/gu,
      " ",
    )
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned || fallback;
}

function formatInTimezone(
  iso: string,
  timezone: string,
  includeTime: boolean,
): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const options: Intl.DateTimeFormatOptions = includeTime
    ? {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }
    : {
        day: "2-digit",
        month: "2-digit",
      };
  try {
    return new Intl.DateTimeFormat("pt-BR", {
      ...options,
      timeZone: timezone,
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat("pt-BR", {
      ...options,
      timeZone: "America/Sao_Paulo",
    }).format(date);
  }
}

function formatPortugueseList(items: string[]): string {
  const cleaned = items.map((item) =>
    sanitizeDisplayText(item, DEFAULT_MEMBER_NAME),
  );
  if (cleaned.length === 0) return DEFAULT_MEMBER_NAME;
  if (cleaned.length === 1) return cleaned[0];
  if (cleaned.length === 2) return `${cleaned[0]} e ${cleaned[1]}`;
  return `${cleaned.slice(0, -1).join(", ")} e ${cleaned.at(-1)}`;
}

function wrapMuralHtml(paragraphs: string[], muralUrl: string): string {
  const body = paragraphs
    .map(
      (paragraph) =>
        `<p style="font-size: 16px; line-height: 1.5; margin: 0 0 16px;">${escapeHtml(paragraph)}</p>`,
    )
    .join("\n      ");

  return `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #1F1D19; max-width: 480px; margin: 0 auto; padding: 24px;">
      ${body}
      <p style="margin: 0;">
        <a href="${escapeHtml(muralUrl)}" style="display: inline-block; background-color: #2B5240; color: #FAF7F2; text-decoration: none; padding: 12px 20px; border-radius: 8px; font-weight: 600;">
          Abrir mural da quinzena
        </a>
      </p>
    </div>
  `.trim();
}

// Privacy invariant: never accept or include goal.title in any outbox template.
export function renderOutboxEmail<T extends OutboxEventType>(
  eventType: T,
  payload: OutboxPayloadMap[T],
  origin: string,
): RenderedEmail {
  const muralUrl = `${origin.replace(/\/+$/, "")}/mural`;

  switch (eventType) {
    case "cycle_open": {
      const data = payload as CycleOpenPayload;
      const groupName = sanitizeDisplayText(data.group_name, "seu grupo");
      const deadline = formatInTimezone(data.closes_at, data.timezone, true);
      const paragraph = `A janela da quinzena ${data.cycle_number} do grupo ${groupName} está aberta para o seu check-in. Você pode enviar até ${deadline}.`;
      return {
        subject: "Janela aberta para o check-in da quinzena",
        text: [paragraph, "", muralUrl].join("\n"),
        html: wrapMuralHtml([paragraph], muralUrl),
      };
    }
    case "cycle_grace": {
      const data = payload as CycleGracePayload;
      const groupName = sanitizeDisplayText(data.group_name, "seu grupo");
      const context = `Grupo ${groupName}, quinzena ${data.cycle_number}.`;
      const body =
        "A janela fechou, mas ainda dá tempo até hoje às 23h59. Mesmo sem avanço, vale aparecer ou usar um Passe de Respiro.";
      return {
        subject: "Prorrogação aberta até hoje às 23h59",
        text: [context, body, "", muralUrl].join("\n"),
        html: wrapMuralHtml([context, body], muralUrl),
      };
    }
    case "cycle_missed_digest": {
      const data = payload as CycleMissedDigestPayload;
      const groupName = sanitizeDisplayText(data.group_name, "seu grupo");
      const namesList = formatPortugueseList(data.missed_names);
      const isSingle = data.missed_names.length <= 1;
      const paragraph = isSingle
        ? `${namesList} não apareceu no check-in da quinzena ${data.cycle_number} do grupo ${groupName}. Que tal mandar uma mensagem para saber como ${namesList} está e puxar de volta pro ritmo?`
        : `${namesList} não apareceram no check-in da quinzena ${data.cycle_number} do grupo ${groupName}. Que tal mandar uma mensagem para saber como estão e puxar de volta pro ritmo?`;
      return {
        subject: "Resumo de presença da quinzena no Aliança",
        text: [paragraph, "", muralUrl].join("\n"),
        html: wrapMuralHtml([paragraph], muralUrl),
      };
    }
    case "cycle_zero_submissions": {
      const data = payload as CycleZeroSubmissionsPayload;
      const groupName = sanitizeDisplayText(data.group_name, "seu grupo");
      const paragraph = data.next_opens_at
        ? `A quinzena ${data.cycle_number} do grupo ${groupName} passou batida para todo mundo desta vez. Sem peso. A próxima janela abre dia ${formatInTimezone(data.next_opens_at, data.timezone, false)} para vocês retomarem juntos.`
        : `A quinzena ${data.cycle_number} do grupo ${groupName} passou batida para todo mundo desta vez. Sem peso. Não há mais janelas programadas antes do encerramento do grupo.`;
      return {
        subject: "A quinzena fechou no Aliança",
        text: [paragraph, "", muralUrl].join("\n"),
        html: wrapMuralHtml([paragraph], muralUrl),
      };
    }
    case "help_request": {
      const data = payload as HelpRequestPayload;
      const requester = sanitizeDisplayText(
        data.requester_name,
        DEFAULT_MEMBER_NAME,
      );
      const groupName = sanitizeDisplayText(data.group_name, "seu grupo");
      const paragraph = `${requester} pediu apoio do grupo ${groupName} em uma meta. Abra o Aliança para deixar uma ideia ou um puxão de orelha.`;
      return {
        subject: "Pedido de apoio no Aliança",
        text: [
          `${requester} pediu apoio do grupo ${groupName} em uma meta.`,
          "Abra o Aliança para deixar uma ideia ou um puxão de orelha.",
          "",
          muralUrl,
        ].join("\n"),
        html: wrapMuralHtml([paragraph], muralUrl),
      };
    }
  }
}

const email = {
  sendEmail,
  sendMagicLinkEmail,
  renderOutboxEmail,
};

export default email;
