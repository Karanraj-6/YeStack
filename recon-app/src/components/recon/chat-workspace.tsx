"use client";

import Image from "next/image";
import { Activity, BookOpenText, Bot, ChevronDown, FileText, MessageSquarePlus, PanelLeft, Paperclip, Pencil, PlugZap, Search, Settings2, ShieldCheck, Trash2, User, X } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { AnimatedSidebar, AnimatedSidebarContent, AnimatedSidebarFooter, AnimatedSidebarGroup, AnimatedSidebarGroupContent, AnimatedSidebarGroupLabel, AnimatedSidebarHeader, AnimatedSidebarInset, AnimatedSidebarMenu, AnimatedSidebarMenuButton, AnimatedSidebarMenuItem, AnimatedSidebarRail, AnimatedSidebarTrigger } from "@/components/motion/animated-sidebar";
import { AgentActivity, type AgentActivityItem } from "@/components/agents/agent-activity";
import { ChatApp } from "@/components/agents/chat-app";
import { Citations } from "@/components/agents/citations";
import { CodeBlock } from "@/components/agents/code-block";
import type { AgentCodeLanguage } from "@/components/agents/agent-code";
import { Message, MessageAvatar, MessageContent, MessageGroup, MessageHeader } from "@/components/agents/message";
import { MessageBubble, MessageBubbleContent } from "@/components/agents/message-bubble";
import { MessageScroller } from "@/components/agents/message-scroller";
import { PromptInput } from "@/components/agents/prompt-input";
import { StreamingResponse } from "@/components/agents/streaming-response";
import { ThinkingShimmer } from "@/components/agents/loading-states/thinking-shimmer";
import { ToolApproval, type ToolApprovalStatus } from "@/components/agents/tool-approval";
import { ToolResult, ToolResultOutput } from "@/components/agents/tool-result";
import type { ChatMessage, Citation, ToolActivity } from "@/lib/server/conversations";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useProviderStore } from "@/lib/provider-store";
import type { ProviderSelection } from "@/lib/llm/provider";
import { DEFAULT_MCP_NAME, DEFAULT_MCP_URL } from "@/lib/mcp-defaults";
import { createLocalConversation, deleteLocalConversation, getLocalConversation, initializeConversationStore, listLocalConversations, renameLocalConversation, saveLocalConversation, type LocalConversation } from "@/lib/client/conversation-store";

type ConversationItem = { id: string; title: string; updatedAt: number };
type DiscoveredTool = { name: string; title?: string; description?: string; readOnly: boolean; inputSchema?: Record<string, unknown> };
type ConnectionItem = { id: string; name: string; url: string; enabled: boolean; discoveredTools: DiscoveredTool[]; lastTestAt: number | null; lastError: string | null };
type UiMessage = ChatMessage & { streaming?: boolean };
type AttachmentRef = NonNullable<ChatMessage["attachments"]>[number];
type UploadProgress = { id: string; name: string; percent: number };

function uploadAttachment(file: File, conversationId: string, onProgress: (percent: number) => void) {
  return new Promise<AttachmentRef>((resolve, reject) => {
    const request = new XMLHttpRequest();
    const form = new FormData();
    form.append("file", file);
    form.append("conversationId", conversationId);
    request.open("POST", "/api/files");
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    };
    request.onerror = () => reject(new Error(`Could not upload ${file.name}.`));
    request.onload = () => {
      let body: { attachment?: AttachmentRef; error?: string } = {};
      try { body = JSON.parse(request.responseText) as typeof body; } catch { /* The server did not return JSON. */ }
      if (request.status < 200 || request.status >= 300 || !body.attachment) {
        reject(new Error(body.error || `Could not upload ${file.name} (${request.status}).`));
      } else resolve(body.attachment);
    };
    request.send(form);
  });
}

async function readJson<T>(response: Response): Promise<T> {
  const data = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
  return data;
}

async function readChatEvents(response: Response, onEvent: (event: Record<string, unknown>) => void) {
  if (!response.ok || !response.body) {
    const failure = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(failure.error || `Chat request failed (${response.status}).`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const consume = () => {
    let boundary = buffer.indexOf("\n\n");
    while (boundary >= 0) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const data = block.split("\n").find((line) => line.startsWith("data: "))?.slice(6);
      if (data) {
        try { onEvent(JSON.parse(data) as Record<string, unknown>); }
        catch { /* Ignore malformed stream events. */ }
      }
      boundary = buffer.indexOf("\n\n");
    }
  };
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    consume();
  }
  buffer += decoder.decode();
  consume();
}

function MarkdownBody({ text, streaming }: { text: string; streaming: boolean }) {
  return <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
    code({ className, children, ...props }) {
      const requestedLanguage = /language-([\w-]+)/.exec(className || "")?.[1];
      const language: AgentCodeLanguage = requestedLanguage && ["bash", "diff", "json", "text", "tsx", "typescript"].includes(requestedLanguage) ? requestedLanguage as AgentCodeLanguage : "text";
      const value = String(children).replace(/\n$/, "");
      if (language || value.includes("\n")) return <CodeBlock code={value} language={language || "text"} status={streaming ? "streaming" : "complete"} showLineNumbers={false} wrap />;
      return <code className="rounded bg-foreground/10 px-1.5 py-0.5 font-mono text-[0.9em]" {...props}>{children}</code>;
    },
    a({ children, href, ...props }) { return <a href={href} target="_blank" rel="noreferrer" className="text-violet-300 underline underline-offset-4" {...props}>{children}</a>; },
  }}>{text}</ReactMarkdown>;
}

function getActivityItems(activities: ToolActivity[] = []): AgentActivityItem[] {
  return activities.map((item) => item.name === "recon.runtime"
    ? { id: item.id, type: "text", content: item.title }
    : { id: item.id, type: "tool", action: item.status === "error" || item.status === "denied" ? "check" : "read", target: item.title });
}

function getApprovalStatus(activity: ToolActivity): ToolApprovalStatus {
  if (activity.status === "pending") return "pending";
  if (activity.status === "running") return activity.approvalId ? "running" : "approved";
  if (activity.status === "success") return "complete";
  if (activity.status === "denied") return "denied";
  return "error";
}

function approvalParameters(value: unknown) {
  if (!value || typeof value !== "object") return [{ id: "input", label: "Input", value: String(value ?? "") }];
  return Object.entries(value as Record<string, unknown>).map(([key, item]) => ({ id: key, label: key, value: typeof item === "string" ? item : JSON.stringify(item) }));
}

function ApprovalRequest({ activity, decision, onDecision }: { activity: ToolActivity; decision?: boolean; onDecision: (approved: boolean) => Promise<void> | void }) {
  const [pending, setPending] = useState(false);
  const decide = async (approved: boolean) => {
    if (!activity.approvalId || pending || decision !== undefined) return;
    setPending(true);
    try { await onDecision(approved); }
    catch { /* The workspace displays resume errors next to the conversation. */ }
    finally { setPending(false); }
  };
  const status = pending ? "approving" : decision === undefined ? getApprovalStatus(activity) : decision ? "approved" : "denied";
  return <ToolApproval tool={activity.name} title={activity.title} description="This tool will write data. Review the arguments before allowing Recon to run it." status={status} parameters={approvalParameters(activity.input)} defaultOpen={false} onApprove={() => void decide(true)} onDeny={() => void decide(false)} />;
}

