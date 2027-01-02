import type { getCheckInForm } from "@/models/checkin";
import type { CheckInEntryStatus } from "@/models/authorization";

export type FormData = Awaited<ReturnType<typeof getCheckInForm>>;
export type Goal = FormData["goals"][number];
export const labels: Record<CheckInEntryStatus, string> = {
  on_track: "Avancei",
  stuck: "Travado",
  breather: "Respiro",
  completed: "Concluída",
};
export type Answer = {
  status: CheckInEntryStatus | null;
  value: string;
  steps: string[];
  past: string;
  next: string;
  help: boolean;
};

export function initialAnswers(form: FormData): Answer[] {
  return form.goals.map((goal) => {
    const entry = form.check_in?.entries.find((e) => e.goal_id === goal.id);
    return {
      status: entry?.status ?? null,
      value: entry?.reported_value?.toString() ?? "",
      steps: entry?.completed_milestones.map((m) => m.id) ?? [],
      past: entry?.past_14_days ?? "",
      next: entry?.next_14_days ?? "",
      help: entry?.requested_help ?? false,
    };
  });
}

export function problem(goal: Goal, a: Answer) {
  if (!a.status) return "Escolha como foi a quinzena.";
  if (a.status === "breather") return null;
  if (goal.measurement_type === "numeric" && !a.value && a.status !== "stuck")
    return "Informe o valor atual.";
  if (a.value && !/^-?\d{1,10}([.,]\d{1,2})?$/.test(a.value))
    return "Use até dez algarismos e duas casas decimais.";
  if (Array.from(a.past.trim()).length < 15)
    return "Escreva pelo menos 15 caracteres no relato.";
  if (
    (a.status === "on_track" || (a.status === "stuck" && a.next.trim())) &&
    Array.from(a.next.trim()).length < 15
  )
    return "Escreva pelo menos 15 caracteres no próximo passo.";
  return null;
}

export function payload(goal: Goal, a: Answer) {
  const base = { goal_id: goal.id, status: a.status };
  if (a.status === "breather") return base;
  return {
    ...base,
    ...(goal.measurement_type === "numeric"
      ? {
          reported_value: a.value
            ? Number(a.value.replace(",", "."))
            : undefined,
        }
      : { completed_milestone_ids: a.steps }),
    past_14_days: a.past.trim(),
    next_14_days: a.status === "completed" ? undefined : a.next.trim() || null,
    requested_help: a.status === "stuck" && a.help,
  };
}
