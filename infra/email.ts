import { getAuthEnv } from "@/infra/env";
import nodemailer from "nodemailer";
import { ServiceError } from "@/infra/errors";

export interface SendEmailInput {
  to: string;
  subject: string;
  text: string;
  html: string;
  idempotencyKey?: string;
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
    throw new ServiceError({
      message: "Não foi possível enviar o e-mail de acesso.",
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
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        from,
        to: [input.to],
        subject: input.subject,
        text: input.text,
        html: input.html,
      }),
    });
  } catch (error) {
    throw new ServiceError({
      message: "Não foi possível conectar ao serviço de e-mail.",
      cause: error,
    });
  }

  if (!response.ok) {
    const responseText = await response.text().catch(() => "");
    throw new ServiceError({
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

// Privacy invariant: never accept or include goal.title in subject or body.
export async function sendHelpRequestEmail({
  to,
  requesterName,
  groupName,
  muralUrl,
  idempotencyKey,
}: {
  to: string;
  requesterName: string;
  groupName: string;
  muralUrl: string;
  idempotencyKey?: string;
}): Promise<void> {
  const subject = "Pedido de apoio no Aliança";
  const safeRequester = requesterName.trim() || "Alguém do grupo";
  const text = [
    `${safeRequester} pediu apoio do grupo ${groupName} em uma meta.`,
    "Abra o Aliança para deixar uma ideia ou um puxão de orelha.",
    "",
    muralUrl,
  ].join("\n");

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #1F1D19; max-width: 480px; margin: 0 auto; padding: 24px;">
      <p style="font-size: 16px; line-height: 1.5; margin: 0 0 16px;">
        ${escapeHtml(safeRequester)} pediu apoio do grupo ${escapeHtml(groupName)} em uma meta. Abra o Aliança para deixar uma ideia ou um puxão de orelha.
      </p>
      <p style="margin: 0;">
        <a href="${escapeHtml(muralUrl)}" style="display: inline-block; background-color: #2B5240; color: #FAF7F2; text-decoration: none; padding: 12px 20px; border-radius: 8px; font-weight: 600;">
          Abrir mural da quinzena
        </a>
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

const email = {
  sendEmail,
  sendMagicLinkEmail,
  sendHelpRequestEmail,
};

export default email;
