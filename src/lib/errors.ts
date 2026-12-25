import { ElectroError } from "electrodb";

/** What a client is told, next to the message. web/docs/index.html lists them. */
type ErrorCode =
  | "AUTH_FAILED"
  | "REPLAY_DETECTED"
  | "NOT_FOUND"
  | "FORBIDDEN"
  | "VALIDATION_ERROR"
  | "PAYLOAD_TOO_LARGE"
  | "RATE_LIMITED";

/** A refusal. AppSync sends a resolver error's name to the client as `errorType`, so the name is the code. */
export class AppError extends Error {
  public readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = code;
    this.code = code;
  }
}

/** Make a database call with a client's own values, and report the ones it can't take as invalid input. */
export async function withClientInput<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    // Without a cause ElectroDB refused it itself. Anything else DynamoDB says is about the database, not the input.
    if (err instanceof ElectroError && (!err.cause || err.cause.name === "ValidationException")) {
      throw new AppError("VALIDATION_ERROR", err.message);
    }
    throw err;
  }
}
