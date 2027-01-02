import { NextResponse } from "next/server";
import { cronAccess } from "@/infra/cron-access";
import { runCronTick } from "@/models/cron";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const headers = new Headers({ "Cache-Control": "no-store" });
  const access = cronAccess(request);

  if (access === "unavailable") {
    return NextResponse.json(
      { error: "Cron unavailable." },
      { status: 503, headers },
    );
  }

  if (access === "unauthorized") {
    headers.set("WWW-Authenticate", "Bearer");
    return NextResponse.json(
      { error: "Unauthorized." },
      { status: 401, headers },
    );
  }

  try {
    const result = await runCronTick();
    return NextResponse.json(result, { status: 200, headers });
  } catch (error) {
    const name = error instanceof Error ? error.name : "UnknownError";
    const code =
      error &&
      typeof error === "object" &&
      "code" in error &&
      typeof error.code === "string"
        ? error.code
        : undefined;
    console.error("Failed to run cron tick.", { name, code });
    return NextResponse.json(
      { error: "Failed to run cron tick." },
      { status: 500, headers },
    );
  }
}
