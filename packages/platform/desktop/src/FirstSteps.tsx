import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

export function FirstSteps({ en, signedIn, files, plugins, login, revision }: {
  en: boolean; signedIn: boolean; files: () => void; plugins: () => void;
  login: () => void; revision: number;
}) {
  const [problem, setProblem] = useState("");
  const [open, setOpen] = useState(() => !localStorage.getItem("note.setup.seen"));
  useEffect(() => {
    let live = true;
    void invoke<string[]>("check_storage").then(() => {
      if (live) setProblem("");
    }).catch(e => {
      if (live) { setProblem(String(e)); setOpen(true); }
    });
    return () => { live = false; };
  }, [revision]);
  return <section className="first-steps">
    <button aria-expanded={open} onClick={() => {
      if (open) localStorage.setItem("note.setup.seen","1");
      setOpen(!open);
    }}>{problem ? (en?"Check folders":"目录需要检查") : (en?"Getting started":"快速上手")} {open?"−":"+"}</button>
    {open && <>
      {problem && <p role="alert">{problem}</p>}
      <p>{signedIn ? (en?"Signed in. Select your avatar to edit your profile. Notes stay local.":"已登录。点击头像编辑资料，笔记仍保存在本机。") :
        (en?"Save notes locally without signing in. Only transcription needs a speech pack.":"无需登录即可保存本地笔记。仅转写需要语音包。")}</p>
      <button onClick={files}>{en?"1. Check folders":"1. 检查存储目录"}</button>
      <button onClick={plugins}>{en?"2. Set up speech":"2. 配置语音资源"}</button>
      <button onClick={login}>{signedIn?(en?"My account":"我的账号"):(en?"Optional sign-in":"可选 · 登录")}</button>
    </>}
  </section>;
}
