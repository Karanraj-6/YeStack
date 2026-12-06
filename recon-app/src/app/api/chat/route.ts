import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getProvider, providerErrorMessage, type ProviderSelection } from "@/lib/llm/provider";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import {
  createConversation,
  getConversation,
  updateConversation,
  type ChatMessage,
} from "@/lib/server/conversations";
import { getAttachments } from "@/lib/server/attachments";
import { getWorkspaceSession } from "@/lib/server/session";
import { runAgent } from "@/lib/agent/runtime";

export const maxDuration = 180;

const ProviderRequestSchema = z.discriminatedUnion("provider", [
  z.object({ provider: z.literal("gemini"), apiKey: z.string().trim().min(1).max(4096), model: z.string().trim().min(1).max(160) }).strict(),
  z.object({ provider: z.literal("openrouter"), apiKey: z.string().trim().min(1).max(4096), model: z.string().trim().min(1).max(160) }).strict(),
  z.object({ provider: z.literal("litellm"), apiKey: z.string().trim().max(4096).optional(), model: z.string().trim().min(1).max(160), baseUrl: z.string().trim().url().max(500) }).strict(),
]);

const TranscriptMessageSchema = z.union([
  z.object({ role: z.enum(["system", "developer", "user"]), content: z.string().max(40_000) }).strict(),
  z.object({
    role: z.literal("assistant"),
    content: z.string().max(40_000).nullable(),
    tool_calls: z.array(z.object({
      id: z.string().min(1).max(256),
      type: z.literal("function"),
      function: z.object({ name: z.string().min(1).max(256), arguments: z.string().max(100_000) }).strict(),
      extra_content: z.object({ google: z.object({ thought_signature: z.string().max(100_000) }).strict() }).strict().optional(),
    }).strict()).max(32).optional(),
  }).strict(),
  z.object({ role: z.literal("tool"), tool_call_id: z.string().min(1).max(256), name: z.string().max(256).optional(), content: z.string().max(100_000) }).strict(),
]);

const AgentStateSchema = z.object({
  summary: z.string().max(40_000),
  workingMemory: z.object({
    objective: z.string().max(20_000),
    keyFacts: z.array(z.string().max(8_000)).max(100),
    unresolvedQuestions: z.array(z.string().max(8_000)).max(100),
    policyReferences: z.array(z.object({
      policyId: z.string().max(256), versionId: z.string().max(256), version: z.number().optional(), title: z.string().max(1_000), excerpt: z.string().max(8_000).optional(),
    }).strict()).max(50),
  }).strict(),
  transcript: z.array(TranscriptMessageSchema).max(500),
}).strict();

const ResumeApprovalSchema = z.object({
  assistantMessageId: z.string().uuid(),
  decisions: z.array(z.object({ callId: z.string().min(1).max(256), approved: z.boolean() }).strict()).min(1).max(32),
  previousContent: z.string().max(20_000),
  previousActivities: z.array(z.object({
    id: z.string().max(256), name: z.string().max(256), title: z.string().max(1_000),
    status: z.enum(["running", "pending", "success", "error", "denied"]),
    input: z.unknown().optional(), output: z.string().max(10_000).optional(), durationMs: z.number().nonnegative().optional(), approvalId: z.string().max(256).optional(),
  }).strict()).max(100),
  previousCitations: z.array(z.object({
    policyId: z.string().max(256), versionId: z.string().max(256), version: z.number().optional(), title: z.string().max(1_000), excerpt: z.string().max(8_000).optional(),
  }).strict()).max(100),
  previousUsage: z.object({ promptTokens: z.number().nonnegative(), completionTokens: z.number().nonnegative() }).strict().optional(),
}).strict();

const RequestSchema = z.object({
  conversationId: z.string().uuid().nullable().optional(),
  message: z.string().trim().min(1).max(20_000).optional(),
  history: z.array(z.object({ id: z.string().uuid().optional(), role: z.enum(["user", "assistant"]), content: z.string().max(20_000) }).strict()).max(30).optional(),
  agentState: AgentStateSchema.optional(),
  resumeApproval: ResumeApprovalSchema.optional(),
  attachmentIds: z.array(z.string().min(1)).max(8).optional(),
  provider: ProviderRequestSchema,
}).strict().superRefine((body, context) => {
  if (Boolean(body.message) === Boolean(body.resumeApproval)) context.addIssue({ code: "custom", message: "Send either a new message or an approval decision." });
  if (body.resumeApproval && (!body.conversationId || !body.agentState || !body.history)) context.addIssue({ code: "custom", message: "Resuming a tool approval requires its conversation state and history." });
});

function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

