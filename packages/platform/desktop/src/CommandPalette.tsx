import {useState} from "react";
import {useI18n} from "./i18n";
export type CommandEntry={id:string;label:string;shortcut?:string;run:()=>void};
export function CommandPalette({items,close}:{items:CommandEntry[];close:()=>void}){
  const {locale,tr}=useI18n();
  const [query,setQuery]=useState("");
  const [focus,setFocus]=useState(0);
  const visible=items.filter(c=>[c.id,c.label,tr(c.label),c.shortcut??""].some(t=>t.toLowerCase().includes(query.trim().toLowerCase())));
  function execute(entry?:CommandEntry){if(entry){close();entry.run();}}
  return <div className="palette" onClick={close}>
    <div className="palette-box" onClick={e=>e.stopPropagation()}>
      <input autoFocus role="combobox" aria-autocomplete="list" aria-controls="commands" aria-expanded
        aria-activedescendant={visible.length?"command-"+focus:undefined}
        placeholder={tr("输入命令…")} value={query}
        onChange={e=>{setQuery(e.target.value);setFocus(0);}}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing)return;
          if(e.key==="Escape") close();
          if(e.key==="Enter") execute(visible[focus]);
          if(visible.length && (e.key==="ArrowDown" || e.key==="ArrowUp")){
            e.preventDefault();setFocus((focus+visible.length+(e.key==="ArrowDown"?1:-1))%visible.length);
          }
        }}/>
      <ul role="listbox" id="commands" aria-label={tr("命令面板")}>
        {visible.map((item,i)=><li key={item.id} id={"command-"+i} role="option" aria-selected={focus===i}
          onMouseDown={e=>e.preventDefault()} onClick={()=>execute(item)}>{tr(item.label)}<kbd>{item.shortcut}</kbd></li>)}
      </ul>
      {!visible.length&&<p role="status">{locale==="en"?"No matching commands":"无匹配命令"}</p>}
    </div>
  </div>;
}
