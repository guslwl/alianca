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
  return extractMagicLink(message.text).token;
}

export function confirmToken(baseUrl: string, token: string) {
  return fetch(baseUrl + "/api/v1/sessions", {
    method: "POST",
    headers: { Origin: baseUrl, "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
  });
}
