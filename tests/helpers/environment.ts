export function getTestEnvironment(
  env: Record<string, string | undefined> = process.env,
) {
  const id = env.TEST_RUN_ID;
  const localUrl = /^http:\/\/127\.0\.0\.1:\d+$/;
  if (
    !id ||
    !/^[a-f0-9]{16}$/.test(id) ||
    env.POSTGRES_DB !== "alianca_test_" + id ||
    env.POSTGRES_HOST !== "127.0.0.1" ||
    !env.POSTGRES_PORT ||
    !/^\d+$/.test(env.POSTGRES_PORT) ||
    !env.TEST_BASE_URL ||
    !localUrl.test(env.TEST_BASE_URL) ||
    !env.MAILPIT_API_URL ||
    !localUrl.test(env.MAILPIT_API_URL) ||
    env.MAILPIT_API_URL === "http://127.0.0.1:8025"
  ) {
    throw new Error(
      "Refusing to run outside an isolated test stack. Use npm test.",
    );
  }
  return {
    baseUrl: env.TEST_BASE_URL,
    mailpitUrl: env.MAILPIT_API_URL,
    database: {
      host: env.POSTGRES_HOST,
      port: Number(env.POSTGRES_PORT),
      user: env.POSTGRES_USER,
      password: env.POSTGRES_PASSWORD,
      database: env.POSTGRES_DB,
    },
  };
}
