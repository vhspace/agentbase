import { must } from "../../../test/must.js";

/** The text a tool answered with. */
export function firstText(result: unknown): string {
  const { content } = result as { content: Array<{ text: string }> };
  return must(content[0], "a content block").text;
}

/** A Lambda response body, parsed. */
export function parsedBody(res: { body?: string | undefined }) {
  return JSON.parse(must(res.body, "a response body"));
}
