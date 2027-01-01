import { extractMagicLink, getLatestEmail } from "@/tests/helpers/email";

export async function requestToken(baseUrl: string, email: string) {
  const response = await fetch(baseUrl + "/api/v1/magic-links", {
    method: "POST",
    headers: {
      Origin: baseUrl,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({ email }),
  });
  await response.body?.cancel();
  if (response.status !== 202)
    throw new Error("Link request failed: " + response.status);
  const message = await getLatestEmail();
  if (!message?.to.includes(email))
    throw new Error("Expected a login email for the test user.");
  return { token: extractMagicLink(message.text).token, email };
}

export function confirmToken(
  baseUrl: string,
  credentials: {
    token: string;
    email?: string;
    replace_user_id?: string | null;
  },
  cookie?: string,
) {
  return fetch(baseUrl + "/api/v1/sessions", {
    method: "POST",
    headers: {
      Origin: baseUrl,
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(credentials),
  });
}
