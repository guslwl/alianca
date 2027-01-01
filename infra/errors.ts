export interface ErrorPayload {
  name: string;
  message: string;
  action: string;
  status_code: number;
}

export interface AppErrorOptions {
  message?: string;
  action?: string;
  statusCode?: number;
  cause?: unknown;
}

export class AppError extends Error {
  public readonly action: string;
  public readonly statusCode: number;

  constructor(
    name: string,
    defaultMessage: string,
    defaultAction: string,
    defaultStatusCode: number,
    options: AppErrorOptions = {},
  ) {
    super(options.message ?? defaultMessage, { cause: options.cause });
    this.name = name;
    this.action = options.action ?? defaultAction;
    this.statusCode = options.statusCode ?? defaultStatusCode;
  }

  toJSON(): ErrorPayload {
    return {
      name: this.name,
      message: this.message,
      action: this.action,
      status_code: this.statusCode,
    };
  }
}

export class ValidationError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(
      "ValidationError",
      "Os dados enviados são inválidos.",
      "Revise os campos informados e tente novamente.",
      400,
      options,
    );
  }
}

export class UnauthorizedError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(
      "UnauthorizedError",
      "Usuário não autenticado.",
      "Faça login novamente para continuar.",
      401,
      options,
    );
  }
}

export class ForbiddenError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(
      "ForbiddenError",
      "Você não tem permissão para executar esta ação.",
      "Verifique seu nível de acesso ou o estado atual do grupo.",
      403,
      options,
    );
  }
}

export class NotFoundError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(
      "NotFoundError",
      "O recurso solicitado não foi encontrado.",
      "Verifique os parâmetros enviados e tente novamente.",
      404,
      options,
    );
  }
}

export class ConflictError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(
      "ConflictError",
      "A operação entrou em conflito com o estado atual.",
      "Atualize os dados e tente novamente.",
      409,
      options,
    );
  }
}

export interface TooManyRequestsErrorOptions extends AppErrorOptions {
  retryAfterSeconds?: number;
}

export class TooManyRequestsError extends AppError {
  public readonly retryAfterSeconds: number | undefined;

  constructor(options: TooManyRequestsErrorOptions = {}) {
    super(
      "TooManyRequestsError",
      "Muitas tentativas em pouco tempo.",
      "Aguarde alguns minutos antes de tentar novamente.",
      429,
      options,
    );
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export class ServiceError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(
      "ServiceError",
      "Serviço temporariamente indisponível.",
      "Tente novamente em alguns instantes.",
      503,
      options,
    );
  }
}

export class InternalServerError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(
      "InternalServerError",
      "Ocorreu um erro interno inesperado.",
      "Entre em contato com o suporte se o problema persistir.",
      500,
      options,
    );
  }
}
