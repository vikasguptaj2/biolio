import "server-only";
import { getInstadmProviderEnv, type InstadmProviderEnvConfig } from "@/lib/server/config/env";
import { InstagramProvider } from "@/lib/server/instadm/providers/instagram/core";

export {
  classifyCredentialsProbeResponse,
  extractShortLivedToken,
  InstagramProvider,
  normalizeAccountType,
  toPlatformInstagramMessage,
} from "@/lib/server/instadm/providers/instagram/core";

export function createLiveInstagramProvider(options?: {
  envConfig?: InstadmProviderEnvConfig;
  fetchImpl?: typeof fetch;
  graphBaseUrl?: string;
  graphHost?: string;
  oauthTokenUrl?: string;
}): InstagramProvider {
  return new InstagramProvider({
    envConfig: options?.envConfig ?? getInstadmProviderEnv(),
    fetchImpl: options?.fetchImpl,
    graphBaseUrl: options?.graphBaseUrl,
    graphHost: options?.graphHost,
    oauthTokenUrl: options?.oauthTokenUrl,
  });
}
