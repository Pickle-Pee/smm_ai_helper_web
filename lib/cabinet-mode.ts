/** Build-time choice for the main routes. Demo Workspace keeps its own fixture transport. */
export const CABINET_ENABLED = process.env.CABINET_ENABLED === "true";
export const DOCUMENTS_UI_ENABLED = CABINET_ENABLED && process.env.DOCUMENTS_UI_ENABLED === "true";
export const WORKSPACE_UI_ENABLED = CABINET_ENABLED && process.env.WORKSPACE_UI_ENABLED === "true";
export const WORKSPACE_IMAGES_UI_ENABLED = WORKSPACE_UI_ENABLED && process.env.WORKSPACE_IMAGES_UI_ENABLED === "true";
export const EMAIL_AUTH_UI_ENABLED = CABINET_ENABLED && process.env.EMAIL_AUTH_UI_ENABLED === "true";
export const ACCOUNT_LINK_UI_ENABLED = EMAIL_AUTH_UI_ENABLED && process.env.ACCOUNT_LINK_UI_ENABLED === "true";
export const EMAIL_ATTACHMENT_UI_ENABLED = ACCOUNT_LINK_UI_ENABLED && process.env.EMAIL_ATTACHMENT_UI_ENABLED === "true";
export const PRIVACY_UI_ENABLED = CABINET_ENABLED && process.env.PRIVACY_UI_ENABLED === "true";
export const LOGIN_PATH = EMAIL_AUTH_UI_ENABLED ? "/login" : "/auth/telegram";
