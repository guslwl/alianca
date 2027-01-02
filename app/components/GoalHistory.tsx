import type { GoalEvent } from "@/models/goal";
import { LocalTime } from "./LocalTime";
import ui from "./ui.module.css";

const fields = {
  title: "Objetivo",
  deadline: "Prazo",
  unit: "Unidade",
  archive: "Arquivamento",
};
export function GoalHistory({ events }: { events: GoalEvent[] }) {
  if (!events.length) return null;
  return (
    <ul className={ui.history}>
      {events.map((event) => (
        <li key={event.id}>
          <span className={ui.hint}>
            <LocalTime date={event.created_at} />
          </span>
          <div>
            {event.field === "archive" ? (
              "Meta arquivada"
            ) : (
              <>
                {fields[event.field]} de <s>{event.previous_value}</s> para{" "}
                {event.new_value}
              </>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
