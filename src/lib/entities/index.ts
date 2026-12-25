import { Service } from "electrodb";
import { JtiCacheEntity } from "./jti.js";
import { KnowledgeEntity } from "./knowledge.js";
import { AuthCodeEntity, OAuthClientEntity, RefreshTokenEntity } from "./oauth.js";
import { UserEntity } from "./user.js";

export const AgentbaseService = new Service({
  user: UserEntity,
  knowledge: KnowledgeEntity,
  jtiCache: JtiCacheEntity,
  oauthClient: OAuthClientEntity,
  authCode: AuthCodeEntity,
  refreshToken: RefreshTokenEntity,
});

export { AuthCodeEntity, JtiCacheEntity, KnowledgeEntity, OAuthClientEntity, RefreshTokenEntity, UserEntity };
