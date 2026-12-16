import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  reclaimExpiredWorkerLeasesRpc,
  renewInboundJobLease,
  sendWorkerHeartbeatRpc,
} from "./repository";

type AdminDbClient = ReturnType<typeof createAdminClient>;

export async function sendQueueWorkerHeartbeat(
  params: {
    workerId: string;
    queueName: "inbound" | "outbound";
    leaseSeconds?: number;
    hostname?: string;
  },
  adminDb: AdminDbClient = createAdminClient()
) {
  return sendWorkerHeartbeatRpc(params, adminDb);
}

export async function extendInboundLease(
  params: {
    jobId: string;
    workerId: string;
    leaseToken: string;
    fenceToken: number;
    extendSeconds?: number;
  },
  adminDb: AdminDbClient = createAdminClient()
) {
  return renewInboundJobLease(params, adminDb);
}

export async function reclaimExpiredWorkerLeases(
  adminDb: AdminDbClient = createAdminClient()
) {
  return reclaimExpiredWorkerLeasesRpc(adminDb);
}
