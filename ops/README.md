# CheersAI Note 本地运营后台

服务只绑定 `127.0.0.1:47862`。启动前生成一次性管理员登录码，登录码有效 5 分钟且使用一次即失效。

```sh
cd $HOME/Documents/WorkSpace/CheersAI/subproducts/CheersAI-Note
python3 ops/server.py login
python3 ops/server.py
```

浏览器打开 http://127.0.0.1:47862/ 。数据写在 `~/Library/Application Support/CheersAI-Note/ops/console.sqlite3`，目录自动设置为 `0700`。可用 `NOTE_OPS_HOME` 指定受控的本地数据目录。服务不应通过代理或端口转发暴露。

## API

`GET /api/policy` 返回策略公共字段。`GET /api/policy?user=<64位小写SHA-256>` 只追加该用户的 `tier` 字符串。接口拒绝非本地 Host、跨站请求和带浏览器来源标记的请求。`users` 永不出现在该接口响应中。策略默认 `enabled=false`，时长 `0` 表示无限制。

管理员端点均要求 HttpOnly、SameSite Strict 会话。策略和用户分配要求版本号，修改按 SQLite 事务写入最近 100 条审计记录。

## 测试

```sh
python3 -m unittest discover -s ops -v
```

浏览器验收脚本使用 Playwright，测试证据在 `/tmp/note17/ops47862/`。

## 与客户端联调

当前是 macOS 本地运营试验台，未接管云端用户。后台的用户管理是 SSO 主体与会员等级的对应关系，不会创建、编辑或删除 SSO 账号。请从已获授权的身份管理系统获取 sub。浏览器只把其 SHA-256 发给本机控制台，哈希仍属于可关联标识。

1. 启动后台后，用命令生成一次性登录码。使用本机浏览器打开 http://127.0.0.1:47862/ 。新登录会终止旧的管理员会话。
2. 在隔离环境中可将访客填为 360、已登录默认值填为 0，再添加 student 等级并填写 900。数值均为秒。保存后再分配等级。当前持久库默认关闭，请避免在真实录音时改动。
3. 完全退出 Note 后，从终端启动本机联调客户端。普通双击启动默认不查询策略。

```sh
NOTE_OPERATIONS_URL=local "/Applications/CheersAI Note.app/Contents/MacOS/cheersai-note-desktop"
```

4. 客户端开始录音时读取策略。访客模式按后台设置的固定间隔暂停，手动继续后重新计时。已登录时优先采用指定等级，否则采用已登录默认值。暂停期间不累计。录音开始后本次规则固定，下次开始才重新读取。后台关闭、断开、响应非法或登录状态无法确认时保持可录音。
5. 关闭策略并保存，退出客户端后正常启动即可恢复默认。重启机器后可重新运行 python3 ops/server.py，数据库保留。不要把登录码放进命令参数、截图或日志。

编译期可预留 HTTPS 策略端点。当前本地控制台不支持直接公网部署。线上版本需要独立的可信授权接口，以 SSO 身份签发短时权益、限制可见字段并验证策略版本。当前客户端的离线放行策略不能用于强制计费。
