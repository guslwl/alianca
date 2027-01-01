import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

interface MailpitListResponse {
  messages: Array<{
    ID: string;
    Subject: string;
    To: Array<{ Address: string }>;
  }>;
}

interface MailpitMessageResponse {
  ID: string;
  Subject: string;
  Text: string;
  HTML: string;
  To: Array<{ Address: string }>;
}

export interface CapturedEmail {
  id: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
}

function getMailpitApiUrl(): string {
  const envFilePath = path.resolve(process.cwd(), ".env.development");
  const fileEnv = fs.existsSync(envFilePath)
    ? parseEnv(fs.readFileSync(envFilePath, "utf8"))
    : {};
  const env = { ...fileEnv, ...process.env };
  return (env.MAILPIT_API_URL?.trim() || "http://127.0.0.1:8025").replace(
    /\/$/,
    "",
  );
}

export async function clearMailbox(): Promise<void> {
  const response = await fetch(`${getMailpitApiUrl()}/api/v1/messages`, {
    method: "DELETE",
  });
  await response.body?.cancel();
  if (!response.ok) {
    throw new Error(`Failed to clear Mailpit inbox (HTTP ${response.status}).`);
  }
}

export async function getLatestEmail(): Promise<CapturedEmail | null> {
  const apiUrl = getMailpitApiUrl();
  const listResponse = await fetch(`${apiUrl}/api/v1/messages`);
  if (!listResponse.ok) {
    throw new Error(
      `Failed to list Mailpit messages (HTTP ${listResponse.status}).`,
    );
  }

  const listBody = (await listResponse.json()) as MailpitListResponse;
  const latest = listBody.messages[0];
  if (!latest) {
    return null;
  }

  const messageResponse = await fetch(`${apiUrl}/api/v1/message/${latest.ID}`);
  if (!messageResponse.ok) {
    throw new Error(
      `Failed to read Mailpit message ${latest.ID} (HTTP ${messageResponse.status}).`,
    );
  }

  const messageBody = (await messageResponse.json()) as MailpitMessageResponse;
  return {
    id: messageBody.ID,
    to: messageBody.To.map((recipient) => recipient.Address),
    subject: messageBody.Subject,
    text: messageBody.Text,
    html: messageBody.HTML,
  };
}

export function extractMagicLink(text: string): {
  url: URL;
  token: string;
} {
  const match = text.match(/https?:\/\/[^\s]+\/auth\/verify\?token=([^\s]+)/);
  if (!match || !match[0] || !match[1]) {
    throw new Error(`Could not find magic link URL in email text:\n${text}`);
  }

  const url = new URL(match[0]);
  const token = url.searchParams.get("token");
  if (!token) {
    throw new Error(`Magic link URL is missing token parameter: ${match[0]}`);
  }

  return { url, token };
}
