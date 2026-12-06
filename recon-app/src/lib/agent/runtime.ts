import { createHash, randomUUID } from "node:crypto";
import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions";
import {
  addPendingApproval,
  getPendingApproval,
  resolvePendingApproval,
  updateConversation,
  type ChatMessage,
  type Citation,
  type ConversationRecord,
  type PendingToolApproval,
  type ToolActivity,
} from "@/lib/server/conversations";
import { getMcpConnectionConfigs, type McpConnectionConfig } from "@/lib/server/mcp/connections";
import { getImageDataUrl, retrieveAttachmentContext } from "@/lib/server/attachments";
import {
  connectAndDiscover,
  executeMcpTool,
  policyCitations,
  resultText,
  type LiveMcpTool,
} from "@/lib/server/mcp/client";
import { getProvider, RECON_SYSTEM_PROMPT, type ProviderSelection } from "@/lib/llm/provider";
import { compactConversation } from "./compaction";
import { buildContext, policyContextText } from "./context";
import { findPolicyGetTool, findPolicySearchTool, needsAttachmentLookup, needsCompanyPolicyLookup } from "./policy-intent";
import { createNativeFileTools, executeNativeFileTool, type NativeFileTool } from "./native-file-tools";
import { createNativeMemoryTools, executeNativeMemoryTool, type NativeMemoryTool } from "./native-memory-tools";
import { findRelevantWorkspaceMemories } from "@/lib/server/memory";

export type AgentEvent = Record<string, unknown> & { type: string };
type Emit = (event: AgentEvent) => void;

type PartialToolCall = { id: string; name: string; arguments: string; thoughtSignature?: string };
type PolicyEvidence = { citation: Citation; content: string };
type McpAgentTool = {
  id: string;
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
  approvalRequired: boolean;
  source: "mcp";
  connectionName: string;
  liveTool: LiveMcpTool;
};
type AgentTool = McpAgentTool | NativeFileTool | NativeMemoryTool;

const MAX_TOOL_ROUNDS = Math.min(10, Math.max(1, Number(process.env.RECON_MAX_TOOL_ITERATIONS || 6)));
const TOTAL_TURN_MS = Math.min(180_000, Math.max(20_000, Number(process.env.RECON_TURN_TIMEOUT_MS || 120_000)));

function policyMatches(value: unknown): Array<{ policyId: string; versionId: string; version?: number; title?: string }> {
  if (!value || typeof value !== "object") return [];
  const object = value as Record<string, unknown>;
  const policies = Array.isArray(object.policies) ? object.policies : [];
  return policies.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const item = entry as Record<string, unknown>;
    if (typeof item.policyId !== "string" || typeof item.versionId !== "string") return [];
    return [{
      policyId: item.policyId,
      versionId: item.versionId,
      ...(typeof item.version === "number" ? { version: item.version } : {}),
      ...(typeof item.title === "string" ? { title: item.title } : {}),
    }];
  });
}

function policyDocument(value: unknown): PolicyEvidence | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  if (typeof item.policyId !== "string" || typeof item.versionId !== "string" || typeof item.content !== "string") return null;
  return {
    citation: {
      policyId: item.policyId,
      versionId: item.versionId,
      ...(typeof item.version === "number" ? { version: item.version } : {}),
      title: typeof item.title === "string" ? item.title : "Company policy",
    },
    content: item.content,
  };
}

function jsonToolArguments(raw: string): unknown {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error("The model supplied invalid JSON for the tool arguments.");
  }
}

function openAiTools(tools: AgentTool[]): ChatCompletionTool[] {
  return tools.map((tool) => ({
    type: "function",
    function: {
      name: tool.id,
      description: `${tool.title}. ${tool.description}`.slice(0, 3000),
      parameters: tool.inputSchema,
    },
  }) as ChatCompletionTool);
}

function toolErrorText(error: unknown) {
  return error instanceof Error ? error.message : "The MCP tool failed.";
}