export async function POST(request: Request) {
  let body: z.infer<typeof RequestSchema>;
  try {
    body = RequestSchema.parse(await request.json());
  } catch (error) {
    return jsonError(error instanceof z.ZodError ? error.issues[0]?.message || "Invalid chat request." : "Request body must be JSON.", 400);
  }

  let modelLabel = "configured model";
  try {
    modelLabel = getProvider(body.provider as ProviderSelection).model;
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "Check the selected model provider settings.", 400);
  }

  try {
    const isResume = Boolean(body.resumeApproval);
    const userText = body.message || "";
    const sessionId = await getWorkspaceSession();
    let conversation = body.conversationId ? await getConversation(sessionId, body.conversationId) : null;
    if (!conversation) {
      // Vercel may isolate conversation CRUD and chat in different serverless
      // instances. Rehydrate recent turns when chat cannot see the in-memory record.
      conversation = await createConversation(sessionId, body.conversationId || undefined);
      const history = body.history || [];
      conversation.transcript = history.map(({ role, content }) => ({ role, content }));
      conversation.messages = history.map(({ role, content }, index) => ({
        id: body.history?.[index]?.id || randomUUID(),
        role,
        content,
        createdAt: Date.now() - (history.length - index),
      }));
      const firstUserMessage = history.find((message) => message.role === "user")?.content;
      if (firstUserMessage) conversation.title = firstUserMessage.replace(/\s+/g, " ").slice(0, 72) || "New chat";
    }
    if (body.history) {
      conversation.messages = body.history.map(({ id: messageId, role, content }, index) => ({ id: messageId || randomUUID(), role, content, createdAt: Date.now() - (body.history!.length - index) }));
    }
    if (body.agentState) {
      conversation.summary = body.agentState.summary;
      conversation.workingMemory = body.agentState.workingMemory;
      conversation.transcript = body.agentState.transcript as ChatCompletionMessageParam[];
      conversation.compactedThrough = 0;
    }
    const id = conversation._id;

    const attachmentIds = isResume ? [] : body.attachmentIds || [];
    const attachments = attachmentIds.length ? await getAttachments(sessionId, id, attachmentIds) : [];
    if (attachments.length !== new Set(attachmentIds).size) return jsonError("One or more attachments are missing or belong to another conversation.", 400);

    if (body.message) {
      const userMessage: ChatMessage = {
        id: randomUUID(),
        role: "user",
        content: userText,
        createdAt: Date.now(),
        ...(attachments.length ? { attachments: attachments.map((file) => ({ id: file._id.toString(), name: file.name, mimeType: file.mimeType, kind: file.kind, size: file.byteLength })) } : {}),
      };
      conversation.messages.push(userMessage);
      const transcriptText = attachments.length ? `${userText}\n\nAttached files: ${attachments.map((file) => file.name).join(", ")}` : userText;
      conversation.transcript.push({ role: "user", content: transcriptText });
      if (conversation.messages.filter((message) => message.role === "user").length === 1) {
        conversation.title = userText.replace(/\s+/g, " ").slice(0, 72) || "New chat";
      }
    }
    await updateConversation(sessionId, id, {
      title: conversation.title,
      messages: conversation.messages,
      transcript: conversation.transcript,
      summary: conversation.summary,
      workingMemory: conversation.workingMemory,
      compactedThrough: conversation.compactedThrough,
    });

    const assistantMessage: ChatMessage = {
      id: body.resumeApproval?.assistantMessageId || randomUUID(),
      role: "assistant",
      content: body.resumeApproval?.previousContent || "",
      createdAt: Date.now(),
      activities: body.resumeApproval?.previousActivities || [],
      citations: body.resumeApproval?.previousCitations || [],
      ...(body.resumeApproval?.previousUsage ? { usage: body.resumeApproval.previousUsage } : {}),
    };
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let streamedText = "";
        const send = (event: Record<string, unknown>) => {
          if (event.type === "text_delta" && typeof event.delta === "string") streamedText += event.delta;
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          } catch {
            // The client may have stopped reading; request.signal aborts the run.
          }
        };
        void (async () => {
          send({ type: "conversation", conversationId: id, title: conversation.title, model: modelLabel });
          try {
            const result = await runAgent({
              sessionId,
              conversationId: id,
              conversation,
              assistantMessage,
              providerSelection: body.provider as ProviderSelection,
              signal: request.signal,
              emit: send,
              ...(body.resumeApproval ? { approvalDecisions: body.resumeApproval.decisions } : {}),
            });
            if (result.status === "approval_required") send({ type: "approval_waiting", messageId: assistantMessage.id });
          } catch (error) {
            const message = providerErrorMessage(error);
            if (!conversation.messages.some((item) => item.id === assistantMessage.id)) {
              assistantMessage.content = streamedText || (request.signal.aborted ? "Generation stopped before Recon completed a response." : "Recon could not complete this response. You can try again.");
              assistantMessage.stopped = request.signal.aborted;
              assistantMessage.createdAt = Date.now();
              conversation.messages.push(assistantMessage);
              await updateConversation(sessionId, id, { messages: conversation.messages });
            }
            if (request.signal.aborted) {
              send({ type: "stopped" });
            } else {
              send({ type: "error", message });
            }
          } finally {
            send({
              type: "conversation_state",
              summary: conversation.summary,
              workingMemory: conversation.workingMemory,
              contextTranscript: conversation.transcript.slice(conversation.compactedThrough),
            });
            try { controller.close(); } catch { /* The stream was already cancelled. */ }
          }
        })();
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "Could not start the assistant request.", 503);
  }
}
