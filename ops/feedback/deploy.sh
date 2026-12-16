#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
dst=$(ssh cheersai-sso 'mktemp -d /home/sso/note-feedback.XXXXXXXX')
scp -q server.py location.conf note-feedback.service "cheersai-sso:$dst/"
ssh cheersai-sso "cd '$dst' && sudo -n bash -s" <<'REMOTE'
set -eu
nginx -t
install -d -m755 /opt/note-feedback
install -m644 server.py /opt/note-feedback/server.py
install -m644 note-feedback.service /etc/systemd/system/note-feedback.service
systemctl daemon-reload
systemctl enable note-feedback
systemctl restart note-feedback
sleep 1
systemctl is-active note-feedback
cfg=/etc/nginx/conf.d/cheersai.conf
cp -p "$cfg" ./nginx.before
printf 'limit_req_zone $binary_remote_addr zone=note_feedback:1m rate=3r/m;\n' > /etc/nginx/conf.d/00-note-feedback.conf
install -m644 location.conf /etc/nginx/snippets/note-feedback.conf
python3 - <<'PY'
from pathlib import Path
p=Path('/etc/nginx/conf.d/cheersai.conf')
s=p.read_text()
anchor='    location = /@vite/client {'
i=s.index(anchor,s.index('server_name sso.cheersai.cloud;',s.index('server_name sso.cheersai.cloud;')+1))
if 'include /etc/nginx/snippets/note-feedback.conf;' not in s:
 p.write_text(s[:i]+'    include /etc/nginx/snippets/note-feedback.conf;\n\n'+s[i:])
PY
if ! nginx -t; then cp -p ./nginx.before "$cfg"; exit 1; fi
systemctl reload nginx
REMOTE
