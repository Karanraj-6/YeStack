const COMPANY_ACTION_CUES = /\b(policy|policies|company rules?|company process|releas(?:e|es|ed|ing)|deploy(?:ment|s|ed|ing)?|production|prod\b|incident|security|access|credentials?|secrets?|api keys?|private keys?|customer (?:data|information)|on[- ]call|approvals?|approve|expense|hiring|employee|billing change)\b/i;
const ATTACHMENT_CUES = /\b(file|files|document|attachment|attached|upload(?:ed)?|pdf|docx|spreadsheet|csv|screenshot|image|photo|picture|diagram|summari[sz]e|quote|according to (?:the|this)|in (?:the|this) (?:report|document))\b|\b(it|this|that|these|those)\b/i;
const POLICY_WRITES = /\b(add|create|draft|write|save|update|revise|edit)\b/i;

export function isPolicyAuthoringRequest(message: string) {
  return POLICY_WRITES.test(message) && (/\bpolic(?:y|ies)\b/i.test(message) || /newpolic/i.test(message));
}

export function policySearchQuery(message: string) {
  const normalized = message.replace(/\s+/g, " ").trim();
  if (normalized.length <= 500) return normalized;
  const prefix = normalized.slice(0, 360).trimEnd();
  const suffix = normalized.slice(-125).trimStart();
  return `${prefix} … ${suffix}`.slice(0, 500);
}

export function needsCompanyPolicyLookup(message: string) {
  return COMPANY_ACTION_CUES.test(message);
}

export function needsAttachmentLookup(message: string) {
  return ATTACHMENT_CUES.test(message);
}

export function findPolicySearchTool<T extends { name: string; description: string }>(tools: T[]) {
  return tools.find((tool) =>
    /search[_ -]?polic/i.test(tool.name) ||
    (/search|find|retrieve/i.test(`${tool.name} ${tool.description}`) && /active.*polic|polic.*relevant|company polic/i.test(tool.description)),
  );
}

export function findPolicyGetTool<T extends { name: string; description: string }>(tools: T[]) {
  return tools.find((tool) =>
    /get[_ -]?polic/i.test(tool.name) ||
    (/get|retrieve|read/i.test(`${tool.name} ${tool.description}`) && /complete.*polic|full.*polic|policy version/i.test(tool.description)),
  );
}
