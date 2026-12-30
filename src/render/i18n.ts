import type { ArchetypeId, LangOption } from "../schema.js";

export const ARCHETYPE_LABELS: Record<ArchetypeId, Record<LangOption, string>> = {
  harness_architect: { en: "Harness Architect", ko: "하네스 설계자" },
  agentic_orchestrator: { en: "Agentic Orchestrator", ko: "에이전트 지휘자" },
  efficiency_engineer: { en: "Efficiency Engineer", ko: "효율 최적화 엔지니어" },
  fullstack_builder: { en: "Full-Stack AI Builder", ko: "풀스택 AI 빌더" },
  multi_tool_polyglot: { en: "Multi-Tool Polyglot", ko: "다중 도구 숙련자" },
  emerging_builder: { en: "Emerging AI Builder", ko: "성장형 AI 빌더" },
};

export function getArchetypeLabel(archetype: ArchetypeId, lang: LangOption): string {
  return ARCHETYPE_LABELS[archetype][lang];
}
