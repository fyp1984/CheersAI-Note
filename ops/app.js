'use strict';
const el = id => document.getElementById(id);
let revision;
function showLogin(login) {
  el('login').hidden = !login;
  el('panel').hidden = el('logout').hidden = login;
}
async function api(path, body) {
  const r = await fetch('/admin/' + path, body ? {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)
  } : {});
  const result = await r.json();
  if (r.status === 401) showLogin(true);
  if (!r.ok) throw Error(result);
  return result;
}
function run(fn) {
  return async event => {
    event.preventDefault();
    el('msg').textContent = '';
    try { await fn(); } catch (err) { el('msg').textContent = err.message; }
  };
}
function addTier(name='',seconds=0){
  const row=document.createElement('div');
  row.className='tier-row';
  const key=document.createElement('input'), duration=document.createElement('input');
  key.required=duration.required=true;
  key.placeholder='等级名称'; key.pattern='[a-zA-Z][a-zA-Z0-9_\\-]{0,31}';
  key.value=name; duration.type='number'; duration.min='0';duration.value=seconds;
  key.setAttribute('aria-label','等级名称');duration.setAttribute('aria-label','连续录音秒数');
  const remove=document.createElement('button');
  remove.type='button';remove.textContent='移除';remove.onclick=()=>row.remove();
  row.append(key,duration,remove);el('tiers').append(row);
}
el('addTier').onclick=()=>addTier();
function getTiers(){
 const result=Object.create(null);
 for(const row of el('tiers').children){
   const [key,duration]=row.children;
   if(Object.hasOwn(result,key.value))throw Error('等级名称重复');
   result[key.value]=duration.valueAsNumber;
 }
 return result;
}
async function refresh() {
  const s = await api('state');
  revision = s.revision;
  const p = s.policy;
  el('enabled').checked = p.enabled;
  el('status').textContent = (p.enabled ? '已启用' : '已关闭') + ' · 版本 ' + revision;
  for (const k of ['guestSeconds','memberSeconds']) el(k).value = p[k];
  el('tiers').replaceChildren();
  for(const [name,seconds] of Object.entries(p.tiers))addTier(name,seconds);
  el('tier').replaceChildren(new Option('已登录默认',''),...Object.keys(p.tiers).map(k=>new Option(k,k)));
  el('users').replaceChildren();
  for (const [hash,tier] of Object.entries(s.users)) {
    const row = document.createElement('article');
    row.textContent = hash + '\n' + (tier || '已登录默认') + ' ';
    const edit = document.createElement('button'), remove = document.createElement('button');
    edit.type = remove.type = 'button';
    edit.textContent = '编辑';
    remove.textContent = '删除';
    edit.onclick = () => {
      el('identity').value = hash;
      el('hashed').checked = true;
      el('tier').value = tier;
    };
    remove.onclick = run(async () => {
      if (confirm('删除用户 ' + hash + '？')) await save('user',{hash,tier:null});
    });
    row.append(edit,remove);
    el('users').append(row);
  }
  el('audit').replaceChildren(...s.audit.map(([id,time,action,before,after])=>{
    const row = document.createElement('article');
    row.textContent = '#' + id + '  ' + time + '  ' + action + '\n' + before + ' → ' + after;
    return row;
  }));
  showLogin(false);
}
async function save(path,data) {
  await api(path,{revision,...data});
  el('user').reset();
  await refresh();
  el('msg').textContent = '已保存';
}
el('login').onsubmit = run(async ()=>{
  const code = el('code').value.trim();
  el('code').value = '';
  await api('login',{code});
  await refresh();
});
el('logout').onclick = run(async ()=>{await api('logout',{}); location.reload();});
el('policy').onsubmit = run(()=>save('policy',{policy:{
  enabled:el('enabled').checked, guestSeconds:el('guestSeconds').valueAsNumber,
  memberSeconds:el('memberSeconds').valueAsNumber, tiers:getTiers()
}}));
el('user').onsubmit = run(async ()=>{
  let hash = el('identity').value.trim();
  if(!hash)throw Error('请输入用户标识');
  if (!el('hashed').checked) {
    const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(hash));
    hash = Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('');
  }
  await save('user',{hash,tier:el('tier').value});
});
refresh().catch(err=>{showLogin(true); if(err.message !== '请登录') el('msg').textContent=err.message;});
