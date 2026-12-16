import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import "./feedback.css";

export function FeedbackButton({ en }: { en: boolean }) {
  const [open, setOpen] = useState(false);
  return <>
    <button onClick={() => setOpen(true)}>{en ? "Help & feedback" : "帮助与反馈"}</button>
    {open && <FeedbackDialog en={en} close={() => setOpen(false)} />}
  </>;
}

export function FeedbackDialog({ en, close }: { en: boolean; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState("");
  const [status, setStatus] = useState("");
  const requestId = useRef("");
  const [submission, setSubmission] = useState<"idle" | "pending" | "queued" | "sent" | "unknown">("idle");
  const length = Array.from(draft).length;
  const pending = submission === "pending";
  const canSubmit = !!draft.trim() && length <= 3000 && (submission === "idle" || submission === "unknown");
  const labels = {
    idle: "",
    pending: en ? "Submitting…" : "提交中…",
    queued: en ? "Queued" : "已排队",
    sent: en ? "Sent" : "已发送",
    unknown: en ? "Submission unconfirmed. You can retry." : "无法确认提交结果，可重试。",
  };

  async function submit() {
    if (!canSubmit) return;
    // Keep keyboard focus in the dialog when the submit button becomes disabled.
    input.current?.focus();
    setSubmission("pending");
    try {
      // Keep the same ID for manual retries of an unchanged draft.
      const id = requestId.current ||= crypto.randomUUID();
      const result = await invoke<{ status: string; id: string }>("submit_feedback", { message: draft, id });
      if (result?.id === id && (result.status === "queued" || result.status === "sent")) {
        setSubmission(result.status);
      } else {
        setSubmission("unknown");
      }
    } catch {
      setSubmission("unknown");
    }
  }

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    input.current?.focus();
    return () => element.close();
  }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(draft);
      if (input.current?.value === draft) setStatus(en ? "Copied" : "已复制反馈");
    } catch {
      if (input.current?.value !== draft) return;
      input.current.select();
      setStatus(en ? "Copy failed. Please copy the selected text manually." : "复制失败，请手动复制选中的文字。");
    }
  }

  return <dialog ref={dialog} className="note-feedback" aria-labelledby="feedback-heading"
    onCancel={close} onKeyDown={event => event.stopPropagation()}>
    <div className="modal-head">
      <h2 id="feedback-heading">{en ? "Help & feedback" : "帮助与反馈"}</h2>
      <button aria-label={en ? "Close" : "关闭"} onClick={close}>×</button>
    </div>
    <p className="muted">{en ? "Include what you tried and what happened. Omit private content and keys." : "请描述操作步骤和遇到的问题，避免填写笔记原文、密钥或个人信息。"}</p>
    <div className="feedback-columns">
      <section>
        <label htmlFor="feedback-text">{en ? "Issue or suggestion" : "问题或建议"}</label>
        <textarea id="feedback-text" ref={input} value={draft} readOnly={pending} aria-invalid={length > 3000} onChange={event => {
          requestId.current = "";
          setSubmission("idle");
          setDraft(event.target.value);
          setStatus("");
        }} placeholder={en ? "What did you try? What happened? What did you expect?" : "你做了什么？遇到了什么问题？希望有什么变化？"} />
        <p className="muted">{length}/3000 · {en ? "Only your text and a random ID are submitted. Queued means delivery is pending." : "仅提交反馈文字和随机编号。已排队表示等待投递。关闭后草稿会清空。"}</p>
        <div className="feedback-actions">
          <button disabled={!canSubmit} onClick={submit}>{en ? "Submit feedback" : "提交反馈"}</button>
          <button disabled={!draft.trim()} onClick={copy}>{en ? "Copy feedback" : "复制反馈"}</button>
        </div>
        <div role="status">
          <div>{length > 3000 ? (en ? "Limit feedback to 3000 characters." : "请将反馈缩短至 3000 字符以内。") : labels[submission]}</div>
          <div>{status}</div>
        </div>
      </section>
      <section>
        <strong>{en ? "WeChat (optional)" : "微信联系（可选）"}</strong>
        <img src={new URL("./wechat.jpg", import.meta.url).href} alt={en ? "WeChat QR code" : "微信联系二维码"} />
        <div className="muted">{en ? "Scan with WeChat and paste your feedback to send it." : "用微信扫一扫，粘贴反馈后自行发送。"}</div>
      </section>
    </div>
  </dialog>;
}
