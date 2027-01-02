"use client";
import { useLinkStatus } from "next/link";
import ui from "./ui.module.css";
export function LinkStatus() {
  const { pending } = useLinkStatus();
  return pending ? (
    <span role="status" className={ui.pending}>
      Carregando…
    </span>
  ) : null;
}
