"use client";

import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
} from "@assistant-ui/react";
import {
  AssistantChatTransport,
  useChatRuntime,
} from "@assistant-ui/react-ai-sdk";
import {
  ArrowRight,
  ArrowUpRight,
  Bot,
  Braces,
  CheckCircle2,
  ChevronDown,
  Database,
  Download,
  Eye,
  EyeOff,
  FileInput,
  Gauge,
  History,
  Layers,
  Library,
  Loader2,
  MessageSquare,
  Network,
  Pencil,
  Pin,
  Play,
  Plus,
  Replace,
  Route,
  ScanSearch,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Trash2,
  Upload,
  Workflow,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MarkdownView } from "./markdown-view";
import {
  advanceWorkflow,
  createWorkflow,
  createWorkflowUpload,
  defaultAgentConfig,
  defaultDocumentConfig,
  defaultRagChatConfig,
  defaultRagConfig,
  defaultRagWorkflowConfig,
  getAppSettings,
  getHealth,
  getKbStats,
  getMigrationStatus,
  getWorkflow,
  indexKnowledgeBase,
  listMessages,
  rerunStep,
  saveAppSettings,
  saveStepOutput,
  startMigration,
  retryMigration,
  cancelMigration,
  testIntentDecision,
  updateWorkflowSpec,
  uploadChatFile,
  deleteVectorProfile,
  fetchVectorDatabases,
  saveVectorProfile,
  testVectorConnection,
} from "@/lib/api";
import type { IntentTestResult } from "@/lib/api";
import type {
  AgentConfig,
  ChatResponseEval,
  DocumentConfig,
  HealthSnapshot,
  InspectorState,
  KbStats,
  MessageRecord,
  MigrationPhase,
  MigrationStatus,
  MigrationStatusResponse,
  RagChatConfig,
  RagConfig,
  RagWorkflowConfig,
  SourceChunk,
  Subsystem,
  TestConnectionResult,
  ToolMeta,
  VectorBackend,
  VectorStoreStateResponse,
  AuthMode,
  WorkflowDetail,
  WorkflowOutputEntry,
  WorkflowStepName,
} from "@/lib/types";
import { MIGRATION_PHASE_LABELS } from "@/lib/types";
import { ArchitectureView } from "@/components/architecture-view";
import { SessionList } from "@/components/session-list";
import { WorkflowList } from "@/components/workflow-list";
import dynamic from "next/dynamic";
import { sanitizeFilename, triggerDownload } from "@/lib/download";

const SpecMdxEditor = dynamic(
  () => import("./spec-mdx-editor").then((m) => m.SpecMdxEditor),
  { ssr: false, loading: () => <Loader2 size={16} className="animate-spin" /> },
);

type Mode = "chat" | "workflow";
type View = "workbench" | "settings";
type SettingsSection =
  | "rag"
  | "agent"
  | "document"
  | "knowledge"
  | "architecture"
  | "vector_database"
  | "orchestration"
  | "workflow_transform"
  | "workflow_critic";

// 生效范围（设置页 IA v3：通用 / Chat 调优 / Workflow 调优）
type Scope = "chat" | "workflow" | "shared";

const SCOPE_META: Record<Scope, { icon: React.ReactNode; label: string }> = {
  chat: { icon: <MessageSquare size={13} />, label: "生效范围 · 仅 Chat（Langchain 管道）" },
  workflow: { icon: <Workflow size={13} />, label: "生效范围 · 仅 Workflow（PRD 拆解）" },
  shared: { icon: <Layers size={13} />, label: "生效范围 · Chat 与 Workflow 共享" },
};

function ScopeBadge({ scope, note }: { scope: Scope; note?: string }) {
  return (
    <div
      className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-xs text-zinc-600"
      data-testid="scope-badge"
    >
      {SCOPE_META[scope].icon}
      <span className="font-medium text-zinc-700">{SCOPE_META[scope].label}</span>
      {note ? <span className="text-zinc-400">{note}</span> : null}
    </div>
  );
}

// 锚点定位：smooth scroll + 800ms ring 高亮（编排页 rail 与 RAG 页 pendingAnchor 共用）
function revealAnchor(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "auto"
      : "smooth",
    block: "start",
  });
  el.classList.add("ring-2", "ring-zinc-950", "ring-offset-2");
  window.setTimeout(
    () => el.classList.remove("ring-2", "ring-zinc-950", "ring-offset-2"),
    800,
  );
}

type ChatAttachmentStatus = "uploading" | "done" | "error";
type ChatAttachment = {
  id: string;
  file: File;
  status: ChatAttachmentStatus;
  fileId?: string;
  pageCount?: number;
  error?: string;
};

const emptyInspector: InspectorState = {
  steps: [],
  sources: [],
  memory: [],
  evaluation: null,
};

const WELCOME_TEXT =
  "选择知识库问答或 Porto PRD 拆解模式。问答会检索知识库和会话记忆；拆解模式会输出子系统、规格和评估结果。";

const WORKFLOW_STEPS: WorkflowStepName[] = [
  "retrieve",
  "understand",
  "identify",
  "generate",
];

const CHECKPOINT_STEPS: WorkflowStepName[] = [
  "understand",
  "identify",
  "generate",
];

const STEP_LABELS: Record<WorkflowStepName, string> = {
  retrieve: "检索",
  understand: "理解",
  identify: "子系统",
  generate: "规格",
};

function scoreClass(score?: number) {
  if (score == null) return "bg-zinc-100 text-zinc-600";
  if (score >= 0.75) return "bg-emerald-100 text-emerald-700";
  if (score >= 0.45) return "bg-amber-100 text-amber-700";
  return "bg-rose-100 text-rose-700";
}

function subsystemClass(subsystem: Subsystem) {
  if (subsystem.type === "existing") return "bg-emerald-100 text-emerald-700";
  if (subsystem.type === "extend") return "bg-amber-100 text-amber-700";
  return "bg-sky-100 text-sky-700";
}

function isInspectorState(value: unknown): value is InspectorState {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<InspectorState>;
  return (
    Array.isArray(candidate.steps) &&
    Array.isArray(candidate.sources) &&
    Array.isArray(candidate.memory)
  );
}

/**
 * 把后端某一步的 outputs 转成 CheckpointEditor 可编辑的草稿字符串。
 * - understand / generate：取 understanding / specs（specs 序列化为 markdown 文本）
 * - identify：草稿无意义（子系统卡片走 Subsystem[]），返回空串
 */
function readStepDraft(detail: WorkflowDetail, step: WorkflowStepName): string {
  const entry = detail.outputs[step];
  if (!entry) return "";
  const output = entry.output;
  if (step === "understand") {
    const text = output.understanding;
    return typeof text === "string" ? text : "";
  }
  if (step === "generate") {
    const specs = output.specs;
    if (specs && typeof specs === "object") {
      // 将 Record<string,string> 序列化为 "## name\n\nbody" 形式，方便用户整体编辑
      return Object.entries(specs as Record<string, string>)
        .map(([name, body]) => `## ${name}\n\n${body}`)
        .join("\n\n---\n\n");
    }
    return "";
  }
  return "";
}

/**
 * 解析 generate 步骤的 markdown 草稿（## name 切分）回 specs dict。
 * readStepDraft 用 "\n\n---\n\n" 连接多段 specs，split 后第二段起会带前导空白，
 * 必须 trim 每个 block 再匹配，否则 ^## 锚定失败 → 多 spec 静默丢失。
 * body 设为可选以兼容仅有标题的 spec。
 */
