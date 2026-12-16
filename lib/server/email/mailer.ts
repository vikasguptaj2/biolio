import "server-only";

export {
  buildWorkspaceInvitationEmail,
  sendTransactionalMail,
  type MailTransportDeps,
  type TransactionalMailInput,
  type TransactionalMailResult,
} from "@/lib/instadm/invitation-email";
