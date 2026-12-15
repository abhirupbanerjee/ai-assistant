// Reference pixels inform visual choices only. Never reproduce reference markup,
// text or assets in a generated project.
export type Design={layout:'split'|'center'|'editorial';dark:boolean;accent:string};
export const initialDesign:Design={layout:'split',dark:false,accent:'#116654'};
export type SiteBrief={name:string;brief:string;sections:string;design:Design};

export function sampleDesign(pixels:Uint8ClampedArray):Design {
  // A 48 × 32 thumbnail. Compare upper-page texture between the two halves.
  if (pixels.length!==48*32*4) throw Error('Could not sample this image.');
  const light:number[]=[],edges=[0,0];
  const colors=new Map<number,number>();
  for (let i=0;i<pixels.length;i+=4) {
    const [r,g,b]=pixels.subarray(i,i+3);
    const l=(r*299+g*587+b*114)/1000;
    const x=(i/4)%48,y=Math.floor(i/192);
    if (x && y<22) edges[Number(x>=24)]+=Math.abs(light.at(-1)!-l);
    light.push(l);
    const saturation=Math.max(r,g,b)-Math.min(r,g,b);
    if (saturation>42 && l>30 && l<224) {
      const key=((r&240)<<16)|((g&240)<<8)|(b&240);
      colors.set(key,(colors.get(key)??0)+saturation);
    }
  }
  const [accent]=[...colors].sort((a,b)=>b[1]-a[1])[0]??[];
  return {dark:light.sort((a,b)=>a-b)[768]<119,
    layout:Math.max(...edges)>1.45*Math.min(...edges)?'split':edges[0]+edges[1]>20000?'editorial':'center',
    accent:accent===undefined?initialDesign.accent:'#'+accent.toString(16).padStart(6,'0')};
}

const escape=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export function generatePage({name,brief,sections,design}:SiteBrief) {
  const {layout,dark,accent}=design;
  if (!/^#[0-9a-f]{6}$/i.test(accent) || !['center','split','editorial'].includes(layout)) throw Error('Invalid design.');
  const rows=sections.split('\n').map(x=>x.trim()).filter(Boolean).slice(0,8);
  const title=escape(name.trim()),intro=escape(brief.trim());
  const content=rows.map((row,i)=>{
    const [label,...copy]=row.split('|');
    const heading=escape(label.trim()),description=escape(copy.join('|').trim());
    return description?`<details ${i===0?'open':''}><summary>${heading}</summary><p>${description}</p></details>`:`<h3>${heading}</h3>`;
  }).join('\n');
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
:root{--ink:${dark?'#faf8f1':'#19211e'};--paper:${dark?'#141b20':'#faf9f5'};--accent:${accent}}
*{box-sizing:border-box}
body{margin:0 auto;width:min(88%,1170px);background:var(--paper);color:var(--ink);font:1rem/1.6 system-ui,sans-serif;overflow-wrap:anywhere}
a{color:inherit;text-underline-offset:.3em}
nav,footer{display:flex;align-items:center;justify-content:space-between;gap:1.5rem;padding:1.6rem 0;border-bottom:1px solid}
nav b:before{content:"";display:inline-block;background:var(--accent);width:1em;height:1em;border-radius:50%;margin-right:.6em}
.hero{display:grid;align-items:center;gap:5vw;padding:clamp(48px,8vw,120px) 0;${layout==='split'?'grid-template-columns:1.15fr 1fr':layout==='center'?'text-align:center;justify-items:center':'border-top:10px solid var(--accent)'}}
h1{margin:0;font:${layout==='editorial'?'500 clamp(3rem,9vw,8rem)/1 Georgia,serif':'750 clamp(2.9rem,6vw,6.5rem)/1 system-ui'};letter-spacing:-.055em}
p{max-width:60ch;white-space:pre-line;margin:1.4em ${layout==='center'?'auto':'0'};font-size:clamp(1rem,1.7vw,1.26rem)}
.art{position:relative;overflow:hidden;background:var(--accent);aspect-ratio:5/4;border-radius:50% 50% 0 0}
.art:before,.art:after{content:"";position:absolute;inset:16% 20% -30%;border-radius:50% 50% 0 0;background:var(--paper)}
.art:after{inset:35% 33% -10%;background:var(--ink)}
.cta{display:inline-block;background:var(--ink);color:var(--paper);text-decoration:none;padding:.85em 1.65em;border-radius:3em}
.cta:hover{box-shadow:0 0 0 4px var(--accent)}
#explore{border-top:2px solid;padding:2rem 0 4rem;display:grid;grid-template-columns:1fr 2fr;gap:2rem}
h2,h3{margin:0}
details,h3{padding:1.3rem 0;border-bottom:1px solid}
summary{cursor:pointer;font-weight:650;font-size:1.25rem}
footer{border-top:1px solid;border-bottom:0}
@media(max-width:740px){.hero,#explore{grid-template-columns:1fr}.art{width:min(80%,330px);margin:auto}nav{flex-wrap:wrap}}
</style></head>
<body id="top">
<nav aria-label="Main"><b>${title}</b><a href="#explore">${rows.length?'Explore':'About'}</a></nav>
<main>
<section class="hero"><div><h1>${title}</h1>${rows.length?'\n<p>'+intro+'</p>':''}
<a class="cta" href="#explore">${rows.length?'Explore':'About us'} ↓</a></div>
${layout==='split'?'<div aria-hidden="true" class="art"></div>':''}</section>
<section id="explore"><h2>${rows.length?'Explore':'About'}</h2><div>${content||'<p>'+intro+'</p>'}</div></section>
</main>
<footer><strong>${title}</strong><a href="#top">Back to top ↑</a></footer>
</body></html>`;
}

export function proposedFix(path:string,source:string) {
  if (!path.endsWith('.html') || !/<\/head\s*>/i.test(source)) return;
  const changes:string[]=[];
  if (!/<meta\s+[^>]*name\s*=\s*["']?viewport\b/i.test(source))
    changes.push('<meta name="viewport" content="width=device-width, initial-scale=1">');
  if (!/data-dev-responsive/i.test(source))
    changes.push('<style data-dev-responsive>\nimg,video,canvas{max-width:100%;height:auto}\npre{overflow:auto}\n@media(max-width:740px){main{max-width:100%;overflow-wrap:anywhere}main>*{min-width:0;max-width:100%}}\n</style>');
  return changes.length?source.replace(/<\/head\s*>/i,changes.join('\n')+'\n$&'):undefined;
}
