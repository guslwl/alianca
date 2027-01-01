import { getTestEnvironment } from "@/tests/helpers/environment";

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

export async function clearMailbox(): Promise<void> {
  const response = await fetch(
    `${getTestEnvironment().mailpitUrl}/api/v1/messages`,
    {
      method: "DELETE",
    },
  );
  await response.body?.cancel();
  if (!response.ok) {
    throw new Error(`Failed to clear Mailpit inbox (HTTP ${response.status}).`);
  }
}

export async function listEmails(): Promise<CapturedEmail[]> {
  const apiUrl = getTestEnvironment().mailpitUrl;
  const listResponse = await fetch(`${apiUrl}/api/v1/messages`);
  if (!listResponse.ok) {
    throw new Error(
      `Failed to list Mailpit messages (HTTP ${listResponse.status}).`,
    );
  }

  const listBody = (await listResponse.json()) as MailpitListResponse;
  return Promise.all(
    listBody.messages.map(async (item) => {
      const messageResponse = await fetch(
        `${apiUrl}/api/v1/message/${item.ID}`,
      );
      if (!messageResponse.ok) {
        throw new Error(
          `Failed to read Mailpit message ${item.ID} (HTTP ${messageResponse.status}).`,
        );
      }
      const messageBody =
        (await messageResponse.json()) as MailpitMessageResponse;
      return {
        id: messageBody.ID,
        to: messageBody.To.map((recipient) => recipient.Address),
        subject: messageBody.Subject,
        text: messageBody.Text,
        html: messageBody.HTML,
      };
    }),
  );
}

export async function getLatestEmail(): Promise<CapturedEmail | null> {
  const emails = await listEmails();
  return emails[0] ?? null;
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
