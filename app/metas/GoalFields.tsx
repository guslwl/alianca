import { useState } from "react";
import styles from "../components/ui.module.css";
export function readGoal(data: FormData) {
  const value = (key: string) => String(data.get(key) ?? "").trim();
  const why = value("why");
  const notes = value("notes");
  const shared = data.has("shared");

  const mode = value("mode");
  return {
    title: value("title"),
    deadline_at: value("deadline"),

    why_context: why || undefined,
    why_is_public: shared,
    private_notes: notes || undefined,
    ...(mode === "milestones"
      ? {
          measurement_type: "milestones",
          milestones: value("steps")
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean),
        }
      : {
          measurement_type: "numeric",
          direction: mode,
          baseline_value: Number(value("start")),
          target_value: Number(value("target")),
          unit: value("unit"),
        }),
  };
}
export function goalError(input: ReturnType<typeof readGoal>) {
  if (input.why_is_public && !input.why_context)
    return "Escreva o motivo ou desmarque o compartilhamento.";
  if (
    "milestones" in input &&
    (input.milestones.length < 2 ||
      input.milestones.length > 10 ||
      input.milestones.some((step) => Array.from(step).length > 140))
  )
    return "Informe de 2 a 10 etapas, cada uma com até 140 caracteres.";
  if (!("direction" in input)) return;
  if (
    input.direction === "increase" &&
    input.target_value <= input.baseline_value
  )
    return "O alvo precisa ser maior que o valor inicial.";
  if (
    input.direction === "decrease" &&
    input.target_value >= input.baseline_value
  )
    return "O alvo precisa ser menor que o valor inicial.";
}
type Fields =
  | { goal: { why: string | null; shared: boolean; notes: string | null } }
  | { goal?: undefined; maxDate: string; anchor?: boolean };
export function GoalFields(props: Fields) {
  const { goal } = props;
  const [mode, setMode] = useState("increase");
  return (
    <>
      {!goal && (
        <>
          {props.anchor && <p>Esta será sua meta âncora.</p>}
          <label>
            Objetivo
            <input name="title" minLength={3} maxLength={140} required />
          </label>
          <label>
            Forma de medição
            <select
              name="mode"
              value={mode}
              onChange={(event) => setMode(event.target.value)}
            >
              <option value="increase">Aumentar</option>
              <option value="decrease">Diminuir</option>
              <option value="milestones">Por etapas</option>
            </select>
          </label>
          {mode === "milestones" ? (
            <label>
              De 2 a 10 etapas, uma por linha
              <textarea name="steps" rows={5} required />
            </label>
          ) : (
            <>
              <div className={styles.numbers}>
                <label>
                  Valor inicial
                  <input type="number" name="start" step="0.01" required />
                </label>
                <label>
                  Alvo
                  <input type="number" name="target" step="0.01" required />
                </label>
              </div>
              <label>
                Unidade
                <input
                  name="unit"
                  maxLength={40}
                  required
                  placeholder="livros, horas, km"
                />
              </label>
            </>
          )}
          <label>
            Prazo
            <input
              type="date"
              name="deadline"
              defaultValue={props.maxDate}
              max={props.maxDate}
              required
            />
          </label>
        </>
      )}
      <label>
        Por que isso importa? (opcional)
        <textarea
          name="why"
          rows={2}
          defaultValue={goal?.why ?? ""}
          maxLength={2000}
        />
      </label>
      <label className={styles.checkbox}>
        <input type="checkbox" name="shared" defaultChecked={goal?.shared} />
        Compartilhar o motivo com o grupo
      </label>
      <label>
        Notas pessoais, só você vê
        <textarea
          name="notes"
          rows={3}
          defaultValue={goal?.notes ?? ""}
          maxLength={5000}
        />
      </label>
    </>
  );
}
