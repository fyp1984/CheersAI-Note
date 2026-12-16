"""Administrator runs this script from their own terminal, never pass a password in argv."""
import getpass,json,re,subprocess,sys
if not sys.stdin.isatty():
    raise SystemExit('请在本机交互式终端运行，不要在聊天中输入授权码。')
host=input('发信 SMTP 主机 [smtp.qq.com] ').strip() or 'smtp.qq.com'
port=int(input('TLS 端口 [465] ').strip() or '465')
user=input('发信邮箱（须开通 SMTP） ').strip()
if port not in (465,587) or not re.fullmatch(r'[a-zA-Z0-9.-]+',host) or not re.fullmatch(r'[\w.+-]+@[a-zA-Z0-9.-]+',user):
    raise SystemExit('检查主机、邮箱和端口，仅支持 465 或 587。')
password=getpass.getpass('发信账号授权码（隐藏输入） ')
if not password:raise SystemExit('缺少授权码')
command="""set -eu
sudo -n install -d -m700 /etc/note-feedback
sudo -n install -m600 /dev/stdin /etc/note-feedback/smtp.new
sudo -n mv /etc/note-feedback/smtp.new /etc/note-feedback/smtp.json
sudo -n install -d -m755 /etc/systemd/system/note-feedback.service.d
printf '%s\n' '[Service]' 'LoadCredential=smtp.json:/etc/note-feedback/smtp.json' | sudo -n tee /etc/systemd/system/note-feedback.service.d/mail.conf >/dev/null
sudo -n systemctl daemon-reload
sudo -n systemctl restart note-feedback
sudo -n systemctl is-active note-feedback
"""
subprocess.run(['ssh','-T','cheersai-sso',command],input=json.dumps(dict(host=host,port=port,user=user,password=password)).encode(),check=True)
print('已安装服务端邮件配置，已排队反馈将自动重试。请核对实际收件状态。')
