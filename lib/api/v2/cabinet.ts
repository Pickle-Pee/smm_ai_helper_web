import { WebApiV2Client, type WebApiV2ClientOptions } from "./http-client";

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

export type CabinetApi = Pick<WebApiV2Client, (typeof OPERATIONS)[number]>;

export function createCabinetApi(onUnauthenticated?: WebApiV2ClientOptions["onUnauthenticated"]): CabinetApi {
  return new WebApiV2Client({
    fetch: (url, init) => window.fetch(url, init),
    onUnauthenticated,
    allowedOperations: OPERATIONS,
  });
}