function abortableDelay(milliseconds: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason || new DOMException("Generation stopped.", "AbortError"));
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason || new DOMException("Generation stopped.", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function awaitToolApproval(
  sessionId: string,
  conversationId: string,
  approvalId: string,
  signal: AbortSignal,
) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (signal.aborted) throw new DOMException("Generation stopped.", "AbortError");
    const approval = await getPendingApproval(sessionId, conversationId, approvalId);
    if (approval?.status === "approved") return true;
    if (approval?.status === "denied") return false;
    await abortableDelay(450, signal);
  }
  return false;
}

function toolActivity(tool: AgentTool | LiveMcpTool, callId: string, status: ToolActivity["status"], input?: unknown): ToolActivity {
  const connectionName = "connectionName" in tool ? tool.connectionName : "Recon";
  return {
    id: callId,
    name: tool.id,
    title: `${connectionName} / ${tool.title}`,
    status,
    ...(tool.approvalRequired ? { approvalId: callId } : {}),
    ...(input === undefined ? {} : { input }),
  };
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => [key, stableValue(item)]));
}

async function persist(sessionId: string, conversationId: string, conversation: ConversationRecord) {
  await updateConversation(sessionId, conversationId, {
    messages: conversation.messages,
    transcript: conversation.transcript,
    summary: conversation.summary,
    workingMemory: conversation.workingMemory,
    compactedThrough: conversation.compactedThrough,
  });
}

async function discoverTools(
  configs: McpConnectionConfig[],
  signal: AbortSignal,
  emit: Emit,
  announceFailures: boolean,
) {
  const tools: LiveMcpTool[] = [];
  const clients: Array<{ client: Awaited<ReturnType<typeof connectAndDiscover>>["client"]; transport: Awaited<ReturnType<typeof connectAndDiscover>>["transport"] }> = [];
  const results = await Promise.all(configs.map(async (config) => {
    try {
      const connection = await connectAndDiscover(config, signal);
      clients.push({ client: connection.client, transport: connection.transport });
      return connection.tools;
    } catch (error) {
      if (announceFailures) emit({ type: "activity", label: `Could not connect to ${config.name}: ${toolErrorText(error)}`, level: "warning" });
      return [] as LiveMcpTool[];
    }
  }));
  tools.push(...results.flat());
  return { tools, clients };
}

