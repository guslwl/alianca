import nodemailer from "nodemailer";
import { ServiceError } from "@/infra/errors";

export interface SendEmailInput {
  to: string;
  subject: string;
  text: string;
  html: string;
  idempotencyKey?: string;
}

function getEmailFrom(): string {
  return process.env.EMAIL_FROM?.trim() || "Aliança <avisos@alianca.local>";
}

async function sendViaSmtp(input: SendEmailInput): Promise<void> {
  const host = process.env.EMAIL_SMTP_HOST?.trim();
  if (!host) {
    throw new ServiceError({
      message: "Configuração SMTP ausente para envio de e-mail.",
    });
  }

  const port = Number(process.env.EMAIL_SMTP_PORT || 1025);
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: false,
  });

  try {
    await transporter.sendMail({
      from: getEmailFrom(),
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

async function sendViaResend(input: SendEmailInput): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    throw new ServiceError({
      message: "Chave do serviço de e-mail ausente.",
    });
  }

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
      body: JSON.stringify({
        from: getEmailFrom(),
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
  if (process.env.EMAIL_SMTP_HOST?.trim()) {
    await sendViaSmtp(input);
    return;
  }

  if (process.env.RESEND_API_KEY?.trim()) {
    await sendViaResend(input);
    return;
  }

  throw new ServiceError({
    message: "Nenhum provedor de e-mail configurado.",
  });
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

const email = {
  sendEmail,
  sendMagicLinkEmail,
};

export default email;
