const {readdirSync,readFileSync}=require('node:fs');
const path=require('node:path');
const desk=path.resolve(__dirname,'../../packages/platform/desktop');
const ts=require(desk+'/node_modules/typescript');
const dir=desk+'/src/';
const api={};
const js=ts.transpileModule(readFileSync(dir+'i18n.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
new Function('exports','require',js)(api,()=>({createContext:()=>({})}));
const i=api.makeI18n('en');
let checked=0,missing=0;
for(const file of readdirSync(dir).filter(f=>/\.tsx?$/.test(f))){
 const src=ts.createSourceFile(file,readFileSync(dir+file,'utf8'),ts.ScriptTarget.Latest,true);
 function visit(n){
  if(ts.isCallExpression(n)&&n.arguments.length&&ts.isStringLiteral(n.arguments[0])){
    const id=n.expression.getText(src).split('.').at(-1);
    const v=n.arguments[0].text;
    if(id==='T'||id==='tr'||id==='t'){
      const pair=id==='t' && n.arguments.length===2 && ts.isStringLiteral(n.arguments[1]);
      const translated=pair?n.arguments[1].text:id==='t'?i.t(v):i.tr(v);checked++;
      if(!translated.trim()||/\p{Script=Han}/u.test(translated)||(id==='t'&&translated===v)){
        console.log(file,src.getLineAndCharacterOfPosition(n.getStart()).line+1,v);missing++;
      }
    }
  }
  ts.forEachChild(n,visit);
 }
 visit(src);
}
console.log({checked,missing});if(missing)process.exitCode=1;
