import type { ConversaChannelCapabilities } from "@/lib/server/instagram/conversa-core";
import { INSTAGRAM_PROVIDER_CAPABILITIES } from "@/lib/server/instadm/providers/instagram/core";

export {
  INSTAGRAM_LOGIN_REQUIRED_SCOPES,
  INSTAGRAM_PROVIDER_CAPABILITIES,
  INSTAGRAM_WEBHOOK_SUBSCRIPTION_FIELDS,
} from "@/lib/server/instadm/providers/instagram/core";

const TIKTOK_DEFERRED_CAPABILITIES: ConversaChannelCapabilities = {
  commentTriggers: false,
  linkButtons: false,
  postbackPayloadLength: 40,
  followStatus: "webhook",
};

export function getCapabilitiesForChannel(
  channelType: "instagram" | "tiktok" | string
): ConversaChannelCapabilities {
  if (channelType.toLowerCase() === "tiktok") {
    return TIKTOK_DEFERRED_CAPABILITIES;
  }
  return INSTAGRAM_PROVIDER_CAPABILITIES;
}
