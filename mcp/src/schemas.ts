import { z } from "zod";

export const AddPolicyInputSchema = z.object({
  title: z.string().trim().min(3).max(180),
  category: z.string().trim().min(2).max(80),
  description: z.string().trim().min(8).max(1200),
  content: z.string().trim().min(1).max(250_000).optional(),
  fileName: z.string().trim().min(1).max(255).optional(),
  mimeType: z.string().trim().min(3).max(150).optional(),
  fileBase64: z.string().min(8).max(14_000_000).optional(),
  policyId: z.string().trim().min(3).max(100).optional().describe("Only provide an existing, non-archived policy ID when activating a new version. Omit this for a new policy; the server generates its ID."),
}).strict().superRefine((input, context) => {
  const hasText = Boolean(input.content);
  const hasFile = Boolean(input.fileBase64);
  if (hasText === hasFile) {
    context.addIssue({ code: "custom", message: "Provide either content text or a base64 document, not both." });
  }
  if (hasFile && !input.fileName) {
    context.addIssue({ code: "custom", message: "fileName is required when fileBase64 is provided." });
  }
  if (!hasFile && (input.fileName || input.mimeType)) {
    context.addIssue({ code: "custom", message: "fileName and mimeType are only used with fileBase64." });
  }
});

export const SearchPoliciesInputSchema = z.object({
  query: z.string().trim().min(2).max(500),
  category: z.string().trim().min(2).max(80).optional(),
  limit: z.number().int().min(1).max(20).default(6),
}).strict();

export const GetPolicyInputSchema = z.object({
  policyId: z.string().trim().min(1).optional(),
  versionId: z.string().trim().min(1).optional(),
}).strict().refine((value) => value.policyId || value.versionId, {
  message: "Provide policyId or versionId.",
});

export const ListPoliciesInputSchema = z.object({
  status: z.enum(["all", "draft", "active", "inactive", "archived"]).default("all"),
  limit: z.number().int().min(1).max(100).default(50),
}).strict();

export const PublishPolicyInputSchema = z.object({
  versionId: z.string().trim().min(1),
  reviewer: z.string().trim().min(2).max(120),
  notes: z.string().trim().max(1000).optional(),
}).strict();

export const ChangePolicyStatusInputSchema = z.object({
  policyId: z.string().trim().min(1),
  status: z.enum(["active", "inactive", "archived"]),
  reviewer: z.string().trim().min(2).max(120),
  notes: z.string().trim().max(1000).optional(),
}).strict();

export type AddPolicyInput = z.infer<typeof AddPolicyInputSchema>;
export type SearchPoliciesInput = z.infer<typeof SearchPoliciesInputSchema>;
export type GetPolicyInput = z.infer<typeof GetPolicyInputSchema>;
export type ListPoliciesInput = z.infer<typeof ListPoliciesInputSchema>;
export type PublishPolicyInput = z.infer<typeof PublishPolicyInputSchema>;
export type ChangePolicyStatusInput = z.infer<typeof ChangePolicyStatusInputSchema>;
