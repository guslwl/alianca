import { redirect } from "next/navigation";
import { readActor } from "./readActor";
import { getGroup } from "@/models/group";
export default async function Home() {
  const actor = await readActor();
  if (!actor) redirect("/login");
  if (actor.membership?.status === "active") {
    const { group } = await getGroup(actor, actor.membership.groupId);
    if (group.status === "active") redirect("/mural");
  }
  redirect("/grupo");
}
