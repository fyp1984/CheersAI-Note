# Note 反馈发信

终端用户在「帮助 → 帮助与反馈」输入问题并点击「提交反馈」。服务端固定发送至 103456686@qq.com，不附加笔记、录音、日志和设备标识。排队仅表示服务器已接收，未确认投递。

## 启用发信

在已配置 SSH 主机别名 cheersai-sso 的管理员 Mac 上执行以下命令，确认本机终端有管理员服务器访问权限。

```sh
cd "$HOME/Documents/WorkSpace/CheersAI/subproducts/CheersAI-Note"
python3 ops/feedback/configure-mail.py
```

输入发件 SMTP 主机、端口、发信邮箱和该邮箱的 SMTP 授权码。默认使用 smtp.qq.com 的 TLS 465 端口。授权码只在终端隐藏输入，不要粘贴到对话或工单。发信邮箱与收件地址可不同。该脚本会替换反馈服务专属配置并重启该服务。启用后，先前尚未过期的排队内容将自动尝试发送。重复部署不写入邮箱配置。

## 验收与排查

1. 打开 Note，输入不含真实资料的测试文字，提交一次。队列正常返回 202。同一编号与相同正文重试不会重复入队。
2. 确认收件箱或垃圾邮件。SMTP 接受只表示发信服务已接收，不保证进入收件箱。
3. 管理员可执行 `ssh cheersai-sso 'sudo systemctl status note-feedback --no-pager'`。日志标注投递失败或接收结果，不记录正文。若发件邮箱被拒绝，重新检查授权码、端口和服务权限。
4. 服务端使用 0600 SQLite 文件。成功提交给 SMTP 后移除队列正文，失败时退避重试，最长保存 7 天。限流为单个 IP 每分钟 3 次并带短时突发，服务全局每小时最多 60 条。仅在明确提交时上传，不支持附件。

## 服务运维

Python 3.10+，仅监听 127.0.0.1:47868，经 Nginx HTTPS 反代。管理员可在仓库根运行 bash ops/feedback/deploy.sh 部署。运行单测需进入 ops/feedback 后执行 python3 -m unittest -v，测试用临时库、模拟 SMTP，不产生真实邮件。
