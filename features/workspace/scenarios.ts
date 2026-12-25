import { CalendarDays, Crosshair, Megaphone, Radar, Target, Users, type LucideIcon } from "lucide-react";
import type { ScenarioId } from "@/lib/types";
import { quoted } from "@/lib/format";

export interface Scenario {
  id: ScenarioId;
  title: string;
  description: string;
  icon: LucideIcon;
  /** Prompt template inserted into the composer. `{brand}` is replaced with the selected brand. */
  prompt: string;
}

export const scenarios: Scenario[] = [
  {
    id: "competitors",
    title: "Анализ конкурентов",
    description: "Добавьте ссылку на открытую страницу одного конкурента. Для анализа она будет отправлена как источник.",
    icon: Radar,
    prompt: "Проанализируй одного конкурента {brand}. Опиши его позиционирование и предложения по данным открытой страницы. Отдели наблюдения от гипотез. Ссылка на страницу: ",
  },
  {
    id: "strategy",
    title: "Стратегия продвижения",
    description: "Цели, этапы, каналы и метрики на ближайший квартал.",
    icon: Target,
    prompt: "Разработай стратегию продвижения {brand} на 3 месяца: цели, этапы по месяцам, каналы, бюджет и метрики.",
  },
  {
    id: "content-plan",
    title: "Контент-план",
    description: "Темы, форматы и площадки на неделю или месяц.",
    icon: CalendarDays,
    prompt: "Составь контент-план для {brand} на 2 недели: дата, площадка, формат, тема и целевое действие.",
  },
  {
    id: "positioning",
    title: "Позиционирование и УТП",
    description: "Формулировки ценности и отличий от конкурентов.",
    icon: Crosshair,
    prompt: "Предложи 3 варианта позиционирования и УТП для {brand} с объяснением, на какой сегмент аудитории рассчитан каждый.",
  },
  {
    id: "audience",
    title: "Портрет аудитории",
    description: "Сегменты, мотивы, возражения и триггеры покупки.",
    icon: Users,
    prompt: "Опиши портрет целевой аудитории {brand}: сегменты, мотивы, возражения и триггеры покупки.",
  },
  {
    id: "ad-copy",
    title: "Рекламные тексты",
    description: "Варианты объявлений и постов под конкретную площадку.",
    icon: Megaphone,
    prompt: "Напиши 5 вариантов рекламных текстов для {brand} в VK Рекламе: заголовок до 40 символов и текст до 120 символов.",
  },
];

export const scenarioById = new Map(scenarios.map((s) => [s.id, s]));

export function scenarioPrompt(scenario: Scenario, brandName?: string | null): string {
  return scenario.prompt.replace("{brand}", brandName ? `бренда ${quoted(brandName)}` : "моего бренда");
}

// Only the selected template's explicit source slot can authorize a competitor URL.
// Leave edited prompts, multiple targets and unrelated links as ordinary text.
export function competitorSource(id: ScenarioId | null, message: string, brandName?: string): string | undefined {
  if (id !== "competitors") return;
  const prefix = scenarioPrompt(scenarioById.get(id)!, brandName);
  if (!message.startsWith(prefix)) return;
  const source = message.slice(prefix.length).trim();
  if (source.length > 2048 || !/^https?:\/\/[^\s\\]+$/iu.test(source)) return;
  try {
    const url = new URL(source);
    if (!url.username && !url.password) return source;
  } catch {
    // Let the normal clarification path handle invalid input.
  }
}
