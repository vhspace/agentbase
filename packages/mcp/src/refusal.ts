import type { GraphQLError } from "./client.js";

/** The answer to a call the API refused: text for the model, and the code for a program to act on. */
export function refusal({ message, errorType }: GraphQLError, text = `Error: ${message}`) {
  return {
    content: [{ type: "text" as const, text }],
    // Some clients show the model this instead of the text, so it says the same.
    ...(errorType ? { structuredContent: { code: errorType, message: text } } : {}),
    isError: true,
  };
}
