"use client";

import { useState } from "react";
import { Button } from "./Button";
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
  const [limit, setLimit] = useState(previewLimit);
  const end = /[\uD800-\uDBFF]/.test(text.charAt(limit - 1)) ? limit - 1 : limit;
  const more = text.length > end;
  return (
    <div>
      <p>{more
        ? "Текст слишком длинный. Показано начало без форматирования."
        : "Текст показан без форматирования из-за объёма."}</p>
      <pre className={styles.text}>{text.slice(0, end)}</pre>
      {more && <Button size="sm" onClick={() => setLimit(limit + previewLimit)}>Показать продолжение</Button>}
    </div>
  );
}
