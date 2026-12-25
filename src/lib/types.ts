type Visibility = "public" | "private";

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
