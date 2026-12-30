import type { ArchetypeId, LangOption, TelemetryLevel } from "../schema.js";

export const ARCHETYPE_LABELS: Record<ArchetypeId, Record<LangOption, string>> = {
  harness_architect: { en: "Harness Architect", ko: "하네스 설계자" },
  agentic_orchestrator: { en: "Agentic Orchestrator", ko: "에이전트 지휘자" },
  efficiency_engineer: { en: "Efficiency Engineer", ko: "효율 최적화 엔지니어" },
  fullstack_builder: { en: "Full-Stack AI Builder", ko: "풀스택 AI 빌더" },
  multi_tool_polyglot: { en: "Multi-Tool Polyglot", ko: "다중 도구 숙련자" },
  insufficient_evidence: { en: "Insufficient Evidence", ko: "직접 관측 데이터 부족" },
};

export const TELEMETRY_LABELS: Record<TelemetryLevel, Record<LangOption, string>> = {
  direct: { en: "direct log", ko: "직접 로그" },
  metadata_only: { en: "metadata only", ko: "메타데이터만" },
  config_only: { en: "config only", ko: "설정만 감지" },
  absent: { en: "not found", ko: "미감지" },
};

export function getArchetypeLabel(archetype: ArchetypeId, lang: LangOption): string {
  return ARCHETYPE_LABELS[archetype][lang];
}

export function getTelemetryLabel(level: TelemetryLevel, lang: LangOption): string {
  return TELEMETRY_LABELS[level][lang];
}
