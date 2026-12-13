import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const root=process.argv[2]!; const candidateLabel=process.argv[3]??'after-final';
const median=(xs:number[])=>[...xs].sort((a,b)=>a-b)[Math.floor(xs.length/2)]!;
const fixed=(n:number)=>Math.round(n*100)/100;
const aggregate=(rs:any[])=>{ assert.equal(rs.length,3,'each group must have three repetitions'); assert.ok(rs.every(r=>r.valid && Object.values(r.cdp).every(n=>Number.isFinite(n)) && Number.isFinite(r.frames.missed))); return ({n:rs.length,layouts:median(rs.map(r=>r.cdp.layouts)),layoutMs:fixed(median(rs.map(r=>r.cdp.layoutMs))),styleMs:fixed(median(rs.map(r=>r.cdp.styleMs))),scriptMs:fixed(median(rs.map(r=>r.cdp.scriptMs))),taskMs:fixed(median(rs.map(r=>r.cdp.taskMs))),missed:median(rs.map(r=>r.frames.missed)),commits:median(rs.map(r=>r.commits)),loaf:median(rs.map(r=>r.loaf.count))}); };
let browser:string|undefined; const all:any[]=[];for(const side of ['before','after'])for(const t of [1,4]){ const data=JSON.parse(readFileSync(root+'/'+(side==='after'?candidateLabel:'before-final')+'-t'+t+'.json','utf8')); assert.equal(data.throttle,t); browser??=data.browser; assert.equal(data.browser,browser); for(const r of data.results){assert.equal(r.throttle,t);all.push({...r,side,scenario:r.name.replace(/-\d+$/,'')});} }
const rows:any[]=[];for(const width of [1440,390])for(const t of [1,4])for(const scenario of [...new Set(all.filter(r=>r.width===width).map(r=>r.scenario))]){const result:any={width,throttle:t,scenario,sourceBefore:'before-final',sourceAfter:candidateLabel};for(const side of ['before','after'])result[side]=aggregate(all.filter(r=>r.width===width&&r.throttle===t&&r.scenario===scenario&&r.side===side));rows.push(result)}
writeFileSync(root+'/summary.json',JSON.stringify(rows,null,2));
const names:Record<string,string>={update:'タイトル更新',arrive:'行追加',move:'行移動',pull:'引っぱって更新'};
let md='|幅|CPU|操作|layout回数 前→後|layout ms 前→後|style ms 前→後|script ms 前→後|rAF推定欠落frame 前→後|React commit 前→後|\n|---|---|---|---|---|---|---|---|---|\n';
for(const r of rows){const a=r.before,b=r.after;md+=`|${r.width}|${r.throttle}|${names[r.scenario]}|${a.layouts}→${b.layouts}|${a.layoutMs}→${b.layoutMs}|${a.styleMs}→${b.styleMs}|${a.scriptMs}→${b.scriptMs}|${a.missed}→${b.missed}|${a.commits}→${b.commits}|\n`}
writeFileSync(root+'/matrix.md',md);console.log(md);