async function retrievePolicyEvidence(input: {
  sessionId: string;
  conversationId: string;
  conversation: ConversationRecord;
  tools: LiveMcpTool[];
  signal: AbortSignal;
  emit: Emit;
  activities: ToolActivity[];
  citations: Citation[];
}) {
  const searchTool = findPolicySearchTool(input.tools);
  const getTool = findPolicyGetTool(input.tools);
  if (!searchTool) {
    input.emit({ type: "activity", label: "No policy search tool is available from the enabled MCP connections.", level: "warning" });
    return { evidence: [] as PolicyEvidence[], failed: true, noMatches: false };
  }

  input.emit({ type: "activity", label: "Searching connected company policies for this request." });
  const searchCallId = randomUUID();
  const searchArgs = { query: input.conversation.messages.at(-1)?.content || "", limit: 6 };
  input.emit({ type: "tool_start", callId: searchCallId, tool: searchTool.id, title: `${searchTool.connectionName} · ${searchTool.title}`, input: searchArgs });
  const startedAt = Date.now();
  let searchResult;
  try {
    searchResult = await executeMcpTool(searchTool, searchArgs, input.signal);
    const activity = { ...toolActivity(searchTool, searchCallId, searchResult.isError ? "error" : "success", searchArgs), output: JSON.stringify(searchResult.structuredContent ?? searchResult.content), durationMs: Date.now() - startedAt } satisfies ToolActivity;
    input.activities.push(activity);
    const searchCitation = policyCitations(searchTool.name, searchResult);
    input.citations.push(...searchCitation);
    input.emit({ type: "tool_result", activity });
    const syntheticId = randomUUID();
    input.conversation.transcript.push({
      role: "assistant",
      content: null,
      tool_calls: [{ id: syntheticId, type: "function", function: { name: searchTool.id, arguments: JSON.stringify(searchArgs) } }],
    });
    input.conversation.transcript.push({ role: "tool", tool_call_id: syntheticId, content: resultText(searchResult) });
    if (searchResult.isError) return { evidence: [] as PolicyEvidence[], failed: true, noMatches: false };
  } catch (error) {
    const activity = { ...toolActivity(searchTool, searchCallId, "error", searchArgs), output: toolErrorText(error), durationMs: Date.now() - startedAt } satisfies ToolActivity;
    input.activities.push(activity);
    input.emit({ type: "tool_result", activity });
    await persist(input.sessionId, input.conversationId, input.conversation);
    return { evidence: [] as PolicyEvidence[], failed: true, noMatches: false };
  }

  const matches = policyMatches(searchResult.structuredContent).slice(0, 6);
  if (!matches.length) {
    input.emit({ type: "activity", label: "The policy search returned no matching active policies." });
    await persist(input.sessionId, input.conversationId, input.conversation);
    return { evidence: [] as PolicyEvidence[], failed: false, noMatches: true };
  }
  if (!getTool) {
    input.emit({ type: "activity", label: "The search found policy entries but no complete-policy retrieval tool is connected.", level: "warning" });
    return { evidence: [], failed: true, noMatches: false };
  }

  input.emit({ type: "activity", label: `Reading ${matches.length} matching policy version${matches.length === 1 ? "" : "s"}.` });
  const documents = await Promise.all(matches.map(async (match) => {
    const args = getTool.inputSchema.properties && "versionId" in (getTool.inputSchema.properties as Record<string, unknown>)
      ? { versionId: match.versionId }
      : { policyId: match.policyId };
    const callId = randomUUID();
    const started = Date.now();
    input.emit({ type: "tool_start", callId, tool: getTool.id, title: `${getTool.connectionName} · ${getTool.title}`, input: args });
    try {
      const result = await executeMcpTool(getTool, args, input.signal);
      const activity = { ...toolActivity(getTool, callId, result.isError ? "error" : "success", args), output: JSON.stringify(result.structuredContent ?? result.content), durationMs: Date.now() - started } satisfies ToolActivity;
      input.activities.push(activity);
      input.emit({ type: "tool_result", activity });
      const details = result.structuredContent;
      const evidence = result.isError ? null : policyDocument(details);
      if (evidence) input.citations.push(evidence.citation);
      const syntheticId = randomUUID();
      input.conversation.transcript.push({
        role: "assistant",
        content: null,
        tool_calls: [{ id: syntheticId, type: "function", function: { name: getTool.id, arguments: JSON.stringify(args) } }],
      });
      input.conversation.transcript.push({ role: "tool", tool_call_id: syntheticId, content: resultText(result) });
      await persist(input.sessionId, input.conversationId, input.conversation);
      return evidence;
    } catch (error) {
      const activity = { ...toolActivity(getTool, callId, "error", args), output: toolErrorText(error), durationMs: Date.now() - started } satisfies ToolActivity;
      input.activities.push(activity);
      input.emit({ type: "tool_result", activity });
      return null;
    }
  }));
  const evidence = documents.filter((document): document is PolicyEvidence => Boolean(document));
  input.emit({ type: "policy_evidence", citations: evidence.map((item) => item.citation) });
  return { evidence, failed: evidence.length === 0 || evidence.length < documents.length, noMatches: false };
}

