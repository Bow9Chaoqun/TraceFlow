import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { t } from "@/i18n";
import { errText, invoke } from "@/lib/bridge";
import { type Asset, type LibPage } from "./model";

export type CleanupScope = { query: Record<string, unknown> } | { selected: Asset[] };
type Result = { removed: number; skipped: number; covers: number; cover_errors: number };

export function CleanupDialog({ scope, onClose, onDone }: { scope: CleanupScope | null; onClose: () => void; onDone: () => void }) {
  const [items, setItems] = useState<Asset[]>([]);
  const [scanning, setScanning] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [attempt, setAttempt] = useState(0);
  const safe = useRef<HTMLButtonElement>(null);
  const busy = useRef(false);
  useEffect(() => {
    if (!scope) return;
    let active = true;
    setItems([]); setScanning(true); setError(""); setResult(null);
    const scan = async () => {
      if ("selected" in scope) return scope.selected.filter((a) => !a.exists);
      const found = new Map<number, Asset>();
      let offset = 0;
      for (;;) {
        if (!active) return [];
        const page = await invoke<LibPage>("library_query", { q: { ...scope.query, missing: true, offset, limit: 1000 } });
        page.items.forEach((a) => found.set(a.id, a));
        offset += page.items.length;
        if (!page.items.length || offset >= page.total) return [...found.values()];
      }
    };
    scan().then((rows) => { if (active) setItems(rows); }).catch((e) => { if (active) setError(errText(e)); }).finally(() => { if (active) setScanning(false); });
    return () => { active = false; };
  }, [scope, attempt]);
  const clean = async () => {
    if (busy.current || scanning || !items.length) return;
    busy.current = true; setRunning(true); setError("");
    try {
      const r = await invoke<Result>("library_cleanup_missing", { ids: items.map((a) => a.id) });
      setResult(r); onDone();
    } catch (e) { setError(errText(e)); }
    finally { busy.current = false; setRunning(false); }
  };
  return (
    <Dialog className="cp" open={!!scope} onOpenChange={(open) => { if (!open && !busy.current) onClose(); }}
      title={t("清理失效素材")} initialFocus={safe} closeButton={false} closeOnBackdrop={false}
      description={scope && "selected" in scope ? t("仅处理选中的缺失素材") : t("处理当前筛选下的全部缺失素材，包含尚未加载的项目")}
      footer={<>
        <Button ref={safe} variant="secondary" disabled={running} onClick={onClose}>{result ? t("完成") : t("取消")}</Button>
        {!result && !scanning && !error && items.length > 0 && <Button variant="destructive" loading={running} onClick={clean}>{t("清理{n}项", { n: items.length })}</Button>}
        {!result && !running && error && <Button variant="secondary" onClick={() => setAttempt((n) => n + 1)}>{t("重试")}</Button>}
      </>}>
      {scanning ? <p className="cp-dlg-p">{t("正在检查文件…")}</p> : result ? <div role="status">
        <p className="cp-dlg-p">{t("已移除{n}条失效记录", { n: result.removed })}</p>
        <p className="cp-dlg-p">{t("已清理{n}张缓存封面", { n: result.covers })}</p>
        {result.skipped > 0 && <p className="cp-dlg-p">{t("{n}项已恢复、不可访问或已被移除，已跳过", { n: result.skipped })}</p>}
        {result.cover_errors > 0 && <p className="cp-dlg-p" role="alert">{t("{n}张缓存封面未能清理，记录已移除", { n: result.cover_errors })}</p>}
      </div> : <>
        {!error && <p className="cp-dlg-p">{items.length ? t("将移除{n}条记录及其缓存封面，此操作无法撤销。正常文件和仍在使用的封面会保留。", { n: items.length }) : t("没有需要清理的失效素材")}</p>}
        <p className="cp-dlg-p">{t("移除记录也会删除该素材的笔记与收藏片段。")}</p>
        <p className="cp-dlg-p">{t("如果文件被移走或磁盘未连接，请先恢复路径或连接磁盘。")}</p>
        {items.length > 0 && <ul className="lib-cleanup-list">{items.slice(0, 5).map((a) => <li key={a.id}>{a.title || a.path}</li>)}{items.length > 5 && <li>{t("还有{n}项", { n: items.length - 5 })}</li>}</ul>}
      </>}
      {error && <p className="cp-dlg-p" role="alert">{error}</p>}
    </Dialog>
  );
}
