/**
 * Error type representing environment, prerequisite, account, captcha, or network
 * infrastructure failures rather than product defects or locator drift.
 */
export class EnvError extends Error {
  code?: string;

  constructor(message: string, code?: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "EnvError";
    if (code !== undefined) {
      this.code = code;
    }
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Type guard checking whether an unknown thrown value is an `EnvError`.
 */
export function isEnvError(error: unknown): error is EnvError {
  return error instanceof EnvError || (error instanceof Error && error.name === "EnvError");
}