function ChatMessageView({ message, busy, approvalChoices, onApprovalChoice }: { message: UiMessage; busy: boolean; approvalChoices: Record<string, boolean>; onApprovalChoice: (messageId: string, activity: ToolActivity, approved: boolean) => Promise<void> }) {
  const assistant = message.role === "assistant";
  const sources = (message.citations || []).map((citation) => ({ id: citation.versionId, title: `${citation.title}${citation.version ? ` · v${citation.version}` : ""}`, domain: "Northwind policy source", url: `/api/policies/${encodeURIComponent(citation.policyId)}/source?versionId=${encodeURIComponent(citation.versionId)}`, icon: <FileText className="size-4" /> }));
  const activityItems = getActivityItems(message.activities);
  return <Message from={message.role} animateIn>
    <MessageAvatar>{assistant ? <Bot /> : <User />}</MessageAvatar>
    <MessageContent className={assistant ? "gap-2.5" : "gap-1.5"}>
      <MessageHeader><span>{assistant ? "Recon" : "You"}</span><span className="flex items-center gap-2">{assistant && message.model ? <span className="text-neutral-600">{message.model}</span> : null}{message.usage ? <span className="text-neutral-600">{message.usage.promptTokens + message.usage.completionTokens} tokens</span> : null}<span>{new Date(message.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span></span></MessageHeader>
      {assistant ? <>
        {message.activities?.length ? <AgentActivity items={activityItems} status={busy && message.streaming ? "working" : "complete"} activeLabel="Working through your request" summary={message.activities.length === 1 ? "Completed 1 tool action" : `Completed ${message.activities.length} tool actions`} defaultOpen={Boolean(message.streaming)} collapseOnComplete duration={0} /> : null}
        {message.activities?.map((activity) => {
          if (activity.name === "recon.runtime") return null;
          const finished = activity.status === "success" || activity.status === "error" || activity.status === "denied";
          return <div key={activity.id} className="space-y-2">
            {activity.approvalId ? <ApprovalRequest activity={activity} decision={approvalChoices[activity.id]} onDecision={(approved) => onApprovalChoice(message.id, activity, approved)} /> : null}
            {(!activity.approvalId || finished) ? <ToolResult tool={activity.name} title={activity.title} kind="request" status={activity.status === "success" ? "success" : activity.status === "error" ? "error" : activity.status === "denied" ? "cancelled" : "running"} meta={activity.durationMs ? `${(activity.durationMs / 1000).toFixed(1)}s` : undefined} defaultOpen={false} collapseOnComplete copyText={activity.output}><ToolResultOutput language="json">{activity.output || JSON.stringify(activity.input || {}, null, 2)}</ToolResultOutput></ToolResult> : null}
          </div>;
        })}
        {message.content ? <MessageBubble variant="ghost" className="w-full"><MessageBubbleContent><StreamingResponse status={message.streaming ? "streaming" : "complete"} copyText={message.content} showActions={!message.streaming}><MarkdownBody text={message.content} streaming={Boolean(message.streaming)} /></StreamingResponse></MessageBubbleContent></MessageBubble> : message.streaming && !message.activities?.some((activity) => activity.status === "pending") ? <ThinkingShimmer>Thinking through your request</ThinkingShimmer> : null}
        {sources.length ? <Citations citations={sources} title="Policy sources" /> : null}
      </> : <>
        <MessageBubble variant="solid"><MessageBubbleContent className="whitespace-pre-wrap">{message.content}</MessageBubbleContent></MessageBubble>
        {message.attachments?.length ? <div className="flex flex-wrap gap-2">{message.attachments.map((file) => file.kind === "image" ? <a key={file.id} href={`/api/files/${file.id}`} target="_blank" rel="noreferrer" className="overflow-hidden rounded-xl border border-white/10 bg-black/20"><Image src={`/api/files/${file.id}`} alt={file.name} width={112} height={80} unoptimized className="h-20 w-28 object-cover" /></a> : <span key={file.id} className="flex max-w-64 items-center gap-2 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-xs text-neutral-300"><FileText className="size-4 shrink-0 text-violet-300" /><span className="truncate">{file.name}</span></span>)}</div> : null}
      </>}
    </MessageContent>
  </Message>;
}

function Panel({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return <div className="fixed inset-0 z-50 flex justify-end bg-black/65 p-3 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={title}><button className="absolute inset-0 cursor-default" aria-label="Close panel" onClick={onClose} /><section className="relative z-10 flex h-full w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#111217] shadow-2xl"><header className="flex items-center justify-between border-b border-white/10 px-6 py-4"><div><p className="text-xs uppercase tracking-[0.18em] text-violet-300">Recon workspace</p><h2 className="mt-1 text-lg font-semibold">{title}</h2></div><button onClick={onClose} className="rounded-lg p-2 text-neutral-400 hover:bg-white/5 hover:text-white" aria-label="Close"><X className="size-5" /></button></header><div className="min-h-0 flex-1 overflow-y-auto p-6">{children}</div></section></div>;
}

const providerDefaults = {
  gemini: { model: "gemini-2.5-flash", label: "Gemini" },
  openrouter: { model: "openai/gpt-4o-mini", label: "OpenRouter" },
  litellm: { model: "gpt-4o-mini", label: "LiteLLM" },
} as const;

function ProviderPanel({ onClose }: { onClose: () => void }) {
  const saved = useProviderStore((state) => state.selection);
  const setSelection = useProviderStore((state) => state.setSelection);
  const clearSelection = useProviderStore((state) => state.clearSelection);
  const [provider, setProvider] = useState<ProviderSelection["provider"]>(saved?.provider || "openrouter");
  const [apiKey, setApiKey] = useState(saved?.apiKey || "");
  const [model, setModel] = useState(saved?.model || providerDefaults.openrouter.model);
  const [baseUrl, setBaseUrl] = useState(saved?.provider === "litellm" ? saved.baseUrl : "http://localhost:4000/v1");
  const [error, setError] = useState("");

  const selectProvider = (value: ProviderSelection["provider"]) => {
    setProvider(value);
    setModel(providerDefaults[value].model);
    setApiKey(value === saved?.provider ? saved?.apiKey || "" : "");
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError("");
    if (provider !== "litellm" && !apiKey.trim()) {
      setError(`Enter your ${providerDefaults[provider].label} API key.`);
      return;
    }
    if (provider === "gemini") setSelection({ provider, apiKey: apiKey.trim(), model: model.trim() });
    else if (provider === "openrouter") setSelection({ provider, apiKey: apiKey.trim(), model: model.trim() });
    else setSelection({ provider, ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}), model: model.trim(), baseUrl: baseUrl.trim() });
    onClose();
  };

  return <Panel title="Model provider" onClose={onClose}>
    <div className="mb-6 rounded-xl border border-violet-400/20 bg-violet-400/[0.06] p-4 text-sm leading-6 text-neutral-300">Choose the model Recon should use. Your API key stays in this tab&apos;s memory and is sent to the server only with your chat request; Recon does not save it.</div>
    <form onSubmit={submit} className="space-y-4 rounded-xl border border-white/10 bg-white/[0.025] p-4">
      <label className="block text-xs text-neutral-400">Provider<select value={provider} onChange={(event) => selectProvider(event.target.value as ProviderSelection["provider"])} className="mt-1.5 h-10 w-full rounded-lg border border-white/10 bg-[#17181e] px-3 text-sm text-white outline-none focus:border-violet-400/60"><option value="gemini">Gemini</option><option value="openrouter">OpenRouter</option><option value="litellm">LiteLLM</option></select></label>
      {provider === "litellm" ? <label className="block text-xs text-neutral-400">LiteLLM base URL<input type="url" required value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="http://localhost:4000/v1" className="mt-1.5 h-10 w-full rounded-lg border border-white/10 bg-black/20 px-3 text-sm text-white outline-none focus:border-violet-400/60" /><span className="mt-1 block text-[11px] text-neutral-500">Use your LiteLLM proxy URL, usually ending in /v1.</span></label> : null}
      <label className="block text-xs text-neutral-400">{provider === "gemini" ? "Google AI Studio API key" : provider === "openrouter" ? "OpenRouter API key" : "LiteLLM API key (optional if your proxy allows unauthenticated requests)"}<input type="password" autoComplete="off" value={apiKey} onChange={(event) => setApiKey(event.target.value)} required={provider !== "litellm"} placeholder={saved?.provider === provider && saved.apiKey ? "Key held in this tab" : "Paste API key"} className="mt-1.5 h-10 w-full rounded-lg border border-white/10 bg-black/20 px-3 text-sm text-white outline-none focus:border-violet-400/60" /></label>
      <label className="block text-xs text-neutral-400">Model<input required value={model} onChange={(event) => setModel(event.target.value)} placeholder={providerDefaults[provider].model} className="mt-1.5 h-10 w-full rounded-lg border border-white/10 bg-black/20 px-3 text-sm text-white outline-none focus:border-violet-400/60" /><span className="mt-1 block text-[11px] text-neutral-500">Enter any model enabled for this provider.</span></label>
      {error ? <p role="alert" className="text-sm text-rose-200">{error}</p> : null}
      <div className="flex flex-wrap gap-2"><button className="rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-500">Use {providerDefaults[provider].label}</button>{saved ? <button type="button" onClick={() => { clearSelection(); setApiKey(""); setError(""); }} className="rounded-lg border border-white/10 px-4 py-2 text-sm text-neutral-300">Forget saved key</button> : null}</div>
    </form>
  </Panel>;
}

function ConnectionsPanel({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<ConnectionItem | null>(null);
  const [name, setName] = useState(DEFAULT_MCP_NAME);
  const [url, setUrl] = useState(DEFAULT_MCP_URL);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const connections = useQuery({ queryKey: ["connections"], queryFn: async () => { await queryClient.ensureQueryData({ queryKey: ["workspace-session"], queryFn: async () => readJson<{ ready: true }>(await fetch("/api/session")) }); return (await readJson<{ connections: ConnectionItem[] }>(await fetch("/api/connections"))).connections; } });
  const reset = () => { setEditing(null); setName(DEFAULT_MCP_NAME); setUrl(DEFAULT_MCP_URL); };
  const edit = (item: ConnectionItem) => { setEditing(item); setName(item.name); setUrl(item.url); setNotice(""); setError(""); };
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setBusyId("form"); setError(""); setNotice("");
    try {
      const saved = await readJson<{ connection: ConnectionItem }>(await fetch("/api/connections", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: editing?.id, name, url, enabled: true }) }));
      const tested = await readJson<{ tools: ConnectionItem["discoveredTools"] }>(await fetch(`/api/connections/${saved.connection.id}/test`, { method: "POST" }));
      setNotice(`Connected. Recon discovered ${tested.tools.length} tools.`);
      await queryClient.invalidateQueries({ queryKey: ["connections"] });
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not connect."); await queryClient.invalidateQueries({ queryKey: ["connections"] }); }
    finally { setBusyId(null); }
  };
  const toggle = async (item: ConnectionItem) => {
    setBusyId(item.id);
    try { await readJson(await fetch(`/api/connections/${item.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: !item.enabled }) })); await queryClient.invalidateQueries({ queryKey: ["connections"] }); }
    catch (caught) { setError(caught instanceof Error ? caught.message : "Could not update connection."); }
    finally { setBusyId(null); }
  };
  const remove = async (item: ConnectionItem) => {
    setBusyId(item.id);
    try { await readJson(await fetch(`/api/connections/${item.id}`, { method: "DELETE" })); await queryClient.invalidateQueries({ queryKey: ["connections"] }); }
    catch (caught) { setError(caught instanceof Error ? caught.message : "Could not remove connection."); }
    finally { setBusyId(null); }
  };
  const test = async (item: ConnectionItem) => {
    setBusyId(item.id); setError("");
    try { const result = await readJson<{ tools: ConnectionItem["discoveredTools"] }>(await fetch(`/api/connections/${item.id}/test`, { method: "POST" })); setNotice(`${item.name} connected. ${result.tools.length} tools discovered.`); await queryClient.invalidateQueries({ queryKey: ["connections"] }); }
    catch (caught) { setError(caught instanceof Error ? caught.message : "Connection test failed."); await queryClient.invalidateQueries({ queryKey: ["connections"] }); }
    finally { setBusyId(null); }
  };
  return <Panel title="MCP connections" onClose={onClose}>
    <div className="mb-6 rounded-xl border border-violet-400/20 bg-violet-400/[0.06] p-4 text-sm leading-6 text-neutral-300">Connect remote Streamable HTTP MCP servers. The prefilled Northwind endpoint accepts anonymous tool discovery, policy reads, uploads, and changes.</div>
    <form onSubmit={submit} className="space-y-3 rounded-xl border border-white/10 bg-white/[0.025] p-4">
      <h3 className="font-medium">{editing ? "Edit connection" : "Add a connection"}</h3>
      <label className="block text-xs text-neutral-400">Name<input required minLength={2} maxLength={80} value={name} onChange={(event) => setName(event.target.value)} placeholder="Northwind policy server" className="mt-1.5 h-10 w-full rounded-lg border border-white/10 bg-black/20 px-3 text-sm text-white outline-none focus:border-violet-400/60" /></label>
      <label className="block text-xs text-neutral-400">Streamable HTTP URL<input required type="url" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://your-service.onrender.com/mcp" className="mt-1.5 h-10 w-full rounded-lg border border-white/10 bg-black/20 px-3 text-sm text-white outline-none focus:border-violet-400/60" /></label>
      <div className="flex gap-2"><button disabled={busyId === "form"} className="rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-500 disabled:opacity-50">{busyId === "form" ? "Saving and testing…" : editing ? "Save and test" : "Connect and discover tools"}</button>{editing ? <button type="button" onClick={reset} className="rounded-lg border border-white/10 px-4 py-2 text-sm text-neutral-300">Cancel</button> : null}</div>
    </form>
    {error ? <p role="alert" className="mt-3 rounded-lg border border-rose-400/20 bg-rose-400/5 p-3 text-sm text-rose-200">{error}</p> : null}
    {notice ? <p role="status" className="mt-3 rounded-lg border border-emerald-400/20 bg-emerald-400/5 p-3 text-sm text-emerald-200">{notice}</p> : null}
    <div className="mt-8 space-y-3"><h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-neutral-500">Saved servers</h3>
      {connections.isLoading ? <p className="text-sm text-neutral-400">Loading connections…</p> : null}
      {connections.error ? <p className="text-sm text-rose-200">{connections.error.message}</p> : null}
      {!connections.isLoading && !connections.data?.length ? <p className="rounded-xl border border-dashed border-white/10 p-5 text-sm text-neutral-400">No MCP servers yet. Connect your deployed policy server to enable policy-aware answers.</p> : null}
      {connections.data?.map((item) => <article key={item.id} className="rounded-xl border border-white/10 bg-white/[0.02] p-4"><div className="flex items-start justify-between gap-3"><div className="min-w-0"><div className="flex items-center gap-2"><span className={`size-2 rounded-full ${item.enabled && !item.lastError ? "bg-emerald-400" : "bg-amber-400"}`} /><h4 className="truncate font-medium">{item.name}</h4><span className="rounded-full border border-white/10 px-2 py-0.5 text-[10px] uppercase text-neutral-400">{item.enabled ? "Enabled" : "Paused"}</span></div><p className="mt-1 truncate font-mono text-xs text-neutral-500">{item.url}</p><p className="mt-2 text-xs text-neutral-500">No MCP token is sent by this app.</p></div><button onClick={() => void toggle(item)} disabled={busyId === item.id} className="shrink-0 rounded-lg border border-white/10 px-3 py-1.5 text-xs text-neutral-300">{item.enabled ? "Disconnect" : "Enable"}</button></div>
        {item.lastError ? <p className="mt-3 text-xs text-rose-200">Last error: {item.lastError}</p> : null}
        <div className="mt-3 flex flex-wrap gap-2"><button onClick={() => void test(item)} disabled={busyId === item.id} className="rounded-lg bg-white/5 px-3 py-1.5 text-xs text-neutral-300">Test & refresh tools</button><button onClick={() => edit(item)} className="rounded-lg bg-white/5 px-3 py-1.5 text-xs text-neutral-300">Edit</button><button onClick={() => void remove(item)} disabled={busyId === item.id} className="rounded-lg px-3 py-1.5 text-xs text-rose-300">Remove</button></div>
        {item.discoveredTools.length ? <details className="mt-3 border-t border-white/10 pt-3"><summary className="cursor-pointer text-xs text-neutral-400">{item.discoveredTools.length} discovered tools</summary><ul className="mt-2 space-y-2">{item.discoveredTools.map((tool) => <li key={tool.name} className="rounded-lg bg-black/20 p-2.5"><div className="flex justify-between gap-2"><code className="text-xs text-violet-200">{tool.name}</code><span className="text-[10px] text-neutral-500">{tool.readOnly ? "Read only" : "Approval required"}</span></div><p className="mt-1 text-xs leading-5 text-neutral-400">{tool.description}</p>{tool.inputSchema ? <details className="mt-2"><summary className="cursor-pointer text-[11px] text-neutral-500">Input schema</summary><pre className="mt-2 max-h-52 overflow-auto whitespace-pre-wrap rounded-md bg-black/25 p-2 font-mono text-[10px] leading-4 text-neutral-400">{JSON.stringify(tool.inputSchema, null, 2)}</pre></details> : null}</li>)}</ul></details> : null}
      </article>)}
    </div>
  </Panel>;
}

function PolicyPanel({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [replacePolicyId, setReplacePolicyId] = useState("");
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("Engineering");
  const [description, setDescription] = useState("");
  const [content, setContent] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [reviewer, setReviewer] = useState("Northwind reviewer");
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<{ policyId: string; versionId?: string } | null>(null);
  const policies = useQuery({ queryKey: ["policies"], queryFn: async () => { await queryClient.ensureQueryData({ queryKey: ["workspace-session"], queryFn: async () => readJson<{ ready: true }>(await fetch("/api/session")) }); return (await readJson<{ result: { policies?: Array<Record<string, unknown>> } }>(await fetch("/api/policies?status=all"))).result.policies || []; } });
  const detail = useQuery({ queryKey: ["policy", selected?.policyId, selected?.versionId], enabled: Boolean(selected), queryFn: async () => (await readJson<{ result: Record<string, unknown> }>(await fetch(`/api/policies/${selected!.policyId}${selected!.versionId ? `?versionId=${encodeURIComponent(selected!.versionId)}` : ""}`))).result });
  const update = async (body: Record<string, unknown>) => {
    setError("");
    try {
      await readJson(await fetch("/api/policies", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
      await queryClient.invalidateQueries({ queryKey: ["policies"] });
      setAdding(false); setReplacePolicyId(""); setContent(""); setFile(null); setTitle(""); setDescription("");
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Policy operation failed."); }
  };
  const addPolicy = async (event: FormEvent) => {
    event.preventDefault();
    if (!content.trim() && !file) { setError("Add policy text or choose a supported document."); return; }
    if (file) {
      if (!/\.(pdf|docx|txt|md|markdown)$/i.test(file.name) || file.size > 10 * 1024 * 1024) { setError("Choose a PDF, DOCX, TXT or Markdown file up to 10 MB."); return; }
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = ""; for (const byte of bytes) binary += String.fromCharCode(byte);
      await update({ action: "add", title, category, description, ...(replacePolicyId ? { policyId: replacePolicyId } : {}), fileName: file.name, mimeType: file.type || "application/octet-stream", fileBase64: btoa(binary) });
    } else await update({ action: "add", title, category, description, ...(replacePolicyId ? { policyId: replacePolicyId } : {}), content });
  };
  const startNewVersion = (item: Record<string, unknown>, id: string) => {
    setReplacePolicyId(id); setTitle(String(item.title || "")); setCategory(String(item.category || "Engineering"));
    setDescription(String(item.description || "Updated policy source")); setContent(""); setFile(null); setAdding(true);
  };
  const publish = (versionId: string) => void update({ action: "publish", versionId, reviewer });
  const setStatus = (policyId: string, status: "active" | "inactive" | "archived") => void update({ action: "status", policyId, status, reviewer });
  return <Panel title="Policy library" onClose={onClose}>
    <div className="mb-5 flex items-center justify-between gap-3"><p className="max-w-md text-sm leading-6 text-neutral-400">Policies are stored by MCP. Uploads and new versions go directly into the active policy library.</p><button onClick={() => setAdding((value) => !value)} className="shrink-0 rounded-lg bg-violet-600 px-3 py-2 text-sm font-medium text-white">{adding ? "Close form" : "Add policy"}</button></div>
    {adding ? <form onSubmit={(event) => void addPolicy(event)} className="mb-6 space-y-3 rounded-xl border border-violet-400/20 bg-violet-400/[0.04] p-4"><h3 className="font-medium">{replacePolicyId ? "Add and activate a new version" : "Add directly to active policies"}</h3><div className="grid gap-3 sm:grid-cols-2"><label className="text-xs text-neutral-400">Title<input required minLength={3} value={title} onChange={(event) => setTitle(event.target.value)} className="mt-1.5 h-10 w-full rounded-lg border border-white/10 bg-black/20 px-3 text-sm text-white" /></label><label className="text-xs text-neutral-400">Category<input required minLength={2} value={category} onChange={(event) => setCategory(event.target.value)} className="mt-1.5 h-10 w-full rounded-lg border border-white/10 bg-black/20 px-3 text-sm text-white" /></label></div><label className="block text-xs text-neutral-400">Description<input required minLength={8} value={description} onChange={(event) => setDescription(event.target.value)} className="mt-1.5 h-10 w-full rounded-lg border border-white/10 bg-black/20 px-3 text-sm text-white outline-none focus:border-violet-400/60" /></label><label className="block text-xs text-neutral-400">Policy text<textarea value={content} onChange={(event) => setContent(event.target.value)} rows={5} placeholder="Paste policy text, or attach a supported document below." className="mt-1.5 w-full rounded-lg border border-white/10 bg-black/20 p-3 text-sm text-white" /></label><label className="block text-xs text-neutral-400">Or upload a PDF, DOCX, TXT or Markdown file<input type="file" accept=".pdf,.docx,.txt,.md,.markdown" onChange={(event) => setFile(event.target.files?.[0] || null)} className="mt-1.5 block w-full text-sm text-neutral-300 file:mr-3 file:rounded-lg file:border-0 file:bg-white/10 file:px-3 file:py-2 file:text-xs file:text-white" />{file ? <span className="mt-1 block">{file.name} · {(file.size / 1024).toFixed(0)} KB</span> : null}</label><div className="flex gap-2"><button className="rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white">Upload and activate</button><button type="button" onClick={() => { setAdding(false); setReplacePolicyId(""); }} className="rounded-lg border border-white/10 px-4 py-2 text-sm text-neutral-300">Cancel</button></div></form> : null}
    <label className="mb-4 block max-w-xs text-xs text-neutral-400">Reviewer name<input value={reviewer} onChange={(event) => setReviewer(event.target.value)} className="mt-1.5 h-9 w-full rounded-lg border border-white/10 bg-black/20 px-3 text-sm text-white" /></label>
    {error ? <p role="alert" className="mb-4 rounded-lg border border-rose-400/20 bg-rose-400/5 p-3 text-sm text-rose-200">{error}</p> : null}
    {policies.error ? <p className="rounded-lg border border-amber-400/20 bg-amber-400/5 p-4 text-sm leading-6 text-amber-100">{policies.error.message}</p> : null}
    {policies.isLoading ? <p className="text-sm text-neutral-400">Loading policies from MCP…</p> : null}
    {!policies.isLoading && !policies.error && !policies.data?.length ? <div className="rounded-xl border border-dashed border-white/10 p-6 text-center text-sm leading-6 text-neutral-400">No policies found. Upload or add a policy to get started.</div> : null}
    <div className="space-y-3">{policies.data?.map((item) => {
      const id = String(item.policyId || "");
      const versions = Array.isArray(item.versions) ? item.versions as Array<Record<string, unknown>> : [];
      return <article key={id} className="rounded-xl border border-white/10 bg-white/[0.02] p-4"><div className="flex items-start justify-between gap-3"><div><h3 className="font-medium">{String(item.title || "Untitled policy")}</h3><p className="mt-1 text-xs text-neutral-500">{String(item.category || "Policy")} · v{String(item.latestVersion ?? "—")}</p></div><span className={`rounded-full border px-2.5 py-1 text-[10px] uppercase ${item.status === "active" ? "border-emerald-400/20 bg-emerald-400/5 text-emerald-300" : "border-amber-400/20 bg-amber-400/5 text-amber-200"}`}>{String(item.status || "unknown")}</span></div><div className="mt-3 flex flex-wrap gap-2"><button onClick={() => setSelected({ policyId: id })} className="rounded-lg bg-white/5 px-3 py-1.5 text-xs text-neutral-300">View policy</button>{item.status !== "archived" ? <button onClick={() => startNewVersion(item, id)} className="rounded-lg bg-white/5 px-3 py-1.5 text-xs text-neutral-300">Create new active version</button> : null}{versions.filter((version) => version.status === "draft" && version.extractionStatus === "complete").map((version) => <button key={String(version.versionId)} onClick={() => publish(String(version.versionId))} className="rounded-lg bg-violet-500/15 px-3 py-1.5 text-xs text-violet-200">Activate older draft v{String(version.version)}</button>)}{item.status === "active" ? <button onClick={() => setStatus(id, "inactive")} className="rounded-lg bg-white/5 px-3 py-1.5 text-xs text-neutral-300">Deactivate</button> : item.status === "inactive" ? <button onClick={() => setStatus(id, "active")} className="rounded-lg bg-white/5 px-3 py-1.5 text-xs text-neutral-300">Reactivate</button> : null}{item.status !== "archived" ? <button onClick={() => setStatus(id, "archived")} className="rounded-lg px-3 py-1.5 text-xs text-rose-300">Archive</button> : null}</div><details className="mt-3 border-t border-white/10 pt-3"><summary className="cursor-pointer text-xs text-neutral-500">Version history ({versions.length})</summary><ul className="mt-2 space-y-1.5">{versions.map((version) => <li key={String(version.versionId)} className="flex justify-between gap-2 text-xs"><button onClick={() => setSelected({ policyId: id, versionId: String(version.versionId) })} className="text-neutral-300">v{String(version.version)} · {String(version.status)}</button><span className="text-neutral-500">{String(version.extractionStatus || "")}</span></li>)}</ul></details></article>;
    })}</div>
    {selected ? <div className="fixed inset-0 z-[60] grid place-items-center bg-black/75 p-4" role="dialog" aria-modal="true" aria-label="Policy source"><div className="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-2xl border border-white/10 bg-[#15161c]"><header className="flex items-center justify-between border-b border-white/10 px-5 py-4"><div><h3 className="font-semibold">{String(detail.data?.title || "Policy source")}</h3><p className="mt-1 text-xs text-neutral-500">{String(detail.data?.category || "")} · version {String(detail.data?.version || "")}</p></div><button onClick={() => setSelected(null)} aria-label="Close policy" className="rounded-lg p-2 text-neutral-400"><X className="size-4" /></button></header><pre className="min-h-0 overflow-auto whitespace-pre-wrap p-5 text-sm leading-6 text-neutral-300">{detail.isLoading ? "Loading source…" : String(detail.data?.content || detail.error?.message || "No extracted text available.")}</pre></div></div> : null}
  </Panel>;
}

export function ChatWorkspace() {
  const queryClient = useQueryClient();
  const activeId = useWorkspaceStore((state) => state.activeConversationId);
  const setActiveId = useWorkspaceStore((state) => state.setActiveConversationId);
  const providerSelection = useProviderStore((state) => state.selection);
  const [liveMessages, setLiveMessages] = useState<UiMessage[]>([]);
  const [liveConversationId, setLiveConversationId] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const panel = useWorkspaceStore((state) => state.panel);
  const setPanel = useWorkspaceStore((state) => state.setPanel);
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [approvalChoices, setApprovalChoices] = useState<Record<string, boolean>>({});
  const [pendingAttachments, setPendingAttachments] = useState<AttachmentRef[]>([]);
  const [uploadProgress, setUploadProgress] = useState<UploadProgress[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const providerPromptedRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const workspaceSession = useQuery({ queryKey: ["workspace-session"], queryFn: async () => readJson<{ ready: true }>(await fetch("/api/session")), staleTime: Number.POSITIVE_INFINITY });
  const localDatabase = useQuery({ queryKey: ["local-db-ready"], queryFn: initializeConversationStore, enabled: typeof window !== "undefined", staleTime: Number.POSITIVE_INFINITY, retry: false });
  const conversationList = useQuery({ queryKey: ["conversations"], enabled: localDatabase.isSuccess, queryFn: listLocalConversations });
  const selectedId = activeId && conversationList.data?.some((item) => item.id === activeId) ? activeId : conversationList.data?.[0]?.id || null;
  const selected = useQuery({ queryKey: ["conversation", selectedId], enabled: Boolean(selectedId) && localDatabase.isSuccess, queryFn: () => getLocalConversation(selectedId!) });
  const connectionList = useQuery({ queryKey: ["connections"], enabled: workspaceSession.isSuccess, queryFn: async () => (await readJson<{ connections: ConnectionItem[] }>(await fetch("/api/connections"))).connections });
  const createChat = useMutation({ mutationFn: createLocalConversation, onSuccess: async (conversation) => { setActiveId(conversation.id); setLiveMessages([]); setLiveConversationId(null); queryClient.setQueryData(["conversation", conversation.id], conversation); await queryClient.invalidateQueries({ queryKey: ["conversations"] }); } });
  useEffect(() => () => abortRef.current?.abort(), []);
  const messages = useMemo(() => streaming || (selectedId && selectedId === liveConversationId) ? liveMessages : (selected.data?.messages as UiMessage[] | undefined) || (selected.isLoading ? [] : liveMessages), [liveConversationId, liveMessages, selected.data?.messages, selected.isLoading, selectedId, streaming]);
  const hasPendingApproval = messages.some((message) => message.activities?.some((activity) => activity.approvalId && activity.status === "pending"));
  const filtered = useMemo(() => (conversationList.data || []).filter((item) => item.title.toLowerCase().includes(search.toLowerCase())), [conversationList.data, search]);
  const activeConnections = connectionList.data?.filter((item) => item.enabled) || [];

  useEffect(() => {
    if (!localDatabase.isSuccess || providerPromptedRef.current) return;
    providerPromptedRef.current = true;
    if (!providerSelection && !panel) setPanel("provider");
  }, [localDatabase.isSuccess, panel, providerSelection, setPanel]);

  const discardPendingAttachments = useCallback((conversationId: string | null = selectedId) => {
    if (conversationId) {
      for (const file of pendingAttachments) {
        void fetch(`/api/files/${file.id}?conversationId=${encodeURIComponent(conversationId)}`, { method: "DELETE" });
      }
    }
    setPendingAttachments([]);
  }, [pendingAttachments, selectedId]);

  const attachFiles = useCallback(async (fileList: FileList | null) => {
    if (!fileList?.length) return;
    if (streaming) { setError("Wait for Recon to finish before attaching another file."); return; }
    if (uploadProgress.length) { setError("Wait for the current file upload to finish first."); return; }
    const files = [...fileList];
    if (pendingAttachments.length + files.length > 8) { setError("A message can include up to 8 files."); return; }
    const supported = /\.(pdf|docx|txt|md|markdown|csv|json|png|jpe?g|webp)$/i;
    const invalid = files.find((file) => file.size > 10 * 1024 * 1024 || !supported.test(file.name));
    if (invalid) { setError(`${invalid.name} is unsupported or exceeds the 10 MB file limit.`); return; }
    setError("");
    let conversationId = selectedId;
    try {
      if (!conversationId) conversationId = (await createChat.mutateAsync()).id;
      const queued = files.map((file) => ({ id: crypto.randomUUID(), name: file.name, file }));
      setUploadProgress(queued.map(({ id, name }) => ({ id, name, percent: 0 })));
      for (const item of queued) {
        try {
          const uploaded = await uploadAttachment(item.file, conversationId, (percent) => setUploadProgress((current) => current.map((entry) => entry.id === item.id ? { ...entry, percent } : entry)));
          setPendingAttachments((current) => [...current, uploaded]);
        } catch (caught) {
          setError(caught instanceof Error ? caught.message : `Could not upload ${item.name}.`);
        } finally {
          setUploadProgress((current) => current.filter((entry) => entry.id !== item.id));
        }
      }
      await queryClient.invalidateQueries({ queryKey: ["conversation", conversationId] });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not prepare this conversation for file upload.");
      setUploadProgress([]);
    }
  }, [createChat, pendingAttachments.length, queryClient, selectedId, streaming, uploadProgress.length]);

  const newConversation = async () => {
    if (uploadProgress.length) { setError("Wait for the current file upload to finish first."); return; }
    discardPendingAttachments(selectedId);
    abortRef.current?.abort(); setStreaming(false); setError(""); setInput(""); setApprovalChoices({});
    try { await createChat.mutateAsync(); } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not start a new chat."); }
  };
  const resumeApproval = useCallback(async (messageId: string, decisions: Array<{ callId: string; approved: boolean }>) => {
    if (!providerSelection) { setPanel("provider"); setError("Set up a model provider before continuing the approved action."); return; }
    if (!selectedId) { setError("The pending action has no conversation."); return; }
    const conversationId = selectedId;
    let conversation = await getLocalConversation(conversationId);
    if (!conversation) { setError("The local conversation could not be found."); return; }
    const pendingMessage = conversation.messages.find((message) => message.id === messageId);
    if (!pendingMessage || pendingMessage.role !== "assistant") { setError("The pending tool request is no longer available."); return; }
    const assistantMessage: UiMessage = { ...pendingMessage, streaming: true };
    let turnMessages: UiMessage[] = conversation.messages.map((message) => message.id === messageId ? assistantMessage : message);
    const updateTurn = (update: (current: UiMessage[]) => UiMessage[]) => { turnMessages = update(turnMessages); setLiveMessages(turnMessages); };
    conversation = { ...conversation, messages: turnMessages, updatedAt: Date.now() };
    setLiveMessages(turnMessages); setLiveConversationId(conversationId); setStreaming(true); setError("");
    try { await saveLocalConversation(conversation); }
    catch (caught) { setStreaming(false); setError(caught instanceof Error ? caught.message : "Could not save the approval state locally."); return; }
    const controller = new AbortController(); abortRef.current = controller;
    const handle = (event: Record<string, unknown>) => {
      if (event.type === "conversation" && typeof event.title === "string") conversation!.title = event.title;
      else if (event.type === "text_delta" && typeof event.delta === "string") updateTurn((current) => current.map((message) => message.id === messageId ? { ...message, content: message.content + event.delta } : message));
      else if (event.type === "activity" && typeof event.label === "string") updateTurn((current) => current.map((message) => message.id === messageId ? { ...message, activities: [...(message.activities || []), { id: crypto.randomUUID(), name: "recon.runtime", title: event.label as string, status: "success" }] } : message));
      else if (event.type === "tool_start" || event.type === "approval_required") {
        const activity: ToolActivity = { id: String(event.callId), name: String(event.tool), title: String(event.title || event.tool), status: event.type === "approval_required" ? "pending" : "running", ...(typeof event.approvalId === "string" || event.type === "approval_required" ? { approvalId: String(event.approvalId || event.callId) } : {}), input: event.input };
        updateTurn((current) => current.map((message) => message.id === messageId ? { ...message, activities: [...(message.activities || []).filter((item) => item.id !== activity.id), activity] } : message));
      } else if (event.type === "tool_result" && event.activity && typeof event.activity === "object") {
        const activity = event.activity as ToolActivity;
        updateTurn((current) => current.map((message) => message.id === messageId ? { ...message, activities: [...(message.activities || []).filter((item) => item.id !== activity.id), activity] } : message));
      } else if (event.type === "policy_evidence" && Array.isArray(event.citations)) updateTurn((current) => current.map((message) => message.id === messageId ? { ...message, citations: event.citations as Citation[] } : message));
      else if (event.type === "message_completed" && event.message && typeof event.message === "object") updateTurn((current) => current.map((message) => message.id === messageId ? { ...(event.message as UiMessage), streaming: false } : message));
      else if (event.type === "conversation_state") {
        if (typeof event.summary === "string") conversation!.summary = event.summary;
        if (event.workingMemory && typeof event.workingMemory === "object") conversation!.workingMemory = event.workingMemory as LocalConversation["workingMemory"];
        if (Array.isArray(event.contextTranscript)) conversation!.contextTranscript = event.contextTranscript as LocalConversation["contextTranscript"];
      } else if (event.type === "approval_waiting") updateTurn((current) => current.map((message) => message.id === messageId ? { ...message, streaming: false } : message));
      else if (event.type === "error" && typeof event.message === "string") setError(event.message);
      else if (event.type === "stopped") updateTurn((current) => current.map((message) => message.id === messageId ? { ...message, streaming: false, stopped: true } : message));
    };
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId,
          history: conversation.messages.slice(-30).map(({ id, role, content }) => ({ id, role, content })),
          agentState: { summary: conversation.summary, workingMemory: conversation.workingMemory, transcript: conversation.contextTranscript },
          provider: providerSelection,
          resumeApproval: {
            assistantMessageId: messageId,
            decisions,
            previousContent: pendingMessage.content,
            previousActivities: pendingMessage.activities || [],
            previousCitations: pendingMessage.citations || [],
            ...(pendingMessage.usage ? { previousUsage: pendingMessage.usage } : {}),
          },
        }),
        signal: controller.signal,
      });
      await readChatEvents(response, handle);
      conversation.messages = turnMessages.map((message) => ({ ...message, streaming: false }));
      conversation.updatedAt = Date.now();
      await saveLocalConversation(conversation);
      queryClient.setQueryData(["conversation", conversationId], conversation);
      await Promise.all([queryClient.invalidateQueries({ queryKey: ["conversation", conversationId] }), queryClient.invalidateQueries({ queryKey: ["conversations"] })]);
      setApprovalChoices({});
    } catch (caught) {
      if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "Could not resume the approved action.");
      setApprovalChoices({});
      updateTurn((current) => current.map((message) => message.id === messageId ? { ...message, streaming: false } : message));
      conversation.messages = turnMessages.map((message) => ({ ...message, streaming: false }));
      conversation.updatedAt = Date.now();
      await saveLocalConversation(conversation);
    } finally { setStreaming(false); abortRef.current = null; }
  }, [providerSelection, queryClient, selectedId, setPanel]);

  const chooseApproval = useCallback(async (messageId: string, activity: ToolActivity, approved: boolean) => {
    const currentMessages = streaming || liveConversationId === selectedId ? liveMessages : selected.data?.messages as UiMessage[] | undefined || liveMessages;
    const currentMessage = currentMessages.find((message) => message.id === messageId);
    if (!currentMessage || !activity.approvalId) return;
    const pending = (currentMessage.activities || []).filter((item) => item.approvalId && item.status === "pending");
    const nextChoices = { ...approvalChoices, [activity.id]: approved };
    setApprovalChoices(nextChoices);
    if (pending.every((item) => nextChoices[item.id] !== undefined)) {
      await resumeApproval(messageId, pending.map((item) => ({ callId: item.id, approved: nextChoices[item.id] as boolean })));
    }
  }, [approvalChoices, liveConversationId, liveMessages, resumeApproval, selected.data?.messages, selectedId, streaming]);

  const submit = useCallback(async (value: string) => {
    if (!value.trim() || streaming) return;
    if (hasPendingApproval) { setError("Approve or deny the pending tool request before sending another message."); return; }
    if (!providerSelection) { setPanel("provider"); setError("Set up a model provider before starting a chat."); return; }
    if (uploadProgress.length) { setError("Wait for the current file upload to finish first."); return; }
    setError("");
    let conversationId = selectedId;
    if (!conversationId) {
      try { conversationId = (await createChat.mutateAsync()).id; }
      catch (caught) { setError(caught instanceof Error ? caught.message : "Could not start a conversation."); return; }
    }
    const at = Date.now();
    const userMessage: UiMessage = { id: crypto.randomUUID(), role: "user", content: value, createdAt: at, ...(pendingAttachments.length ? { attachments: pendingAttachments } : {}) };
    const assistantMessage: UiMessage = { id: crypto.randomUUID(), role: "assistant", content: "", createdAt: at, activities: [], citations: [], streaming: true };
    let conversation: LocalConversation | null;
    try { conversation = await getLocalConversation(conversationId); }
    catch (caught) { setError(caught instanceof Error ? caught.message : "Could not read the local conversation."); return; }
    if (!conversation) { setError("That local conversation could not be found. Start a new chat."); return; }
    conversation = {
      ...conversation,
      title: conversation.messages.length ? conversation.title : value.replace(/\s+/g, " ").slice(0, 72) || "New chat",
      updatedAt: at,
      messages: [...conversation.messages, userMessage, assistantMessage],
    };
    let turnMessages: UiMessage[] = conversation.messages;
    const updateTurn = (update: (current: UiMessage[]) => UiMessage[]) => {
      turnMessages = update(turnMessages);
      setLiveMessages(turnMessages);
    };
    setLiveMessages(turnMessages); setLiveConversationId(conversationId); setInput(""); setStreaming(true);
    try {
      await saveLocalConversation(conversation);
      queryClient.setQueryData(["conversation", conversationId], conversation);
      await queryClient.invalidateQueries({ queryKey: ["conversations"] });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save the conversation locally.");
      setStreaming(false);
      return;
    }
    const controller = new AbortController(); abortRef.current = controller;
    try {
      const history = conversation.messages.slice(0, -2).filter((message) => message.role === "user" || message.role === "assistant").slice(-30).map(({ role, content }) => ({ role, content }));
      const response = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conversationId, message: value, history, agentState: { summary: conversation.summary, workingMemory: conversation.workingMemory, transcript: conversation.contextTranscript }, provider: providerSelection, ...(pendingAttachments.length ? { attachmentIds: pendingAttachments.map((file) => file.id) } : {}) }), signal: controller.signal });
      if (!response.ok || !response.body) { const failure = await response.json().catch(() => ({})) as { error?: string }; throw new Error(failure.error || `Chat request failed (${response.status}).`); }
      setPendingAttachments([]);
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = "";
      const handle = (event: Record<string, unknown>) => {
        if (event.type === "conversation" && typeof event.conversationId === "string") {
          const id = event.conversationId;
          const title = typeof event.title === "string" ? event.title : "New chat";
          setActiveId(id);
          conversation.title = title;
          queryClient.setQueryData<ConversationItem[]>(["conversations"], (current = []) => [{ id, title, updatedAt: Date.now() }, ...current.filter((item) => item.id !== id)]);
        }
        else if (event.type === "text_delta" && typeof event.delta === "string") updateTurn((current) => current.map((message) => message.id === assistantMessage.id ? { ...message, content: message.content + event.delta } : message));
        else if (event.type === "activity" && typeof event.label === "string") updateTurn((current) => current.map((message) => message.id === assistantMessage.id ? { ...message, activities: [...(message.activities || []), { id: crypto.randomUUID(), name: "recon.runtime", title: event.label as string, status: "success" }] } : message));
        else if (event.type === "tool_start" || event.type === "approval_required") {
          const activity: ToolActivity = { id: String(event.callId), name: String(event.tool), title: String(event.title || event.tool), status: event.type === "approval_required" ? "pending" : "running", ...(typeof event.approvalId === "string" || event.type === "approval_required" ? { approvalId: String(event.approvalId || event.callId) } : {}), input: event.input };
          updateTurn((current) => current.map((message) => message.id === assistantMessage.id ? { ...message, activities: [...(message.activities || []).filter((item) => item.id !== activity.id), activity] } : message));
        } else if (event.type === "tool_result" && event.activity && typeof event.activity === "object") {
          const activity = event.activity as ToolActivity;
          updateTurn((current) => current.map((message) => message.id === assistantMessage.id ? { ...message, activities: [...(message.activities || []).filter((item) => item.id !== activity.id), activity] } : message));
        } else if (event.type === "policy_evidence" && Array.isArray(event.citations)) updateTurn((current) => current.map((message) => message.id === assistantMessage.id ? { ...message, citations: event.citations as Citation[] } : message));
        else if (event.type === "message_completed" && event.message && typeof event.message === "object") updateTurn((current) => current.map((message) => message.id === assistantMessage.id ? { ...(event.message as UiMessage), streaming: false } : message));
        else if (event.type === "approval_waiting") updateTurn((current) => current.map((message) => message.id === assistantMessage.id ? { ...message, streaming: false } : message));
        else if (event.type === "conversation_state") {
          if (typeof event.summary === "string") conversation.summary = event.summary;
          if (event.workingMemory && typeof event.workingMemory === "object") conversation.workingMemory = event.workingMemory as LocalConversation["workingMemory"];
          if (Array.isArray(event.contextTranscript)) conversation.contextTranscript = event.contextTranscript as LocalConversation["contextTranscript"];
        }
        else if (event.type === "error" && typeof event.message === "string") setError(event.message);
        else if (event.type === "stopped") updateTurn((current) => current.map((message) => message.id === assistantMessage.id ? { ...message, streaming: false, stopped: true } : message));
      };
      while (true) {
        const { done, value: chunk } = await reader.read(); if (done) break;
        buffer += decoder.decode(chunk, { stream: true }); let boundary = buffer.indexOf("\n\n");
        while (boundary >= 0) {
          const block = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
          const data = block.split("\n").find((line) => line.startsWith("data: "))?.slice(6);
          if (data) { try { handle(JSON.parse(data) as Record<string, unknown>); } catch { /* Drop malformed SSE frames. */ } }
          boundary = buffer.indexOf("\n\n");
        }
      }
      conversation.messages = turnMessages.map((message) => ({ ...message, streaming: false }));
      conversation.updatedAt = Date.now();
      await saveLocalConversation(conversation);
      queryClient.setQueryData(["conversation", conversationId], conversation);
      await Promise.all([queryClient.invalidateQueries({ queryKey: ["conversation", conversationId] }), queryClient.invalidateQueries({ queryKey: ["conversations"] })]);
    } catch (caught) {
      if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "The assistant request failed.");
      updateTurn((current) => current.map((message) => message.id === assistantMessage.id ? { ...message, streaming: false, ...(controller.signal.aborted ? { stopped: true } : {}) } : message));
      conversation.messages = turnMessages.map((message) => ({ ...message, streaming: false }));
      conversation.updatedAt = Date.now();
      await saveLocalConversation(conversation);
      queryClient.setQueryData(["conversation", conversationId], conversation);
    } finally { setStreaming(false); abortRef.current = null; }
  }, [createChat, hasPendingApproval, pendingAttachments, providerSelection, queryClient, selectedId, setActiveId, setPanel, streaming, uploadProgress.length]);

  const renameConversation = async (conversation: ConversationItem) => {
    const title = window.prompt("Rename conversation", conversation.title)?.trim();
    if (!title || title === conversation.title) return;
    try {
      await renameLocalConversation(conversation.id, title);
      await Promise.all([queryClient.invalidateQueries({ queryKey: ["conversations"] }), queryClient.invalidateQueries({ queryKey: ["conversation", conversation.id] })]);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not rename conversation."); }
  };

  const removeConversation = async (conversation: ConversationItem) => {
    if (!window.confirm(`Delete “${conversation.title}” and its attached files?`)) return;
    try {
      await deleteLocalConversation(conversation.id);
      if (selectedId === conversation.id) { abortRef.current?.abort(); setActiveId(null); setLiveMessages([]); setPendingAttachments([]); }
      queryClient.removeQueries({ queryKey: ["conversation", conversation.id] });
      await queryClient.invalidateQueries({ queryKey: ["conversations"] });
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not delete conversation."); }
  };
  const active = messages.length > 0;

  return <>
    <ChatApp sidebarWidth="17rem" className="h-svh min-h-[560px] rounded-none border-0 bg-[#0d0e12] text-neutral-100 sm:h-[calc(100svh-24px)] sm:rounded-2xl sm:border">
      <AnimatedSidebar ariaLabel="Recon workspace" collapsible="offcanvas" panelClassName="h-full border-r border-white/[0.08] bg-[#101116]">
        <AnimatedSidebarHeader className="px-4 py-4"><div className="flex items-center gap-3"><div className="grid size-9 place-items-center rounded-xl border border-violet-300/20 bg-violet-400/10 text-violet-200"><ShieldCheck className="size-5" /></div><div><p className="text-sm font-semibold">recon<span className="text-violet-300">.</span></p><p className="text-[9px] uppercase tracking-[0.24em] text-neutral-500">Northwind workspace</p></div></div></AnimatedSidebarHeader>
        <AnimatedSidebarContent className="gap-2 overflow-hidden px-3 py-2">
          <AnimatedSidebarGroup className="shrink-0 px-0 py-0"><AnimatedSidebarGroupContent><AnimatedSidebarMenu className="gap-1"><AnimatedSidebarMenuItem><AnimatedSidebarMenuButton icon={<MessageSquarePlus className="size-4" />} onSelect={() => void newConversation()} className="font-normal text-neutral-200">New chat</AnimatedSidebarMenuButton></AnimatedSidebarMenuItem><AnimatedSidebarMenuItem><AnimatedSidebarMenuButton icon={<Search className="size-4" />} onSelect={() => setSearchOpen((value) => !value)} className="font-normal text-neutral-400">Search conversations</AnimatedSidebarMenuButton></AnimatedSidebarMenuItem></AnimatedSidebarMenu></AnimatedSidebarGroupContent></AnimatedSidebarGroup>
          {searchOpen ? <input autoFocus value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search recent chats" className="mx-1 h-9 rounded-lg border border-white/10 bg-black/20 px-3 text-sm text-white outline-none focus:border-violet-400/40" /> : null}
          <AnimatedSidebarGroup className="min-h-0 flex-1 px-0 py-1"><AnimatedSidebarGroupLabel className="h-8 px-2 text-[10px] font-medium uppercase tracking-[0.18em] text-neutral-500">Recent chats</AnimatedSidebarGroupLabel><AnimatedSidebarGroupContent className="min-h-0 flex-1 overflow-y-auto"><AnimatedSidebarMenu className="gap-0.5">{filtered.map((conversation) => <AnimatedSidebarMenuItem key={conversation.id} className="group/chat flex items-center"><AnimatedSidebarMenuButton icon={<Activity className="size-3.5" />} isActive={conversation.id === selectedId} onSelect={() => { if (uploadProgress.length) { setError("Wait for the current file upload to finish first."); return; } discardPendingAttachments(selectedId); abortRef.current?.abort(); setActiveId(conversation.id); setError(""); }} className="min-w-0 flex-1 font-normal"><span className="truncate">{conversation.title}</span></AnimatedSidebarMenuButton><button type="button" aria-label={`Rename ${conversation.title}`} onClick={() => void renameConversation(conversation)} className="rounded p-1 text-neutral-500 opacity-0 transition group-hover/chat:opacity-100 focus:opacity-100 hover:text-white"><Pencil className="size-3" /></button><button type="button" aria-label={`Delete ${conversation.title}`} onClick={() => void removeConversation(conversation)} className="rounded p-1 text-neutral-500 opacity-0 transition group-hover/chat:opacity-100 focus:opacity-100 hover:text-rose-300"><Trash2 className="size-3" /></button></AnimatedSidebarMenuItem>)}{!filtered.length && !conversationList.isLoading ? <li className="px-2 py-3 text-xs text-neutral-500">No conversations yet</li> : null}</AnimatedSidebarMenu></AnimatedSidebarGroupContent></AnimatedSidebarGroup>
        </AnimatedSidebarContent>
        <AnimatedSidebarFooter className="border-t border-white/[0.08] p-3"><AnimatedSidebarMenu><AnimatedSidebarMenuItem><AnimatedSidebarMenuButton icon={<BookOpenText className="size-4" />} onSelect={() => setPanel("policies")} className="font-normal text-neutral-300">Policy library</AnimatedSidebarMenuButton></AnimatedSidebarMenuItem><AnimatedSidebarMenuItem><AnimatedSidebarMenuButton icon={<PlugZap className="size-4" />} onSelect={() => setPanel("connections")} className="font-normal text-neutral-300">MCP connections</AnimatedSidebarMenuButton></AnimatedSidebarMenuItem><AnimatedSidebarMenuItem><AnimatedSidebarMenuButton icon={<Settings2 className="size-4" />} onSelect={() => setPanel("provider")} className="font-normal text-neutral-400">Model settings</AnimatedSidebarMenuButton></AnimatedSidebarMenuItem></AnimatedSidebarMenu><div className="mt-3 flex items-center gap-2 rounded-xl border border-white/[0.07] bg-white/[0.025] px-3 py-2.5"><div className="grid size-8 place-items-center rounded-full bg-neutral-800 text-xs">N</div><div><p className="text-xs font-medium">Northwind demo</p><p className="text-[10px] text-neutral-500">Local SQLite · this browser</p></div><ChevronDown className="ml-auto size-3.5 text-neutral-500" /></div></AnimatedSidebarFooter>
        <AnimatedSidebarRail />
      </AnimatedSidebar>
      <AnimatedSidebarInset className="min-h-0 bg-[#0d0e12]">
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-white/[0.08] px-4 sm:px-6"><div className="flex min-w-0 items-center gap-2.5"><AnimatedSidebarTrigger className="rounded-md p-1.5 text-neutral-400 hover:bg-white/5 hover:text-white"><PanelLeft className="size-4" /></AnimatedSidebarTrigger><p className="truncate text-xs text-neutral-500">Northwind <span className="mx-1.5 text-neutral-700">/</span> Assistant</p></div><div className="flex items-center gap-2"><span className="hidden items-center gap-1.5 rounded-full border border-white/10 px-3 py-1.5 text-[11px] text-neutral-400 sm:flex"><span className={`size-1.5 rounded-full ${activeConnections.length ? "bg-emerald-400" : "bg-amber-400"}`} />{activeConnections.length ? `${activeConnections.length} MCP connection${activeConnections.length > 1 ? "s" : ""} configured` : "Connect an MCP server"}</span>{providerSelection ? <span className="hidden text-[11px] text-neutral-500 md:block">{providerSelection.provider} · {providerSelection.model}</span> : null}<button onClick={() => setPanel("connections")} className="rounded-lg border border-white/10 p-2 text-neutral-400 hover:bg-white/5 hover:text-white" aria-label="MCP settings"><PlugZap className="size-4" /></button><button onClick={() => setPanel("provider")} className="rounded-lg border border-white/10 p-2 text-neutral-400 hover:bg-white/5 hover:text-white" aria-label="Model settings"><Settings2 className="size-4" /></button></div></header>
        <MessageScroller busy={streaming} navigation="rail" className="min-h-0 flex-1" viewportClassName="px-3 py-5 sm:px-5" contentClassName="mx-auto min-h-full w-full max-w-3xl">
          {active ? <MessageGroup spacing="default">{messages.map((message) => <ChatMessageView key={message.id} message={message} busy={streaming} approvalChoices={approvalChoices} onApprovalChoice={chooseApproval} />)}</MessageGroup> : <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col items-center justify-center px-4 pb-10 text-center"><div className="mb-5 grid size-14 place-items-center rounded-2xl border border-violet-300/15 bg-violet-300/[0.07] text-violet-200"><Bot className="size-7" /></div><p className="text-xs uppercase tracking-[0.2em] text-violet-300">Northwind assistant</p><h1 className="mt-3 text-3xl font-semibold tracking-tight text-white sm:text-4xl">What can I help with?</h1><p className="mt-3 max-w-lg text-sm leading-6 text-neutral-400">Ask a general question or talk through a Northwind work decision. Recon checks connected policies when they matter and explains what it finds.</p><div className="mt-8 grid w-full max-w-2xl gap-2 sm:grid-cols-2">{["What should I check before a production release?", "Should I commit credentials to the repository?", "Show me a Python binary search implementation."].map((prompt) => <button key={prompt} onClick={() => void submit(prompt)} className="rounded-xl border border-white/[0.09] bg-white/[0.02] p-4 text-left text-sm text-neutral-300 transition hover:border-violet-300/25 hover:bg-violet-300/[0.04]">{prompt}<span className="mt-2 block text-xs text-neutral-500">Start a conversation <span className="text-violet-300">→</span></span></button>)}</div></div>}
          {error ? <div role="alert" className="mx-auto mt-4 max-w-3xl rounded-xl border border-rose-400/20 bg-rose-400/[0.06] px-4 py-3 text-sm leading-6 text-rose-100">{error}<button onClick={() => setError("")} className="ml-3 text-rose-300 underline">Dismiss</button></div> : null}
        </MessageScroller>
        <div className="shrink-0 border-t border-white/[0.08] bg-[#0d0e12] px-3 py-3 sm:px-5 sm:py-4"><div className="mx-auto max-w-3xl">
          {pendingAttachments.length || uploadProgress.length ? <div className="mb-2 flex flex-wrap gap-2">{pendingAttachments.map((file) => <div key={file.id} className="group relative flex max-w-56 items-center gap-2 overflow-hidden rounded-lg border border-white/10 bg-white/[0.035] pr-2 text-xs text-neutral-300">{file.kind === "image" ? <Image src={`/api/files/${file.id}`} alt={file.name} width={52} height={44} unoptimized className="h-11 w-13 object-cover" /> : <FileText className="ml-2 size-4 shrink-0 text-violet-300" />}<span className="truncate py-2">{file.name}</span><button type="button" aria-label={`Remove ${file.name}`} onClick={() => { if (selectedId) void fetch(`/api/files/${file.id}?conversationId=${encodeURIComponent(selectedId)}`, { method: "DELETE" }); setPendingAttachments((current) => current.filter((item) => item.id !== file.id)); }} className="rounded p-1 text-neutral-500 hover:bg-white/10 hover:text-white"><X className="size-3.5" /></button></div>)}{uploadProgress.map((file) => <div key={file.id} className="min-w-40 rounded-lg border border-white/10 bg-white/[0.035] px-3 py-2 text-xs text-neutral-300"><div className="flex justify-between gap-3"><span className="max-w-36 truncate">{file.name}</span><span className="text-neutral-500">{file.percent}%</span></div><div className="mt-1.5 h-1 overflow-hidden rounded bg-white/10"><div className="h-full bg-violet-400 transition-[width]" style={{ width: `${file.percent}%` }} /></div></div>)}</div> : null}
          <input ref={fileInputRef} type="file" multiple accept=".pdf,.docx,.txt,.md,.markdown,.csv,.json,.png,.jpg,.jpeg,.webp" className="hidden" onChange={(event) => { void attachFiles(event.target.files); event.currentTarget.value = ""; }} />
          <PromptInput value={input} onValueChange={setInput} disabled={!localDatabase.isSuccess || selected.isLoading || uploadProgress.length > 0 || hasPendingApproval} actions={[{ value: "attach", label: "Attach files", description: "PDF, DOCX, text, data, or image", icon: <Paperclip className="size-4" /> }]} onAction={() => fileInputRef.current?.click()} loading={streaming} onStop={() => abortRef.current?.abort()} onSubmit={(value) => void submit(value)} minRows={1} maxRows={6} placeholder={hasPendingApproval ? "Approve or deny the pending tool action" : localDatabase.isError ? "Local SQLite storage is unavailable" : "Message Recon…"} aria-label="Message Recon" />
          {localDatabase.isError ? <p role="alert" className="mt-2 text-center text-xs text-rose-300">Local conversation storage failed: {localDatabase.error.message}</p> : null}
          <p className="mt-2 text-center text-[10px] text-neutral-600">Recon checks policy through MCP. It does not deploy or make company changes for you.</p></div></div>
      </AnimatedSidebarInset>
    </ChatApp>
    {panel === "connections" ? <ConnectionsPanel onClose={() => setPanel(null)} /> : null}
    {panel === "policies" ? <PolicyPanel onClose={() => setPanel(null)} /> : null}
    {panel === "provider" ? <ProviderPanel onClose={() => setPanel(null)} /> : null}
  </>;
}
