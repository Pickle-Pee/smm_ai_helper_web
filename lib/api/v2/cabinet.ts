import { WebApiV2Client, type WebApiV2ClientOptions } from "./http-client";
import { WORKSPACE_UI_ENABLED } from "@/lib/cabinet-mode";
import type { WebApiV2 } from "./contract";

const OPERATIONS = [
  "startTelegramLoginChallenge", "exchangeTelegramLoginToken", "getMe", "getCsrfToken", "logout",
  "registerEmail", "resendEmailVerification", "verifyEmailRegistration", "loginWithEmail",
  "requestEmailPasswordReset", "resetEmailPassword", "changeEmailPassword",
  "startEmailAttachment", "confirmEmailAttachment", "unlinkEmailAttachment",
  "getAccountLinkStatus", "startAccountLink", "proveAccountLinkEmail",
  "previewAccountLink", "confirmAccountLink", "unlinkAccounts",
  "listTelegramHistory", "getTelegramArchiveConversation", "getTelegramHistoryItem", "getTelegramArchiveBrand",
  "getTelegramArchiveDiscussion",
  "listOrganizations", "listProjects", "getProject", "getProjectBrand",
  "createProject", "updateProject", "updateProjectBrand", "importTelegramBrand",
] as const;

const WORKSPACE_OPERATIONS = [
  "listThreads", "createThread", "getThread", "listThreadMessages", "submitMessage", "getRequestByKey", "getMessage", "getMessageResult",
  "renameThread", "removeThread",
  "getTelegramShare", "setTelegramShare", "removeTelegramShare",
  "getMentorExplanation", "createMentorExplanation", "listMentorQuestions", "askMentorQuestion",
] as const;

export type CabinetApi = Pick<WebApiV2Client, (typeof OPERATIONS | typeof WORKSPACE_OPERATIONS)[number]> & WebApiV2;

export function createCabinetApi(onUnauthenticated?: WebApiV2ClientOptions["onUnauthenticated"]): CabinetApi {
  return new WebApiV2Client({
    fetch: (url, init) => window.fetch(url, init),
    onUnauthenticated,
    allowedOperations: WORKSPACE_UI_ENABLED ? [...OPERATIONS, ...WORKSPACE_OPERATIONS] : OPERATIONS,
  });
}
