import { expect, it } from "vitest";
import { competitorSource, scenarioById, scenarioPrompt } from "./scenarios";

const prefix = scenarioPrompt(scenarioById.get("competitors")!, "Астра");
const url = "https://north.example.test/menu";

it("does not grant a source role to links from ordinary text or another template", () => {
  expect(competitorSource(null, prefix + url, "Астра")).toBeUndefined();
  expect(competitorSource("strategy", prefix + url, "Астра")).toBeUndefined();
  expect(competitorSource("competitors", prefix + url, "Другой бренд")).toBeUndefined();
  expect(competitorSource("competitors", "Переведи: " + prefix + url, "Астра")).toBeUndefined();
});

it.each(["", url + " " + url, "javascript:alert(1)", "https://name:pass@example.test", url + "a".repeat(2048)])(
  "leaves an ambiguous or invalid source slot unassigned (%#)", (value) => {
    expect(competitorSource("competitors", prefix + value, "Астра")).toBeUndefined();
  },
);
