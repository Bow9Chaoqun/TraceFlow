import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/text-field";
import { t } from "@/i18n";
import { errText, invoke } from "@/lib/bridge";
import type { Asset } from "./model";
import { timestamp } from "./Workspace";
type Clip = {
  id: string;
  label: string;
  note: string;
  start: number;
  end: number;
};
type Document = { revision: number; note: string; clips: Clip[] };
export function Notes({
  a,
  onSeek,
}: {
  a: Asset;
  onSeek: (seconds: number) => void;
}) {
  const [doc, setDoc] = useState<Document | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [status, setStatus] = useState("");
  const [start, setStart] = useState("0"),
    [end, setEnd] = useState("5"),
    [label, setLabel] = useState(""),
    [note, setNote] = useState("");
  const uid = useId();
  const lock = useRef(false);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const load = () => {
    setError("");
    invoke<Document>("library_document", { id: a.id })
      .then(setDoc)
      .catch((e) => setError(errText(e)));
  };
  useEffect(() => {
    let active = true;
    invoke<Document>("library_document", { id: a.id })
      .then((d) => {
        if (active) setDoc(d);
      })
      .catch((e) => {
        if (active) setError(errText(e));
      });
    return () => {
      active = false;
    };
  }, [a.id]);
  const run = async (fn: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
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
  const save = async (d: Document) => {
    const saved = await invoke<Document>("library_save_document", {
      id: a.id,
      doc: d,
    });
    setDoc(saved);
    setStatus(t("已保存"));
  };
  return (
    <div className="workspace-notes">
      {doc ? (
        <>
          <form
            aria-label={t("素材笔记")}
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => save(doc));
            }}
          >
            <label htmlFor={`${uid}-note`}>{t("素材笔记")}</label>
            <textarea
              id={`${uid}-note`}
              name="note"
              maxLength={10000}
              value={doc.note}
              disabled={busy}
              onChange={(e) => setDoc({ ...doc, note: e.target.value })}
            />
            <Button type="submit" size="sm" loading={busy}>
              {t("保存笔记")}
            </Button>
          </form>
          {(a.type === "video" || a.type === "audio") && (
            <form
              aria-label={t("收藏片段")}
              onSubmit={(e) => {
                e.preventDefault();
                const s = Number(start),
                  en = Number(end);
                if (
                  !Number.isFinite(s) ||
                  !Number.isFinite(en) ||
                  s < 0 ||
                  en <= s ||
                  (a.durS != null && en > a.durS + 0.5)
                ) {
                  setError(t("片段时间范围无效"));
                  requestAnimationFrame(() => errorRef.current?.focus());
                  return;
                }
                void run(async () => {
                  await save({
                    ...doc,
                    clips: [
                      ...doc.clips,
                      {
                        id: crypto.randomUUID(),
                        label,
                        note,
                        start: s,
                        end: en,
                      },
                    ],
                  });
                  setLabel("");
                  setNote("");
                });
              }}
            >
              <div className="workspace-clip-fields">
                <TextField
                  name="start"
                  size="sm"
                  label={t("开始秒数")}
                  type="number"
                  min={0}
                  step="0.1"
                  required
                  value={start}
                  disabled={busy}
                  onChange={(e) => setStart(e.target.value)}
                />
                <TextField
                  name="end"
                  size="sm"
                  label={t("结束秒数")}
                  type="number"
                  min={0}
                  max={a.durS ?? undefined}
                  step="0.1"
                  required
                  value={end}
                  disabled={busy}
                  onChange={(e) => setEnd(e.target.value)}
                />
                <TextField
                  className="wide"
                  name="label"
                  size="sm"
                  label={t("片段名称")}
                  maxLength={128}
                  required
                  value={label}
                  disabled={busy}
                  onChange={(e) => setLabel(e.target.value)}
                />
              </div>
              <label htmlFor={`${uid}-clip-note`}>{t("片段备注")}</label>
              <textarea
                id={`${uid}-clip-note`}
                name="clipNote"
                maxLength={1000}
                value={note}
                disabled={busy}
                onChange={(e) => setNote(e.target.value)}
              />
              <Button
                type="submit"
                size="sm"
                variant="secondary"
                loading={busy}
              >
                {t("收藏片段")}
              </Button>
            </form>
          )}
          {doc.clips.map((c) => (
            <div className="workspace-clip" key={c.id}>
              <strong>{c.label}</strong>
              <small>
                {timestamp(c.start)} – {timestamp(c.end)}
              </small>
              {c.note && <p>{c.note}</p>}
              <div className="workspace-note-actions">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!a.exists || busy}
                  onClick={() => onSeek(c.start)}
                >
                  {t("定位片段")}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!a.exists || busy}
                  onClick={() =>
                    void run(async () => {
                      await invoke("task_trim", {
                        id: a.id,
                        opts: { start: c.start, end: c.end, precise: true },
                      });
                      setStatus(t("片段已导出并入库"));
                    })
                  }
                >
                  {t("导出片段")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    void run(() =>
                      save({
                        ...doc,
                        clips: doc.clips.filter((x) => x.id !== c.id),
                      }),
                    )
                  }
                >
                  {t("取消收藏")}
                </Button>
              </div>
            </div>
          ))}
        </>
      ) : (
        <Button size="sm" variant="secondary" onClick={load}>
          {t("重新读取笔记")}
        </Button>
      )}
      {status && <p role="status">{status}</p>}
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
  );
}
