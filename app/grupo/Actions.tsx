"use client";
import { useState } from "react";
import { useGroupRequest } from "./requests";
import styles from "../components/ui.module.css";

export function Action({
  path,
  label,
  confirmation,
  remove = false,
  primary = false,
}: {
  path: string;
  label: string;
  confirmation?: string;
  remove?: boolean;
  primary?: boolean;
}) {
  const { request, disabled, error, pending, setError } = useGroupRequest();
  const [confirm, setConfirm] = useState(false);
  return (
    <div>
      {confirm && <p>{confirmation}</p>}
      {error && <p role="alert">{error}</p>}
      <button
        type="button"
        className={primary ? undefined : styles.textButton}
        disabled={disabled}
        onClick={() =>
          confirmation && !confirm
            ? setConfirm(true)
            : request(path, remove ? "DELETE" : "POST")
        }
      >
        {pending ? "Aguarde…" : confirm ? "Confirmar" : label}
      </button>
      {confirm && (
        <button
          className={styles.textButton}
          type="button"
          disabled={disabled}
          onClick={() => {
            setError("");
            setConfirm(false);
          }}
        >
          Voltar
        </button>
      )}
    </div>
  );
}

export function CreateGroup({
  name,
  zones,
}: {
  name: string | null;
  zones: string[];
}) {
  const { request, disabled, error, pending } = useGroupRequest();
  return (
    <form
      method="post"
      onSubmit={(e) => {
        e.preventDefault();
        const fields = new FormData(e.currentTarget);
        void request("groups", "POST", {
          user_name: fields.get("user_name"),
          name: fields.get("name"),
          timezone: fields.get("timezone"),
          ends_at: fields.get("ends_at") || undefined,
        });
      }}
    >
      <fieldset disabled={disabled}>
        <label>
          Seu nome
          <input
            name="user_name"
            required
            minLength={2}
            maxLength={80}
            defaultValue={name ?? ""}
            autoComplete="name"
          />
        </label>
        <label>
          Nome do grupo
          <input name="name" required minLength={2} maxLength={60} />
        </label>
        <label>
          Fuso horário
          <select name="timezone" defaultValue="America/Sao_Paulo">
            {zones.map((zone) => (
              <option key={zone} value={zone}>
                {zone.replaceAll("_", " ")}
              </option>
            ))}
          </select>
        </label>
        <label>
          Encerramento às 9h (opcional)
          <input type="date" name="ends_at" />
        </label>
        <p>
          Sem uma data, o grupo termina em 31 de dezembro. Se começar em
          dezembro, termina no fim do ano seguinte. A data não poderá ser
          alterada.
        </p>
        {error && <p role="alert">{error}</p>}
        <button>{pending ? "Criando…" : "Criar grupo"}</button>
      </fieldset>
    </form>
  );
}

export function InviteLink({ groupId }: { groupId: string }) {
  const [url, setUrl] = useState("");
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const { request, disabled, error, setError } = useGroupRequest();
  function load(rotate: boolean) {
    void request(
      "groups/" + groupId + "/invite",
      rotate ? "POST" : "GET",
      undefined,
      (code) => {
        setUrl(
          window.location.origin + "/grupo?convite=" + encodeURIComponent(code),
        );
        setCopied(false);
        setConfirm(false);
      },
    );
  }
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open && !url) load(false);
      }}
    >
      <summary>Link de convite</summary>
      {error && <p role="alert">{error}</p>}
      {!url && (
        <button
          type="button"
          disabled={disabled}
          className={styles.textButton}
          onClick={() => load(false)}
        >
          Obter link
        </button>
      )}
      {url && (
        <div className={styles.stack}>
          <label>
            Quem tiver o link poderá entrar
            <input readOnly value={url} onFocus={(e) => e.target.select()} />
          </label>
          <button
            className={styles.textButton}
            type="button"
            disabled={disabled}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(url);
                setCopied(true);
                setError("");
              } catch {
                setError("Selecione o link e copie manualmente.");
              }
            }}
          >
            {copied ? "Link copiado" : "Copiar link"}
          </button>
          {confirm && (
            <p>O link anterior deixará de funcionar imediatamente.</p>
          )}
          <button
            className={styles.textButton}
            disabled={disabled}
            type="button"
            onClick={() => (confirm ? load(true) : setConfirm(true))}
          >
            {confirm ? "Confirmar troca" : "Gerar outro link"}
          </button>
          {confirm && (
            <button
              type="button"
              className={styles.textButton}
              disabled={disabled}
              onClick={() => setConfirm(false)}
            >
              Cancelar
            </button>
          )}
        </div>
      )}
    </details>
  );
}
