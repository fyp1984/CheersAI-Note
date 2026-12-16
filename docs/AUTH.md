# CheersAI Note 登录配置与运维

本文记录 Note 桌面端接入相邻 `../CheersAI-SSO`（Casdoor）的配置约定。域名、组织名、应用名和 Client ID 均使用示例，部署时替换为实际值。

## 1. 发行版内置配置

rc14 起终端用户无法查看或修改配置。编译时固定 SSO 根地址、公开客户端 ID 和提供商名称，不再读取用户目录 sso.json。以下是维护人员核对的参数示例。

| 设置 | 示例 | 用途 |
|---|---|---|
| SSO 根地址 `url` | `https://sso.example.invalid` | Casdoor 前端授权地址和后端 API 的根地址 |
| `client_id` | `note-desktop-client-id` | 公开的 OAuth Client ID，可随授权请求发送 |
| `wechat` | `WeChat` | Casdoor 应用中微信 Provider 的**名称** |
| `github` | `GitHub` | Casdoor 应用中 GitHub Provider 的**名称** |

`client_secret`、微信 AppSecret、GitHub Client Secret、短信服务商密钥 均不得放进客户端、安装包、仓库或文档示例。运行时取得的令牌不得写入配置或日志。

## 2. Casdoor 应用配置

在 SSO 管理端选择或创建业务组织，确认未禁用登录。创建 Note 专用应用，将 Organization 指向该组织，保存后复制应用的公开 Client ID 给 Note。此版本默认允许 `authorization_code`。还需要在应用 Grant types 中勾选 `refresh_token` 才能刷新登录态。使用 openid 和 profile 范围。请核对 OIDC 发现文档、授权地址和 API 使用相同的 HTTPS 源。应用的回调地址登记为

```text
http://127.0.0.1:38471/callback
```

这是 Note 本地回环监听器的固定回调路径。不要登记 `/api/callback`，也不要把示例域名提交到第三方平台。若平台要求精确匹配，协议、主机、端口、路径都必须完全一致。

将两个 OAuth Provider 加入 Note 应用的 Providers 列表，分别开启 Can Sign In。首次登录时，SSO 在应用所属组织内查找已绑定身份，再按绑定规则匹配已有账号。只有未匹配且需要新建 OAuth 用户时，才需同时满足以下条件。

- 应用 `Enable Sign Up` 已开启
- 对应 Provider 的 `Can Sign Up` 已开启
- 满足应用的邀请策略和注册必填项

已有用户的外部账号匹配遵循 Casdoor Provider 的绑定规则。运维修改绑定规则前，应先确认不会把多个身份错误合并。

## 3. Provider 配置

### 微信开放平台网站应用

在微信开放平台创建“网站应用”，使用平台实际提供的 AppID 和 AppSecret。Casdoor Provider 类别选择 `OAuth`，类型选择 `WeChat`，Provider 名称设置为示例中的 `WeChat`，将 AppID 和 AppSecret 分别填入主 Client ID 和 Client Secret。微信开放平台的授权回调域填写 `sso.example.invalid`。系统浏览器扫码时，SSO 发送的完整 `redirect_uri` 为

```text
https://sso.example.invalid/callback
```

这里的地址是 Casdoor 处理微信回调的地址，域名只作示例。SSO 默认用浏览器当前源拼接路径，若应用设置了 `forcedRedirectOrigin`，微信与 GitHub 均优先使用该源。网站应用使用 `/connect/qrconnect`，scope 为 `snsapi_login`，并将微信返回结果继续带回 Casdoor 的 `/callback`。微信 AppSecret 只在 SSO 服务端保存。

### GitHub OAuth App

在 GitHub Developer settings 创建 OAuth App。Homepage URL 和 Authorization callback URL 使用实际 SSO 公网地址。Authorization callback URL 示例为

```text
https://sso.example.invalid/callback
```

Casdoor Provider 类别选择 `OAuth`，类型选择 `GitHub`，Provider 名称设置为 `GitHub`，填入 GitHub Client ID 和 Client Secret。Casdoor 发起授权时请求 `user:email` 和 `read:user`，回调仍由 SSO 的 `/callback` 接收。GitHub Client Secret 只在 SSO 服务端保存。

### 手机号 SMS 登录

1. 在 SSO 新建类别为 `SMS` 的 Provider，选择已开通的服务商。按对应适配器填写服务端凭据、已审核签名和验证码模板，参数以服务商实际配置为准。
2. 将该 Provider 加入 Note 应用，确认发送用途和目标国家区号能匹配通道。
3. 在应用的登录方式（`signinMethods`）中把 `Verification code` 移到第一位，规则选 `Phone only`。登录页按第一项确定默认方式。检查登录页布局包含手机号输入、验证码和登录按钮。
4. 在应用所属组织内预建用户并绑定手机号，或先通过允许的注册流程建号。用已绑定号码试发并完成验证。

