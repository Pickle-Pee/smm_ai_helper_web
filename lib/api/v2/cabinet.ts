import { WebApiV2Client, type WebApiV2ClientOptions } from "./http-client";
import { DOCUMENTS_UI_ENABLED, WORKSPACE_UI_ENABLED } from "@/lib/cabinet-mode";
import type { WebApiV2 } from "./contract";

const OPERATIONS = [
  "startTelegramLoginChallenge", "exchangeTelegramLoginToken", "getMe", "getCsrfToken", "logout",
  "exportPersonalData", "erasePersonalData",
  "listSessions", "revokeSession", "revokeOtherSessions", "revokeAllSessions",
  "registerEmail", "resendEmailVerification", "verifyEmailRegistration", "loginWithEmail",
  "requestEmailPasswordReset", "resetEmailPassword", "changeEmailPassword",
  "startEmailAttachment", "confirmEmailAttachment", "unlinkEmailAttachment",
  "getAccountLinkStatus", "startAccountLink", "proveAccountLinkEmail",
  "previewAccountLink", "confirmAccountLink", "unlinkAccounts",
  "listTelegramHistory", "getTelegramArchiveConversation", "getTelegramHistoryItem", "getTelegramArchiveBrand",
  "getTelegramArchiveDiscussion",
  "getUsage", "listOrganizations", "listProjects", "getProject", "getProjectBrand",
  "createProject", "updateProject", "updateProjectBrand", "importTelegramBrand",
] as const;

const WORKSPACE_OPERATIONS = [
  "listThreads", "createThread", "getThread", "listThreadMessages", "submitMessage", "getRequestByKey", "getMessage", "getMessageResult",
  "renameThread", "removeThread", "cancelPendingMessage",
  "getTelegramShare", "setTelegramShare", "removeTelegramShare",
  "getTelegramContinuation", "setTelegramContinuation", "removeTelegramContinuation",
  "getTelegramOriginEligibility", "attachTelegramOrigin", "getTelegramOriginHistory",
  "getMentorExplanation", "createMentorExplanation", "listMentorQuestions", "getMentorQuestion", "askMentorQuestion",
] as const;

const DOCUMENT_OPERATIONS = [
  "listDocuments", "createDocument", "getDocument", "saveDocument", "deleteDocument",
  "listDocumentVersions", "getDocumentVersion", "restoreDocumentVersion", "exportDocument",
] as const;

export type DocumentApi = Pick<WebApiV2Client, (typeof DOCUMENT_OPERATIONS)[number]>;
export type CabinetApi = Pick<WebApiV2Client, (typeof OPERATIONS | typeof WORKSPACE_OPERATIONS)[number]> & WebApiV2 & DocumentApi;

export function createCabinetApi(onUnauthenticated?: WebApiV2ClientOptions["onUnauthenticated"]): CabinetApi & Pick<WebApiV2Client, "close"> {
  return new WebApiV2Client({
    fetch: (url, init) => window.fetch(url, init),
    onUnauthenticated,
    allowedOperations: [
      ...OPERATIONS,
      ...(WORKSPACE_UI_ENABLED ? WORKSPACE_OPERATIONS : []),
      ...(DOCUMENTS_UI_ENABLED ? DOCUMENT_OPERATIONS : []),
    ],
  });
}
