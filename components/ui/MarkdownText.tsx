import styles from "./MarkdownText.module.css";

const formatLimit = 48_000;
const previewLimit = 200_000;
const lineLimit = 700;

export function exceedsMarkdownBudget(text: string): boolean {
  if (text.length > formatLimit) return true;
  let lines = 1;
  for (const character of text) {
    if (character === "\n" && ++lines > lineLimit) return true;
  }
  return false;
}

export function MarkdownText({ text }: { text: string }) {
  return (
    <div>
      <p>{text.length > previewLimit
        ? "Текст слишком длинный. Показано начало без форматирования."
        : "Текст показан без форматирования из-за объёма."}</p>
      <pre className={styles.text}>{text.slice(0, previewLimit)}</pre>
    </div>
  );
}
