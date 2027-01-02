import { useState } from "react";
import { useHydrated } from "../(auth)/useHydrated";

export function useGroupRequest() {
  const hydrated = useHydrated();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function request(
    path: string,
    method: "POST" | "DELETE" | "GET" = "POST",
    body?: unknown,
    receiveInvite?: (code: string) => void,
  ) {
    if (!hydrated || pending) return;
    setPending(true);
    setError("");
    try {
      const result = await fetch("/api/v1/" + path, {
        method,
        cache: "no-store",
        ...(body
          ? {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            }
          : {}),
      });
      const data = await result.json();
      if (!result.ok) {
        setError(data.message ?? "Não foi possível concluir a operação.");
        setPending(false);
        return;
      }
      if (receiveInvite) {
        receiveInvite(data.invite_code);
        setPending(false);
        return;
      }
      if (path === "user/deletion-request") {
        window.history.replaceState(null, "", "/grupo?conta=1#conta");
        window.location.reload();
        return;
      }
      window.location.replace(path === "sessions" ? "/login" : "/grupo");
    } catch {
      setPending(false);
      setError("Verifique sua conexão e tente novamente.");
    }
  }
  return { request, error, setError, pending, disabled: pending || !hydrated };
}
