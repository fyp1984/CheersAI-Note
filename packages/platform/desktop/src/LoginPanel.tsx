import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ExternalLink, Github, QrCode, Smartphone, X } from "lucide-react";
import logo from "./assets/cheersai-logo.png";
import "./login.css";

export type Account = {
  kind: string;
  bio?: string;
  created_at?: string;
  last_login_at?: string;
  revision?: string;
  display_name?: string | null;
  expires_at?: number | null;
  method?: string | null;
};

const errors = {
  PROFILE_INVALID: ["昵称须为 1–40 个字符，简介最多 100 个字符。", "Use 1–40 characters for the nickname and up to 100 for the bio."],
  PROFILE_CONFLICT: ["资料已在其他地方更新，请复制修改内容后刷新。", "Your profile changed elsewhere. Copy your edits before refreshing."],
  PROFILE_SESSION: ["登录已过期，请重新登录。", "Session expired. Sign in again."],
  PROFILE_UNAVAILABLE: ["资料服务暂不可用，请稍后重试。", "Profile service unavailable. Try again later."],
  WECHAT_UNAVAILABLE: ["微信扫码服务暂不可用", "WeChat QR sign-in is temporarily unavailable."],
  GITHUB_UNAVAILABLE: ["GitHub 登录服务暂不可用", "GitHub sign-in is temporarily unavailable."],
  PHONE_UNAVAILABLE: ["手机号登录暂未开通", "Phone sign-in is not yet available."],
  UNAVAILABLE: ["登录服务暂不可用，请稍后重试。", "Sign-in is temporarily unavailable. Try again later."],
  BUSY: ["已有登录请求，请稍后重试。", "Sign-in is already in progress. Try again shortly."],
  CANCELLED: ["已取消登录。", "Sign-in cancelled."],
  TIMEOUT: ["登录超时，请重新登录。", "Sign-in timed out. Try again."],
  DENIED: ["未获授权，请重新登录。", "Access denied. Try signing in again."],
  EXCHANGE: ["登录凭证交换失败，请重试。", "Could not complete sign-in. Try again."],
  ACCOUNT: ["无法获取账号信息，请重试。", "Could not load account details. Try again."],
  KEYCHAIN: ["无法访问系统钥匙串，请检查权限。", "Check access to the system keychain."],
  PORT: ["本机回调端口不可用，请稍后重试。", "Local callback port unavailable. Try again later."],
  BROWSER: ["无法打开系统浏览器，请检查默认浏览器设置。", "Cannot open your browser. Check the default browser settings."],
  UNKNOWN: ["操作失败，请重试。", "Something went wrong. Try again."],
};

function errorCode(error: unknown) {
  const value = error && typeof error === "object" && "code" in error ? error.code : error;
  return (Object.keys(errors) as (keyof typeof errors)[])
    .find(code => new RegExp("\\b" + code + "\\b").test(String(value))) ?? "UNKNOWN";
}

