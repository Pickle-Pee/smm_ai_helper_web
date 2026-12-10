export const NEW_PASSWORD_LENGTH_HINT = "От 15 до 256 символов";
export const WEAK_PASSWORD_MESSAGE = "Этот пароль часто используется или встречался в утечках. Выберите другой.";

export function validPasswordLength(password: string, isNew: boolean): boolean {
  const length = Array.from(password).length;
  if (!isNew) return length >= 1 && length <= 256;
  const normalizedLength = Array.from(password.normalize("NFC")).length;
  return length >= 15 && length <= 256 && normalizedLength >= 15 && normalizedLength <= 256;
}
