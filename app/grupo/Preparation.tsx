"use client";
import { useState, useRef, type FormEvent } from "react";
import { GoalFields, goalError, readGoal } from "../metas/GoalFields";
import styles from "../components/ui.module.css";
import { Terms } from "./Terms";
import { useGroupRequest } from "./requests";

const steps = ["Termo da Aliança", "Meta âncora", "Carta para o futuro"];
export default function Preparation({
  name,
  memberId,
  groupId,
  deadline,
  opens,
}: {
  name: string | null;
  memberId: string;
  groupId: string;
  deadline: string;
  opens: string;
}) {
  const [step, setStep] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  const { request, disabled, pending, error, setError } = useGroupRequest();
  function show(index: number) {
    setStep(index);
    setError("");
    requestAnimationFrame(() => title.current?.focus());
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const pane = form.querySelectorAll("fieldset")[step];
    for (const input of pane.elements) {
      if (
        (input instanceof HTMLInputElement ||
          input instanceof HTMLTextAreaElement ||
          input instanceof HTMLSelectElement) &&
        !input.reportValidity()
      )
        return;
    }
    const fields = new FormData(form);
    const anchor = readGoal(fields);
    if (step === 1) {
      const issue = goalError(anchor);
      if (issue) {
        setError(issue);
        return;
      }
    }
    if (step < 2) {
      show(step + 1);
      return;
    }
    const letter = String(fields.get("letter")).trim();
    if (Array.from(letter).length < 20) {
      setError("Escreva pelo menos 20 caracteres na carta.");
      return;
    }
    void request("groups/" + groupId + "/onboarding", "POST", {
      membership_id: memberId,
      name: fields.get("member"),
      terms_accepted: fields.has("terms"),
      anchor_goal: anchor,
      letter_content: letter,
      hope_note: String(fields.get("hope")).trim() || undefined,
    });
  }
  return (
    <form method="post" noValidate onSubmit={submit} className={styles.wizard}>
      <div className={styles.heading}>
        <h1 tabIndex={-1} ref={title}>
          {steps[step]}
        </h1>
        <span>{step + 1} de 3</span>
      </div>
      <fieldset hidden={step !== 0} disabled={disabled}>
        <label>
          Seu nome
          <input
            name="member"
            required
            minLength={2}
            maxLength={80}
            defaultValue={name ?? ""}
            autoComplete="name"
          />
        </label>
        <Terms />
        <label className={styles.checkbox}>
          <input type="checkbox" required name="terms" />
          Aceito o Termo da Aliança
        </label>
      </fieldset>
      <fieldset hidden={step !== 1} disabled={disabled}>
        <p>
          Esta é sua meta principal. Enquanto for a âncora, você não poderá
          arquivá-la.
        </p>
        <GoalFields maxDate={deadline} />
      </fieldset>
      <fieldset hidden={step !== 2} disabled={disabled}>
        <p>
          Só você poderá ler a carta em {opens}. Depois de lacrada, ela não
          poderá ser alterada.
        </p>
        <label>
          Minha carta
          <textarea
            className={styles.letter}
            name="letter"
            required
            rows={7}
            minLength={20}
            maxLength={10000}
            placeholder="O que quero lembrar quando o ano terminar?"
          />
        </label>
        <label>
          Nota de esperança (opcional)
          <textarea name="hope" rows={3} maxLength={2000} />
        </label>
        <p>Só você verá esta nota quando marcar uma meta como travada.</p>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={disabled}>
        {pending
          ? "Lacrando…"
          : [
              "Definir meta âncora",
              "Escrever carta",
              "Lacrar carta e concluir",
            ][step]}
      </button>
      {step > 0 && (
        <button
          type="button"
          className={styles.textButton}
          disabled={disabled}
          onClick={() => show(step - 1)}
        >
          Voltar
        </button>
      )}
    </form>
  );
}