手机号当前禁用，开通并验证供应商后再发布入口。

手机号验证码登录的前提是手机号对应的 Casdoor 用户已经存在，且应用允许该登录项。验证码验证成功后，Note 通过 `/api/userinfo` 获取登录用户信息。

## 4. 授权流程与参数

Note 使用系统浏览器 OAuth 授权码流程，PKCE 的 `code_challenge_method` 固定为 `S256`。客户端每次登录生成随机 `code_verifier`，保存到本次授权状态，计算

```text
BASE64URL(SHA256(code_verifier))
```

作为 `code_challenge`（去掉末尾填充符）。授权请求至少包含 `client_id`、`redirect_uri`、`response_type=code`、`state`、`code_challenge` 和 `code_challenge_method=S256`。收到本地回调后校验 `state`，不匹配时终止。换 token 时通过 POST 提交 `grant_type=authorization_code`、授权码、同一个 `redirect_uri`、`client_id` 和原始 `code_verifier`。不要在 Note 中提交 Client Secret。

Casdoor 端实际端点为

```text
授权  https://sso.example.invalid/login/oauth/authorize
换 token  https://sso.example.invalid/api/login/oauth/access_token
用户信息  https://sso.example.invalid/api/userinfo
```

### Provider hint

- 微信授权入口使用 `provider_hint=WeChat`
- GitHub 授权入口使用 `provider_hint=GitHub`
- 手机号入口暂未开通，客户端不发起请求

`provider_hint` 的值必须是 Casdoor Provider 的名称，区分大小写。若实际名称为 `wechat` 或 `github`，就原样填写小写名称。名称不匹配或未允许登录时，快捷跳转可能退回普通登录页。登录页面会按名称选择对应 Provider。回调地址始终是 `http://127.0.0.1:38471/callback`。

## 5. 用户信息、退出和安全边界

登录完成后，Note 使用 Bearer access token 调用 `GET /api/userinfo`，获取账号标识和显示名并校验 issuer 和 audience。刷新令牌加密保存到本机 note-sessions，系统钥匙串保存按服务与客户端隔离的密钥引用。访问令牌仅用于后端身份与资料请求，不回传给前端。若服务端未签发刷新令牌，重启或过期后需要手动重新登录。客户端退出只清除本地客户端会话和状态，不调用 SSO 全局退出，也不撤销 Casdoor、微信或 GitHub 会话。因此下次授权可能直接复用浏览器已有登录态。

排障时检查以下项目

1. Note 四项设置中的 SSO 根地址、公开 Client ID 和两个 Provider 名称是否与 Casdoor 实际值一致。
2. 回调是否精确为 `http://127.0.0.1:38471/callback`，第三方平台回调是否精确指向 Casdoor 的 `/callback`。
3. 授权请求是否使用 `S256`，换 token 时是否使用同一个 verifier。
4. 微信、GitHub 的 `provider_hint` 是否分别等于 Provider 名称，手机号是否没有 hint。
5. 应用 `Enable Sign Up`、Provider `Can Sign Up`、组织状态和手机号已有用户条件是否满足。
6. `/api/userinfo` 是否使用有效 access token，退出后是否仅清除了本地会话。

## 6. 源码核验范围

本说明依据相邻 `../CheersAI-SSO` 工作树当前源码核验，重点包括 `web/public/ProviderHintRedirect.js`、`web/src/auth/Provider.js`、`web/src/auth/LoginPage.js`、`controllers/auth.go`、`controllers/verification.go`、`object/application.go`、`object/token_oauth.go`、`object/wellknown_oidc_discovery.go` 和 `routers/router.go`。第三方平台后台字段和审核要求可能随平台变化，本文只记录源码实际使用的参数，不代填平台未核实的字段。

## rc16 钥匙串与更新

恢复登录时读取系统凭据。已有 v2 会话在刷新时复用密钥引用，以新随机 nonce 原子替换本机密文。刷新值未变化时不写入。初次登录、旧格式迁移、退出仍需系统凭据操作。后台轮询遇到 KEYCHAIN 错误后暂停，用户可以主动打开账号面板。进入模型设置不读取已有 API Key。

macOS 发行构建应保持 bundle ID 和 Developer ID 签名身份稳定，完成公证，分别用干净安装和覆盖升级核对钥匙串访问。参阅 [Apple TN2206](https://developer.apple.com/library/archive/technotes/tn2206/_index.html)。应用升级签名和 macOS 代码签名用途不同。不要扩大钥匙串 ACL，不向脱敏服务转发会话或录音密钥。
