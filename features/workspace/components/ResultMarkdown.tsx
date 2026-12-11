import type { ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { exceedsMarkdownBudget, MarkdownText } from "@/components/ui/MarkdownText";
import styles from "./ResultCard.module.css";

export function ResultSourceLink({ url, children }: { url?: string | null; children: ReactNode }) {
  const href = httpsSourceUrl(url ?? "");
  if (!href) return <>{children}</>;
  return <a href={href} target="_blank" rel="noopener noreferrer" className={styles.sourceLink}>{children}</a>;
}

export function httpsSourceUrl(value: string): string | undefined {
  if (!/^https:\/\//i.test(value)) return;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch {
    return;
  }
}

export function ResultMarkdown({ text }: { text: string }) {
  if (exceedsMarkdownBudget(text)) return <MarkdownText text={text} />;
  return (
    <div className={styles.markdown}>
      <Markdown
        skipHtml
        disallowedElements={["img"]}
        remarkPlugins={[remarkGfm]}
        urlTransform={httpsSourceUrl}
        components={{
          a: ({ href, children }) => <ResultSourceLink url={href}>{children}</ResultSourceLink>,
          h1: ({ children }) => <h4>{children}</h4>,
          h2: ({ children }) => <h5>{children}</h5>,
          table: ({ children }) => (
            <div className={styles.tableScroll} tabIndex={0} role="region" aria-label="Таблица результата">
              <table className={styles.table}>{children}</table>
            </div>
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}
