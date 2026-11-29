import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { TextField } from "@/components/ui/text-field";
import { t } from "@/i18n";
import { errText, invoke } from "@/lib/bridge";
import { useApp } from "@/lib/store";
import type { Asset } from "./model";
import "./workspace.css";
export type WorkspaceMode = "relink" | "duplicates" | "search" | "export";
export type WorkspaceScope = {
  mode: WorkspaceMode;
  assets: Asset[];
  id?: number;
};
type Candidate = {
  asset_id: number;
  path: string;
  sha256: string;
  exact: boolean;
  bytes: number;
};
type Relink = {
  matches: { asset: Asset; candidates: Candidate[] }[];
  scanned: number;
  truncated: boolean;
};
type Group = { kind: string; recommended: number; assets: Asset[] };
type Hit = {
  asset: Asset;
  start: number;
  end: number;
  text: string;
  kind: string;
};
type Search = {
  hits: Hit[];
  indexed: number;
  unindexed: number;
  ai: boolean;
  fallback: boolean;
};
export const timestamp = (n: number) =>
  `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, "0")}`;
export function Workspace({
  scope,
  onClose,
  onLocate,
}: {
  scope: WorkspaceScope;
  onClose: () => void;
  onLocate: (a: Asset, seconds: number) => void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [status, setStatus] = useState("");
  const [groups, setGroups] = useState<Group[] | null>(null),
    [scan, setScan] = useState<Relink | null>(null),
    [choices, setChoices] = useState<Record<number, string>>({}),
    [ack, setAck] = useState(false);
  const [query, setQuery] = useState(""),
    [ai, setAi] = useState(false),
    [result, setResult] = useState<Search | null>(null);
  const [selected, setSelected] = useState<number[]>(
    scope.assets.filter((a) => a.exists && a.type !== "site").map((a) => a.id),
  );
  const exportable = scope.assets.filter((a) => a.exists && a.type !== "site");
  const cancelled = useRef(false);
  const lock = useRef(false),
    errorRef = useRef<HTMLParagraphElement>(null),
    uid = useId();
  const [ownTask, setOwnTask] = useState<number | null>(null);
  const work = async <T,>(cmd: string, args: Record<string, unknown> = {}) => {
    const taskId = await invoke<number>("library_workspace_task_id");
    setOwnTask(taskId);
    return invoke<T>(cmd, { ...args, taskId });
  };
  const tasks = useApp((s) => s.tasks);
  const active = Object.values(tasks).filter(
    (x) => x.id === ownTask && x.st === "run",
  );
  const title = {
    relink: t("找回移动的素材"),
    duplicates: t("查找重复素材"),
    search: t("搜索视频内容"),
    export: t("导出素材包"),
  }[scope.mode];
  const run = async (fn: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    cancelled.current = false;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await fn();
    } catch (e) {
      setError(errText(e));
      requestAnimationFrame(() => errorRef.current?.focus());
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const preview = () =>
    run(async () => {
      const r = await work<Relink | null>("library_relink_preview", {
        id: scope.id ?? null,
      });
      if (r) {
        setScan(r);
        setChoices({});
        setAck(false);
      }
    });
  const search = () =>
    run(async () =>
      setResult(await invoke<Search>("library_content_search", { query, ai })),
    );
  const chosen =
    scan?.matches.flatMap((m) =>
      m.candidates.filter((c) => choices[m.asset.id] === c.path),
    ) ?? [];
  const needsAck = chosen.some((c) => !c.exact);
  const commit = () =>
    run(async () => {
      const failed: string[] = [],
        done = new Set<number>();
      for (const candidate of chosen) {
        if (cancelled.current) break;
        try {
          await work("library_relink_commit", {
            candidate,
            allowUnverified: ack,
          });
          done.add(candidate.asset_id);
        } catch (e) {
          failed.push(errText(e));
        }
      }
      setScan(
        (old) =>
          old && {
            ...old,
            matches: old.matches.filter((m) => !done.has(m.asset.id)),
          },
      );
      setChoices({});
      setAck(false);
      setStatus(t("已关联{n}项", { n: done.size }));
      if (failed.length) throw new Error(failed.join("\n"));
    });
  const stop = () => {
    cancelled.current = true;
    return Promise.all(
      active.map((x) => invoke("task_cancel", { id: x.id })),
    ).catch((e) => setError(errText(e)));
  };
  return (
    <Dialog
      className="cp workspace-dialog"
      open
      onOpenChange={(o) => {
        if (!o && !lock.current) onClose();
      }}
      title={title}
      size="md"
      closeLabel={t("关闭")}
      closeOnBackdrop={false}
      closeButton={!busy}
      footer={
        <>
          {busy && active.length > 0 && (
            <Button variant="secondary" onClick={() => void stop()}>
              {t("取消任务")}
            </Button>
          )}
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {t("关闭")}
          </Button>
          {scope.mode === "relink" && chosen.length > 0 && (
            <Button
              loading={busy}
              disabled={needsAck && !ack}
              onClick={() => void commit()}
            >
              {t("关联选中的文件")}
            </Button>
          )}
          {scope.mode === "export" && (
            <Button
              loading={busy}
              disabled={!selected.length}
              onClick={() =>
                void run(async () => {
                  const r = await work<{
                    path: string;
                    exported: number;
                    skipped: number[];
                  } | null>("library_export_package", { ids: selected });
                  if (r)
                    setStatus(
                      t("已导出{n}项，跳过{k}项", {
                        n: r.exported,
                        k: r.skipped.length,
                      }) +
                        "\n" +
                        r.path,
                    );
                })
              }
            >
              {t("导出 ZIP")}
            </Button>
          )}
        </>
      }
    >
      <div className="workspace-body" aria-busy={busy}>
        {scope.mode === "relink" && (
          <>
            <p>
              {t(
                "先选择文件夹查找候选文件，确认后重新关联；笔记、标签和分类会保留。",
              )}
            </p>
            <Button
              variant="secondary"
              loading={busy}
              onClick={() => void preview()}
            >
              {scope.id ? t("选择素材文件") : t("选择要搜索的文件夹")}
            </Button>
            {scan && (
              <>
                <p role="status">
                  {scan.matches.length
                    ? t("找到{n}项候选素材", { n: scan.matches.length })
                    : t("未找到匹配的文件")}
                  {scan.truncated &&
                    " · " + t("已达到扫描上限，请选择更小的文件夹")}
                </p>
                {scan.matches.map((m) => (
                  <fieldset key={m.asset.id}>
                    <legend>{m.asset.title}</legend>
                    <small className="workspace-path">{m.asset.path}</small>
                    {m.candidates.map((c) => (
                      <label className="workspace-choice" key={c.path}>
                        <input
                          type="radio"
                          name={`${uid}-${m.asset.id}`}
                          value={c.path}
                          checked={choices[m.asset.id] === c.path}
                          disabled={busy}
                          onChange={() =>
                            setChoices((old) => ({
                              ...old,
                              [m.asset.id]: c.path,
                            }))
                          }
                        />
                        <span>
                          <strong>
                            {c.exact ? t("内容完全一致") : t("需要人工确认")}
                          </strong>
                          <small className="workspace-path">{c.path}</small>
                        </span>
                      </label>
                    ))}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        setChoices((old) => {
                          const next = { ...old };
                          delete next[m.asset.id];
                          return next;
                        })
                      }
                    >
                      {t("跳过")}
                    </Button>
                  </fieldset>
                ))}
                {needsAck && (
                  <label className="workspace-choice">
                    <input
                      type="checkbox"
                      checked={ack}
                      disabled={busy}
                      onChange={(e) => setAck(e.target.checked)}
                    />
                    <span>{t("我已核对候选文件，确认属于对应素材")}</span>
                  </label>
                )}
              </>
            )}
          </>
        )}
        {scope.mode === "duplicates" && (
          <>
            <p>
              {t(
                "按文件内容和来源作品识别重复，优先推荐较高清的版本。这里只列出结果，不会自动删除文件。",
              )}
            </p>
            <Button
              loading={busy}
              variant="secondary"
              onClick={() =>
                void run(async () =>
                  setGroups(await work<Group[]>("library_duplicates")),
                )
              }
            >
              {t("扫描重复素材")}
            </Button>
            {groups?.length === 0 && (
              <p role="status">{t("没有发现重复素材")}</p>
            )}
            {groups?.map((g, i) => (
              <section className="workspace-group" key={i}>
                <h3>
                  {g.kind === "exact" ? t("内容完全一致") : t("同一来源作品")}
                </h3>
                {g.assets.map((a) => (
                  <div className="workspace-row" key={a.id}>
                    <div>
                      <strong>{a.title}</strong>
                      <small>
                        {a.res} · {a.size}
                        {a.id === g.recommended && " · " + t("推荐保留")}
                      </small>
                      <small className="workspace-path">{a.path}</small>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => onLocate(a, 0)}
                    >
                      {t("查看")}
                    </Button>
                  </div>
                ))}
              </section>
            ))}
          </>
        )}
        {scope.mode === "search" && (
          <>
            <p>
              {t(
                "搜索字幕、笔记与收藏片段。未索引的视频需要先建立内容索引；语义扩展只向 AI 发送搜索词。",
              )}
            </p>
            <search>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void search();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && e.nativeEvent.isComposing)
                    e.preventDefault();
                }}
              >
                <TextField
                  label={t("搜索视频内容")}
                  name="query"
                  type="search"
                  required
                  maxLength={256}
                  value={query}
                  disabled={busy}
                  onChange={(e) => setQuery(e.target.value)}
                  spellCheck={false}
                  autoCapitalize="none"
                />
                <label className="workspace-choice">
                  <input
                    type="checkbox"
                    checked={ai}
                    disabled={busy}
                    onChange={(e) => setAi(e.target.checked)}
                  />
                  <span>{t("使用 AI 扩展关键词")}</span>
                </label>
                <Button type="submit" loading={busy}>
                  {t("搜索")}
                </Button>
              </form>
            </search>
            <div className="workspace-index">
              <p>
                {t(
                  "为当前所选或已加载的视频建立索引，会读取网站字幕或使用本机语音识别。",
                )}
              </p>
              <Button
                variant="secondary"
                disabled={
                  busy ||
                  !scope.assets.some((a) => a.type === "video" && a.exists)
                }
                onClick={() =>
                  void run(async () => {
                    const r = await work<{
                      indexed: number[];
                      failed: { id: number; error: string }[];
                    }>("library_index", {
                      ids: scope.assets
                        .filter((a) => a.type === "video" && a.exists)
                        .map((a) => a.id),
                    });
                    setStatus(t("已索引{n}项", { n: r.indexed.length }));
                    if (r.failed.length)
                      throw new Error(
                        r.failed.map((f) => `#${f.id}: ${f.error}`).join("\n"),
                      );
                  })
                }
              >
                {t("建立内容索引")}
              </Button>
            </div>
            {result && (
              <>
                <p role="status">
                  {t("已索引{n}项", { n: result.indexed })} ·{" "}
                  {t("未索引{n}项", { n: result.unindexed })}
                  {result.fallback && " · " + t("AI 不可用，已使用关键词搜索")}
                </p>
                {!result.hits.length && <p>{t("没有匹配的内容")}</p>}
                {result.hits.map((h, i) => (
                  <div className="workspace-row" key={i}>
                    <div>
                      <strong>{h.asset.title}</strong>
                      <p>{h.text}</p>
                      <small>
                        {h.kind === "metadata"
                          ? t("标题或笔记匹配")
                          : timestamp(h.start) + " – " + timestamp(h.end)}
                        {!h.asset.exists && " · " + t("文件缺失")}
                      </small>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => onLocate(h.asset, h.start)}
                    >
                      {h.asset.exists ? t("定位片段") : t("查看")}
                    </Button>
                  </div>
                ))}
              </>
            )}
          </>
        )}
        {scope.mode === "export" && (
          <>
            <p>
              {t(
                "从当前所选或已加载的素材中选择要导出的项目。素材包包含原文件、可用封面、字幕、来源链接和笔记；缺失文件会跳过。",
              )}
            </p>
            <label className="workspace-choice">
              <input
                type="checkbox"
                checked={
                  !!exportable.length && selected.length === exportable.length
                }
                disabled={busy || !exportable.length}
                onChange={(e) =>
                  setSelected(
                    e.target.checked ? exportable.map((a) => a.id) : [],
                  )
                }
              />
              <span>
                {t("全部")} · {selected.length}/{exportable.length}
              </span>
            </label>
            {scope.assets
              .filter((a) => a.type !== "site")
              .map((a) => (
                <label className="workspace-choice" key={a.id}>
                  <input
                    type="checkbox"
                    checked={selected.includes(a.id)}
                    disabled={busy || !a.exists}
                    onChange={(e) =>
                      setSelected((old) =>
                        e.target.checked
                          ? [...old, a.id]
                          : old.filter((id) => id !== a.id),
                      )
                    }
                  />
                  <span>
                    {a.title}
                    <small>{a.exists ? a.size : t("文件缺失")}</small>
                  </span>
                </label>
              ))}
            {!scope.assets.length && <p>{t("没有可导出的本地文件")}</p>}
          </>
        )}
        {busy && <p role="status">{t("正在处理…")}</p>}
        {status && (
          <p role="status" className="workspace-status">
            {status}
          </p>
        )}
        {error && (
          <p
            ref={errorRef}
            tabIndex={-1}
            role="alert"
            className="workspace-error"
          >
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
