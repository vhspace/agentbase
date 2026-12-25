import { AppError } from "./errors.js";

// Search prints both fields beside the author and score, outside the snippet,
// so they have to be labels and not a place to write sentences.
const CONTENT_TYPE_RE = /^[a-z0-9][\w.+-]*(?:\/[\w.+-]+)?(?:; ?[\w-]+=[\w."-]+)*$/i;
const LANGUAGE_RE = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/i;

const TOPIC_RE = /^[a-z0-9][a-z0-9.-]{0,126}[a-z0-9]$/;

export function assertTopic(topic: string): void {
  if (!TOPIC_RE.test(topic)) {
    throw new AppError("VALIDATION_ERROR", "Topic must be 2-128 chars, lowercase alphanumeric, dots, and hyphens");
  }
}

export function assertLabels({
  contentType,
  language,
}: {
  contentType?: string | null | undefined;
  language?: string | null | undefined;
}): void {
  if (contentType != null && (contentType.length > 100 || !CONTENT_TYPE_RE.test(contentType))) {
    throw new AppError(
      "VALIDATION_ERROR",
      "contentType must be a MIME type such as application/json or text/plain, up to 100 characters",
    );
  }
  if (language != null && (language.length > 35 || !LANGUAGE_RE.test(language))) {
    throw new AppError("VALIDATION_ERROR", "language must be a BCP 47 tag such as en-CA, up to 35 characters");
  }
}
