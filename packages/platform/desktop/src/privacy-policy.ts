export const PRIVACY_SUMMARY = [
  { item: "音频", collected: "本机处理", detail: "录音与回听索引加密保存，不上传。录音锁限制应用内访问，不删除文件。" },
  { item: "笔记与导出", collected: "本机明文", detail: "Markdown、草稿和导出的 WAV 不受录音锁保护。有权限的应用可读取或同步。" },
  { item: "在线模型", collected: "按需发送", detail: "模型只接收脱敏文本。若启用远程 Vault，原文将先发送至该服务。" },
  { item: "设备信息", collected: "本机检查", detail: "用于判断本地模型的安装条件。" },
  { item: "身份信息", collected: "可选", detail: "微信或 GitHub 登录通过统一认证服务验证身份，本地使用无需登录。" },
];

export const PRIVACY_SUMMARY_EN = [
  { item: "Audio", collected: "On device", detail: "Recordings and playback indexes are encrypted and never uploaded. The recording lock restricts in-app access without deleting files." },
  { item: "Notes and exports", collected: "Local plaintext", detail: "The recording lock does not protect Markdown files, drafts or exported WAVs. Apps with access can read or sync them." },
  { item: "Online models", collected: "Sent on request", detail: "Models receive redacted text. Remote Vault receives the original text when enabled." },
  { item: "Device information", collected: "Local checks", detail: "Used to check installation requirements for local models." },
  { item: "Identity", collected: "Optional", detail: "WeChat and GitHub sign-in use the identity service. Local use requires no sign-in." },
];

export const PRIVACY_FULL = `
# 隐私政策

## 一、我们收集什么与我们如何使用
录音在本机处理和转写，不上传。录音与回听索引加密保存在本机。应用在本机检查设备配置，判断是否满足本地模型的安装条件。

## 二、存储与安全 · 录音锁
录音使用 AES-256-GCM 加密，主密钥由系统钥匙串管理。回听时在内存中解密。锁定会停止回听并限制应用内的录音访问，不会删除文件。解锁后可再次回听。你可以设置是否允许启动时自动解锁。录音锁不提供独立密码。

## 三、明文文件与其他应用
Markdown 笔记（包括写入笔记的转写文本）、草稿和另存的 WAV 均为明文，不受录音锁保护。有文件权限的应用可读取、复制或同步这些文件。请避免将敏感文件保存在共享或自动同步目录。选择在 Obsidian 或默认应用中打开笔记时，该应用可访问相应内容。

## 四、共享与第三方 · 在线模型与登录
使用在线模型生成清单或摘要等内容时，应用先校验加密的脱敏结果，有效期为 24 小时。无有效结果时，原文及已选资料会交给 Vault 脱敏。默认在本机处理。配置私网 Vault 后，原文和主动添加的敏感词将经 HTTPS 发送至该地址。模型仅接收脱敏文本。局域网 Ollama 使用未加密的 HTTP。脱敏后的文本仍可能包含敏感信息。选择微信或 GitHub 登录时，系统浏览器会打开统一认证服务。应用读取账号标识、昵称、简介和注册及登录时间。修改昵称和简介会同步到统一账号。刷新凭据加密保存在本机，密钥由系统钥匙串管理。退出仅清除本设备登录，不清除浏览器登录。本地使用无需登录。

## 五、你的权利 · 管理数据
你可以在本机管理笔记、录音和导出文件。删除笔记会将其移入笔记库的 .trash 目录。导出的 WAV 和其他应用创建的副本需要单独管理。

## 六、联系我们
在「帮助与反馈」点击提交后，反馈文字和随机编号通过 HTTPS 发往 CheersAI 服务，由服务端转交 103456686@qq.com。服务端邮件队列最长保留 7 天，投递成功后清空队列正文。请勿填写密钥、个人信息或笔记原文。也可自行复制反馈或使用微信。
`;

export const PRIVACY_FULL_EN = `
# Privacy Policy

## 1. What we collect and how we use it
Recordings are processed and transcribed on your device and are never uploaded. Recordings and playback indexes are encrypted at rest on your device. The app checks your device specifications locally to determine whether you can install local models.

## 2. Storage and security · Recording lock
Recordings use AES-256-GCM encryption. The system keychain manages the master key. Audio is decrypted in memory for playback. Locking stops playback and restricts access to recordings within the app without deleting files. Unlock to resume access. You can choose whether to allow automatic unlocking at launch. The recording lock has no separate password.

## 3. Plaintext files and other apps
Markdown notes (including transcripts saved in notes), drafts and exported WAV files are stored in plaintext outside the protection of the recording lock. Apps with file access can read, copy or sync them. Avoid shared or automatically synced folders for sensitive files. When you open a note in Obsidian or your default app, that app can access its contents.

## 4. Sharing and third parties · Models and sign-in
When you use an online model for tasks such as generating checklists or summaries, The app checks for a valid encrypted redaction result (24 hours). Otherwise Vault processes the original text and selected references locally by default. If you configure a remote Vault, it receives original text and submitted sensitive terms over HTTPS. Only redacted text goes to models. LAN Ollama uses unencrypted HTTP. Redacted text may still contain sensitive information. WeChat and GitHub sign-in open the identity service in your browser. The app reads your account ID, display name, bio and registration and sign-in times. Edits sync to your CheersAI account. Refresh credentials are encrypted locally with a key held in the system keychain. Local sign-out does not sign out your browser. You can use the app locally without signing in.

## 5. Your rights · Managing your data
You can manage notes, recordings and exports on your device. Deleting a note moves it to the .trash folder in your vault. Manage exported WAV files and copies made by other apps separately.

## 6. Contact
Submitting sends your text and a random ID over HTTPS to CheersAI for email delivery to 103456686@qq.com. The queue keeps submissions for up to seven days and clears message text after SMTP acceptance. Omit private content.
`;
