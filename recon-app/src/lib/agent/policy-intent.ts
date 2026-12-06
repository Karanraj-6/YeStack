const COMPANY_ACTION_CUES = /\b(policy|policies|company rules?|company process|releas(?:e|es|ed|ing)|deploy(?:ment|s|ed|ing)?|production|prod\b|incident|security|access|credentials?|secrets?|api keys?|private keys?|customer (?:data|information)|on[- ]call|approvals?|approve|expense|hiring|employee|billing change)\b/i;
const ATTACHMENT_CUES = /\b(file|files|document|attachment|attached|upload(?:ed)?|pdf|docx|spreadsheet|csv|screenshot|image|photo|picture|diagram|summari[sz]e|quote|according to (?:the|this)|in (?:the|this) (?:report|document))\b|\b(it|this|that|these|those)\b/i;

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
