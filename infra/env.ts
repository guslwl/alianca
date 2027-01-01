import { z } from "zod";
import { ServiceError } from "@/infra/errors";

const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const appUrl = z
  .string()
  .trim()
  .url()
  .transform((value) => new URL(value))
  .refine(
    (url) =>
      !url.username &&
      !url.password &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash,
  );

const common = z.object({
  EMAIL_FROM: z.string().trim().min(1),
});
const local = common
  .extend({
    APP_URL: appUrl.refine(
      (url) =>
        localHosts.has(url.hostname) &&
        ["http:", "https:"].includes(url.protocol),
    ),
    EMAIL_SMTP_HOST: z
      .string()
      .trim()
      .refine((host) => localHosts.has(host)),
    EMAIL_SMTP_PORT: z.coerce.number().int().min(1).max(65535),
    RESEND_API_KEY: z.string().trim().max(0).optional(),
  })
  .transform((config) => ({
    origin: config.APP_URL.origin,
    from: config.EMAIL_FROM,
    transport: {
      kind: "smtp" as const,
      host: config.EMAIL_SMTP_HOST,
      port: config.EMAIL_SMTP_PORT,
    },
  }));
const deployed = common
  .extend({
    APP_URL: appUrl.refine(
      (url) => url.protocol === "https:" && !localHosts.has(url.hostname),
    ),
    RESEND_API_KEY: z.string().trim().min(1),
    EMAIL_SMTP_HOST: z.string().trim().max(0).optional(),
    EMAIL_SMTP_PORT: z.string().trim().max(0).optional(),
  })
  .transform((config) => ({
    origin: config.APP_URL.origin,
    from: config.EMAIL_FROM,
    transport: { kind: "resend" as const, apiKey: config.RESEND_API_KEY },
  }));

// next start also runs the isolated E2E suite in production mode.
export function getAuthEnv(
  env: Record<string, string | undefined> = process.env,
) {
  const vercel = env.VERCEL === "1";
  const test =
    env.APP_ENV === "test" && /^[a-f0-9]{16}$/.test(env.TEST_RUN_ID ?? "");
  const result =
    !vercel && (env.NODE_ENV === "development" || test)
      ? local.safeParse(env)
      : deployed.safeParse(env);
  if (!result.success) {
    throw new ServiceError({
      message: "Configuração de autenticação indisponível.",
    });
  }
  return { ...result.data, vercel };
}
