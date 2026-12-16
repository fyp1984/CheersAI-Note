import test from "node:test";
import assert from "node:assert/strict";
import {preview, suggest} from "../src/archivePlan.ts";

const file=rel=>({rel,is_dir:false,children:[]});
const source="old.md";
const tree=[file(source),{rel:"project",is_dir:true,children:[
  file("project/00. 顶层：索引与导航.md"),file("project/11. 清单：验收事项.md")
]}];
const plan=(stem,dir="project")=>preview(tree,source,dir,stem);
test("preview is read only, preserving dates and showing the full destination",()=>{
  const snapshot=structuredClone(tree);
  assert.equal(suggest("2026-12-09 周会.md",0),"261209-周会");
  assert.equal(suggest("old.md",new Date(2026,11,9).getTime()),"261209-old");
  assert.deepEqual(plan("12. 手册：交付流程"),{target:"project/12. 手册：交付流程.md",error:""});
  assert.equal(plan("260101-主题","").error,"");
  assert.deepEqual(snapshot,tree);
});
test("reject unsafe or invalid names and unavailable destinations",()=>{
  for(const name of ["260229-会议","261200-会议","260101-../abc","260101-a\\b","260101-abc.md",
    "260101-abc\u202e","260101-"+ "a".repeat(74),"10. 字：验收事项","10. 清单:验收事项",
    "00. 总览：索引与导航","90. 手册：交付流程","95. 废弃：旧版留存"])
    assert.ok(plan(name).error,name);
  for(const dir of ["../","/tmp","assets",".hidden","missing"])assert.ok(plan("260101-会议",dir).error);
});
test("project entry, numbering, existing files and versions",()=>{
  assert.ok(plan("10. 资源：索引与导航","").error);
  assert.equal(plan("00. 顶层：索引与导航","").error,"");
  assert.ok(plan("11. 清单：验收事项").error);
  assert.ok(plan("11. 清单：不同主题").error);
  assert.ok(plan("11. 清单：验收事项 V3").error);
  assert.equal(plan("11. 清单：验收事项 V1").error,"");
});