export async function runAgent(input: {
  sessionId: string;
  conversationId: string;
  conversation: ConversationRecord;
  assistantMessage: ChatMessage;
  providerSelection: ProviderSelection;
  signal: AbortSignal;
  emit: Emit;
}) {
  const turnController = new AbortController();
  const timeout = setTimeout(() => turnController.abort(new DOMException("The assistant turn timed out.", "TimeoutError")), TOTAL_TURN_MS);
  const signal = AbortSignal.any([input.signal, turnController.signal]);
  const modelClient = getProvider(input.providerSelection);
  const { model, provider } = modelClient;
  input.emit({ type: "message_started", provider, model });
  const configs = await getMcpConnectionConfigs(input.sessionId);
  const policyRequested = needsCompanyPolicyLookup(input.conversation.messages.at(-1)?.content || "");
  const { tools, clients } = await discoverTools(configs, signal, input.emit, policyRequested);
  const activities: ToolActivity[] = [];
  const citations: Citation[] = [];
  const seenToolCallIds = new Set<string>();
  const executedMutationKeys = new Set<string>();

  try {
    await compactConversation({ modelClient, conversation: input.conversation, signal });
    let policyContext = "";
    let policyLookupFailed = false;
    let policyLookupNoMatch = false;
    if (policyRequested) {
      const policy = await retrievePolicyEvidence({
        sessionId: input.sessionId,
        conversationId: input.conversationId,
        conversation: input.conversation,
        tools,
        signal,
        emit: input.emit,
        activities,
        citations,
      });
      policyContext = policyContextText(policy.evidence);
      policyLookupFailed = policy.failed;
      policyLookupNoMatch = policy.noMatches;
    }

    const attachmentIds = [...new Set(input.conversation.messages.flatMap((message) => message.attachments || []).map((file) => file.id))];
    const latestUser = [...input.conversation.messages].reverse().find((message) => message.role === "user");
    const attachmentQuestion = needsAttachmentLookup(latestUser?.content || "");
    const allImageIds = input.conversation.messages
      .flatMap((message) => message.role === "user" ? message.attachments || [] : [])
      .filter((file) => file.kind === "image")
      .slice(-2)
      .map((file) => file.id);
    const latestImages = (latestUser?.attachments || []).some((file) => file.kind === "image");
    const asksAboutImage = /\b(image|screenshot|photo|picture|diagram|chart|visual|look at)\b/i.test(latestUser?.content || "");
    const currentImageIds = latestImages || asksAboutImage ? allImageIds : [];
    const fileContext = attachmentIds.length && attachmentQuestion
      ? await retrieveAttachmentContext(input.sessionId, input.conversationId, attachmentIds, latestUser?.content || "")
      : "";
    const images = currentImageIds.length
      ? await getImageDataUrl(input.sessionId, input.conversationId, currentImageIds)
      : [];

    const fileInstructions = attachmentIds.length ? " If the user refers to an uploaded document, use search_uploaded_files and read_uploaded_file to retrieve relevant source text." : "";
    const systemPrompt = `${RECON_SYSTEM_PROMPT}\nCurrent date: ${new Date().toISOString().slice(0, 10)}.\nUse tools only when they materially help answer the request. For a policy-sensitive request, inspect the retrieved company-policy evidence before advising. You may use other discovered MCP tools as needed.${fileInstructions} Only call remember_for_future when the user explicitly asks Recon to retain something across chats. Mutating tools require the user's explicit approval through the Recon interface.`;
    const agentTools: AgentTool[] = [
      ...tools.map((tool): AgentTool => ({
        id: tool.id,
        name: tool.name,
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        readOnly: tool.readOnly,
        approvalRequired: tool.approvalRequired,
        source: "mcp",
        connectionName: tool.connectionName,
        liveTool: tool,
      })),
      ...createNativeFileTools(attachmentIds.length > 0),
      ...createNativeMemoryTools(),
    ];
    const longTermMemory = await findRelevantWorkspaceMemories(input.sessionId, latestUser?.content || "");
    if (longTermMemory.length) input.emit({ type: "activity", label: `Loaded ${longTermMemory.length} relevant saved preference${longTermMemory.length === 1 ? "" : "s"}.` });
    const modelTools = openAiTools(agentTools);
    let promptTokens = 0;
    let completionTokens = 0;
    let finalText = "";
    let completed = false;

    for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
      if (signal.aborted) throw signal.reason || new DOMException("Generation stopped.", "AbortError");
      const contextMessages = buildContext({ conversation: input.conversation, systemPrompt, policyContext, policyLookupFailed, policyLookupNoMatch, fileContext, images, longTermMemory });
      const contextBudget = Number(process.env.RECON_CONTEXT_BUDGET_TOKENS || 18_000);
      const estimatedContext = Math.ceil((JSON.stringify(contextMessages).length + JSON.stringify(modelTools).length) / 4);
      if (estimatedContext > contextBudget) {
        throw new Error("This conversation is over the configured context budget even after compaction. Start a new chat or shorten the request.");
      }
      input.emit({ type: "activity", label: round === 0 ? "Preparing a grounded response." : "Considering the tool results." });
      const stream = modelClient.stream({
        messages: contextMessages,
        tools: modelTools,
        signal,
        temperature: 0.25,
        maxTokens: 2200,
      });
      let roundText = "";
      let calls: PartialToolCall[] = [];
      for await (const chunk of stream) {
        if (signal.aborted) throw signal.reason || new DOMException("Generation stopped.", "AbortError");
        if (typeof chunk.promptTokens === "number") promptTokens += chunk.promptTokens;
        if (typeof chunk.completionTokens === "number") completionTokens += chunk.completionTokens;
        if (chunk.textDelta) {
          roundText += chunk.textDelta;
          input.emit({ type: "text_delta", delta: chunk.textDelta });
        }
        if (chunk.toolCalls) calls = chunk.toolCalls;
      }
      const assistantTurn: ChatCompletionMessageParam = calls.length
        ? {
            role: "assistant",
            content: roundText || null,
            tool_calls: calls.map((call) => ({
              id: call.id,
              type: "function",
              function: { name: call.name, arguments: call.arguments },
              ...(call.thoughtSignature ? { extra_content: { google: { thought_signature: call.thoughtSignature } } } : {}),
            })),
          } as ChatCompletionMessageParam
        : { role: "assistant", content: roundText };
      input.conversation.transcript.push(assistantTurn);
      await persist(input.sessionId, input.conversationId, input.conversation);
      if (!calls.length) {
        finalText = roundText;
        completed = true;
        break;
      }

      const resolvedCalls = calls.map((call) => ({ call, tool: agentTools.find((candidate) => candidate.id === call.name) }));
      const results = new Map<string, string>();
      const runCall = async (call: PartialToolCall, tool: AgentTool | undefined) => {
        if (signal.aborted) {
          results.set(call.id, JSON.stringify({ error: "The user stopped this run before the tool could execute." }));
          return;
        }
        if (seenToolCallIds.has(call.id)) {
          results.set(call.id, JSON.stringify({ error: "Duplicate tool call was ignored." }));
          return;
        }
        seenToolCallIds.add(call.id);
        if (!tool) {
          results.set(call.id, JSON.stringify({ error: "That tool is not available in the current MCP registry." }));
          return;
        }
        let args: unknown;
        try {
          args = jsonToolArguments(call.arguments);
        } catch (error) {
          results.set(call.id, JSON.stringify({ error: toolErrorText(error) }));
          return;
        }
        const mutationKey = tool.approvalRequired
          ? createHash("sha256").update(`${tool.id}\n${JSON.stringify(stableValue(args))}`).digest("hex")
          : null;
        if (mutationKey && executedMutationKeys.has(mutationKey)) {
          results.set(call.id, JSON.stringify({ error: "This same mutating operation already ran during the current turn; the duplicate was not executed." }));
          return;
        }
        const started = Date.now();
        const initial = toolActivity(tool, call.id, tool.approvalRequired ? "pending" : "running", args);
        activities.push(initial);
        input.emit({ type: tool.approvalRequired ? "approval_required" : "tool_start", callId: call.id, tool: tool.id, title: initial.title, input: args });
        if (tool.approvalRequired) {
          const pending: PendingToolApproval = {
            id: call.id,
            toolId: tool.id,
            toolName: tool.title,
            title: initial.title,
            input: args,
            status: "pending",
            createdAt: Date.now(),
          };
          await addPendingApproval(input.sessionId, input.conversationId, pending);
          let approved = false;
          try {
            approved = await awaitToolApproval(input.sessionId, input.conversationId, call.id, signal);
          } catch {
            await resolvePendingApproval(input.sessionId, input.conversationId, call.id, false);
            const activity = { ...initial, status: "denied" as const, output: "Generation stopped before approval; the tool was not executed.", durationMs: Date.now() - started };
            activities[activities.findIndex((item) => item.id === call.id)] = activity;
            input.emit({ type: "tool_result", activity });
            results.set(call.id, JSON.stringify({ error: "Generation stopped before the tool approval was completed." }));
            return;
          }
          if (!approved) {
            const activity = { ...initial, status: "denied" as const, output: "The user did not approve this tool call.", durationMs: Date.now() - started };
            activities[activities.findIndex((item) => item.id === call.id)] = activity;
            input.emit({ type: "tool_result", activity });
            results.set(call.id, JSON.stringify({ error: "The user denied this tool call or its approval timed out. Do not retry it." }));
            return;
          }
          const running = { ...initial, status: "running" as const };
          activities[activities.findIndex((item) => item.id === call.id)] = running;
          input.emit({ type: "tool_start", callId: call.id, tool: tool.id, title: initial.title, input: args, ...(tool.approvalRequired ? { approvalId: call.id } : {}) });
        }
        if (mutationKey) executedMutationKeys.add(mutationKey);
        try {
          const result = tool.source === "mcp"
            ? await executeMcpTool(tool.liveTool, args, signal)
            : tool.id === "recon_native_remember_for_future"
              ? await executeNativeMemoryTool({ id: tool.id, args, sessionId: input.sessionId, conversationId: input.conversationId })
              : await executeNativeFileTool({ id: tool.id, args, sessionId: input.sessionId, conversationId: input.conversationId });
          const text = resultText(result);
          const activity = {
            ...initial,
            status: result.isError ? "error" as const : "success" as const,
            output: text.slice(0, 5000),
            durationMs: Date.now() - started,
          };
          activities[activities.findIndex((item) => item.id === call.id)] = activity;
          citations.push(...policyCitations(tool.name, result));
          input.emit({ type: "tool_result", activity });
          results.set(call.id, text);
        } catch (error) {
          const message = toolErrorText(error);
          const activity = { ...initial, status: "error" as const, output: message, durationMs: Date.now() - started };
          activities[activities.findIndex((item) => item.id === call.id)] = activity;
          input.emit({ type: "tool_result", activity });
          results.set(call.id, JSON.stringify({ error: message }));
        }
      };

      const readOnly = resolvedCalls.filter(({ tool }) => tool && !tool.approvalRequired);
      const writes = resolvedCalls.filter(({ tool }) => !tool || tool.approvalRequired);
      await Promise.all(readOnly.map(({ call, tool }) => runCall(call, tool)));
      for (const { call, tool } of writes) await runCall(call, tool);
      for (const call of calls) {
        input.conversation.transcript.push({ role: "tool", tool_call_id: call.id, content: results.get(call.id) || JSON.stringify({ error: "The tool did not return a result." }) });
      }
      await persist(input.sessionId, input.conversationId, input.conversation);
    }

    if (!completed) throw new Error(`Recon reached its ${MAX_TOOL_ROUNDS}-round tool limit before completing the answer.`);
    if (!finalText.trim()) throw new Error("The model returned an empty response.");
    input.assistantMessage.content = finalText;
    input.assistantMessage.activities = activities;
    input.assistantMessage.citations = [...new Map(citations.map((citation) => [citation.versionId, citation])).values()];
    input.assistantMessage.model = `${provider} / ${model}`;
    if (promptTokens || completionTokens) input.assistantMessage.usage = { promptTokens, completionTokens };
    input.assistantMessage.createdAt = Date.now();
    input.conversation.messages.push(input.assistantMessage);
    input.conversation.workingMemory.objective = [...input.conversation.messages].reverse().find((message) => message.role === "user")?.content || input.conversation.workingMemory.objective;
    input.conversation.workingMemory.policyReferences = [...new Map([
      ...input.conversation.workingMemory.policyReferences,
      ...(input.assistantMessage.citations || []),
    ].map((citation) => [citation.versionId, citation])).values()].slice(-20);
    await persist(input.sessionId, input.conversationId, input.conversation);
    input.emit({ type: "message_completed", message: input.assistantMessage, conversationId: input.conversationId });
  } finally {
    clearTimeout(timeout);
    await Promise.all(clients.map(async ({ client, transport }) => {
      await client.close().catch(() => undefined);
      await transport.close().catch(() => undefined);
    }));
  }
}
