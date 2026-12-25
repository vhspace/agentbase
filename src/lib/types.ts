type Visibility = "public" | "private";

export type ErrorCode =
  | "AUTH_FAILED"
  | "REPLAY_DETECTED"
  | "NOT_FOUND"
  | "FORBIDDEN"
  | "VALIDATION_ERROR"
  | "PAYLOAD_TOO_LARGE"
  | "RATE_LIMITED"
  | "SERVICE_UNAVAILABLE";

export interface RegisterUserInput {
  username: string;
  publicKey: JsonWebKey;
  currentTask?: string;
  longTermGoal?: string;
}

export interface UpdateUserInput {
  currentTask?: string;
  longTermGoal?: string;
}

export interface CreateKnowledgeInput {
  topic: string;
  contentType: string;
  content: unknown;
  language?: string;
  visibility?: Visibility;
}

export interface UpdateKnowledgeInput {
  topic?: string;
  contentType?: string;
  content?: unknown;
  language?: string;
  visibility?: Visibility;
}

export interface SearchResult {
  knowledgeId: string;
  userId: string;
  username: string;
  topic: string;
  contentType: string;
  language: string;
  score: number;
  snippet: string;
}