export function LoginPanel({ en, onClose, onState }: {
  en: boolean; onClose: () => void; onState: (s: Account) => void;
}) {
  const t = (zh: string, english: string) => en ? english : zh;
  const methods = [
    ["wechat", QrCode, t("微信扫码登录", "Scan with WeChat")],
    ["github", Github, t("使用 GitHub 登录", "Continue with GitHub")],
  ] as const;
  type Method = typeof methods[number][0];
  const [account, setAccount] = useState<Account>();
  const [busy, setBusy] = useState("load");
  const [waiting, setWaiting] = useState<Method>();
  const [error, setError] = useState<keyof typeof errors>();
  const [draft, setDraft] = useState<{ name: string; bio: string }>();
  type Leave = "close" | "cancel" | "refresh" | "logout";
  const [discard, setDiscard] = useState<Leave>();
  const name = account?.display_name ?? "";
  const bio = account?.bio ?? "";
  const dirty = draft && (draft.name !== name || draft.bio !== bio);
  const length = Array.from(draft?.name.trim() ?? "").length;
  const bioLength = Array.from(draft?.bio ?? "").length;
  const invalid = length < 1 || length > 40 || bioLength > 100;
  const locked = !!busy || !!discard;
  const date = (iso?: string) => iso && Number.isFinite(Date.parse(iso))
    ? new Date(iso).toLocaleString(en ? "en-US" : "zh-CN", { dateStyle: "medium", timeStyle: "short" }) : "—";
  const generation = useRef(0);
  const pending = useRef(false);
  const signedIn = account?.kind === "authenticated";
  function stop() {
    ++generation.current;
    if (!pending.current) return;
    pending.current = false;
    return invoke<void>("login_cancel");
  }

  useEffect(() => {
    const id = ++generation.current;
    void invoke<Account>("login_state").then(
      state => { if (generation.current === id) setAccount(state); },
      reason => { if (generation.current === id) setError(errorCode(reason)); },
    ).finally(() => { if (generation.current === id) setBusy(""); });
    return () => { void stop()?.catch(() => {}); };
  }, []);

  function leave(action: Leave, confirmed = false) {
    if (busy === "save" || busy === "logout") return;
    if (dirty && !confirmed) return setDiscard(action);
    setDiscard(undefined);
    if (action === "refresh" || action === "logout") return void run(action);
    if (action === "cancel") {
      setDraft(undefined);
      setError(undefined);
      return;
    }
    void stop()?.catch(() => {});
    onClose();
  }

  async function run(action: "logout" | "refresh" | "save" | Method) {
    if (busy || pending.current) return;
    const id = ++generation.current;
    setBusy(action);
    setError(undefined);
    try {
      let result: Account;
      if (action === "refresh") result = await invoke<Account>("login_profile");
      else if (action === "save") {
        if (!draft || invalid || !dirty) return;
        result = await invoke<Account>("login_update", {
          displayName: draft.name.trim(), bio: draft.bio, revision: account?.revision,
        });
      } else if (action === "logout") result = await invoke<Account>("login_logout");
      else {
        pending.current = true;
        setWaiting(action);
        result = await invoke<Account>("login_start", { method: action });
      }
      if (id !== generation.current) return;
      pending.current = false;
      setDraft(undefined);
      setAccount(result);
      onState(result);
      if ((action === "wechat" || action === "github") && result.kind === "authenticated") onClose();
    } catch (reason) {
      if (id !== generation.current) return;
      let code = errorCode(reason);
      if (action === "refresh" || action === "save") {
        const raw = String(reason && typeof reason === "object" && "code" in reason ? reason.code : reason);
        if (raw === "SESSION") code = "PROFILE_SESSION";
        if (raw === "CONFLICT") code = "PROFILE_CONFLICT";
        if (code === "UNAVAILABLE") code = "PROFILE_UNAVAILABLE";
        if (code === "PROFILE_SESSION") {
          const anonymous = { kind: "anonymous" };
          setDraft(undefined);
          setAccount(anonymous);
          onState(anonymous);
        }
      }
      setError(code);
    } finally {
      if (id === generation.current) {
        pending.current = false;
        setWaiting(undefined);
        setBusy("");
      }
    }
  }

  async function cancel() {
    const request = stop();
    const id = generation.current;
    setBusy("cancel");
    try {
      await request;
      if (id === generation.current) setError("CANCELLED");
    }
    catch (reason) { if (id === generation.current) setError(errorCode(reason)); }
    if (id === generation.current) {
      setWaiting(undefined);
      setBusy("");
    }
  }

  return <div className="modal login-overlay" onClick={e => { if (e.target === e.currentTarget) leave("close"); }}
    onKeyDown={e => {
      if (e.key === "Escape" && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); if (discard) setDiscard(undefined); else leave("close"); }
    }}>
    <section className="modal-box login-panel" role="dialog" aria-modal="true" aria-labelledby="login-title">
      <div className="modal-head">
        <img src={logo} alt="" width="36" height="36" />
        <h2 id="login-title">{signedIn ? t("我的账号", "My account") : t("登录 CheersAI", "Sign in to CheersAI")}</h2>
        <button className="login-plain" aria-label={t("关闭", "Close")} disabled={busy === "save" || busy === "logout"} onClick={() => leave("close")}><X size={18}/></button>
      </div>
      {busy === "load" ? <p role="status">{t("正在加载…", "Loading…")}</p>
        : signedIn ? <>
          <div className="profile-summary">
            <span aria-hidden="true">{Array.from(name.trim())[0] || "C"}</span>
            <div><strong>{name || t("已登录", "Signed in")}</strong>
              <p>{bio || t("暂无简介", "No bio yet")}</p></div>
          </div>
          <dl className="profile-info">
            <dt>{t("注册时间", "Registered")}</dt><dd>{date(account.created_at)}</dd>
            <dt>{t("最近登录", "Last sign-in")}</dt><dd>{date(account.last_login_at)}</dd>
            <dt>{t("登录渠道", "Sign-in method")}</dt>
            <dd>{account.method === "wechat" ? t("微信", "WeChat") : account.method === "github" ? "GitHub" : "CheersAI SSO"}</dd>
          </dl>
          {!account.revision && <p role="status">{t("暂未加载云端资料，请刷新后编辑。","Refresh your online profile before editing.")}</p>}
          {draft && <p className="account-info-note">{t("更改将同步到 CheersAI 统一账号。注册时间、登录时间和登录渠道由系统记录。","Changes apply to your CheersAI account. Registration, sign-in time and method are read-only.")}</p>}
          {draft && <form id="profile-edit" onSubmit={e => { e.preventDefault(); if (!locked) void run("save"); }}>
            <label>{t("昵称", "Nickname")} <small>{length}/40</small>
              <input autoFocus disabled={locked} value={draft.name} aria-invalid={!length || length > 40}
                onChange={e => setDraft({ ...draft, name: e.target.value })}/>
            </label>
            <label>{t("简介", "Bio")} <small>{bioLength}/100</small>
              <textarea rows={3} disabled={locked} value={draft.bio} aria-invalid={bioLength > 100}
                onChange={e => setDraft({ ...draft, bio: e.target.value })}/>
            </label>
          </form>}
          {discard ? <div role="alert">
            <p>{t("有未保存的修改，确定放弃吗？", "Discard unsaved changes?")}</p>
            <div className="profile-actions">
              <button autoFocus onClick={() => setDiscard(undefined)}>{t("继续编辑", "Keep editing")}</button>
              <button onClick={() => leave(discard, true)}>{t("放弃修改", "Discard changes")}</button>
            </div>
          </div> : <div className="profile-actions">
            <button disabled={locked} onClick={() => leave("logout")}>{t("退出登录", "Sign out")}</button>
            <button disabled={locked} onClick={() => leave("refresh")}>{busy === "refresh" ? t("刷新中…", "Refreshing…") : t("刷新资料", "Refresh")}</button>
            {draft ? <>
              <button disabled={locked} onClick={() => leave("cancel")}>{t("取消", "Cancel")}</button>
              <button className="primary" form="profile-edit" disabled={locked || invalid || !dirty}>
                {busy === "save" ? t("保存中…", "Saving…") : t("保存", "Save")}
              </button>
            </> : <button className="primary" disabled={locked||!account.revision} onClick={() => {
              setDraft({ name, bio }); setError(undefined);
            }}>{t("编辑资料", "Edit profile")}</button>}
          </div>}
          {draft && invalid && <p role="alert">{errors.PROFILE_INVALID[en ? 1 : 0]}</p>}
        </> : <>
          {waiting ? <div className="login-wait">
            <strong role="status">{t("正在等待浏览器登录…", "Waiting for browser sign-in…")}</strong>
            <button disabled={busy === "cancel"} onClick={cancel}>{t("取消等待", "Cancel sign-in")}</button>
          </div> : <>
            {methods.map(([key, Icon, label]) =>
              <button key={key} className="login-method" disabled={!!busy} onClick={() => run(key)}>
                <Icon size={20}/>{label}<ExternalLink size={15}/>
              </button>)}
            <button className="login-method" disabled>
              <Smartphone size={20}/>{t("手机号登录（暂未开通）", "Phone sign-in (not yet available)")}
            </button>
          </>}
        </>}
      {error && <p role={error === "CANCELLED" ? "status" : "alert"}>{errors[error][en ? 1 : 0]}</p>}
    </section>
  </div>;
}