function parseSpecsDraft(draft: string): Record<string, string> {
  const result: Record<string, string> = {};
  const blocks = draft.split(/^---$/m);
  for (const block of blocks) {
    const match = block.trim().match(/^##\s+(.+?)(?:\s*\n([\s\S]*))?$/);
    if (match) {
      const name = match[1].trim();
      const body = (match[2] ?? "").trim();
      if (name) result[name] = body;
    }
  }
  return result;
}

/** 读取 detail.identify 步骤的 subsystems 列表 */
function readSubsystems(detail: WorkflowDetail): Subsystem[] {
  const entry = detail.outputs.identify;
  if (!entry) return [];
  const subs = entry.output.subsystems;
  if (!Array.isArray(subs)) return [];
  return subs as Subsystem[];
}

/**
 * 工具循环硬上限(与后端 settings.tool_turn_hard_cap 对齐)。
 * rerun 按钮的"撞顶"判定与前端预算显示 newMax 都以此为天花板。
 */
const TOOL_TURN_HARD_CAP = 40;

/**
 * 后端把单步 tool_meta 写在 entry.output.tool_meta(见 workflow_executor._tool_meta_for:
 * 单步从 AgentStep.data 取、generate 聚合 any truncated)。types.ts 的 WorkflowOutputEntry
 * 顶层也声明了 tool_meta?,但实际 wire 上不存在 —— 统一从 output 取,避免静默 undefined。
 */
function readStepToolMeta(
  entry: WorkflowOutputEntry | undefined,
): ToolMeta | undefined {
  if (!entry) return undefined;
  const tm = entry.output.tool_meta;
  if (tm && typeof tm === "object") return tm as ToolMeta;
  return undefined;
}

/**
 * generate 步的 per-subsystem tool_meta:output.spec_results[name].tool_meta。
 * 后端 _to_jsonable(SpecResult) → model_dump,含 tool_meta: dict。
 * 截断 UI(卡片左色条 + 子系统超限 chip)按此判定。
 */
type SpecResultWire = {
  final?: string;
  truncated?: boolean;
  used_llm?: boolean;
  tool_meta?: ToolMeta;
};

function readSpecResults(
  detail: WorkflowDetail,
): Record<string, SpecResultWire> {
  const raw = detail.outputs.generate?.output.spec_results;
  if (!raw || typeof raw !== "object") return {};
  return raw as Record<string, SpecResultWire>;
}

const EMPTY_SUBSYSTEM: Subsystem = {
  name: "",
  type: "new",
  responsibility: "",
  capabilities: [],
  data_entities: [],
  dependencies: [],
};

export function PortoWorkbench() {
  const [view, setView] = useState<View>("workbench");

  // Inspector 固定（pin）：固定时设置页也保持显示；未固定时进入 settings 自动收起。
  // localStorage 持久化在 effect 中读写（SSR 首帧恒 false，无 hydration mismatch）。
  const [inspectorPinned, setInspectorPinned] = useState(false);
  // SSR 安全的 localStorage 读取必须走 mount effect（懒初始化会与 SSR 首帧
  // hydration 不匹配），故豁免 react-compiler 的 setState-in-effect 规则。
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setInspectorPinned(localStorage.getItem("porto.inspector.pinned") === "1");
    } catch {
      /* 隐私模式/禁用存储：退化为会话内状态 */
    }
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem("porto.inspector.pinned", inspectorPinned ? "1" : "0");
    } catch {
      /* 同上 */
    }
  }, [inspectorPinned]);
  const showInspector = view === "workbench" || inspectorPinned;
  const [mode, setMode] = useState<Mode>("chat");
  const [sessionId, setSessionId] = useState(
    `porto-${new Date().toISOString().slice(0, 10)}`,
  );
  const [ragConfig, setRagConfig] = useState<RagConfig>(defaultRagConfig);
  const [agentConfig, setAgentConfig] = useState<AgentConfig>(defaultAgentConfig);
  const [documentConfig, setDocumentConfig] =
    useState<DocumentConfig>(defaultDocumentConfig);
  const [ragChatConfig, setRagChatConfig] = useState<RagChatConfig>(
    defaultRagChatConfig,
  );
  const [ragWorkflowConfig, setRagWorkflowConfig] =
    useState<RagWorkflowConfig>(defaultRagWorkflowConfig);
  const [kbStats, setKbStats] = useState<KbStats | null>(null);
  const [health, setHealth] = useState<HealthSnapshot | null>(null);
  const [backendOnline, setBackendOnline] = useState(true);
  const [memoryItems, setMemoryItems] = useState<MessageRecord[]>([]);
  const [workflowRefreshKey, setWorkflowRefreshKey] = useState(0);
  const [sessionRefreshKey, setSessionRefreshKey] = useState(0);
  // runWorkflowAction 重入守卫：按钮 disabled 之外的 defense-in-depth
  const workflowRunningRef = useRef(false);
  const [inspector, setInspector] = useState<InspectorState>(emptyInspector);
  const [projectName, setProjectName] = useState("");
  const [workflowText, setWorkflowText] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [busyLabel, setBusyLabel] = useState("");
  const [error, setError] = useState("");
  const [workflowId, setWorkflowId] = useState<string | null>(null);
  const [workflowDetail, setWorkflowDetail] = useState<WorkflowDetail | null>(null);
  const [draft, setDraft] = useState<string>("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refreshMemory = useCallback(async () => {
    const data = await listMessages(sessionId);
    setMemoryItems(data.items);
  }, [sessionId]);

  function onNewSession() {
    const d = new Date();
    const date = d.toISOString().slice(0, 10);
    const time = `${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}`;
    setSessionId(`porto-${date}-${time}`);
    setMode("chat");
    setView("workbench");
  }

  function onNewWorkflow() {
    setWorkflowId(null);
    setWorkflowDetail(null);
    setDraft("");
    setProjectName("");
    setWorkflowText("");
    setSelectedFile(null);
    setMode("workflow");
    setView("workbench");
  }

  // 工作流详情轮询：仅在 workflowId 存在时启动；status 回到 running 时（如 advance 后）
  // 通过 status 依赖重启轮询。状态稳定为 running 期间靠 setTimeout 自驱动，不会重复触发。
  useEffect(() => {
    if (!workflowId) return;
    const id = workflowId;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const detail = await getWorkflow(id);
        if (!active) return;
        setWorkflowDetail(detail);
        // 进入 awaiting_input 或 completed 后同步草稿
        if (
          detail.status === "awaiting_input" &&
          detail.current_step &&
          CHECKPOINT_STEPS.includes(detail.current_step)
        ) {
          setDraft(readStepDraft(detail, detail.current_step));
        }
        if (detail.status === "running") {
          timer = setTimeout(poll, 2000);
        }
      } catch {
        if (active) timer = setTimeout(poll, 2000);
      }
    }
    poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [workflowId, workflowDetail?.status]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const [settingsResult, statsResult, memoryResult] = await Promise.allSettled([
        getAppSettings(),
        getKbStats(),
        listMessages(sessionId),
      ]);
      if (cancelled) return;
      if (settingsResult.status === "fulfilled") {
        setRagConfig(settingsResult.value.rag);
        setAgentConfig(settingsResult.value.agent);
        setDocumentConfig(settingsResult.value.document);
        setRagChatConfig(settingsResult.value.rag_chat);
        setRagWorkflowConfig(settingsResult.value.rag_workflow);
      }
      setKbStats(statsResult.status === "fulfilled" ? statsResult.value : null);
      if (memoryResult.status === "fulfilled") {
        setMemoryItems(memoryResult.value.items);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  // 健康面板：周期轮询 /api/health（依赖级 + 功能级可用度）
  // 失败时切换 backendOnline=false，触发顶部离线横幅 + 禁用 Composer
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const snap = await getHealth();
        if (active) {
          setHealth(snap);
          setBackendOnline(true);
        }
      } catch {
        if (active) setBackendOnline(false);
      }
      if (active) timer = setTimeout(poll, 15000);
    }
    poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, []);

  async function refreshIndex(nextConfig: RagConfig = ragConfig) {
    setError("");
    setBusyLabel("索引知识库");
    try {
      const submitted = await indexKnowledgeBase(nextConfig);
      if (submitted.status !== "running") {
        setKbStats(await getKbStats());
        return;
      }
      // 异步 reindex：轮询 /api/kb/stats 直到任务结束，期间实时展示进度
      const deadline = Date.now() + 180_000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 1500));
        const stats = await getKbStats();
        setKbStats(stats);
        const st = stats.rag_index?.status;
        if (st && st !== "running") {
          if (st === "failed" || st === "interrupted") {
            setError(stats.rag_index?.error || `索引未完成（${st}）`);
          }
          break;
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "知识库索引失败");
    } finally {
      setBusyLabel("");
    }
  }

  async function saveAgentConfig(nextConfig: AgentConfig) {
    setBusyLabel("保存 Agent 设置");
    setError("");
    try {
      const saved = await saveAppSettings({ agent: nextConfig });
      setAgentConfig(saved.agent);
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存 Agent 设置失败");
    } finally {
      setBusyLabel("");
    }
  }

  async function saveDocumentConfig(nextConfig: DocumentConfig) {
    setBusyLabel("保存文件解析设置");
    setError("");
    try {
      const saved = await saveAppSettings({ document: nextConfig });
      setDocumentConfig(saved.document);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存文件解析设置失败");
      return false;
    } finally {
      setBusyLabel("");
    }
  }

  async function saveRagWorkflowConfig(
    nextConfig: RagWorkflowConfig,
  ): Promise<boolean> {
    setBusyLabel("保存检索优化（Workflow 场景）");
    setError("");
    try {
      const saved = await saveAppSettings({ rag_workflow: nextConfig });
      setRagWorkflowConfig(saved.rag_workflow);
      return true;
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "保存检索优化（Workflow 场景）失败",
      );
      return false;
    } finally {
      setBusyLabel("");
    }
  }

  // 编排页：按卡片做部分保存（PUT 只带本卡字段，ConfigStore merge 语义不清掉同 namespace 其他键）
  async function saveOrchestrationRagChat(
    partial: Partial<RagChatConfig>,
  ): Promise<boolean> {
    setBusyLabel("保存编排设置");
    setError("");
    try {
      const saved = await saveAppSettings({ rag_chat: partial });
      setRagChatConfig(saved.rag_chat);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存编排设置失败");
      return false;
    } finally {
      setBusyLabel("");
    }
  }

  async function saveOrchestrationRag(
    partial: Partial<RagConfig>,
  ): Promise<boolean> {
    setBusyLabel("保存编排设置");
    setError("");
    try {
      const saved = await saveAppSettings({ rag: partial });
      setRagConfig(saved.rag);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存编排设置失败");
      return false;
    } finally {
      setBusyLabel("");
    }
  }

  async function saveOrchestrationAgent(
    partial: Partial<AgentConfig>,
  ): Promise<boolean> {
    setBusyLabel("保存编排设置");
    setError("");
    try {
      const saved = await saveAppSettings({ agent: partial });
      setAgentConfig(saved.agent);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存编排设置失败");
      return false;
    } finally {
      setBusyLabel("");
    }
  }

  const handleChatStart = useCallback(() => {
    setBusyLabel("生成回答");
    setError("");
    setInspector(emptyInspector);
  }, []);

  const handleChatFinish = useCallback(() => {
    setBusyLabel("");
    void refreshMemory();
    // 首条消息发出后后端才创建 session；chat 完成时刷新左侧列表
    setSessionRefreshKey((k) => k + 1);
  }, [refreshMemory]);

  async function runWorkflowAction() {
    if (workflowRunningRef.current) return; // 防重入
    if (!workflowText.trim() && !selectedFile) return;
    workflowRunningRef.current = true;
    setBusyLabel("提交拆解");
    setError("");
    setWorkflowDetail(null);
    try {
      const resp = selectedFile
        ? await createWorkflowUpload(selectedFile, projectName.trim() || undefined)
        : await createWorkflow({
            text: workflowText.trim(),
            project_name: projectName.trim() || undefined,
            session_id: sessionId,
            rag: ragConfig,
            agent: agentConfig,
            top_k: ragConfig.top_k,
          });
      setWorkflowId(resp.workflow_id);
      setWorkflowRefreshKey((k) => k + 1);
      setDraft("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "提交拆解失败");
    } finally {
      workflowRunningRef.current = false;
      setBusyLabel("");
    }
  }

  async function onAdvance() {
    if (!workflowId) return;
    setBusyLabel("推进");
    setError("");
    try {
      const resp = await advanceWorkflow(workflowId);
      // advance 通常会把状态切回 running，立即拉一次详情触发轮询分支
      const detail = await getWorkflow(resp.workflow_id);
      setWorkflowDetail(detail);
      if (
        detail.status === "awaiting_input" &&
        detail.current_step &&
        CHECKPOINT_STEPS.includes(detail.current_step)
      ) {
        setDraft(readStepDraft(detail, detail.current_step));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "推进失败");
    } finally {
      setBusyLabel("");
    }
  }

  async function onSaveStep(step: WorkflowStepName, output: Record<string, unknown>) {
    if (!workflowId) return;
    setBusyLabel("保存");
    setError("");
    try {
      const detail = await saveStepOutput(workflowId, step, output);
      setWorkflowDetail(detail);
      setDraft(readStepDraft(detail, step));
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存步骤产出失败");
    } finally {
      setBusyLabel("");
    }
  }

  async function onSaveSpec(name: string, body: string): Promise<boolean> {
    if (!workflowId) return false;
    setError("");
    try {
      const detail = await updateWorkflowSpec(workflowId, name, body);
      setWorkflowDetail(detail);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存规格失败");
      return false;
    }
  }

  async function onRerunStep(step: WorkflowStepName) {
    if (!workflowId) return;
    setBusyLabel("重跑本步");
    setError("");
    try {
      const resp = await rerunStep(workflowId, step);
      // rerun 异步在后台 worker 跑;立即拉一次详情触发 running 轮询分支,
      // 让 status=running 与后续 detail 变化进入既有 polling 循环。
      const detail = await getWorkflow(resp.workflow_id);
      setWorkflowDetail(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : "重跑失败");
    } finally {
      setBusyLabel("");
    }
  }

  async function onPickWorkflow(id: string) {
    setMode("workflow");
    setView("workbench");
    setWorkflowId(id);
    setWorkflowDetail(null);
    setDraft("");
    setError("");
    try {
      const detail = await getWorkflow(id);
      setWorkflowDetail(detail);
      if (
        detail.status === "awaiting_input" &&
        detail.current_step &&
        CHECKPOINT_STEPS.includes(detail.current_step)
      ) {
        setDraft(readStepDraft(detail, detail.current_step));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载工作流失败");
    }
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden">
        {!backendOnline ? (
          <div className="flex items-center justify-center gap-2 bg-rose-600 px-4 py-2 text-sm font-medium text-white">
            <Loader2 size={14} className="animate-spin" />
            后端未连接，请检查 make status
          </div>
        ) : null}
        <div
          className={`grid min-h-0 flex-1 grid-cols-1 bg-zinc-100 text-zinc-950 transition-[grid-template-columns] duration-300 ease-standard lg:overflow-hidden ${
            showInspector
              ? "lg:grid-cols-[300px_minmax(0,1fr)_380px]"
              : "lg:grid-cols-[300px_minmax(0,1fr)_0px]"
          }`}
        >
        <Sidebar
          busy={Boolean(busyLabel)}
          kbStats={kbStats}
          mode={mode}
          onNewSession={onNewSession}
          onNewWorkflow={onNewWorkflow}
          onPickWorkflow={onPickWorkflow}
          sessionId={sessionId}
          view={view}
          workflowId={workflowId}
          workflowRefreshKey={workflowRefreshKey}
          sessionRefreshKey={sessionRefreshKey}
          setMode={setMode}
          setSessionId={setSessionId}
          setView={setView}
        />

        <main className="flex min-h-0 min-w-0 flex-col overflow-hidden border-l border-zinc-200 bg-white">
          <header className="flex h-14 items-center justify-between border-b border-zinc-200 px-4">
            <div className="flex items-center gap-2 text-sm font-semibold">
              {view === "settings" ? (
                <>
                  <Settings size={17} />
                  Settings
                </>
              ) : mode === "chat" ? (
                <>
                  <Search size={17} />
                  知识库问答
                </>
              ) : (
                <>
                  <Braces size={17} />
                  Porto PRD 拆解
                </>
              )}
            </div>
            {busyLabel ? (
              <span className="flex items-center gap-2 text-xs text-zinc-500">
                <Loader2 size={14} className="animate-spin" />
                {busyLabel}
              </span>
            ) : null}
          </header>

          {/* view/mode 切换统一入场动画（enter-only：key 重挂载触发，出场直接卸载） */}
          <div key={`${view}-${mode}`} className="flex min-h-0 flex-1 animate-view-in flex-col">
          {view === "settings" ? (
            <SettingsPage
              agentConfig={agentConfig}
              busy={Boolean(busyLabel)}
              documentConfig={documentConfig}
              error={error}
              health={health}
              kbStats={kbStats}
              ragConfig={ragConfig}
              ragChatConfig={ragChatConfig}
              ragWorkflowConfig={ragWorkflowConfig}
              onRefreshIndex={refreshIndex}
              onSaveAgent={saveAgentConfig}
              onSaveDocument={saveDocumentConfig}
              onSaveRagWorkflow={saveRagWorkflowConfig}
              onSaveOrchRagChat={saveOrchestrationRagChat}
              onSaveOrchRag={saveOrchestrationRag}
              onSaveOrchAgent={saveOrchestrationAgent}
            />
          ) : mode === "chat" ? (
            <ChatLoader
              key={sessionId}
              sessionId={sessionId}
              ragConfig={ragConfig}
              agentConfig={agentConfig}
              error={error}
              disabled={!backendOnline}
              onInspector={(s) => setInspector(s)}
              onError={(msg) => {
                setError(msg);
                setBusyLabel("");
              }}
              onStart={handleChatStart}
              onFinish={handleChatFinish}
            />
          ) : (
            <WorkflowPanel
              busy={Boolean(busyLabel)}
              detail={workflowDetail}
              draft={draft}
              error={error}
              fileInputRef={fileInputRef}
              onAdvance={onAdvance}
              onRun={runWorkflowAction}
              onRerunStep={onRerunStep}
              onSaveStep={onSaveStep}
              onSaveSpec={onSaveSpec}
              onTextChange={setWorkflowText}
              projectName={projectName}
              selectedFile={selectedFile}
              setDraft={setDraft}
              setProjectName={setProjectName}
              setSelectedFile={setSelectedFile}
              text={workflowText}
              workflowId={workflowId}
              agentMaxToolTurns={agentConfig.agent_max_tool_turns}
            />
          )}
          </div>
        </main>

        <Inspector
          inspector={inspector}
          memoryItems={memoryItems}
          pinned={inspectorPinned}
          onTogglePinned={() => setInspectorPinned((v) => !v)}
          visible={showInspector}
        />
        </div>
      </div>
  );
}

type ChatUIMessage = {
  id: string;
  role: "user" | "assistant";
  parts: { type: "text"; text: string }[];
};

const WELCOME_MESSAGE: ChatUIMessage = {
  id: "porto-welcome",
  role: "assistant",
  parts: [{ type: "text", text: WELCOME_TEXT }],
};

// ChatLoader: key={sessionId} 保证切 session 时 remount → 重新加载该 session 历史。
// history 就绪后才渲染 ChatSession（mount useChatRuntime），让历史作为初始 messages。
// 不能用 reset/importExternalState：useExternalStoreRuntime 的外部 store 双向同步会
// 把 reset 创建的消息（无绑定的原始 Vercel message）过滤掉 → thread.messages=0。
function ChatLoader({
  sessionId,
  ragConfig,
  agentConfig,
  error,
  disabled,
  onInspector,
  onError: onErrorCb,
  onStart,
  onFinish,
}: {
  sessionId: string;
  ragConfig: RagConfig;
  agentConfig: AgentConfig;
  error: string;
  disabled: boolean;
  onInspector: (state: InspectorState) => void;
  onError: (msg: string) => void;
  onStart: () => void;
  onFinish: () => void;
}) {
  const [initialMessages, setInitialMessages] = useState<ChatUIMessage[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    listMessages(sessionId)
      .then((data) => {
        if (cancelled) return;
        const history: ChatUIMessage[] = [...data.items]
          .reverse()
          .filter((m) => m.role === "user" || m.role === "assistant")
          .map((m) => ({
            id: m.id,
            role: m.role as "user" | "assistant",
            parts: [{ type: "text", text: m.content }],
          }));
        setInitialMessages([WELCOME_MESSAGE, ...history]);
      })
      .catch(() => {
        if (!cancelled) setInitialMessages([WELCOME_MESSAGE]);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  if (!initialMessages) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-zinc-400">
        加载会话…
      </div>
    );
  }
  return (
    <ChatSession
      sessionId={sessionId}
      ragConfig={ragConfig}
      agentConfig={agentConfig}
      initialMessages={initialMessages}
      error={error}
      disabled={disabled}
      onInspector={onInspector}
      onError={onErrorCb}
      onStart={onStart}
      onFinish={onFinish}
    />
  );
}

function ChatSession({
  sessionId,
  ragConfig,
  agentConfig,
  initialMessages,
  error,
  disabled,
  onInspector,
  onError: onErrorCb,
  onStart,
  onFinish,
}: {
  sessionId: string;
  ragConfig: RagConfig;
  agentConfig: AgentConfig;
  initialMessages: ChatUIMessage[];
  error: string;
  disabled: boolean;
  onInspector: (state: InspectorState) => void;
  onError: (msg: string) => void;
  onStart: () => void;
  onFinish: () => void;
}) {
  // 附件 state 提升到此处：Composer 选择文件 → 立即上传 → 拿到 file_id 后
  // 写入 attachments；transport body 函数发送时读取 ref.current 拼到请求体。
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  // transport body 是 Resolvable<object>，可为函数；用 ref 让 body 函数每次发送
  // 都读取最新 file_ids，而无需重建 transport / runtime。
  const attachmentFileIdsRef = useRef<string[]>([]);

  // ref 与 state 同步：让 transport body 函数能拿到当前已上传成功的 file_id 列表。
  useEffect(() => {
    attachmentFileIdsRef.current = attachments
      .filter((a) => a.status === "done" && a.fileId)
      .map((a) => a.fileId as string);
  }, [attachments]);

  const uploadAttachments = useCallback(
    async (files: FileList | File[]) => {
      const incoming = Array.from(files);
      const newItems: ChatAttachment[] = incoming.map((file, idx) => ({
        id: `${file.name}-${file.size}-${Date.now()}-${idx}`,
        file,
        status: "uploading" as ChatAttachmentStatus,
      }));
      setAttachments((prev) => [...prev, ...newItems]);
      await Promise.all(
        newItems.map(async (item) => {
          try {
            const res = await uploadChatFile(item.file, sessionId);
            setAttachments((prev) =>
              prev.map((a) =>
                a.id === item.id
                  ? {
                      ...a,
                      status: "done" as ChatAttachmentStatus,
                      fileId: res.file_id,
                      pageCount: res.page_count,
                    }
                  : a,
              ),
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : "上传失败";
            setAttachments((prev) =>
              prev.map((a) =>
                a.id === item.id
                  ? { ...a, status: "error" as ChatAttachmentStatus, error: msg }
                  : a,
              ),
            );
            onErrorCb(`附件 ${item.file.name} 上传失败：${msg}`);
          }
        }),
      );
    },
    [onErrorCb, sessionId],
  );

  const removeAttachment = useCallback((id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  }, []);

  const clearAttachments = useCallback(() => setAttachments([]), []);

  // The transport reads attachmentFileIdsRef inside a deferred callback, so no ref
  // value is observed during render. The React Compiler lint cannot prove that.
  /* eslint-disable react-hooks/refs */
  const transport = useMemo(
    () =>
      new AssistantChatTransport({
        api: "/api/chat/stream",
        // body 为函数：每次发送消息时都会读取最新的 attachmentFileIdsRef。
        body: () => ({
          session_id: sessionId,
          rag: ragConfig,
          agent: agentConfig,
          top_k: ragConfig.top_k,
          file_ids: attachmentFileIdsRef.current,
        }),
        fetch(input, init) {
          onStart();
          // 此时 init.body 已是 JSON 字符串（ai-sdk 在调用 fetch 前序列化），
          // 可以安全清空附件 UI；避免发送后已选文件仍显示在输入框上方。
          clearAttachments();
          return globalThis.fetch(input, init);
        },
      }),
    [agentConfig, clearAttachments, onStart, ragConfig, sessionId],
  );
  /* eslint-enable react-hooks/refs */
  const runtime = useChatRuntime({
    transport,
    messages: initialMessages,
    onData(dataPart) {
      if (dataPart.type !== "data-porto") return;
      if (isInspectorState(dataPart.data)) onInspector(dataPart.data);
    },
    onError(err) {
      onErrorCb(err instanceof Error ? err.message : "请求失败");
    },
    onFinish,
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadView
        error={error}
        disabled={disabled}
        attachments={attachments}
        onUploadAttachments={uploadAttachments}
        onRemoveAttachment={removeAttachment}
      />
    </AssistantRuntimeProvider>
  );
}

function Sidebar({
  busy,
  kbStats,
  mode,
  onNewSession,
  onNewWorkflow,
  onPickWorkflow,
  sessionId,
  view,
  workflowId,
  workflowRefreshKey,
  sessionRefreshKey,
  setMode,
  setSessionId,
  setView,
}: {
  busy: boolean;
  kbStats: KbStats | null;
  mode: Mode;
  onNewSession: () => void;
  onNewWorkflow: () => void;
  onPickWorkflow: (id: string) => void;
  sessionId: string;
  view: View;
  workflowId: string | null;
  workflowRefreshKey: number;
  sessionRefreshKey: number;
  setMode: (value: Mode) => void;
  setSessionId: (value: string) => void;
  setView: (value: View) => void;
}) {
  return (
    <aside className="min-h-0 min-w-0 overflow-y-auto border-b border-zinc-200 bg-zinc-50 p-4 lg:border-b-0">
      <div className="mb-6 flex items-center gap-3">
        <div className="flex size-9 items-center justify-center rounded-lg bg-zinc-950 text-white">
          <Bot size={19} />
        </div>
        <div>
          <h1 className="text-base font-semibold">Porto Agent</h1>
          <p className="text-xs text-zinc-500">Next + assistant-ui</p>
        </div>
      </div>

      <div className="mb-4 grid grid-cols-2 rounded-lg bg-zinc-200 p-1 text-sm">
        <button
          className={`rounded-md px-3 py-2 ${view === "workbench" && mode === "chat" ? "bg-white shadow-sm" : "text-zinc-600"}`}
          onClick={() => {
            setMode("chat");
            setView("workbench");
          }}
        >
          问答
        </button>
        <button
          className={`rounded-md px-3 py-2 ${view === "workbench" && mode === "workflow" ? "bg-white shadow-sm" : "text-zinc-600"}`}
          onClick={() => {
            setMode("workflow");
            setView("workbench");
          }}
        >
          拆解
        </button>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-2">
        <button
          className="flex items-center justify-center gap-1 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-700 hover:bg-zinc-100"
          onClick={onNewSession}
          title="开始新会话"
        >
          <Plus size={14} />
          新会话
        </button>
        <button
          className="flex items-center justify-center gap-1 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-700 hover:bg-zinc-100"
          onClick={onNewWorkflow}
          title="开始新拆解"
        >
          <Plus size={14} />
          新拆解
        </button>
      </div>

      <button
        className={`mb-4 flex w-full items-center gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-sm ${
          view === "settings"
            ? "bg-zinc-950 text-white"
            : "bg-white text-zinc-700 hover:bg-zinc-100"
        }`}
        onClick={() => setView("settings")}
      >
        <Settings size={15} />
        Settings
      </button>

      <section className="rounded-lg border border-zinc-200 bg-white p-3">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-medium">
            <Database size={15} />
            知识库
          </div>
          {busy ? <Loader2 size={14} className="animate-spin text-zinc-400" /> : null}
        </div>
        <p className="truncate text-xs text-zinc-500">
          {kbStats?.kb_path || "~/.scv/analysis"}
        </p>
        <p className="mt-1 text-xs text-zinc-500">
          {kbStats?.documents ?? 0} documents / {kbStats?.chunks ?? 0} chunks
        </p>
      </section>

      <SessionList
        activeSessionId={sessionId}
        refreshKey={sessionRefreshKey}
        onPickSession={(sid) => {
          setSessionId(sid);
          setMode("chat");
          setView("workbench");
        }}
      />

      <WorkflowList
        activeWorkflowId={workflowId}
        onPickWorkflow={onPickWorkflow}
        refreshKey={workflowRefreshKey}
      />
    </aside>
  );
}

function ThreadView({
  error,
  disabled,
  attachments,
  onUploadAttachments,
  onRemoveAttachment,
}: {
  error: string;
  disabled: boolean;
  attachments: ChatAttachment[];
  onUploadAttachments: (files: FileList | File[]) => Promise<void>;
  onRemoveAttachment: (id: string) => void;
}) {
  return (
    <ThreadPrimitive.Root className="flex min-h-0 flex-1 flex-col">
      <ThreadPrimitive.Viewport className="min-h-0 flex-1 overflow-y-auto px-4 py-5">
        <div className="mx-auto flex max-w-4xl flex-col gap-4">
          <ThreadPrimitive.Messages
            components={{
              UserMessage,
              AssistantMessage,
            }}
          />
        </div>
      </ThreadPrimitive.Viewport>
      <div className="border-t border-zinc-200 p-4">
        {error ? (
          <div className="mx-auto mb-3 max-w-4xl rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
            {error}
          </div>
        ) : null}
        <Composer
          disabled={disabled}
          attachments={attachments}
          onUploadAttachments={onUploadAttachments}
          onRemoveAttachment={onRemoveAttachment}
        />
      </div>
    </ThreadPrimitive.Root>
  );
}

function UserMessage() {
  return (
    <MessagePrimitive.Root className="flex justify-end">
      <div className="max-w-[78%] rounded-2xl bg-zinc-950 px-4 py-3 text-sm leading-6 text-white">
        <MessagePrimitive.Content components={{ Text: MarkdownText }} />
      </div>
    </MessagePrimitive.Root>
  );
}

function AssistantMessage() {
  const running = useAuiState((state) => state.message.status?.type === "running");
  return (
    <MessagePrimitive.Root className="flex justify-start">
      <div className="max-w-[82%] rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-3 text-sm leading-6 text-zinc-900">
        <div className="mb-2 flex items-center gap-2 text-xs font-medium text-zinc-500">
          <Bot size={14} />
          Porto
          {running ? (
            <Loader2 size={13} className="animate-spin" />
          ) : null}
        </div>
        <MessagePrimitive.Content
          components={{
            Text: MarkdownText,
            Source: SourcePart,
            Reasoning: ReasoningPart,
            tools: { Fallback: ToolPart },
          }}
        />
      </div>
    </MessagePrimitive.Root>
  );
}

function MarkdownText({ text }: { text: string }) {
  return (
    <MarkdownView
      value={text}
      className="prose prose-zinc max-w-none prose-pre:rounded-lg prose-pre:bg-zinc-950 prose-pre:text-zinc-50"
    />
  );
}

function SourcePart({
  title,
  filename,
}: {
  title?: string;
  filename?: string;
}) {
  return (
    <div className="mt-2 rounded-md border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-600">
      <span className="font-medium">Source</span>
      <span className="ml-2">{title || filename}</span>
    </div>
  );
}

function ReasoningPart({ text }: { text: string }) {
  return (
    <details className="my-2 rounded-md border border-zinc-200 bg-white">
      <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-zinc-600">
        Reasoning
      </summary>
      <div className="px-3 pb-3 text-xs text-zinc-600">{text}</div>
    </details>
  );
}

function ToolPart({ toolName, args, result }: Record<string, unknown>) {
  return (
    <details className="my-2 rounded-md border border-zinc-200 bg-white">
      <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-zinc-600">
        Tool: {String(toolName)}
      </summary>
      <pre className="overflow-auto px-3 pb-3 text-xs">
        {JSON.stringify({ args, result }, null, 2)}
      </pre>
    </details>
  );
}

function Composer({
  disabled,
  attachments,
  onUploadAttachments,
  onRemoveAttachment,
}: {
  disabled: boolean;
  attachments: ChatAttachment[];
  onUploadAttachments: (files: FileList | File[]) => Promise<void>;
  onRemoveAttachment: (id: string) => void;
}) {
  // disabled 时同时禁止上传（与输入框行为一致）。
  const fileInputRef = useRef<HTMLInputElement>(null);
  // I-2: 附件上传中时禁用 Send,避免 file_id 尚未拿到就发送导致附件丢失。
  const uploading = attachments.some((a) => a.status === "uploading");
  const sendDisabled = disabled || uploading;

  const handlePick = () => {
    if (disabled) return;
    fileInputRef.current?.click();
  };

  return (
    <ComposerPrimitive.Root className="mx-auto flex max-w-4xl flex-col gap-2">
      {attachments.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {attachments.map((a) => (
            <span
              key={a.id}
              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 bg-zinc-50 px-2 py-1 text-xs text-zinc-700"
              title={
                a.status === "done" && a.pageCount != null
                  ? `${a.pageCount} 页`
                  : a.status === "error"
                    ? a.error
                    : undefined
              }
            >
              <span className="max-w-[12rem] truncate">{a.file.name}</span>
              {a.status === "uploading" ? (
                <Loader2 size={12} className="animate-spin text-zinc-400" />
              ) : a.status === "error" ? (
                <span className="text-rose-600" title={a.error}>
                  !
                </span>
              ) : (
                <span className="text-zinc-400">{a.pageCount}p</span>
              )}
              <button
                type="button"
                aria-label={`移除附件 ${a.file.name}`}
                className="text-zinc-400 hover:text-zinc-700"
                onClick={() => onRemoveAttachment(a.id)}
              >
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      <div className="flex items-end gap-2">
        <input
          ref={fileInputRef}
          className="hidden"
          type="file"
          multiple
          accept=".pdf,.docx,.md,.txt"
          onChange={(event) => {
            const files = event.target.files;
            if (files && files.length > 0) {
              void onUploadAttachments(files);
            }
            // 重置 value 让用户能再次选择同一文件（否则 change 事件不会触发）。
            event.target.value = "";
          }}
        />
        <button
          type="button"
          onClick={handlePick}
          disabled={disabled}
          className="flex size-12 shrink-0 items-center justify-center rounded-xl border border-zinc-200 bg-white text-zinc-600 transition hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-40"
          title="上传附件（PDF / Word / Markdown / Text）"
          aria-label="上传附件"
        >
          <Upload size={17} />
        </button>
        <ComposerPrimitive.Input
          className="min-h-12 flex-1 resize-none rounded-xl border border-zinc-200 bg-white px-3 py-3 text-sm outline-none focus:border-zinc-400 disabled:opacity-50"
          placeholder="询问 ~/.scv/analysis 知识库..."
          rows={1}
          disabled={disabled}
        />
        <ComposerPrimitive.Send
          className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-zinc-950 text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
          disabled={sendDisabled}
          title={uploading ? "附件上传中…" : undefined}
        >
          {uploading ? (
            <Loader2 size={17} className="animate-spin" />
          ) : (
            <Send size={17} />
          )}
        </ComposerPrimitive.Send>
      </div>
    </ComposerPrimitive.Root>
  );
}

function SettingsPage({
  agentConfig,
  busy,
  documentConfig,
  error,
  health,
  kbStats,
  ragConfig,
  ragChatConfig,
  ragWorkflowConfig,
  onRefreshIndex,
  onSaveAgent,
  onSaveDocument,
  onSaveRagWorkflow,
  onSaveOrchRagChat,
  onSaveOrchRag,
  onSaveOrchAgent,
}: {
  agentConfig: AgentConfig;
  busy: boolean;
  documentConfig: DocumentConfig;
  error: string;
  health: HealthSnapshot | null;
  kbStats: KbStats | null;
  ragConfig: RagConfig;
  ragChatConfig: RagChatConfig;
  ragWorkflowConfig: RagWorkflowConfig;
  onRefreshIndex: (config?: RagConfig) => Promise<void>;
  onSaveAgent: (config: AgentConfig) => Promise<void>;
  onSaveDocument: (config: DocumentConfig) => Promise<boolean>;
  onSaveRagWorkflow: (config: RagWorkflowConfig) => Promise<boolean>;
  onSaveOrchRagChat: (partial: Partial<RagChatConfig>) => Promise<boolean>;
  onSaveOrchRag: (partial: Partial<RagConfig>) => Promise<boolean>;
  onSaveOrchAgent: (partial: Partial<AgentConfig>) => Promise<boolean>;
}) {
  const [section, setSection] = useState<SettingsSection>("rag");
  // 跨 section 锚点（编排页 ③④ 节点跳 RAG 卡）+ 导航埋点（PM battle 共识的决策保险）
  const [pendingAnchor, setPendingAnchor] = useState<string | null>(null);
  const goToSection = (next: SettingsSection, anchor?: string) => {
    console.debug("[settings-nav]", { from: section, to: next, anchor: anchor ?? null });
    if (anchor) setPendingAnchor(anchor);
    setSection(next);
  };
  const [savedLabel, setSavedLabel] = useState("");
  // toast 二阶段：1600ms 开始出场（收起动画 200ms），1800ms 卸载；连续保存时重置计时器
  const [savedVisible, setSavedVisible] = useState(false);
  const savedTimers = useRef<number[]>([]);
  const sectionScrollRef = useRef<HTMLDivElement | null>(null);
  // section 切换：内容入场动画 + 滚动归零（残留滚动位置是"伪 bug 感"的主要来源）
  useEffect(() => {
    if (sectionScrollRef.current) sectionScrollRef.current.scrollTop = 0;
  }, [section]);
  // 跨 section 锚点（编排页 ③④ 节点 → RAG 卡）：切换后定位高亮
  useEffect(() => {
    if (section === "rag" && pendingAnchor) {
      revealAnchor(pendingAnchor);
      // 一次性导航意图的消费（事件回调写入、effect 消费后清零），非级联渲染
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPendingAnchor(null);
    }
  }, [section, pendingAnchor]);

  const ri = kbStats?.rag_index;
  const progressPct =
    ri && ri.progress_total > 0 ? Math.round((ri.progress_done / ri.progress_total) * 100) : 0;
  const lastIndexed = ri?.last_indexed_at ? new Date(ri.last_indexed_at).toLocaleString() : null;
  const depLabels: Record<string, string> = {
    embedding: "Embedding",
    agent_llm: "Agent LLM",
    critic_llm: "Critic LLM",
  };
  const featLabels: Record<string, string> = {
    chat: "聊天",
    rag_search: "RAG 检索",
    workflow: "PRD 拆解",
  };
  const statusLabels: Record<string, string> = {
    idle: "空闲",
    running: "索引中",
    succeeded: "已完成",
    failed: "失败",
    interrupted: "已中断",
  };
  const depStatusColor: Record<string, string> = {
    ok: "text-emerald-600",
    degraded: "text-amber-600",
    down: "text-rose-600",
    unknown: "text-zinc-400",
  };

  const markSaved = (label: string) => {
    savedTimers.current.forEach(window.clearTimeout);
    setSavedLabel(label);
    setSavedVisible(true);
    savedTimers.current = [
      window.setTimeout(() => setSavedVisible(false), 1600),
      window.setTimeout(() => setSavedLabel(""), 1800),
    ];
  };

  async function saveKnowledge() {
    await onRefreshIndex();
    markSaved("Knowledge base indexed");
  }

  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 bg-white md:grid-cols-[220px_minmax(0,1fr)]">
      <aside className="border-b border-zinc-200 bg-zinc-50 p-3 md:border-b-0 md:border-r">
        <div className="space-y-1">
          {(
            [
              {
                label: "通用",
                items: [
                  { id: "agent", label: "Agent", icon: <Bot size={15} /> },
                  { id: "rag", label: "RAG", icon: <ScanSearch size={15} /> },
                  { id: "vector_database", label: "向量数据库", icon: <Database size={15} /> },
                  { id: "document", label: "文件解析", icon: <FileInput size={15} /> },
                  { id: "knowledge", label: "Knowledge", icon: <Library size={15} /> },
                  { id: "architecture", label: "架构", icon: <Network size={15} /> },
                ],
              },
              {
                label: "Chat · 对话调优",
                items: [
                  {
                    id: "orchestration",
                    label: "编排",
                    icon: <Route size={15} />,
                    badge: "仅 Langchain",
                  },
                ],
              },
              {
                label: "Workflow · 流程调优",
                items: [
                  { id: "workflow_transform", label: "检索前变换", icon: <Replace size={15} /> },
                  { id: "workflow_critic", label: "Critic 评审与规格精炼", icon: <ShieldCheck size={15} /> },
                ],
              },
            ] as {
              label: string;
              items: {
                id: SettingsSection;
                label: string;
                icon: React.ReactNode;
                badge?: string;
              }[];
            }[]
          ).map((group) => (
            <div key={group.label} className="mt-4 first:mt-0">
              <p className="px-3 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-zinc-400">
                {group.label}
              </p>
              {group.items.map((item) => (
                <button
                  className={`flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm transition ${
                    section === item.id
                      ? "bg-zinc-950 text-white"
                      : "text-zinc-600 hover:bg-zinc-100"
                  }`}
                  key={item.id + item.label}
                  onClick={() => goToSection(item.id)}
                >
                  {item.icon}
                  <span className="truncate">{item.label}</span>
                  {item.badge ? (
                    <span
                      className={`ml-auto shrink-0 rounded border px-1 py-px text-[10px] font-medium leading-4 ${
                        section === item.id
                          ? "border-zinc-600 bg-zinc-900 text-zinc-300"
                          : "border-zinc-200 bg-zinc-50 text-zinc-500"
                      }`}
                    >
                      {item.badge}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
          ))}
        </div>
      </aside>

      <section className="min-w-0 overflow-y-auto p-5" ref={sectionScrollRef}>
        {error ? (
          <div className="mb-4 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
            {error}
          </div>
        ) : null}
        {savedLabel ? (
          <div
            aria-live="polite"
            className={`grid transition-[grid-template-rows,opacity] duration-200 ease-standard ${
              savedVisible ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
            }`}
            role="status"
          >
            <div className="min-h-0 overflow-hidden">
              <div className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
                {savedLabel}
              </div>
            </div>
          </div>
        ) : null}

        <div className="animate-section-in" key={section}>
        {section === "rag" ? (
          <RagSettingsForm
            key={JSON.stringify(ragConfig)}
            busy={busy}
            ragConfig={ragConfig}
            onSaved={() => markSaved("RAG 设置已保存")}
            onRefreshIndex={onRefreshIndex}
            onSaveRagPartial={onSaveOrchRag}
          />
        ) : null}

        {section === "agent" ? (
          <AgentSettingsForm
            key={JSON.stringify(agentConfig)}
            agentConfig={agentConfig}
            busy={busy}
            onSaved={() => markSaved("Agent settings saved")}
            onSaveAgent={onSaveAgent}
          />
        ) : null}

        {section === "document" ? (
          <DocumentSettingsForm
            key={JSON.stringify(documentConfig)}
            documentConfig={documentConfig}
            busy={busy}
            onSaved={() => markSaved("文件解析设置已保存")}
            onSaveDocument={onSaveDocument}
          />
        ) : null}

        {section === "workflow_transform" ? (
          <WorkflowTransformForm
            key={JSON.stringify(ragWorkflowConfig)}
            busy={busy}
            ragWorkflowConfig={ragWorkflowConfig}
            onSaved={() => markSaved("Workflow 检索前变换已保存")}
            onSaveRagWorkflow={onSaveRagWorkflow}
          />
        ) : null}

        {section === "workflow_critic" ? (
          <WorkflowCriticForm
            key={JSON.stringify(agentConfig)}
            busy={busy}
            agentConfig={agentConfig}
            onSaved={() => markSaved("Critic 与规格精炼设置已保存")}
            onSaveAgentPartial={onSaveOrchAgent}
          />
        ) : null}

        {section === "orchestration" ? (
          <OrchestrationPage
            key={`${agentConfig.chatbot_backend ?? "langchain"}|${JSON.stringify(
              ragChatConfig,
            )}|${JSON.stringify(ragConfig)}|${JSON.stringify(agentConfig)}`}
            busy={busy}
            agentConfig={agentConfig}
            ragConfig={ragConfig}
            ragChatConfig={ragChatConfig}
            onGoToAgent={() => goToSection("agent")}
            onGoToSection={goToSection}
            onSaved={() => markSaved("编排设置已保存")}
            onSaveOrchRagChat={onSaveOrchRagChat}
            onSaveOrchAgent={onSaveOrchAgent}
          />
        ) : null}

        {section === "knowledge" ? (
          <SettingsCard
            busy={busy}
            saveLabel="Re-index"
            title="Knowledge Base"
            onSave={saveKnowledge}
          >
            <div className="grid gap-3 md:grid-cols-3">
              <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-3">
                <p className="text-xs text-zinc-500">Path</p>
                <p className="mt-1 truncate text-sm font-medium">
                  {kbStats?.kb_path || "~/.scv/analysis"}
                </p>
              </div>
              <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-3">
                <p className="text-xs text-zinc-500">Documents</p>
                <p className="mt-1 text-2xl font-semibold">
                  {kbStats?.documents ?? 0}
                </p>
              </div>
              <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-3">
                <p className="text-xs text-zinc-500">Chunks</p>
                <p className="mt-1 text-2xl font-semibold">
                  {kbStats?.chunks ?? 0}
                </p>
              </div>
            </div>

            <p className="mt-2 text-xs text-zinc-400">
              知识库目录与 Re-index 已移至「通用 · RAG」页配置。
            </p>

            {ri ? (
              <div className="mt-4 rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-zinc-700">
                    {ri.status === "running"
                      ? `索引中… ${ri.progress_done}/${ri.progress_total} 文档（${ri.chunks_done} chunks）`
                      : `索引状态：${statusLabels[ri.status] ?? ri.status}`}
                  </span>
                  {lastIndexed ? (
                    <span className="text-xs text-zinc-500">上次索引：{lastIndexed}</span>
                  ) : null}
                </div>
                {ri.status === "running" ? (
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200">
                    <div
                      className="h-full bg-zinc-950 transition-[width]"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                ) : null}
                {ri.error ? (
                  <p className="mt-2 text-xs text-rose-600">{ri.error}</p>
                ) : null}
              </div>
            ) : null}

            {health ? (
              <div className="mt-4 grid gap-3 md:grid-cols-2">
                <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-3">
                  <p className="text-xs text-zinc-500">依赖健康度</p>
                  <ul className="mt-2 space-y-1 text-sm">
                    {health.dependencies.map((d) => (
                      <li key={d.name} className="flex items-center justify-between">
                        <span className="text-zinc-700">{depLabels[d.name] ?? d.name}</span>
                        <span className={depStatusColor[d.status] ?? "text-zinc-400"}>
                          {d.status}
                          {d.latency_ms != null ? ` · ${d.latency_ms}ms` : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-3">
                  <p className="text-xs text-zinc-500">功能可用度</p>
                  <ul className="mt-2 space-y-1 text-sm">
                    {health.features.map((f) => (
                      <li key={f.name} className="flex items-center justify-between">
                        <span className="text-zinc-700">{featLabels[f.name] ?? f.name}</span>
                        <span className={f.available ? "text-emerald-600" : "text-rose-600"}>
                          {f.available ? "可用" : `不可用${f.reason ? `（${f.reason}）` : ""}`}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            ) : null}
          </SettingsCard>
        ) : null}

        {section === "architecture" ? <ArchitectureView /> : null}

        {section === "vector_database" ? <VectorDatabaseSettings /> : null}
        </div>
      </section>
    </div>
  );
}

function RagSettingsForm({
  busy,
  ragConfig,
  onSaved,
  onRefreshIndex,
  onSaveRagPartial,
}: {
  busy: boolean;
  ragConfig: RagConfig;
  onSaved: () => void;
  onRefreshIndex: (config?: RagConfig) => Promise<void>;
  onSaveRagPartial: (partial: Partial<RagConfig>) => Promise<boolean>;
}) {
  // 拆卡后必须按卡 partial 提交：卡A 未保存草稿不能被卡B 的保存误存（merge 语义）
  const [ragDraft, setRagDraft] = useState<RagConfig>(ragConfig);

  const updateRag = <K extends keyof RagConfig>(key: K, value: RagConfig[K]) => {
    setRagDraft((current) => ({ ...current, [key]: value }));
  };

  async function saveEmbedding() {
    if (
      await onSaveRagPartial({
        embedding_provider: ragDraft.embedding_provider,
        embedding_model: ragDraft.embedding_model,
        embedding_base_url: ragDraft.embedding_base_url,
        embedding_api_key: ragDraft.embedding_api_key,
      })
    )
      onSaved();
  }

  async function saveChunk() {
    if (
      await onSaveRagPartial({
        chunk_size: ragDraft.chunk_size,
        chunk_overlap: ragDraft.chunk_overlap,
      })
    )
      onSaved();
  }

  async function saveDirs() {
    if (await onSaveRagPartial({ kb_dirs: ragDraft.kb_dirs })) onSaved();
  }

  async function saveRetrieval() {
    if (
      await onSaveRagPartial({
        retrieval_method: ragDraft.retrieval_method,
        top_k: ragDraft.top_k,
        bm25_top_k: ragDraft.bm25_top_k,
        hybrid_vector_weight: ragDraft.hybrid_vector_weight,
      })
    )
      onSaved();
  }

  async function saveRerank() {
    if (
      await onSaveRagPartial({
        rerank_enabled: ragDraft.rerank_enabled,
        rerank_top_n: ragDraft.rerank_top_n,
        rerank_choice_batch_size: ragDraft.rerank_choice_batch_size,
        rerank_provider: ragDraft.rerank_provider,
        rerank_model: ragDraft.rerank_model,
        rerank_type: ragDraft.rerank_type,
        rerank_api_key: ragDraft.rerank_api_key,
        rerank_base_url: ragDraft.rerank_base_url,
      })
    )
      onSaved();
  }

  const removeDir = (i: number) => {
    const next = ragDraft.kb_dirs.filter((_, j) => j !== i);
    setRagDraft((current) => ({ ...current, kb_dirs: next }));
  };

  return (
    <div className="max-w-3xl space-y-6">
      <ScopeBadge scope="shared" note="Embedding / 分块 / 目录改动需 Re-index；查询参数保存即生效" />

      <p className="px-1 pb-1 pt-2 text-[11px] font-medium tracking-wide text-zinc-400">
        索引构建 —— 改动需 Re-index
      </p>

      <SettingsCard
        busy={busy}
        saveLabel="保存 Embedding"
        title="Embedding 模型"
        onSave={saveEmbedding}
      >
        <div className="grid scroll-mt-4 gap-4 md:grid-cols-2" id="rag-embedding" data-testid="rag-embedding">
          <label className="block">
            <span className="text-xs text-zinc-500">Embedding Provider</span>
            <select
              className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
              value={ragDraft.embedding_provider}
              onChange={(event) =>
                updateRag(
                  "embedding_provider",
                  event.target.value as RagConfig["embedding_provider"],
                )
              }
            >
              <option value="ollama">ollama</option>
              <option value="local">local</option>
              <option value="openai_compatible">openai_compatible（OpenAI / Jina / Fireworks 等）</option>
            </select>
          </label>
          <label className="block">
            <span className="text-xs text-zinc-500">Embedding Model</span>
            <input
              className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
              value={ragDraft.embedding_model}
              onChange={(event) =>
                updateRag("embedding_model", event.target.value)
              }
            />
          </label>
          <label className="block md:col-span-2">
            <span className="text-xs text-zinc-500">Embedding Base URL</span>
            <input
              className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
              value={ragDraft.embedding_base_url}
              onChange={(event) =>
                updateRag("embedding_base_url", event.target.value)
              }
            />
          </label>
          {ragDraft.embedding_provider === "openai_compatible" ? (
            <label className="block md:col-span-2">
              <span className="text-xs text-zinc-500">Embedding API Key</span>
              <input
                className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                type="password"
                placeholder="sk-..."
                value={ragDraft.embedding_api_key ?? ""}
                onChange={(event) =>
                  updateRag("embedding_api_key", event.target.value || null)
                }
              />
            </label>
          ) : null}
        </div>
      </SettingsCard>

      <SettingsCard busy={busy} saveLabel="保存分块" title="分块（Chunk）" onSave={saveChunk}>
        <div className="grid scroll-mt-4 gap-4 md:grid-cols-2" id="rag-chunk" data-testid="rag-chunk">
          <label className="block">
            <span className="text-xs text-zinc-500">Chunk Size</span>
            <input
              className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
              min={200}
              type="number"
              value={ragDraft.chunk_size}
              onChange={(event) =>
                updateRag("chunk_size", Number(event.target.value))
              }
            />
          </label>
          <label className="block">
            <span className="text-xs text-zinc-500">Chunk Overlap</span>
            <input
              className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
              min={0}
              type="number"
              value={ragDraft.chunk_overlap}
              onChange={(event) =>
                updateRag("chunk_overlap", Number(event.target.value))
              }
            />
          </label>
        </div>
      </SettingsCard>

      <SettingsCard
        busy={busy}
        saveLabel="保存目录"
        title="知识库目录（kb_dirs）"
        onSave={saveDirs}
      >
        <div className="scroll-mt-4" id="rag-dirs" data-testid="rag-dirs">
          <ul className="space-y-1 text-sm">
            {ragDraft.kb_dirs.map((d, i) => (
              <li key={`${d}-${i}`} className="flex items-center justify-between gap-2">
                <span className="truncate text-zinc-700">{d}</span>
                <button
                  className="text-xs text-rose-500 hover:underline"
                  type="button"
                  onClick={() => removeDir(i)}
                >
                  删除
                </button>
              </li>
            ))}
          </ul>
          <form
            className="mt-2 flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const input = event.currentTarget.elements.namedItem("dir") as HTMLInputElement | null;
              const value = input?.value.trim();
              if (value && !ragDraft.kb_dirs.includes(value)) {
                setRagDraft((current) => ({
                  ...current,
                  kb_dirs: [...current.kb_dirs, value],
                }));
                if (input) input.value = "";
              }
            }}
          >
            <input
              className="flex-1 rounded-md border border-zinc-200 px-2 py-1 text-sm"
              name="dir"
              placeholder="添加目录路径，如 ~/Documents/repo"
            />
            <button
              className="rounded-md bg-zinc-950 px-3 py-1 text-sm text-white"
              type="submit"
            >
              添加
            </button>
          </form>
          <div className="mt-4 flex items-center gap-3">
            <button
              className="rounded-md border border-zinc-300 px-3 py-2 text-sm text-zinc-700 hover:bg-zinc-100 disabled:opacity-40"
              type="button"
              disabled={busy}
              onClick={() => onRefreshIndex(ragDraft)}
            >
              Re-index
            </button>
            <span className="text-xs text-zinc-400">目录/分块/Embedding 改动后需手动 Re-index 生效</span>
          </div>
        </div>
      </SettingsCard>

      <p className="px-1 pb-1 pt-2 text-[11px] font-medium tracking-wide text-zinc-400">
        查询检索 —— 保存即生效
      </p>

      <SettingsCard
        busy={busy}
        saveLabel="保存检索参数"
        title="检索参数（Retrieval）"
        onSave={saveRetrieval}
      >
        <div className="grid scroll-mt-4 gap-4 md:grid-cols-2" id="rag-retrieval" data-testid="rag-retrieval">
          <label className="block">
            <span className="text-xs text-zinc-500">检索算法</span>
            <select
              className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
              value={ragDraft.retrieval_method}
              onChange={(event) =>
                updateRag(
                  "retrieval_method",
                  event.target.value as RagConfig["retrieval_method"],
                )
              }
            >
              <option value="hybrid">hybrid（向量 + BM25）</option>
              <option value="vector">vector（仅向量）</option>
              <option value="bm25">bm25（仅关键词）</option>
            </select>
          </label>
          <label className="block">
            <span className="text-xs text-zinc-500">BM25 候选数（hybrid 用）</span>
            <input
              className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
              type="number"
              min={1}
              disabled={ragDraft.retrieval_method !== "hybrid"}
              value={ragDraft.bm25_top_k}
              onChange={(event) =>
                updateRag("bm25_top_k", Number(event.target.value))
              }
            />
          </label>
          <label className="block md:col-span-2">
            <span className="text-xs text-zinc-500">Top K: {ragDraft.top_k}</span>
            <input
              className="mt-2 w-full accent-zinc-950"
              max={20}
              min={1}
              type="range"
              value={ragDraft.top_k}
              onChange={(event) => updateRag("top_k", Number(event.target.value))}
            />
          </label>
          {ragDraft.retrieval_method === "hybrid" ? (
            <label className="block md:col-span-2">
              <span className="text-xs text-zinc-500">
                向量 / BM25 融合权重（RRF，hybrid 用）：向量 {ragDraft.hybrid_vector_weight.toFixed(2)} ·
                BM25 {(1 - ragDraft.hybrid_vector_weight).toFixed(2)}
              </span>
              <input
                className="mt-2 w-full accent-zinc-950"
                max={1}
                min={0}
                step={0.05}
                type="range"
                value={ragDraft.hybrid_vector_weight}
                onChange={(event) =>
                  updateRag("hybrid_vector_weight", Number(event.target.value))
                }
              />
            </label>
          ) : null}
        </div>
      </SettingsCard>

      <SettingsCard
        busy={busy}
        saveLabel="保存重排序设置"
        title="重排（Rerank）"
        onSave={saveRerank}
      >
        <div className="scroll-mt-4 space-y-3" id="rag-rerank" data-testid="rag-rerank">
          <label className="flex items-center gap-2">
            <input
              checked={ragDraft.rerank_enabled}
              type="checkbox"
              onChange={(event) =>
                updateRag("rerank_enabled", event.target.checked)
              }
            />
            <span className="text-sm font-medium text-zinc-700">
              启用重排序（检索候选后二次精排）
            </span>
          </label>
          <p className="text-xs text-zinc-500">
            对 Chat 与 Workflow 两个场景同时生效。LLM 模式缺省复用 Agent 设置；Cross-Encoder
            模式调用专用 reranker API（Jina / Cohere / Voyage）。
          </p>
          <label className="block">
            <span className="text-xs text-zinc-500">重排序类型</span>
            <select
              className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
              disabled={!ragDraft.rerank_enabled}
              value={ragDraft.rerank_type}
              onChange={(event) =>
                updateRag(
                  "rerank_type",
                  event.target.value as RagConfig["rerank_type"],
                )
              }
            >
              <option value="llm">LLM 提示重排</option>
              <option value="cross_encoder">
                Cross-Encoder 专用 Reranker（Jina / Cohere / Voyage）
              </option>
            </select>
          </label>
          <div className="grid gap-4 md:grid-cols-2">
            <label className="block">
              <span className="text-xs text-zinc-500">保留数量（Top N）</span>
              <input
                className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                type="number"
                min={1}
                disabled={!ragDraft.rerank_enabled}
                value={ragDraft.rerank_top_n}
                onChange={(event) =>
                  updateRag("rerank_top_n", Number(event.target.value))
                }
              />
            </label>
            {ragDraft.rerank_type === "llm" ? (
              <>
                <label className="block">
                  <span className="text-xs text-zinc-500">批大小（choice_batch_size）</span>
                  <input
                    className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                    type="number"
                    min={1}
                    disabled={!ragDraft.rerank_enabled}
                    value={ragDraft.rerank_choice_batch_size}
                    onChange={(event) =>
                      updateRag(
                        "rerank_choice_batch_size",
                        Number(event.target.value),
                      )
                    }
                  />
                </label>
                <label className="block">
                  <span className="text-xs text-zinc-500">Provider（留空复用 Agent）</span>
                  <select
                    className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                    disabled={!ragDraft.rerank_enabled}
                    value={ragDraft.rerank_provider ?? ""}
                    onChange={(event) =>
                      updateRag(
                        "rerank_provider",
                        (event.target.value || null) as RagConfig["rerank_provider"],
                      )
                    }
                  >
                    <option value="">（复用 Agent 设置）</option>
                    <option value="openai">openai</option>
                    <option value="anthropic">anthropic</option>
                  </select>
                </label>
                <label className="block">
                  <span className="text-xs text-zinc-500">Model（留空复用 Agent）</span>
                  <input
                    className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                    disabled={!ragDraft.rerank_enabled}
                    placeholder="可选"
                    value={ragDraft.rerank_model ?? ""}
                    onChange={(event) =>
                      updateRag("rerank_model", event.target.value || null)
                    }
                  />
                </label>
              </>
            ) : (
              <>
                <label className="block">
                  <span className="text-xs text-zinc-500">Reranker Model</span>
                  <input
                    className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                    disabled={!ragDraft.rerank_enabled}
                    placeholder="jina-reranker-v2-base-multilingual"
                    value={ragDraft.rerank_model ?? ""}
                    onChange={(event) =>
                      updateRag("rerank_model", event.target.value || null)
                    }
                  />
                </label>
                <label className="block md:col-span-2">
                  <span className="text-xs text-zinc-500">Reranker Base URL</span>
                  <input
                    className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                    disabled={!ragDraft.rerank_enabled}
                    placeholder="https://api.jina.ai/v1"
                    value={ragDraft.rerank_base_url ?? ""}
                    onChange={(event) =>
                      updateRag("rerank_base_url", event.target.value || null)
                    }
                  />
                </label>
                <label className="block md:col-span-2">
                  <span className="text-xs text-zinc-500">Reranker API Key</span>
                  <input
                    className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                    type="password"
                    disabled={!ragDraft.rerank_enabled}
                    placeholder="jina-..."
                    value={ragDraft.rerank_api_key ?? ""}
                    onChange={(event) =>
                      updateRag("rerank_api_key", event.target.value || null)
                    }
                  />
                </label>
              </>
            )}
          </div>
        </div>
      </SettingsCard>
    </div>
  );
}

function DocumentSettingsForm({
  busy,
  documentConfig,
  onSaved,
  onSaveDocument,
}: {
  busy: boolean;
  documentConfig: DocumentConfig;
  onSaved: () => void;
  onSaveDocument: (config: DocumentConfig) => Promise<boolean>;
}) {
  const [documentDraft, setDocumentDraft] =
    useState<DocumentConfig>(documentConfig);

  const updateDocument = <K extends keyof DocumentConfig>(
    key: K,
    value: DocumentConfig[K],
  ) => {
    setDocumentDraft((current) => ({ ...current, [key]: value }));
  };

  async function saveDocument() {
    if (await onSaveDocument(documentDraft)) onSaved();
  }

  const modeDescription = {
    hybrid: "优先调用当前 Agent 模型理解 PDF 视觉内容，失败时自动回退本地解析。",
    local: "文件不会发送给大模型，只使用本地解析器。适合隐私敏感环境。",
    native: "强制使用大模型原生 PDF 能力；模型不支持或调用失败时拒绝上传。",
  }[documentDraft.parse_mode];

  return (
    <SettingsCard
      busy={busy}
      title="文件解析"
      onSave={saveDocument}
    >
      <div className="rounded-lg border border-sky-200 bg-sky-50 p-3">
        <p className="text-sm font-medium text-sky-900">PRD 解析策略</p>
        <p className="mt-1 text-xs leading-5 text-sky-700">{modeDescription}</p>
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <label className="block">
          <span className="text-xs text-zinc-500">解析模式</span>
          <select
            className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
            value={documentDraft.parse_mode}
            onChange={(event) =>
              updateDocument(
                "parse_mode",
                event.target.value as DocumentConfig["parse_mode"],
              )
            }
          >
            <option value="hybrid">Hybrid（推荐）</option>
            <option value="local">Local（仅本地）</option>
            <option value="native">Native（严格模型解析）</option>
          </select>
        </label>

        <label className="block">
          <span className="text-xs text-zinc-500">本地 PDF 解析器</span>
          <select
            className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
            value={documentDraft.local_parser}
            onChange={(event) =>
              updateDocument(
                "local_parser",
                event.target.value as DocumentConfig["local_parser"],
              )
            }
          >
            <option value="pypdf">pypdf（轻量文本提取）</option>
            <option value="docling">Docling（OCR / 表格 / 布局）</option>
          </select>
        </label>

        <label className="block">
          <span className="text-xs text-zinc-500">模型解析最大输出 Tokens</span>
          <input
            className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
            max={128000}
            min={1000}
            step={1000}
            type="number"
            value={documentDraft.max_tokens}
            onChange={(event) =>
              updateDocument("max_tokens", Number(event.target.value))
            }
          />
          <span className="mt-1 block text-xs text-zinc-400">
            仅 Native / Hybrid 的模型 PDF 解析使用
          </span>
        </label>

        <label className="block">
          <span className="text-xs text-zinc-500">单文件上传上限（MB）</span>
          <input
            className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
            max={200}
            min={1}
            type="number"
            value={documentDraft.max_upload_mb}
            onChange={(event) =>
              updateDocument("max_upload_mb", Number(event.target.value))
            }
          />
        </label>

        <label className="block">
          <span className="text-xs text-zinc-500">PDF 最大页数</span>
          <input
            className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
            max={1000}
            min={1}
            type="number"
            value={documentDraft.max_pdf_pages}
            onChange={(event) =>
              updateDocument("max_pdf_pages", Number(event.target.value))
            }
          />
        </label>
      </div>

      <div className="mt-5 rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs leading-5 text-zinc-500">
        <p>
          <span className="font-medium text-zinc-700">Docling：</span>
          后端需安装 document-ai extra，否则选择 Docling 后上传会返回明确错误。
        </p>
        <p className="mt-1">
          Markdown 中的远程图片不会自动下载；相对图片需要后续通过资源包一起上传。
        </p>
      </div>
    </SettingsCard>
  );
}

// Claude Agent SDK 选中时，模型下拉仅允许这些 Claude 模型。
// 与后端 anthropic provider 默认模型对齐。
const CLAUDE_MODELS = [
  "claude-sonnet-5",
  "claude-opus-5",
  "claude-haiku-4-5",
  "claude-sonnet-4-6",
  "claude-opus-4-8",
] as const;

type EngineBackend = "langchain" | "agent_sdk";

// 引擎卡片选择器：渲染一组互斥的 backend 选项（Langchain / Claude Agent SDK）。
// 选中卡片用 border + CheckCircle2 标记，匹配 Settings 页既有圆角/边框风格。
function EngineCardGroup({
  title,
  description,
  value,
  options,
  onChange,
  busy,
}: {
  title: string;
  description: string;
  value: EngineBackend;
  options: Array<{ value: EngineBackend; label: string; hint?: string }>;
  onChange: (value: EngineBackend) => void;
  busy: boolean;
}) {
  return (
    <div>
      <p className="text-sm font-semibold text-zinc-700">{title}</p>
      <p className="text-xs text-zinc-400">{description}</p>
      <div className="mt-2 grid gap-3 sm:grid-cols-2">
        {options.map((opt) => {
          const selected = value === opt.value;
          return (
            <button
              type="button"
              key={opt.value}
              disabled={busy}
              aria-pressed={selected}
              onClick={() => onChange(opt.value)}
              className={`relative flex flex-col items-start rounded-lg border p-3 text-left transition disabled:cursor-not-allowed ${
                selected
                  ? "border-zinc-950 bg-zinc-50 ring-1 ring-zinc-950"
                  : "border-zinc-200 hover:border-zinc-300 hover:bg-zinc-50"
              }`}
            >
              <CheckCircle2
                size={16}
                aria-hidden
                className={`absolute right-2 top-2 text-zinc-950 transition-all duration-120 ease-standard ${
                  selected ? "scale-100 opacity-100" : "scale-75 opacity-0"
                }`}
              />
              <span className="text-sm font-medium text-zinc-800">
                {opt.label}
              </span>
              {opt.hint ? (
                <span className="mt-1 text-xs text-zinc-400">{opt.hint}</span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function AgentSettingsForm({
  agentConfig,
  busy,
  onSaved,
  onSaveAgent,
}: {
  agentConfig: AgentConfig;
  busy: boolean;
  onSaved: () => void;
  onSaveAgent: (config: AgentConfig) => Promise<void>;
}) {
  const [agentDraft, setAgentDraft] = useState<AgentConfig>(agentConfig);

  const updateAgent = <K extends keyof AgentConfig>(
    key: K,
    value: AgentConfig[K],
  ) => {
    setAgentDraft((current) => ({ ...current, [key]: value }));
  };

  // provider 联动：任一 backend 选中 agent_sdk → 锁定 provider=anthropic、
  // 模型仅限 Claude 系列。切回 langchain 时恢复自由选择。
  const providerLocked =
    agentDraft.chatbot_backend === "agent_sdk" ||
    agentDraft.workflow_backend === "agent_sdk";

  function handleBackendChange(
    kind: "chatbot" | "workflow",
    value: EngineBackend,
  ) {
    setAgentDraft((current) => {
      const next: AgentConfig = {
        ...current,
        [kind === "chatbot" ? "chatbot_backend" : "workflow_backend"]: value,
      };
      const locked =
        next.chatbot_backend === "agent_sdk" ||
        next.workflow_backend === "agent_sdk";
      if (locked) {
        next.agent_provider = "anthropic";
        // 当前模型不在 Claude 白名单 → 回退到推荐默认
        if (!(CLAUDE_MODELS as readonly string[]).includes(next.agent_model)) {
          next.agent_model = CLAUDE_MODELS[0];
        }
      }
      return next;
    });
  }

  async function saveAgent() {
    await onSaveAgent(agentDraft);
    onSaved();
  }

  return (
    <SettingsCard busy={busy} title="Agent Settings" onSave={saveAgent}>
      {/* 引擎选择：置于 agent 设置顶部 */}
      <div className="space-y-4">
        <EngineCardGroup
          title="Chatbot 引擎"
          description="知识库问答所使用的后端"
          value={agentDraft.chatbot_backend ?? "langchain"}
          busy={busy}
          onChange={(v) => handleBackendChange("chatbot", v)}
          options={[
            {
              value: "langchain",
              label: "Langchain RAG",
              hint: "基于检索增强生成的问答",
            },
            {
              value: "agent_sdk",
              label: "Claude Agent SDK",
              hint: "Anthropic 原生 Agent（仅 Claude）",
            },
          ]}
        />
        <EngineCardGroup
          title="Workflow 引擎"
          description="PRD 拆解工作流所使用的后端"
          value={agentDraft.workflow_backend ?? "langchain"}
          busy={busy}
          onChange={(v) => handleBackendChange("workflow", v)}
          options={[
            {
              value: "langchain",
              label: "Langchain",
              hint: "自由选择 provider / 模型",
            },
            {
              value: "agent_sdk",
              label: "Claude Agent SDK",
              hint: "Anthropic 原生 Agent（仅 Claude）",
            },
          ]}
        />
        {providerLocked ? (
          <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700">
            已启用 Claude Agent SDK：Provider 已锁定为 anthropic，模型仅可选择 Claude
            系列。
          </div>
        ) : null}
      </div>

      <div className="my-5 h-px bg-zinc-200" />

      <div className="grid gap-4 md:grid-cols-2">
        <label className="block">
          <span className="text-xs text-zinc-500">
            Provider{providerLocked ? "（已锁定）" : ""}
          </span>
          <select
            className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm disabled:cursor-not-allowed disabled:bg-zinc-100 disabled:text-zinc-400"
            value={agentDraft.agent_provider}
            disabled={providerLocked}
            onChange={(event) =>
              updateAgent(
                "agent_provider",
                event.target.value as AgentConfig["agent_provider"],
              )
            }
          >
            <option value="openai">openai</option>
            <option value="anthropic">anthropic</option>
          </select>
        </label>
        <label className="block">
          <span className="text-xs text-zinc-500">
            Model{providerLocked ? "（仅 Claude）" : ""}
          </span>
          {providerLocked ? (
            <select
              className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
              value={agentDraft.agent_model}
              onChange={(event) =>
                updateAgent("agent_model", event.target.value)
              }
            >
              {CLAUDE_MODELS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          ) : (
            <input
              className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
              value={agentDraft.agent_model}
              onChange={(event) =>
                updateAgent("agent_model", event.target.value)
              }
            />
          )}
        </label>
        <label className="block md:col-span-2">
          <span className="text-xs text-zinc-500">
            Base URL
            {providerLocked ? (
              <span className="ml-1 text-amber-600">
                （Agent SDK：作为 ANTHROPIC_BASE_URL 传递给 Claude Code CLI）
              </span>
            ) : null}
          </span>
          <input
            className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
            placeholder="可选"
            value={agentDraft.agent_base_url ?? ""}
            onChange={(event) =>
              updateAgent("agent_base_url", event.target.value)
            }
          />
        </label>
        <label className="block md:col-span-2">
          <span className="text-xs text-zinc-500">
            API Key
            {providerLocked ? (
              <span className="ml-1 text-amber-600">
                （Agent SDK：作为 ANTHROPIC_API_KEY 传递给 Claude Code CLI）
              </span>
            ) : null}
          </span>
          <input
            className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
            placeholder="留空则禁用 LLM"
            type="password"
            value={agentDraft.agent_api_key ?? ""}
            onChange={(event) =>
              updateAgent("agent_api_key", event.target.value)
            }
          />
        </label>
        <label className="block">
          <span className="text-xs text-zinc-500">
            Temperature: {agentDraft.agent_temperature}
          </span>
          <input
            className="mt-2 w-full accent-zinc-950"
            max={2}
            min={0}
            step={0.1}
            type="range"
            value={agentDraft.agent_temperature}
            onChange={(event) =>
              updateAgent("agent_temperature", Number(event.target.value))
            }
          />
        </label>
        <label className="block">
          <span className="text-xs text-zinc-500">Max Tokens</span>
          <input
            className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
            min={1}
            type="number"
            value={agentDraft.agent_max_tokens}
            onChange={(event) =>
              updateAgent("agent_max_tokens", Number(event.target.value))
            }
          />
        </label>
      </div>

      <details className="mt-4">
        <summary className="cursor-pointer text-xs text-zinc-500">
          高级配置（流式 · 工具轮数）
        </summary>
        <div className="mt-3 grid gap-4 md:grid-cols-2">
          <label className="block">
            <span className="text-xs text-zinc-500">原生流式输出</span>
            <input
              className="mt-2 h-4 w-4 accent-zinc-950"
              type="checkbox"
              checked={agentDraft.agent_stream_enabled}
              onChange={(event) =>
                updateAgent("agent_stream_enabled", event.target.checked)
              }
            />
          </label>
          <label className="block">
            <span className="text-xs text-zinc-500">节点 tool 最大轮数</span>
            <input
              className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
              type="number"
              min={1}
              max={20}
              value={agentDraft.agent_max_tool_turns}
              onChange={(event) =>
                updateAgent("agent_max_tool_turns", Number(event.target.value))
              }
            />
          </label>
        </div>
      </details>
    </SettingsCard>
  );
}

// ── 检索优化：横向卡片选择器 + 表单 ──────────────────────────────────────────

type CardOption = {
  value: string;
  label: string;
  description: string;
};

const ROUTING_OPTIONS: CardOption[] = [
  {
    value: "off",
    label: "Off",
    description: "不做意图分流，所有消息都查知识库",
  },
  {
    value: "binary",
    label: "Binary",
    description: "自动区分闲聊与知识库问答；闲聊直答，其余查库",
  },
  {
    value: "adaptive",
    label: "Adaptive",
    description:
      "三级分流——闲聊直答 / 快速检索 / 深度检索（自动套用查询变换）",
  },
];

const CHAT_TRANSFORM_OPTIONS: CardOption[] = [
  {
    value: "none",
    label: "None",
    description: "直接用原始问题检索",
  },
  {
    value: "hyde",
    label: "HyDE",
    description:
      "先生成假设性答案再检索，弥补问题与文档的措辞差异（+1 次模型调用）",
  },
  {
    value: "multi_query",
    label: "Multi-Query",
    description: "生成多个改写问题分别检索后融合，提升召回",
  },
  {
    value: "decomposition",
    label: "Decomposition",
    description: "将复杂问题拆成子问题分别检索，适合多跳追问",
  },
  {
    value: "step_back",
    label: "Step-Back",
    description: "先抽象出更高层问题，检索背景知识",
  },
];

const WORKFLOW_TRANSFORM_OPTIONS: CardOption[] = [
  {
    value: "none",
    label: "None",
    description: "直接用原始问题检索",
  },
  {
    value: "multi_query",
    label: "Multi-Query",
    description: "生成多个改写问题分别检索后融合，提升召回",
  },
  {
    value: "decomposition",
    label: "Decomposition",
    description: "将复杂问题拆成子问题分别检索，适合多跳追问",
  },
];

function StrategyCardGroup({
  options,
  value,
  onChange,
}: {
  options: CardOption[];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-3">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          aria-pressed={value === opt.value}
          onClick={() => onChange(opt.value)}
          className={`flex-1 min-w-[140px] rounded-lg border p-3 text-left transition duration-150 ease-standard focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-950 ${
            value === opt.value
              ? "border-zinc-900 bg-zinc-50 ring-1 ring-zinc-900"
              : "border-zinc-200 hover:border-zinc-400"
          }`}
        >
          <div className="text-sm font-semibold text-zinc-900">{opt.label}</div>
          <div className="mt-1 text-xs text-zinc-500">{opt.description}</div>
        </button>
      ))}
    </div>
  );
}


function WorkflowTransformForm({
  busy,
  ragWorkflowConfig,
  onSaved,
  onSaveRagWorkflow,
}: {
  busy: boolean;
  ragWorkflowConfig: RagWorkflowConfig;
  onSaved: () => void;
  onSaveRagWorkflow: (config: RagWorkflowConfig) => Promise<boolean>;
}) {
  const [workflowDraft, setWorkflowDraft] =
    useState<RagWorkflowConfig>(ragWorkflowConfig);

  const updateWorkflow = <K extends keyof RagWorkflowConfig>(
    key: K,
    value: RagWorkflowConfig[K],
  ) => {
    setWorkflowDraft((current) => ({ ...current, [key]: value }));
  };

  async function saveWorkflow() {
    const ok = await onSaveRagWorkflow(workflowDraft);
    if (ok) onSaved();
  }

  return (
    <div className="max-w-3xl space-y-6">
      <ScopeBadge scope="workflow" note="查询时行为，改后即生效" />
      <SettingsCard
        busy={busy}
        saveLabel="保存 Workflow 变换"
        title="Workflow 检索前变换（Query Transform）"
        onSave={saveWorkflow}
      >
        <div className="space-y-3">
          <p className="text-xs text-zinc-500">
            仅提供适用于长 PRD 文档的变换策略；HyDE / Step-Back 不适用于长文档场景，故不提供。
          </p>
          <StrategyCardGroup
            options={WORKFLOW_TRANSFORM_OPTIONS}
            value={workflowDraft.query_transform_strategy}
            onChange={(v) =>
              updateWorkflow(
                "query_transform_strategy",
                v as RagWorkflowConfig["query_transform_strategy"],
              )
            }
          />
          {workflowDraft.query_transform_strategy === "multi_query" ? (
            <label className="mt-4 block">
              <span className="text-xs text-zinc-500">
                改写数量（multi_query_count）：{workflowDraft.multi_query_count}
              </span>
              <input
                className="mt-2 w-full accent-zinc-950"
                max={8}
                min={2}
                type="range"
                value={workflowDraft.multi_query_count}
                onChange={(event) =>
                  updateWorkflow(
                    "multi_query_count",
                    Number(event.target.value),
                  )
                }
              />
            </label>
          ) : null}
        </div>
      </SettingsCard>
    </div>
  );
}

// Workflow 调优：Critic 评审 + 规格精炼 + 回边返工（从 Agent 表单迁出，agent namespace 部分保存）
const WORKFLOW_AGENT_KEYS = [
  "critic_provider",
  "critic_model",
  "critic_base_url",
  "critic_api_key",
  "critic_temperature",
  "critic_max_tokens",
  "spec_refine_enabled",
  "spec_refine_max_iter",
  "spec_refine_concurrency",
  "spec_refine_pass_score",
  "workflow_rework_enabled",
  "workflow_rework_max_passes",
] as const;

function WorkflowCriticForm({
  busy,
  agentConfig,
  onSaved,
  onSaveAgentPartial,
}: {
  busy: boolean;
  agentConfig: AgentConfig;
  onSaved: () => void;
  onSaveAgentPartial: (partial: Partial<AgentConfig>) => Promise<boolean>;
}) {
  // null 归一化：critic_* 可选键 GET 可能返回 null（照抄 normalizeIntentConfig 先例）
  const [draft, setDraft] = useState(() => ({
    critic_provider: agentConfig.critic_provider ?? null,
    critic_model: agentConfig.critic_model ?? null,
    critic_base_url: agentConfig.critic_base_url ?? null,
    critic_api_key: agentConfig.critic_api_key ?? null,
    critic_temperature: agentConfig.critic_temperature ?? 0.1,
    critic_max_tokens: agentConfig.critic_max_tokens ?? 1500,
    spec_refine_enabled: agentConfig.spec_refine_enabled,
    spec_refine_max_iter: agentConfig.spec_refine_max_iter,
    spec_refine_concurrency: agentConfig.spec_refine_concurrency,
    spec_refine_pass_score: agentConfig.spec_refine_pass_score,
    workflow_rework_enabled: agentConfig.workflow_rework_enabled,
    workflow_rework_max_passes: agentConfig.workflow_rework_max_passes,
  }));

  const update = <K extends keyof typeof draft>(key: K, value: (typeof draft)[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
  };

  async function save() {
    // 只提交本页渲染的键：绝不能把整份 AgentConfig PUT 回去（会覆盖 Agent 页刚保存的配置）
    const ok = await onSaveAgentPartial(
      Object.fromEntries(WORKFLOW_AGENT_KEYS.map((k) => [k, draft[k]])) as Partial<AgentConfig>,
    );
    if (ok) onSaved();
  }

  return (
    <div className="max-w-3xl space-y-6">
      <ScopeBadge scope="workflow" />
      <SettingsCard
        busy={busy}
        saveLabel="保存 Critic 与精炼设置"
        title="Critic 评审与规格精炼"
        onSave={save}
      >
        <div className="space-y-5">
          <div>
            <p className="text-sm font-semibold text-zinc-700">Critic 模型</p>
            <p className="text-xs text-zinc-400">独立评审模型，留空复用 generator</p>
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              <label className="block">
                <span className="text-xs text-zinc-500">Provider</span>
                <select
                  className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                  value={draft.critic_provider ?? ""}
                  onChange={(event) =>
                    update(
                      "critic_provider",
                      (event.target.value || null) as AgentConfig["critic_provider"],
                    )
                  }
                >
                  <option value="">（复用 generator）</option>
                  <option value="openai">openai</option>
                  <option value="anthropic">anthropic</option>
                </select>
              </label>
              <label className="block">
                <span className="text-xs text-zinc-500">Model</span>
                <input
                  className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                  value={draft.critic_model ?? ""}
                  onChange={(event) => update("critic_model", event.target.value || null)}
                />
              </label>
              <label className="block md:col-span-2">
                <span className="text-xs text-zinc-500">Base URL</span>
                <input
                  className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                  value={draft.critic_base_url ?? ""}
                  onChange={(event) => update("critic_base_url", event.target.value || null)}
                />
              </label>
              <label className="block md:col-span-2">
                <span className="text-xs text-zinc-500">API Key</span>
                <input
                  className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                  type="password"
                  value={draft.critic_api_key ?? ""}
                  onChange={(event) => update("critic_api_key", event.target.value || null)}
                />
              </label>
              <label className="block">
                <span className="text-xs text-zinc-500">Temperature</span>
                <input
                  className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                  max={2}
                  min={0}
                  step={0.1}
                  type="number"
                  value={draft.critic_temperature}
                  onChange={(event) => update("critic_temperature", Number(event.target.value))}
                />
              </label>
              <label className="block">
                <span className="text-xs text-zinc-500">Max Tokens</span>
                <input
                  className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                  min={1}
                  type="number"
                  value={draft.critic_max_tokens}
                  onChange={(event) => update("critic_max_tokens", Number(event.target.value))}
                />
              </label>
            </div>
          </div>

          <div className="border-t border-zinc-200 pt-4">
            <p className="text-sm font-semibold text-zinc-700">规格精炼（Spec Refine）</p>
            <div className="mt-3 grid gap-4 md:grid-cols-2">
              <label className="block">
                <span className="text-xs text-zinc-500">启用</span>
                <input
                  className="mt-2 h-4 w-4 accent-zinc-950"
                  type="checkbox"
                  checked={draft.spec_refine_enabled}
                  onChange={(event) => update("spec_refine_enabled", event.target.checked)}
                />
              </label>
              <label className="block">
                <span className="text-xs text-zinc-500">最大迭代</span>
                <input
                  className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                  max={10}
                  min={0}
                  type="number"
                  value={draft.spec_refine_max_iter}
                  onChange={(event) =>
                    update("spec_refine_max_iter", Number(event.target.value))
                  }
                />
              </label>
              <label className="block">
                <span className="text-xs text-zinc-500">Spec 并发度（1-10）</span>
                <input
                  className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                  max={10}
                  min={1}
                  type="number"
                  value={draft.spec_refine_concurrency}
                  onChange={(event) =>
                    update(
                      "spec_refine_concurrency",
                      Math.min(10, Math.max(1, Number(event.target.value))),
                    )
                  }
                />
              </label>
              <label className="block">
                <span className="text-xs text-zinc-500">Spec PASS 分数（满分 12）</span>
                <input
                  className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                  max={12}
                  min={0}
                  type="number"
                  value={draft.spec_refine_pass_score}
                  onChange={(event) =>
                    update("spec_refine_pass_score", Number(event.target.value))
                  }
                />
              </label>
            </div>
          </div>

          <div className="border-t border-zinc-200 pt-4">
            <p className="text-sm font-semibold text-zinc-700">回边返工（Rework）</p>
            <div className="mt-3 grid gap-4 md:grid-cols-2">
              <label className="block">
                <span className="text-xs text-zinc-500">启用</span>
                <input
                  className="mt-2 h-4 w-4 accent-zinc-950"
                  type="checkbox"
                  checked={draft.workflow_rework_enabled}
                  onChange={(event) =>
                    update("workflow_rework_enabled", event.target.checked)
                  }
                />
              </label>
              <label className="block">
                <span className="text-xs text-zinc-500">回边上限</span>
                <input
                  className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                  max={5}
                  min={0}
                  type="number"
                  value={draft.workflow_rework_max_passes}
                  onChange={(event) =>
                    update("workflow_rework_max_passes", Number(event.target.value))
                  }
                />
              </label>
            </div>
          </div>
        </div>
      </SettingsCard>
    </div>
  );
}

const INTENT_ENGINE_OPTIONS: CardOption[] = [
  {
    value: "builtin_llm",
    label: "内置 LLM",
    description: "复用当前 Agent 模型判别，无需额外配置（默认）",
  },
  {
    value: "rule",
    label: "规则引擎",
    description: "关键词快速分流，零成本、精度有限",
  },
  {
    value: "typesafe",
    label: "TypeSafe 外部引擎",
    description: "独立决策服务（System One 分类），返回意图与置信度",
  },
];

const ENGINE_LABELS: Record<string, string> = {
  builtin_llm: "内置 LLM",
  rule: "规则",
  typesafe: "TypeSafe",
};

type PipelineStage = {
  id: string;
  no: string;
  label: string;
  summary: string;
  muted?: boolean;
  dirty?: boolean;
  anchor?: string; // 页内滚动目标元素 id（多节点指向同一卡时与 id 不同）
  external?: { section: SettingsSection; anchor?: string }; // 出页跳转（③④ → RAG）
};

function PipelineOverviewRail({
  onGoToSection,
  stages,
}: {
  onGoToSection: (next: SettingsSection, anchor?: string) => void;
  stages: PipelineStage[];
}) {
  const onNodeClick = (stage: PipelineStage) => {
    if (stage.external) {
      onGoToSection(stage.external.section, stage.external.anchor);
      return;
    }
    revealAnchor(stage.anchor ?? stage.id);
  };
  return (
    <div
      className="mb-6 rounded-xl border border-zinc-200 bg-zinc-50 p-4"
      data-testid="pipeline-overview"
    >
      <div className="mb-1 flex items-center justify-between">
        <p className="text-sm font-semibold text-zinc-900">管道总览</p>
        {stages.some((s) => s.dirty) ? (
          <span className="flex items-center gap-1 text-xs text-zinc-500">
            <span className="inline-block h-1 w-1 rounded-full bg-rose-500" />
            有未保存更改
          </span>
        ) : null}
      </div>
      <p className="mb-3 text-xs text-zinc-500">
        Langchain 聊天管道——消息依次流经以下阶段，点击任一阶段跳转到对应配置（③④ 在「通用 ·
        RAG」页）。
      </p>
      <ol className="flex list-none flex-col gap-2 md:flex-row md:items-center">
        {stages.map((stage, i) => (
          <li key={stage.no} className="flex items-center gap-2 md:contents">
            <button
              type="button"
              aria-label={`${stage.label}，当前 ${stage.summary}${
                stage.dirty ? "，未保存更改" : ""
              }，${stage.external ? "跳转到通用 · RAG 配置" : "点击跳转"}`}
              onClick={() => onNodeClick(stage)}
              className={`relative flex min-w-[92px] flex-1 flex-col rounded-lg border px-3 py-2 text-left transition hover:border-zinc-400 ${
                stage.muted
                  ? "border-zinc-200 bg-white/60"
                  : "border-zinc-300 bg-white"
              }`}
            >
              <span className="flex items-center gap-1.5">
                <span
                  className={`font-mono text-xs ${
                    stage.muted ? "text-zinc-300" : "text-zinc-950"
                  }`}
                >
                  {stage.no}
                </span>
                <span className="text-xs font-medium text-zinc-700">
                  {stage.label}
                </span>
                {stage.external ? (
                  <ArrowUpRight aria-hidden className="ml-auto h-3 w-3 text-zinc-400" size={11} />
                ) : null}
                {stage.dirty ? (
                  <span
                    className={`inline-block h-1 w-1 rounded-full bg-rose-500 ${
                      stage.external ? "" : "absolute right-1.5 top-1.5"
                    }`}
                  />
                ) : null}
              </span>
              <span
                className={`mt-0.5 truncate text-xs ${
                  stage.muted ? "text-zinc-400" : "text-zinc-500"
                }`}
              >
                {stage.summary}
              </span>
            </button>
            {i < stages.length - 1 ? (
              <span
                aria-hidden
                className="hidden text-zinc-300 md:inline"
              >
                →
              </span>
            ) : null}
          </li>
        ))}
      </ol>
    </div>
  );
}

function OrchestrationPage({
  busy,
  agentConfig,
  ragConfig,
  ragChatConfig,
  onGoToAgent,
  onGoToSection,
  onSaved,
  onSaveOrchRagChat,
  onSaveOrchAgent,
}: {
  busy: boolean;
  agentConfig: AgentConfig;
  ragConfig: RagConfig;
  ragChatConfig: RagChatConfig;
  onGoToAgent: () => void;
  onGoToSection: (next: SettingsSection, anchor?: string) => void;
  onSaved: () => void;
  onSaveOrchRagChat: (partial: Partial<RagChatConfig>) => Promise<boolean>;
  onSaveOrchAgent: (partial: Partial<AgentConfig>) => Promise<boolean>;
}) {
  const locked = (agentConfig.chatbot_backend ?? "langchain") === "agent_sdk";

  // GET /api/settings 对未保存的可选键返回 null（api_key/base_url），统一归一为 ""；
  // draft 初始化与脏检测共用同一归一化，避免新装环境出现假"未保存"标记
  const normalizeIntentConfig = (c: RagChatConfig): RagChatConfig => ({
    ...c,
    chat_typesafe_api_key: c.chat_typesafe_api_key ?? "",
    chat_typesafe_base_url: c.chat_typesafe_base_url ?? "",
  });
  const intentBaseline = normalizeIntentConfig(ragChatConfig);
  const [intentDraft, setIntentDraft] = useState(intentBaseline);
  const [transformDraft, setTransformDraft] = useState(ragChatConfig);
  const [memoryDraft, setMemoryDraft] = useState({
    memory_compact_threshold: agentConfig.memory_compact_threshold,
    memory_recent_keep: agentConfig.memory_recent_keep,
    context_char_budget: agentConfig.context_char_budget,
  });
  const [intentError, setIntentError] = useState("");
  const [testMessage, setTestMessage] = useState("你好");
  const [testResult, setTestResult] = useState<IntentTestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [showKey, setShowKey] = useState(false);

  const updateIntent = <K extends keyof RagChatConfig>(
    key: K,
    value: RagChatConfig[K],
  ) => setIntentDraft((c) => ({ ...c, [key]: value }));
  const updateTransform = <K extends keyof RagChatConfig>(
    key: K,
    value: RagChatConfig[K],
  ) => setTransformDraft((c) => ({ ...c, [key]: value }));

  const typesafeSelected =
    intentDraft.intent_engine === "typesafe" &&
    intentDraft.intent_routing_mode !== "off";

  async function saveIntent() {
    if (
      intentDraft.intent_engine === "typesafe" &&
      intentDraft.intent_routing_mode !== "off" &&
      !intentDraft.chat_typesafe_api_key.trim()
    ) {
      setIntentError("使用 TypeSafe 引擎需要填写 API Key");
      return;
    }
    setIntentError("");
    const ok = await onSaveOrchRagChat({
      intent_routing_mode: intentDraft.intent_routing_mode,
      intent_engine: intentDraft.intent_engine,
      // 留空 = 不发送该键（merge 语义下保持已存值不变）
      chat_typesafe_api_key: intentDraft.chat_typesafe_api_key || undefined,
      chat_typesafe_base_url: intentDraft.chat_typesafe_base_url || undefined,
      chat_typesafe_timeout_ms: intentDraft.chat_typesafe_timeout_ms,
      chat_typesafe_confidence_threshold:
        intentDraft.chat_typesafe_confidence_threshold,
      chat_typesafe_low_confidence_fallback:
        intentDraft.chat_typesafe_low_confidence_fallback,
    });
    if (ok) onSaved();
  }

  async function saveTransform() {
    const ok = await onSaveOrchRagChat({
      query_transform_strategy: transformDraft.query_transform_strategy,
      multi_query_count: transformDraft.multi_query_count,
      hyde_fallback_threshold: transformDraft.hyde_fallback_threshold,
      condense_enabled: transformDraft.condense_enabled,
    });
    if (ok) onSaved();
  }

  async function saveMemory() {
    const ok = await onSaveOrchAgent(memoryDraft);
    if (ok) onSaved();
  }

  async function runIntentTest() {
    setTesting(true);
    setTestResult(null);
    try {
      const result = await testIntentDecision(testMessage, {
        engine: intentDraft.intent_engine,
        routing_mode: intentDraft.intent_routing_mode,
      });
      setTestResult(result);
    } catch (err) {
      setTestResult({
        intent: "error",
        reason: err instanceof Error ? err.message : "测试失败",
        engine: intentDraft.intent_engine,
        confidence: null,
        fallback: false,
        latency_ms: 0,
      });
    } finally {
      setTesting(false);
    }
  }

  const transformSummary =
    transformDraft.query_transform_strategy === "none"
      ? "直查"
      : transformDraft.query_transform_strategy;
  const stages: PipelineStage[] = [
    {
      id: "stage-intent",
      no: "01",
      label: "意图路由",
      summary:
        intentDraft.intent_routing_mode === "off"
          ? "关闭"
          : `${intentDraft.intent_routing_mode} · ${
              ENGINE_LABELS[intentDraft.intent_engine] ??
              intentDraft.intent_engine
            }`,
      muted: intentDraft.intent_routing_mode === "off",
      dirty: JSON.stringify(intentDraft) !== JSON.stringify(intentBaseline),
    },
    {
      id: "stage-transform",
      no: "02",
      label: "检索前变换",
      summary: transformSummary,
      muted: transformDraft.query_transform_strategy === "none",
      dirty:
        JSON.stringify(transformDraft) !== JSON.stringify(ragChatConfig),
    },
    {
      id: "stage-retrieval",
      no: "03",
      label: "检索",
      summary: `${ragConfig.retrieval_method}${
        ragConfig.retrieval_method === "hybrid"
          ? `·${ragConfig.hybrid_vector_weight}`
          : ""
      }`,
      // ③④ 编辑点已外迁到 RAG 页（共享配置单一编辑点），节点点击出页跳转
      external: { section: "rag", anchor: "rag-retrieval" },
    },
    {
      id: "stage-rerank",
      no: "04",
      label: "重排",
      summary: ragConfig.rerank_enabled
        ? `${ragConfig.rerank_type}·top${ragConfig.rerank_top_n}`
        : "关闭",
      muted: !ragConfig.rerank_enabled,
      external: { section: "rag", anchor: "rag-rerank" },
    },
    {
      id: "stage-memory",
      no: "05",
      label: "记忆 / Facts",
      summary: `压缩 ${memoryDraft.memory_compact_threshold} · 保留 ${memoryDraft.memory_recent_keep}`,
      dirty: JSON.stringify(memoryDraft) !== JSON.stringify({
        memory_compact_threshold: agentConfig.memory_compact_threshold,
        memory_recent_keep: agentConfig.memory_recent_keep,
        context_char_budget: agentConfig.context_char_budget,
      }),
    },
    {
      id: "stage-budget",
      no: "06",
      anchor: "stage-memory", // 05/06 同一张卡
      label: "Prompt 预算",
      summary: `${memoryDraft.context_char_budget} 字符`,
    },
  ];

  return (
    <div className="max-w-3xl">
      <ScopeBadge scope="chat" />
      {locked ? (
        <div
          role="note"
          className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800"
          data-testid="orchestration-locked-banner"
        >
          <p className="font-semibold">编排仅适用于 Langchain 聊天管道</p>
          <p className="mt-1 text-xs">
            当前 Chatbot 引擎为 Claude Agent SDK，此页配置暂不生效，已保存的配置会被完整保留。
          </p>
          <button
            className="mt-2 text-xs font-medium underline"
            type="button"
            onClick={onGoToAgent}
          >
            前往 Agent 设置 →
          </button>
        </div>
      ) : null}

      <fieldset
        aria-disabled={locked}
        className={`space-y-6 transition-opacity duration-200 ease-standard ${
          locked ? "opacity-50" : "opacity-100"
        }`}
        disabled={locked}
      >
        <PipelineOverviewRail onGoToSection={onGoToSection} stages={stages} />

        {/* 01 意图路由 */}
        <SettingsCard
          busy={busy}
          saveLabel="保存意图路由"
          title="01 · 意图路由（Intent Routing）"
          onSave={saveIntent}
        >
          <div className="space-y-6" id="stage-intent" data-testid="stage-intent">
            <div>
              <p className="mb-3 text-xs text-zinc-500">
                决定是否在检索前对用户消息分流。Adaptive 模式会在「深度检索」时自动套用第
                02 层的查询变换。
              </p>
              <StrategyCardGroup
                options={ROUTING_OPTIONS}
                value={intentDraft.intent_routing_mode}
                onChange={(v) =>
                  updateIntent(
                    "intent_routing_mode",
                    v as RagChatConfig["intent_routing_mode"],
                  )
                }
              />
            </div>

            <div
              className={`border-t border-zinc-200 pt-4 transition-opacity duration-200 ease-standard ${
                intentDraft.intent_routing_mode === "off" ? "opacity-50" : ""
              }`}
            >
              <div className="mb-2 text-sm font-semibold text-zinc-900">
                路由引擎
              </div>
              {intentDraft.intent_routing_mode === "off" ? (
                <p className="mb-3 animate-fade-in text-xs text-zinc-400">
                  路由已关闭，无需选择引擎。
                </p>
              ) : null}
              <fieldset disabled={intentDraft.intent_routing_mode === "off"}>
                <StrategyCardGroup
                  options={INTENT_ENGINE_OPTIONS}
                  value={intentDraft.intent_engine}
                  onChange={(v) =>
                    updateIntent("intent_engine", v as RagChatConfig["intent_engine"])
                  }
                />
              </fieldset>
            </div>

            {/* 常驻挂载 + grid-rows 0fr↔1fr 展开动画（无需测量内容高度）；
                inert 把收起态移出 tab 序与可访问性树 */}
            <div
              className={`grid transition-[grid-template-rows] duration-200 ease-standard ${
                typesafeSelected ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
              }`}
            >
              <div
                className={`min-h-0 overflow-hidden transition-opacity duration-200 ease-standard ${
                  typesafeSelected ? "opacity-100" : "opacity-0"
                }`}
                data-testid="typesafe-panel-clip"
                inert={!typesafeSelected}
              >
              <div
                className="rounded-lg border-l-2 border-zinc-300 bg-zinc-50 py-4 pl-4 pr-3"
                data-testid="typesafe-panel"
              >
                <div className="mb-3 text-xs font-semibold text-zinc-600">
                  TypeSafe 引擎配置
                </div>
                <div className="space-y-4">
                  <label className="block">
                    <span className="text-xs text-zinc-500">API Key</span>
                    <span className="mt-1 flex">
                      <input
                        className={`w-full rounded-l-md border px-2 py-2 text-sm ${
                          intentError
                            ? "border-rose-300"
                            : "border-zinc-200"
                        }`}
                        type={showKey ? "text" : "password"}
                        data-testid="typesafe-api-key"
                        placeholder="ts-..."
                        value={intentDraft.chat_typesafe_api_key}
                        onChange={(event) =>
                          updateIntent("chat_typesafe_api_key", event.target.value)
                        }
                      />
                      <button
                        aria-label={showKey ? "隐藏 API Key" : "显示 API Key"}
                        aria-pressed={showKey}
                        className="rounded-r-md border border-l-0 border-zinc-200 bg-white px-2 text-zinc-500 hover:text-zinc-800"
                        type="button"
                        onClick={() => setShowKey((v) => !v)}
                      >
                        {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
                      </button>
                    </span>
                    {intentError ? (
                      <span className="mt-1 block text-xs text-rose-600" data-testid="typesafe-key-error">
                        {intentError}
                      </span>
                    ) : null}
                  </label>
                  <label className="block">
                    <span className="text-xs text-zinc-500">
                      Base URL（留空使用 TypeSafe 默认地址）
                    </span>
                    <input
                      className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                      placeholder="https://api.typesafe.ai"
                      value={intentDraft.chat_typesafe_base_url}
                      onChange={(event) =>
                        updateIntent("chat_typesafe_base_url", event.target.value)
                      }
                    />
                  </label>
                  <div className="grid gap-4 md:grid-cols-2">
                    <label className="block">
                      <span className="text-xs text-zinc-500">超时（ms）</span>
                      <input
                        className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                        type="number"
                        min={100}
                        max={30000}
                        value={intentDraft.chat_typesafe_timeout_ms}
                        onChange={(event) =>
                          updateIntent(
                            "chat_typesafe_timeout_ms",
                            Number(event.target.value),
                          )
                        }
                      />
                    </label>
                    <div>
                      <label className="flex items-center justify-between">
                        <span className="text-xs text-zinc-500">
                          置信度阈值（低于此值视为低置信）
                        </span>
                        <input
                          aria-label="置信度阈值"
                          className="w-16 rounded-md border border-zinc-200 px-2 py-1 text-sm"
                          max={1}
                          min={0}
          step={0.05}
                          type="number"
                          value={intentDraft.chat_typesafe_confidence_threshold}
                          onChange={(event) =>
                            updateIntent(
                              "chat_typesafe_confidence_threshold",
                              Number(event.target.value),
                            )
                          }
                        />
                      </label>
                      <input
                        aria-label="置信度阈值滑块"
                        className="mt-2 w-full accent-zinc-950"
                        max={1}
                        min={0}
                        step={0.05}
                        type="range"
                        value={intentDraft.chat_typesafe_confidence_threshold}
                        onChange={(event) =>
                          updateIntent(
                            "chat_typesafe_confidence_threshold",
                            Number(event.target.value),
                          )
                        }
                      />
                      <p className="flex justify-between text-xs text-zinc-400">
                        <span>0 宽松</span>
                        <span>1 严格</span>
                      </p>
                    </div>
                  </div>
                  <label className="flex items-start gap-2">
                    <input
                      checked={intentDraft.chat_typesafe_low_confidence_fallback}
                      className="mt-0.5"
                      type="checkbox"
                      onChange={(event) =>
                        updateIntent(
                          "chat_typesafe_low_confidence_fallback",
                          event.target.checked,
                        )
                      }
                    />
                    <span className="text-xs text-zinc-600">
                      低置信自动回退：置信度低于阈值时，回退到内置 LLM
                      引擎重新判别（推荐）。关闭后低置信结果将被直接采用。
                    </span>
                  </label>
                </div>
              </div>
              </div>
            </div>

            <div className="border-t border-zinc-200 pt-4">
              <div className="mb-2 text-sm font-semibold text-zinc-900">
                发送测试消息
              </div>
              <p className="mb-2 text-xs text-zinc-500">
                用当前草稿的路由模式与引擎试判一条消息（TypeSafe 引擎的 Key
                使用服务端已保存值）。
              </p>
              <div className="flex gap-2">
                <input
                  className="flex-1 rounded-md border border-zinc-200 px-2 py-2 text-sm"
                  data-testid="intent-test-input"
                  value={testMessage}
                  onChange={(event) => setTestMessage(event.target.value)}
                />
                <button
                  className="flex items-center gap-2 rounded-md bg-zinc-950 px-3 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-40"
                  disabled={testing || !testMessage.trim()}
                  type="button"
                  onClick={() => void runIntentTest()}
                >
                  {testing ? <Loader2 size={14} className="animate-spin" /> : null}
                  测试
                </button>
              </div>
              {testResult ? (
                <div
                  className="mt-3 rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs text-zinc-600"
                  data-testid="intent-test-result"
                >
                  <span className="font-mono text-zinc-900">
                    {testResult.intent}
                  </span>
                  <span className="mx-2">·</span>
                  <span>
                    引擎 {ENGINE_LABELS[testResult.engine] ?? testResult.engine}
                  </span>
                  <span className="mx-2">·</span>
                  <span>
                    置信度{" "}
                    {testResult.confidence != null
                      ? testResult.confidence.toFixed(2)
                      : "—"}
                  </span>
                  <span className="mx-2">·</span>
                  <span>{testResult.latency_ms}ms</span>
                  {testResult.fallback ? (
                    <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-amber-700">
                      已降级回退
                    </span>
                  ) : null}
                  <p className="mt-1 text-zinc-400">{testResult.reason}</p>
                </div>
              ) : null}
            </div>
          </div>
        </SettingsCard>

        {/* 02 检索前变换 */}
        <SettingsCard
          busy={busy}
          saveLabel="保存检索前变换"
          title="02 · 检索前变换（Query Transform）"
          onSave={saveTransform}
        >
          <div className="space-y-4" id="stage-transform" data-testid="stage-transform">
            {intentDraft.intent_routing_mode === "adaptive" ? (
              <div className="rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-600">
                Adaptive 路由命中「深度检索」时将自动套用此处策略。
              </div>
            ) : null}
            <StrategyCardGroup
              options={CHAT_TRANSFORM_OPTIONS}
              value={transformDraft.query_transform_strategy}
              onChange={(v) =>
                updateTransform(
                  "query_transform_strategy",
                  v as RagChatConfig["query_transform_strategy"],
                )
              }
            />
            {transformDraft.query_transform_strategy === "multi_query" ? (
              <label className="block">
                <span className="text-xs text-zinc-500">
                  改写数量（multi_query_count）：{transformDraft.multi_query_count}
                </span>
                <input
                  className="mt-2 w-full accent-zinc-950"
                  max={8}
                  min={2}
                  type="range"
                  value={transformDraft.multi_query_count}
                  onChange={(event) =>
                    updateTransform(
                      "multi_query_count",
                      Number(event.target.value),
                    )
                  }
                />
              </label>
            ) : null}
            <div className="border-t border-zinc-200 pt-4">
              <label className="flex items-start gap-2">
                <input
                  checked={transformDraft.condense_enabled}
                  className="mt-0.5"
                  type="checkbox"
                  onChange={(event) =>
                    updateTransform("condense_enabled", event.target.checked)
                  }
                />
                <span className="text-xs text-zinc-600">
                  Condense 指代消解：检索前用 LLM 判断是否需要结合对话历史改写问题，可与任意变换策略组合（多轮
                  recall +0.24，单轮零影响）。
                </span>
              </label>
            </div>
          </div>
        </SettingsCard>

        {/* 03 检索 · 04 重排 已外迁至「通用 · RAG」（共享配置单一编辑点） */}
        <div
          className="group rounded-xl border border-dashed border-zinc-300 bg-zinc-50/60 p-4 transition-colors duration-120 ease-standard hover:border-zinc-400"
          data-testid="moved-to-rag-card"
        >
          <div className="flex items-center gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-zinc-200 bg-white">
              <ArrowUpRight size={16} className="text-zinc-500" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-zinc-900">
                03 检索 · 04 重排 已移至「通用 · RAG」
              </p>
              <p className="mt-0.5 text-xs text-zinc-500">
                这两层与 chunk / embedding 共享同一份 RAG 配置，已集中到 RAG 页统一管理。
              </p>
            </div>
            <button
              type="button"
              onClick={() => onGoToSection("rag", "rag-retrieval")}
              className="flex shrink-0 items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-700 transition-colors duration-120 ease-standard hover:border-zinc-400 hover:text-zinc-950"
            >
              前往 RAG 配置
              <ArrowRight
                size={14}
                className="transition-transform duration-120 ease-standard group-hover:translate-x-0.5"
              />
            </button>
          </div>
        </div>

        {/* 05/06 记忆与 Prompt 预算 */}
        <SettingsCard
          busy={busy}
          saveLabel="保存记忆与预算"
          title="05 · 记忆与上下文预算（Memory / Prompt Budget）"
          onSave={saveMemory}
        >
          <div className="grid gap-4 md:grid-cols-3" id="stage-memory" data-testid="stage-memory">
            <label className="block">
              <span className="text-xs text-zinc-500">
                Memory 压缩阈值（消息数）
              </span>
              <input
                className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                type="number"
                min={4}
                value={memoryDraft.memory_compact_threshold}
                onChange={(event) =>
                  setMemoryDraft((c) => ({
                    ...c,
                    memory_compact_threshold: Number(event.target.value),
                  }))
                }
              />
            </label>
            <label className="block">
              <span className="text-xs text-zinc-500">Memory 近期保留条数</span>
              <input
                className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                type="number"
                min={1}
                value={memoryDraft.memory_recent_keep}
                onChange={(event) =>
                  setMemoryDraft((c) => ({
                    ...c,
                    memory_recent_keep: Number(event.target.value),
                  }))
                }
              />
            </label>
            <label className="block">
              <span className="text-xs text-zinc-500">Context 字符预算</span>
              <input
                className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                type="number"
                min={1000}
                value={memoryDraft.context_char_budget}
                onChange={(event) =>
                  setMemoryDraft((c) => ({
                    ...c,
                    context_char_budget: Number(event.target.value),
                  }))
                }
              />
            </label>
          </div>
          <p className="mt-3 text-xs text-zinc-400">
            会话 Facts 的抽取开关当前由环境变量控制（PORTO_FACTS_ENABLED），暂不在此配置。
          </p>
        </SettingsCard>
      </fieldset>
    </div>
  );
}

function SettingsCard({
  busy,
  children,
  onSave,
  saveLabel = "Save",
  title,
}: {
  busy: boolean;
  children: React.ReactNode;
  onSave: () => Promise<void>;
  saveLabel?: string;
  title: string;
}) {
  return (
    <div className="max-w-3xl">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold">{title}</h2>
        <button
          className="flex items-center gap-2 rounded-lg bg-zinc-950 px-4 py-2 text-sm font-medium text-white transition-colors duration-120 ease-standard hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-950 disabled:opacity-40"
          disabled={busy}
          onClick={() => void onSave()}
        >
          {busy ? <Loader2 size={15} className="animate-spin" /> : null}
          {saveLabel}
        </button>
      </div>
      <div className="rounded-xl border border-zinc-200 bg-white p-4">
        {children}
      </div>
    </div>
  );
}

function WorkflowPanel({
  busy,
  detail,
  draft,
  error,
  fileInputRef,
  onAdvance,
  onRun,
  onRerunStep,
  onSaveStep,
  onSaveSpec,
  onTextChange,
  projectName,
  selectedFile,
  setDraft,
  setProjectName,
  setSelectedFile,
  text,
  workflowId,
  agentMaxToolTurns,
}: {
  busy: boolean;
  detail: WorkflowDetail | null;
  draft: string;
  error: string;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onAdvance: () => void;
  onRun: () => void;
  onRerunStep: (step: WorkflowStepName) => Promise<void>;
  onSaveStep: (step: WorkflowStepName, output: Record<string, unknown>) => void;
  onSaveSpec: (name: string, body: string) => Promise<boolean>;
  onTextChange: (value: string) => void;
  projectName: string;
  selectedFile: File | null;
  setDraft: (value: string) => void;
  setProjectName: (value: string) => void;
  setSelectedFile: (value: File | null) => void;
  text: string;
  workflowId: string | null;
  agentMaxToolTurns: number;
}) {
  const curStep = detail?.current_step ?? null;
  const curIdx = curStep ? WORKFLOW_STEPS.indexOf(curStep) : -1;
  const showCheckpoint =
    !!detail &&
    detail.status === "awaiting_input" &&
    !!curStep &&
    CHECKPOINT_STEPS.includes(curStep);

  return (
    <div className="flex min-h-0 flex-1 flex-col p-4">
      {error ? (
        <div className="mb-3 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
          {error}
        </div>
      ) : null}

      {!workflowId && !detail ? (
        <>
          <div className="mb-3 grid gap-3 md:grid-cols-[minmax(0,1fr)_260px]">
            <label className="block">
              <span className="text-xs text-zinc-500">项目名称</span>
              <input
                className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm outline-none focus:border-zinc-400"
                placeholder="可选"
                value={projectName}
                onChange={(event) => setProjectName(event.target.value)}
              />
            </label>
            <label className="block">
              <span className="text-xs text-zinc-500">PRD 文件</span>
              <span className="mt-1 flex cursor-pointer items-center gap-2 rounded-md border border-zinc-200 px-3 py-2 text-sm hover:bg-zinc-50">
                <Upload size={15} />
                <span className="truncate">
                  {selectedFile?.name || "上传 PDF / Word / Markdown"}
                </span>
                <input
                  ref={fileInputRef}
                  className="hidden"
                  type="file"
                  accept=".pdf,.docx,.md,.txt"
                  onChange={(event) =>
                    setSelectedFile(event.target.files?.[0] ?? null)
                  }
                />
              </span>
            </label>
          </div>
          <textarea
            className="min-h-[300px] flex-1 resize-none rounded-xl border border-zinc-200 bg-zinc-50 p-4 text-sm leading-6 outline-none focus:border-zinc-400"
            placeholder="粘贴一句业务需求或完整 PRD 文本..."
            value={text}
            onChange={(event) => onTextChange(event.target.value)}
          />
          <p className="mt-2 truncate text-xs text-zinc-500">
            {selectedFile
              ? `将使用上传文件：${selectedFile.name}`
              : "未上传文件时，将使用文本框内容。"}
          </p>
        </>
      ) : null}

      {/* workflowId 已设置但首次轮询/加载尚未返回 detail —— 显示加载态，
          防止此时输入表单 + 运行按钮可用导致重复创建工作流。 */}
      {workflowId && !detail ? (
        <div className="my-6 flex items-center gap-2 text-sm text-zinc-500">
          <Loader2 className="animate-spin" size={16} />
          加载工作流…
        </div>
      ) : null}

      {detail ? (
        <>
          <WorkflowStepper curIdx={curIdx} status={detail.status} />

          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-zinc-500">
            <span className="rounded-md border border-zinc-200 bg-zinc-50 px-2 py-1">
              workflow: {detail.workflow_id.slice(0, 8)}
            </span>
            <span className="rounded-md border border-zinc-200 bg-zinc-50 px-2 py-1">
              status: {detail.status}
            </span>
            {detail.project_name ? (
              <span className="rounded-md border border-zinc-200 bg-zinc-50 px-2 py-1">
                {detail.project_name}
              </span>
            ) : null}
          </div>

          <StepRerunToolbar
            detail={detail}
            agentMaxToolTurns={agentMaxToolTurns}
            onRerunStep={onRerunStep}
          />

          {detail.status === "running" ? (
            <div className="my-6 flex items-center gap-2 text-sm text-zinc-500">
              <Loader2 className="animate-spin" size={16} />
              生成中…
            </div>
          ) : null}

          {detail.status === "failed" ? (
            <div className="my-4 rounded-md border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
              {detail.error || "步骤失败"}
              <button
                className="ml-2 underline"
                onClick={onAdvance}
                type="button"
              >
                重试
              </button>
            </div>
          ) : null}

          {showCheckpoint && curStep ? (
            <CheckpointEditor
              detail={detail}
              draft={draft}
              onAdvance={onAdvance}
              onSaveStep={onSaveStep}
              setDraft={setDraft}
              step={curStep}
            />
          ) : null}

          {detail.status === "completed" ? (
            <CompletedView detail={detail} onSaveSpec={onSaveSpec} />
          ) : null}

          {/* 未显式覆盖的状态（interrupted / created / 其他）：显示中性横幅 + 继续/重试按钮，
              使服务重启后的 interrupted 工作流也能被 resume。 */}
          {detail.status !== "running" &&
          detail.status !== "failed" &&
          detail.status !== "completed" &&
          !showCheckpoint ? (
            <div className="my-4 rounded-md border border-zinc-200 bg-zinc-50 p-3 text-sm text-zinc-700">
              工作流状态: {detail.status}
              <button
                className="ml-2 underline"
                onClick={onAdvance}
                type="button"
              >
                继续/重试
              </button>
            </div>
          ) : null}
        </>
      ) : null}

      <div className="mt-3 flex items-center justify-end gap-3">
        <button
          className="flex items-center gap-2 rounded-lg bg-zinc-950 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-40"
          disabled={
            busy ||
            (!!workflowId && !detail) ||
            (!text.trim() && !selectedFile)
          }
          onClick={onRun}
          type="button"
        >
          {busy ? <Loader2 size={16} className="animate-spin" /> : <Play size={16} />}
          {detail ? "重新拆解" : "运行拆解"}
        </button>
      </div>
    </div>
  );
}

/**
 * 截断 step 重跑工具栏。
 * - generate 步:any subsystem truncated 时显示「{n}/{total} 子系统超限」chip + 重跑按钮
 * - understand/identify 单步 truncated 时仅显示重跑按钮
 * - 三态:enabled(blue) / loading(gray + spinner) / at-cap disabled(gray,引导手编)
 *
 * 后端 T7 的 rerun 把 cur ×1.5 cap 到 hard_cap(40),撞顶 → 409,所以按钮这里也按
 * curMax>=hard_cap 预禁用,避免无谓请求。turn 变化只放 tooltip,不挤进按钮文本。
 */
const RERUN_STEPS: WorkflowStepName[] = ["understand", "identify", "generate"];

function StepRerunToolbar({
  detail,
  agentMaxToolTurns,
  onRerunStep,
}: {
  detail: WorkflowDetail;
  agentMaxToolTurns: number;
  onRerunStep: (step: WorkflowStepName) => Promise<void>;
}) {
  const [rerunning, setRerunning] = useState<WorkflowStepName | null>(null);

  const truncatedSteps = RERUN_STEPS.filter(
    (step) => !!readStepToolMeta(detail.outputs[step])?.truncated,
  );

  const specResults = readSpecResults(detail);
  const allSpecNames = Object.keys(specResults);
  const truncSpecCount = allSpecNames.filter(
    (n) => !!specResults[n]?.tool_meta?.truncated,
  ).length;

  const curMax = agentMaxToolTurns;
  const newMax = Math.min(Math.ceil(curMax * 1.5), TOOL_TURN_HARD_CAP);
  const atCap = curMax >= TOOL_TURN_HARD_CAP;

  if (truncatedSteps.length === 0) return null;

  async function handleRerun(step: WorkflowStepName) {
    setRerunning(step);
    try {
      await onRerunStep(step);
    } finally {
      setRerunning(null);
    }
  }

  return (
    <div className="my-3 flex flex-wrap items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs">
      <span className="font-medium text-amber-900">工具调用截断</span>
      {truncatedSteps.map((step) => {
        const isRerunning = rerunning === step;
        const label = STEP_LABELS[step];
        // T10-A: generate 步是 spec 子图(Send fan-out),不在 _NODE_FNS 中,
        // rerun 会 KeyError → FAILED。按钮禁用,仅保留截断指示 chip。
        const isGenerate = step === "generate";
        const title = isGenerate
          ? "规格生成步为子图 fan-out,暂不支持整步重跑。请手动编辑产出或重新创建工作流。"
          : atCap
            ? `已达 turn 硬上限(${TOOL_TURN_HARD_CAP}),请检查 prompt 或手动编辑产出`
            : `${curMax}→${newMax} turn · 上限 ${TOOL_TURN_HARD_CAP}`;
        const buttonClass = isRerunning
          ? "cursor-not-allowed bg-gray-400 text-white"
          : atCap || isGenerate
            ? "cursor-not-allowed bg-gray-100 text-gray-500"
            : "bg-blue-600 text-white hover:bg-blue-700";
        return (
          <span className="flex items-center gap-2" key={step}>
            {isGenerate && allSpecNames.length > 0 ? (
              <span className="rounded-full border border-red-300 bg-red-50 px-2 py-0.5 text-red-700">
                {truncSpecCount}/{allSpecNames.length} 子系统超限
              </span>
            ) : null}
            <button
              className={`flex items-center gap-1 rounded-md border border-transparent px-2.5 py-1 text-xs font-medium ${buttonClass}`}
              disabled={isRerunning || atCap || isGenerate}
              onClick={() => void handleRerun(step)}
              title={title}
              type="button"
            >
              {isRerunning ? (
                <>
                  <Loader2 size={12} className="animate-spin" />
                  重跑中…
                </>
              ) : isGenerate ? (
                `重跑${label} · 不支持`
              ) : atCap ? (
                `重跑${label} · 已达上限`
              ) : (
                <>
                  <span aria-hidden>⟳</span>
                  重跑{label}
                </>
              )}
            </button>
          </span>
        );
      })}
    </div>
  );
}

function WorkflowStepper({
  curIdx,
  status,
}: {
  curIdx: number;
  status: WorkflowDetail["status"];
}) {
  // completed 时所有 step 标记完成
  const effectiveIdx = status === "completed" ? WORKFLOW_STEPS.length : curIdx;
  return (
    <ol className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50 p-3">
      {WORKFLOW_STEPS.map((step, idx) => {
        const done = idx < effectiveIdx;
        const current = idx === effectiveIdx && status !== "completed";
        const label = STEP_LABELS[step];
        const dotClass = done
          ? "bg-emerald-500 text-white"
          : current
            ? "bg-zinc-950 text-white"
            : "bg-zinc-200 text-zinc-500";
        return (
          <li key={step} className="flex items-center gap-2">
            <span
              className={`flex size-6 items-center justify-center rounded-full text-xs font-medium ${dotClass}`}
            >
              {done ? <CheckCircle2 size={14} /> : idx + 1}
            </span>
            <span
              className={`text-sm ${current ? "font-semibold text-zinc-900" : done ? "text-zinc-700" : "text-zinc-400"}`}
            >
              {label}
            </span>
            {idx < WORKFLOW_STEPS.length - 1 ? (
              <span className="mx-1 text-zinc-300">›</span>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

function CheckpointEditor({
  detail,
  draft,
  onAdvance,
  onSaveStep,
  setDraft,
  step,
}: {
  detail: WorkflowDetail;
  draft: string;
  onAdvance: () => void;
  onSaveStep: (step: WorkflowStepName, output: Record<string, unknown>) => void;
  setDraft: (value: string) => void;
  step: WorkflowStepName;
}) {
  if (step === "understand") {
    return (
      <MarkdownCheckpoint
        key="understand"
        draft={draft}
        onAdvance={onAdvance}
        onSave={() => onSaveStep("understand", { understanding: draft })}
        setDraft={setDraft}
        title="理解（understanding）"
      />
    );
  }
  if (step === "generate") {
    return (
      <MarkdownCheckpoint
        key="generate"
        draft={draft}
        onAdvance={onAdvance}
        onSave={() => onSaveStep("generate", { specs: parseSpecsDraft(draft) })}
        setDraft={setDraft}
        title="规格（specs，使用 ## 子系统名 分段）"
      />
    );
  }
  if (step === "identify") {
    return (
      <SubsystemCheckpoint
        detail={detail}
        key={`${detail.workflow_id}:${detail.outputs.identify?.produced_at ?? ""}`}
        onAdvance={onAdvance}
        onSaveStep={onSaveStep}
      />
    );
  }
  return null;
}

function MarkdownCheckpoint({
  draft,
  onAdvance,
  onSave,
  setDraft,
  title,
}: {
  draft: string;
  onAdvance: () => void;
  onSave: () => void;
  setDraft: (value: string) => void;
  title: string;
}) {
  // 默认预览(AI 产出先看),一个开关切到分栏编辑
  const [editing, setEditing] = useState(false);
  return (
    <div className="my-4 flex min-h-0 flex-1 flex-col rounded-xl border border-zinc-200 bg-white">
      <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        <button
          className={`rounded-md px-2 py-1 text-xs ${editing ? "text-zinc-600 hover:bg-zinc-100" : "bg-zinc-950 text-white"}`}
          onClick={() => setEditing((e) => !e)}
          type="button"
        >
          {editing ? "完成编辑" : "编辑"}
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-4">
        {editing ? (
          <SpecMdxEditor
            value={draft}
            onChange={setDraft}
            preview="live"
            className="min-h-0 flex-1"
          />
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <MarkdownView value={draft} />
          </div>
        )}
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-zinc-200 px-4 py-2">
        <button
          className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm text-zinc-700 hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-40"
          disabled={!draft.trim()}
          onClick={onSave}
          type="button"
        >
          保存修改
        </button>
        <button
          className="rounded-md bg-zinc-950 px-3 py-1.5 text-sm text-white hover:bg-zinc-800"
          onClick={onAdvance}
          type="button"
        >
          继续下一步
        </button>
      </div>
    </div>
  );
}

function SubsystemCheckpoint({
  detail,
  onAdvance,
  onSaveStep,
}: {
  detail: WorkflowDetail;
  onAdvance: () => void;
  onSaveStep: (step: WorkflowStepName, output: Record<string, unknown>) => void;
}) {
  const [items, setItems] = useState<Subsystem[]>(() => readSubsystems(detail));

  function update(idx: number, patch: Partial<Subsystem>) {
    setItems((current) =>
      current.map((item, i) => (i === idx ? { ...item, ...patch } : item)),
    );
  }
  function remove(idx: number) {
    setItems((current) => current.filter((_, i) => i !== idx));
  }
  function add() {
    setItems((current) => [
      ...current,
      { ...EMPTY_SUBSYSTEM, name: `Subsystem ${current.length + 1}` },
    ]);
  }
  function saveAll() {
    onSaveStep("identify", { subsystems: items });
  }

  return (
    <div className="my-4 flex flex-1 flex-col rounded-xl border border-zinc-200 bg-white">
      <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-2">
        <h3 className="text-sm font-semibold">子系统（subsystems）</h3>
        <button
          className="flex items-center gap-1 rounded-md border border-zinc-300 px-2 py-1 text-xs text-zinc-700 hover:bg-zinc-100"
          onClick={add}
          type="button"
        >
          <Plus size={13} />
          添加
        </button>
      </div>
      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {items.map((sub, idx) => (
          <div
            className="rounded-lg border border-zinc-200 bg-zinc-50 p-3"
            key={`${sub.name}-${idx}`}
          >
            <div className="mb-2 flex items-center gap-2">
              <input
                className="flex-1 rounded-md border border-zinc-200 bg-white px-2 py-1.5 text-sm font-medium outline-none focus:border-zinc-400"
                placeholder="子系统名称"
                value={sub.name}
                onChange={(event) => update(idx, { name: event.target.value })}
              />
              <select
                className="rounded-md border border-zinc-200 bg-white px-2 py-1.5 text-sm"
                value={sub.type}
                onChange={(event) =>
                  update(idx, {
                    type: event.target.value as Subsystem["type"],
                  })
                }
              >
                <option value="new">new</option>
                <option value="extend">extend</option>
                <option value="existing">existing</option>
              </select>
              <button
                className="rounded-md p-1.5 text-rose-500 hover:bg-rose-50"
                onClick={() => remove(idx)}
                title="删除子系统"
                type="button"
              >
                <Trash2 size={15} />
              </button>
            </div>
            <label className="block">
              <span className="text-xs text-zinc-500">职责（responsibility）</span>
              <textarea
                className="mt-1 min-h-[60px] w-full resize-y rounded-md border border-zinc-200 bg-white px-2 py-1.5 text-sm outline-none focus:border-zinc-400"
                value={sub.responsibility}
                onChange={(event) =>
                  update(idx, { responsibility: event.target.value })
                }
              />
            </label>
            <div className="mt-2 grid gap-2 md:grid-cols-3">
              <label className="block">
                <span className="text-xs text-zinc-500">
                  capabilities（逗号分隔）
                </span>
                <input
                  className="mt-1 w-full rounded-md border border-zinc-200 bg-white px-2 py-1.5 text-sm outline-none focus:border-zinc-400"
                  value={sub.capabilities.join(", ")}
                  onChange={(event) =>
                    update(idx, {
                      capabilities: splitCsv(event.target.value),
                    })
                  }
                />
              </label>
              <label className="block">
                <span className="text-xs text-zinc-500">
                  data_entities（逗号分隔）
                </span>
                <input
                  className="mt-1 w-full rounded-md border border-zinc-200 bg-white px-2 py-1.5 text-sm outline-none focus:border-zinc-400"
                  value={sub.data_entities.join(", ")}
                  onChange={(event) =>
                    update(idx, {
                      data_entities: splitCsv(event.target.value),
                    })
                  }
                />
              </label>
              <label className="block">
                <span className="text-xs text-zinc-500">
                  dependencies（逗号分隔）
                </span>
                <input
                  className="mt-1 w-full rounded-md border border-zinc-200 bg-white px-2 py-1.5 text-sm outline-none focus:border-zinc-400"
                  value={sub.dependencies.join(", ")}
                  onChange={(event) =>
                    update(idx, {
                      dependencies: splitCsv(event.target.value),
                    })
                  }
                />
              </label>
            </div>
          </div>
        ))}
        {items.length === 0 ? (
          <p className="text-sm text-zinc-400">
            还没有任何子系统，点击右上角「添加」开始。
          </p>
        ) : null}
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-zinc-200 px-4 py-2">
        <button
          className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm text-zinc-700 hover:bg-zinc-100"
          onClick={saveAll}
          type="button"
        >
          保存修改
        </button>
        <button
          className="rounded-md bg-zinc-950 px-3 py-1.5 text-sm text-white hover:bg-zinc-800"
          onClick={onAdvance}
          type="button"
        >
          继续下一步
        </button>
      </div>
    </div>
  );
}

function SpecActionButton({
  children,
  disabled,
  onClick,
  primary = false,
}: {
  children: React.ReactNode;
  disabled?: boolean;
  onClick: (e: React.MouseEvent) => void;
  primary?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`flex items-center gap-1 rounded px-2 py-1 text-xs ${
        primary
          ? "bg-zinc-950 text-white hover:bg-zinc-800"
          : "text-zinc-600 hover:bg-zinc-200"
      } disabled:opacity-40`}
    >
      {children}
    </button>
  );
}

function SpecCard({
  name,
  body,
  onSave,
  toolMeta,
}: {
  name: string;
  body: string;
  onSave: (name: string, body: string) => Promise<boolean>;
  toolMeta?: ToolMeta;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(body);
  const [saving, setSaving] = useState(false);
  const truncated = !!toolMeta?.truncated;

  function startEdit(e: React.MouseEvent) {
    e.stopPropagation();
    setDraft(body);
    setEditing(true);
    setOpen(true);
  }

  async function handleSave(e: React.MouseEvent) {
    e.stopPropagation();
    setSaving(true);
    try {
      const ok = await onSave(name, draft);
      if (ok) setEditing(false);
    } finally {
      setSaving(false);
    }
  }

  function handleCancel(e: React.MouseEvent) {
    e.stopPropagation();
    setEditing(false);
    setDraft(body);
  }

  function handleDownload(e: React.MouseEvent) {
    e.stopPropagation();
    triggerDownload(`${sanitizeFilename(name)}.md`, body);
  }

  return (
    <details
      className={`rounded-lg border bg-zinc-50 ${
        truncated
          ? "border-zinc-200 border-l-4 border-l-red-500"
          : "border-zinc-200"
      }`}
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2">
        <span className="truncate text-sm font-medium">{name}</span>
        <span className="flex shrink-0 items-center gap-1">
          {editing ? (
            <>
              <SpecActionButton disabled={saving} onClick={handleSave} primary>
                {saving ? <Loader2 size={13} className="animate-spin" /> : null}
                保存
              </SpecActionButton>
              <SpecActionButton disabled={saving} onClick={handleCancel}>
                取消
              </SpecActionButton>
            </>
          ) : (
            <>
              <SpecActionButton disabled={saving} onClick={handleDownload}>
                <Download size={13} />
                下载
              </SpecActionButton>
              <SpecActionButton disabled={saving} onClick={startEdit}>
                <Pencil size={13} />
                编辑
              </SpecActionButton>
            </>
          )}
        </span>
      </summary>
      {editing ? (
        <div className="px-3 pb-3">
          <SpecMdxEditor
            value={draft}
            onChange={setDraft}
            preview="live"
            height={400}
          />
        </div>
      ) : (
        <div className="max-h-[60vh] overflow-y-auto px-3 pb-3">
          <MarkdownView value={body} />
        </div>
      )}
      {truncated && toolMeta ? (
        <div className="mx-3 mb-3 mt-2 flex items-center gap-2 border-t border-dashed border-red-300 pt-2 text-xs text-red-700">
          <span>
            ⚠️ 工具超限 {toolMeta.tool_calls ?? "?"}/{toolMeta.max_turns ?? "?"}
          </span>
          <span
            className="cursor-help border-b border-dotted border-red-700"
            title={`工具调用达上限 ${toolMeta.tool_calls ?? "?"}/${toolMeta.turns ?? "?"} turn · max_turns=${toolMeta.max_turns ?? "?"}`}
          >
            ⓘ 详情
          </span>
        </div>
      ) : null}
    </details>
  );
}

function CompletedView({
  detail,
  onSaveSpec,
}: {
  detail: WorkflowDetail;
  onSaveSpec: (name: string, body: string) => Promise<boolean>;
}) {
  const projectName = detail.project_name;
  const understanding = detail.outputs.understand?.output.understanding;
  const subsystems = readSubsystems(detail);
  const specs = detail.outputs.generate?.output.specs as
    | Record<string, string>
    | undefined;
  const specResults = readSpecResults(detail);
  const [tab, setTab] = useState<"understand" | "subsystems" | "specs">(
    "understand",
  );

  return (
    <div className="my-4 flex flex-1 flex-col rounded-xl border border-zinc-200 bg-white">
      <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <CheckCircle2 size={15} className="text-emerald-500" />
          拆解完成
        </h3>
      </div>
      <div className="flex gap-1 border-b border-zinc-200 px-2 py-1">
        {(
          [
            ["understand", "理解"],
            ["subsystems", "子系统"],
            ["specs", "规格"],
          ] as const
        ).map(([key, label]) => (
          <button
            className={`rounded-md px-3 py-1.5 text-sm ${
              tab === key
                ? "bg-zinc-950 text-white"
                : "text-zinc-600 hover:bg-zinc-100"
            }`}
            key={key}
            onClick={() => setTab(key)}
            type="button"
          >
            {label}
          </button>
        ))}
      </div>
      <div className="flex-1 overflow-y-auto p-4">
        {tab === "understand" ? (
          <MarkdownView
            value={
              typeof understanding === "string"
                ? understanding
                : "_（无 understanding 输出）_"
            }
          />
        ) : null}
        {tab === "subsystems" ? (
          <div className="grid gap-2 md:grid-cols-2">
            {subsystems.map((sub, idx) => (
              <div
                className="rounded-lg border border-zinc-200 bg-zinc-50 p-3"
                key={`${sub.name}-${idx}`}
              >
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-medium">{sub.name}</span>
                  <span
                    className={`rounded-full px-2 py-1 text-xs ${subsystemClass(sub)}`}
                  >
                    {sub.type}
                  </span>
                </div>
                <p className="line-clamp-3 text-xs leading-5 text-zinc-600">
                  {sub.responsibility}
                </p>
              </div>
            ))}
            {subsystems.length === 0 ? (
              <p className="text-sm text-zinc-400">无子系统输出。</p>
            ) : null}
          </div>
        ) : null}
        {tab === "specs" ? (
          <div className="space-y-3">
            {specs && Object.keys(specs).length > 0 ? (
              <div className="flex justify-end">
                <button
                  type="button"
                  className="flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-xs text-zinc-600 hover:bg-zinc-100"
                  onClick={() =>
                    triggerDownload(
                      `${sanitizeFilename(projectName || "specs")}.md`,
                      Object.entries(specs)
                        .map(([n, b]) => `# ${n}\n\n${b}`)
                        .join("\n\n---\n\n"),
                    )
                  }
                >
                  <Download size={13} />
                  下载全部
                </button>
              </div>
            ) : null}
            {specs
              ? Object.entries(specs).map(([name, specBody]) => (
                  <SpecCard
                    key={name}
                    name={name}
                    body={specBody}
                    onSave={onSaveSpec}
                    toolMeta={specResults[name]?.tool_meta}
                  />
                ))
              : null}
            {!specs || Object.keys(specs).length === 0 ? (
              <p className="text-sm text-zinc-400">无规格输出。</p>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function splitCsv(value: string): string[] {
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function Inspector({
  inspector,
  memoryItems,
  pinned,
  onTogglePinned,
  visible,
}: {
  inspector: InspectorState;
  memoryItems: MessageRecord[];
  pinned: boolean;
  onTogglePinned: () => void;
  visible: boolean;
}) {
  // 两层结构：外层随 grid 第三轨道 380px↔0px 被裁切（无 padding/border，避免泄漏底色），
  // 内层定宽 380px 保证收缩过程文字不回流。
  return (
    <aside
      aria-label="Inspector"
      className={`min-w-0 lg:h-full lg:overflow-hidden ${visible ? "" : "max-lg:hidden"}`}
    >
      <div
        className={`h-auto w-full overflow-y-auto border-t border-zinc-200 bg-zinc-50 p-4 transition-opacity duration-200 ease-standard lg:h-full lg:w-[380px] lg:border-t-0 lg:border-l ${
          visible ? "opacity-100" : "opacity-0"
        }`}
      >
        <div className="sticky top-0 z-10 -mx-4 mb-4 flex items-center justify-between border-b border-zinc-200 bg-zinc-50/95 px-4 py-2 backdrop-blur-sm">
          <span className="text-xs font-semibold tracking-wide text-zinc-400 uppercase">
            Inspector
          </span>
          <button
            type="button"
            aria-pressed={pinned}
            aria-label={
              pinned ? "取消固定 Inspector（进入设置页时收起）" : "固定 Inspector（设置页保持显示）"
            }
            title={pinned ? "已固定：设置页保持显示" : "未固定：进入设置页自动收起"}
            data-testid="inspector-pin"
            onClick={onTogglePinned}
            className={`flex size-7 items-center justify-center rounded-md transition-colors duration-120 ease-standard focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-400 ${
              pinned
                ? "bg-zinc-200/80 text-zinc-900"
                : "text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-700"
            }`}
          >
            <Pin
              size={14}
              aria-hidden
              className={`transition-transform duration-120 ease-standard ${pinned ? "rotate-45 fill-current" : ""}`}
            />
          </button>
        </div>

        <InspectorSection icon={<Play size={15} />} index={0} title="Agent Steps">
          <div className="space-y-2">
            {inspector.steps.map((step, index) => (
              <details
                className="rounded-lg border border-zinc-200 bg-white p-3"
                key={`${step.name}-${index}`}
              >
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2">
                  <span className="truncate text-sm font-medium">{step.name}</span>
                  <span className="flex items-center gap-1 text-emerald-600">
                    <CheckCircle2 size={15} />
                    <ChevronDown size={13} />
                  </span>
                </summary>
                <p className="mt-2 text-xs leading-5 text-zinc-600">
                  {step.summary}
                </p>
              </details>
            ))}
            {inspector.steps.length === 0 ? <EmptyText text="尚无执行步骤。" /> : null}
          </div>
        </InspectorSection>

        {inspector.evaluation ? <EvalCard evaluation={inspector.evaluation} /> : null}

        <InspectorSection icon={<History size={15} />} index={2} title="Memory Search">
          <ChunkList chunks={inspector.memory} empty="暂无记忆命中。" />
        </InspectorSection>

        <InspectorSection icon={<History size={15} />} index={3} title="Chat Records">
          <div className="max-h-80 space-y-2 overflow-y-auto">
            {memoryItems.map((item) => (
              <div className="rounded-lg border border-zinc-200 bg-white p-2" key={item.id}>
                <div className="mb-1 flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium">{item.role}</span>
                  <span className="truncate text-zinc-400">{item.created_at}</span>
                </div>
                <p className="line-clamp-3 text-xs leading-5 text-zinc-600">
                  {item.content}
                </p>
              </div>
            ))}
            {memoryItems.length === 0 ? <EmptyText text="暂无聊天记录。" /> : null}
          </div>
        </InspectorSection>

        <InspectorSection icon={<FileInput size={15} />} index={4} title="Sources">
          <ChunkList chunks={inspector.sources} empty="暂无引用片段。" />
        </InspectorSection>
      </div>
    </aside>
  );
}

function InspectorSection({
  children,
  icon,
  index,
  title,
}: {
  children: React.ReactNode;
  icon: React.ReactNode;
  index: number;
  title: string;
}) {
  // stagger 入场：45ms 步进、仅 lg（移动端 Inspector 在折叠线下方）；backwards 保证 delay 期间不可见
  return (
    <section
      className="mb-6 lg:animate-item-in"
      style={{ animationDelay: `${Math.min(index, 4) * 45}ms` }}
    >
      <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold">
        {icon}
        {title}
      </h2>
      {children}
    </section>
  );
}

function EvalCard({ evaluation }: { evaluation: ChatResponseEval }) {
  return (
    <InspectorSection icon={<Gauge size={15} />} index={1} title="RAG Eval">
      <div className="rounded-lg border border-zinc-200 bg-white p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-sm font-medium">Score</span>
          <span className={`rounded-full px-2 py-1 text-xs ${scoreClass(evaluation.score)}`}>
            {evaluation.score}
          </span>
        </div>
        {evaluation.cases[0] ? (
          <div className="space-y-1 text-xs text-zinc-600">
            {Object.entries(evaluation.cases[0].metrics).map(([key, value]) => (
              <div className="flex justify-between gap-3" key={key}>
                <span className="truncate">{key}</span>
                <span>{value}</span>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </InspectorSection>
  );
}

function ChunkList({
  chunks,
  empty,
}: {
  chunks: SourceChunk[];
  empty: string;
}) {
  return (
    <div className="space-y-2">
      {chunks.map((chunk) => (
        <details className="rounded-lg border border-zinc-200 bg-white" key={chunk.id}>
          <summary className="cursor-pointer px-3 py-2 text-sm">
            <span className="block truncate font-medium text-zinc-700">{chunk.path || chunk.title}</span>
            <span className="text-xs text-zinc-400">{chunk.title} · score {chunk.score}</span>
          </summary>
          <div className="px-3 pb-3 text-xs leading-5 text-zinc-600">
            {chunk.text}
          </div>
        </details>
      ))}
      {chunks.length === 0 ? <EmptyText text={empty} /> : null}
    </div>
  );
}

function EmptyText({ text }: { text: string }) {
  return <p className="text-sm text-zinc-400">{text}</p>;
}

function VectorDatabaseSettings() {
  const [state, setState] = useState<VectorStoreStateResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [backend, setBackend] = useState<VectorBackend>("chroma");
  const [name, setName] = useState("");
  const [uri, setUri] = useState("");
  const [authMode, setAuthMode] = useState<AuthMode>("none");
  const [token, setToken] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [tls, setTls] = useState(false);
  const [database, setDatabase] = useState("");
  const [kbBase, setKbBase] = useState("porto_kb");
  const [memBase, setMemBase] = useState("porto_memory");
  const [testResult, setTestResult] = useState<TestConnectionResult | null>(null);
  const [saveMsg, setSaveMsg] = useState("");
  const [showMigrateModal, setShowMigrateModal] = useState(false);
  const [migration, setMigration] = useState<MigrationStatusResponse | null>(null);
  const [migrating, setMigrating] = useState(false);

  async function refresh() {
    setLoading(true);
    try {
      setState(await fetchVectorDatabases());
    } catch {
      /* ignore */
    }
    setLoading(false);
  }

  async function refreshMigration() {
    try {
      const mig = await getMigrationStatus();
      setMigration(mig);
      if (mig.status === "running") {
        setMigrating(true);
      } else {
        setMigrating(false);
        if (mig.status === "succeeded") {
          await refresh();
        }
      }
    } catch {
      /* ignore */
    }
  }

  // Initial load on mount. The single synchronous loading flip is intentional.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    refresh();
    refreshMigration();
  }, []);

  // Poll migration status while running
  useEffect(() => {
    if (!migrating) return;
    const interval = setInterval(refreshMigration, 2000);
    return () => clearInterval(interval);
  }, [migrating]);

  async function handleTest() {
    setTestResult(null);
    try {
      setTestResult(
        await testVectorConnection({
          name: name || "test",
          backend,
          metric: backend === "milvus" ? "cosine" : "l2",
          uri: backend === "milvus" ? uri : null,
          database: database || null,
          auth_mode: authMode,
          token: token || null,
          username: username || null,
          password: password || null,
          tls,
          kb_collection_base: kbBase,
          memory_collection_base: memBase,
        }),
      );
    } catch {
      setTestResult({ status: "error", detail: "request failed" });
    }
  }

  async function handleSave() {
    setSaveMsg("");
    try {
      const resp = await saveVectorProfile({
        name: name || (backend === "chroma" ? "Chroma" : "Milvus"),
        backend,
        metric: backend === "milvus" ? "cosine" : "l2",
        uri: backend === "milvus" ? uri : null,
        database: database || null,
        auth_mode: authMode,
        token: token || null,
        username: username || null,
        password: password || null,
        tls,
        kb_collection_base: kbBase,
        memory_collection_base: memBase,
      });
      if (resp.migration_required) {
        setShowMigrateModal(true);
      } else {
        setSaveMsg("已保存。存储标识未变化，无需迁移。");
      }
      await refresh();
    } catch {
      setSaveMsg("保存失败");
    }
  }

  async function handleMigrateNow() {
    setShowMigrateModal(false);
    setMigrating(true);
    try {
      await startMigration();
      await refreshMigration();
    } catch {
      setMigrating(false);
      setSaveMsg("启动迁移失败");
    }
  }

  async function handleMigrateLater() {
    setShowMigrateModal(false);
    setSaveMsg("已保存。可稍后点击「开始迁移」执行。");
  }

  async function handleRetry() {
    setMigrating(true);
    try {
      await retryMigration();
      await refreshMigration();
    } catch {
      setMigrating(false);
      setSaveMsg("重试失败");
    }
  }

  async function handleCancel() {
    try {
      await cancelMigration();
      await refreshMigration();
    } catch {
      setSaveMsg("取消失败");
    }
  }

  async function handleDelete(id: string) {
    try {
      await deleteVectorProfile(id);
      await refresh();
      setSaveMsg("已删除 pending 配置");
    } catch {
      setSaveMsg("删除失败");
    }
  }

  const isRunning = migration?.status === "running";
  const canRetry =
    migration?.status === "failed" ||
    migration?.status === "interrupted" ||
    migration?.status === "cancelled";
  const canCancel =
    isRunning && migration?.phase !== "activating";

  return (
    <>
      {/* Active / Pending status */}
      {state?.active && (
        <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3">
          <div className="flex items-center gap-2">
            <span className="rounded bg-emerald-600 px-2 py-0.5 text-xs text-white">
              Active
            </span>
            <span className="text-sm font-medium">{state.active.name}</span>
            <span className="text-xs text-zinc-500">
              {state.active.backend} · {state.active.metric}
            </span>
          </div>
        </div>
      )}
      {state?.pending && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="rounded bg-amber-500 px-2 py-0.5 text-xs text-white">
                Pending
              </span>
              <span className="text-sm font-medium">{state.pending.name}</span>
              <span className="text-xs text-zinc-500">
                {state.pending.backend} · {state.pending.uri ?? "local"}
              </span>
            </div>
            <button
              onClick={() => handleDelete(state.pending!.id)}
              className="text-xs text-rose-500 hover:underline"
            >
              删除
            </button>
          </div>
          {!isRunning && !canRetry && (
            <button
              onClick={handleMigrateNow}
              className="mt-2 rounded-md bg-amber-600 px-3 py-1 text-xs text-white hover:bg-amber-700"
            >
              开始迁移
            </button>
          )}
        </div>
      )}
      {saveMsg && !state?.pending && (
        <p className="mb-4 text-xs text-zinc-500">{saveMsg}</p>
      )}

      {/* Migration progress */}
      {migration && migration.status && (
        <div className="mb-4">
          <MigrationProgress
            migration={migration}
            onRetry={handleRetry}
            onCancel={handleCancel}
            canRetry={canRetry}
            canCancel={canCancel}
          />
        </div>
      )}

      {/* Migrate-now / Migrate-later modal */}
      {showMigrateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="w-96 rounded-lg bg-white p-6 shadow-xl">
            <h4 className="mb-2 text-base font-semibold">需要数据迁移</h4>
            <p className="mb-4 text-sm text-zinc-600">
              向量数据库配置已保存。现有的知识库和对话记忆数据需要迁移后才能切换到新数据库。
              迁移期间当前数据库继续正常服务。
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={handleMigrateLater}
                className="rounded-md border border-zinc-300 px-4 py-2 text-sm hover:bg-zinc-50"
              >
                稍后迁移
              </button>
              <button
                onClick={handleMigrateNow}
                className="rounded-md bg-zinc-950 px-4 py-2 text-sm text-white hover:bg-zinc-800"
              >
                立即迁移
              </button>
            </div>
          </div>
        </div>
      )}

      <SettingsCard
        busy={loading}
        saveLabel="保存"
        title="向量数据库配置"
        onSave={handleSave}
      >
        {/* Backend selector */}
        <div className="mb-4 flex gap-2">
          {(["chroma", "milvus"] as VectorBackend[]).map((b) => (
            <button
              key={b}
              onClick={() => setBackend(b)}
              className={`rounded-md px-3 py-1.5 text-sm ${
                backend === b
                  ? "bg-zinc-950 text-white"
                  : "bg-zinc-100 text-zinc-600"
              }`}
            >
              {b === "chroma" ? "Chroma (本地)" : "Milvus (远程)"}
            </button>
          ))}
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <label className="block">
            <span className="text-xs text-zinc-500">名称</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="My Database"
              className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
            />
          </label>

          {backend === "milvus" && (
            <>
              <label className="block">
                <span className="text-xs text-zinc-500">URI</span>
                <input
                  value={uri}
                  onChange={(e) => setUri(e.target.value)}
                  placeholder="http://localhost:19530"
                  className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                />
              </label>
              <label className="block">
                <span className="text-xs text-zinc-500">Database（可选）</span>
                <input
                  value={database}
                  onChange={(e) => setDatabase(e.target.value)}
                  placeholder="default"
                  className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                />
              </label>
              <label className="block">
                <span className="text-xs text-zinc-500">认证方式</span>
                <select
                  value={authMode}
                  onChange={(e) => setAuthMode(e.target.value as AuthMode)}
                  className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                >
                  <option value="none">无</option>
                  <option value="token">Token</option>
                  <option value="user_password">用户名/密码</option>
                </select>
              </label>
              {authMode === "token" && (
                <label className="block">
                  <span className="text-xs text-zinc-500">Token</span>
                  <input
                    type="password"
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                  />
                </label>
              )}
              {authMode === "user_password" && (
                <>
                  <label className="block">
                    <span className="text-xs text-zinc-500">用户名</span>
                    <input
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                    />
                  </label>
                  <label className="block">
                    <span className="text-xs text-zinc-500">密码</span>
                    <input
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
                    />
                  </label>
                </>
              )}
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={tls}
                  onChange={(e) => setTls(e.target.checked)}
                />
                启用 TLS
              </label>
            </>
          )}

          <label className="block">
            <span className="text-xs text-zinc-500">KB Collection Base</span>
            <input
              value={kbBase}
              onChange={(e) => setKbBase(e.target.value)}
              className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
            />
          </label>
          <label className="block">
            <span className="text-xs text-zinc-500">Memory Collection Base</span>
            <input
              value={memBase}
              onChange={(e) => setMemBase(e.target.value)}
              className="mt-1 w-full rounded-md border border-zinc-200 px-2 py-2 text-sm"
            />
          </label>
        </div>

        {/* Test connection */}
        <div className="mt-4 flex items-center gap-3">
          <button
            onClick={handleTest}
            disabled={loading}
            className="rounded-md border border-zinc-300 px-3 py-2 text-sm text-zinc-700 hover:bg-zinc-100 disabled:opacity-40"
          >
            测试连接
          </button>
          <span className="text-xs text-zinc-400">保存后如存储标识变更将提示迁移</span>
        </div>

        {testResult && (
          <p
            className={`mt-2 text-xs ${
              testResult.status === "ok" ? "text-emerald-600" : "text-rose-500"
            }`}
          >
            {testResult.status === "ok" ? "✅ " : "❌ "}
            {testResult.detail}
          </p>
        )}
      </SettingsCard>
    </>
  );
}

function MigrationProgress({
  migration,
  onRetry,
  onCancel,
  canRetry,
  canCancel,
}: {
  migration: MigrationStatusResponse;
  onRetry: () => void;
  onCancel: () => void;
  canRetry: boolean;
  canCancel: boolean;
}) {
  const phase = migration.phase as MigrationPhase | null;
  const status = migration.status as MigrationStatus | null;
  const kbPct =
    migration.kb_total > 0
      ? Math.round((migration.kb_copied / migration.kb_total) * 100)
      : 0;
  const memPct =
    migration.memory_total > 0
      ? Math.round((migration.memory_copied / migration.memory_total) * 100)
      : 0;

  const statusColor =
    status === "succeeded"
      ? "bg-green-600"
      : status === "failed" || status === "interrupted"
        ? "bg-red-500"
        : status === "cancelled"
          ? "bg-zinc-400"
          : "bg-blue-500";

  return (
    <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-4">
      <div className="mb-2 flex items-center gap-2">
        <span className={`rounded ${statusColor} px-2 py-0.5 text-xs text-white`}>
          {status === "running" && phase
            ? MIGRATION_PHASE_LABELS[phase]
            : status}
        </span>
        {status === "running" && (
          <Loader2 size={14} className="animate-spin text-zinc-400" />
        )}
      </div>

      {/* Progress bars */}
      {(migration.kb_total > 0 || migration.memory_total > 0) && (
        <div className="mb-3 space-y-2">
          {migration.kb_total > 0 && (
            <div>
              <div className="mb-0.5 flex justify-between text-xs text-zinc-500">
                <span>知识库</span>
                <span>
                  {migration.kb_copied} / {migration.kb_total}
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-zinc-200">
                <div
                  className="h-full rounded-full bg-blue-500 transition-all"
                  style={{ width: `${kbPct}%` }}
                />
              </div>
            </div>
          )}
          {migration.memory_total > 0 && (
            <div>
              <div className="mb-0.5 flex justify-between text-xs text-zinc-500">
                <span>对话记忆</span>
                <span>
                  {migration.memory_copied} / {migration.memory_total}
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-zinc-200">
                <div
                  className="h-full rounded-full bg-blue-500 transition-all"
                  style={{ width: `${memPct}%` }}
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* Error display */}
      {migration.error && (
        <p className="mb-2 text-xs text-red-500">⚠ {migration.error}</p>
      )}

      {/* Actions */}
      <div className="flex gap-2">
        {canRetry && (
          <button
            onClick={onRetry}
            className="rounded-md bg-zinc-950 px-3 py-1 text-xs text-white hover:bg-zinc-800"
          >
            重试
          </button>
        )}
        {canCancel && (
          <button
            onClick={onCancel}
            className="rounded-md border border-zinc-300 px-3 py-1 text-xs hover:bg-zinc-50"
          >
            取消
          </button>
        )}
      </div>

      {/* Heartbeat */}
      {migration.heartbeat_at && status === "running" && (
        <p className="mt-1 text-xs text-zinc-400">
          心跳: {new Date(migration.heartbeat_at).toLocaleTimeString()}
        </p>
      )}
    </div>
  );
}