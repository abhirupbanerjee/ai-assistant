import type { Report } from './champ-read';
import { finding } from './champ-report';
import { visualRows } from './champ-visuals';

function text(value:string, limit:number) {
  const input = Array.from(value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\s+/g,' ').trim());
  const shortened = input.length>limit ? input.slice(0,limit-1).join('')+'…' : input.join('');
  return shortened.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
}

// Reserve room for wide glyphs and wrap at word boundaries when possible.
function lines(value:string, units:number, count:number) {
  const rows:string[]=[];
  let rest=value.replace(/\s+/g,' ').trim();
  while(rest && rows.length<count) {
    let width=0, end=0;
    for(const c of rest) {
      width+=/[iIl.,' ]/.test(c) ? .38 : /[MW@%]|[^\x00-\x7F]/.test(c) ? 1.12 : .73;
      if(width>units) break;
      end+=c.length;
    }
    const at=rest.lastIndexOf(' ',end);
    if(end<rest.length && at>end*.6) end=at;
    const last=rows.length===count-1 && end<rest.length;
    rows.push(text(rest.slice(0,end),end+1)+(last?'…':''));
    rest=rest.slice(end).trim();
  }
  return rows;
}

export async function infographic(report:Report) {
  const {default:sharp}=await import('sharp');
  const rows=visualRows(report);
  const heading=lines(report.brief.objective,31,3);
  const extra=Math.max(0,heading.length-1)*43;
  const height=356+extra+rows.length*150;
  const date=new Date(report.created).toISOString().slice(0,16).replace('T',' ')+' UTC';
  const total=rows.length;
  const counts=[
    [total,'Sources'],
    [rows.filter(r=>r.status==='new'||r.status==='changed').length,'New or changed'],
    [rows.filter(r=>r.status==='missing').length,'Missing'],
  ];
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="${height}" font-family="DejaVu Sans, sans-serif">
    <rect width="1200" height="${height}" fill="#fff"/>
    <rect width="1200" height="${174+extra}" fill="#14344b"/>
    <text x="48" y="49" font-size="21" letter-spacing="2" fill="#88e0ce" font-weight="bold">CHAMP  /  PRIVATE BRIEF</text>
    <text x="1152" y="49" text-anchor="end" font-size="20" fill="#fff">${date}</text>
    ${heading.map((line,i)=>`<text x="48" y="${107+i*43}" font-weight="bold" font-size="34" fill="#fff">${line}</text>`).join('')}
    <g transform="translate(0,${extra})">
    <text x="48" y="148" font-size="22" fill="#c2e6ee">${text(report.coverage.toUpperCase(),18)} COVERAGE   /   ${text(report.change.toUpperCase(),20)}</text>
    <rect y="174" width="1200" height="116" fill="#eff6f5"/>
    ${counts.map(([n,title],i)=>`<text x="${48+i*375}" y="248" font-size="46" font-weight="bold" fill="#126b60">${n}</text>
      <text x="${127+i*375}" y="244" font-size="24" fill="#234257">${title}</text>`).join('')}
    ${rows.map(({number,title,label,color,e},i)=>`<g transform="translate(48,${290+i*150})">
      <rect x="0" y="26" width="7" height="72" fill="${color}"/>
      <text x="24" y="52" font-size="23" font-weight="bold" fill="${color}">${label}</text>
      <text x="24" y="87" font-size="19" fill="#526575">Source ${number}</text>
      <text x="206" y="52" font-size="25" font-weight="bold" fill="#14344b">${lines(title,34,1)[0]??''}</text>
      ${lines(finding(e),41,2).map((line,j)=>`<text x="206" y="${87+29*j}" font-size="21" fill="#354f61">${line}</text>`).join('')}
      <path d="M0 149H1104" stroke="#cfdedc"/></g>`).join('')}
    </g>
    <text x="48" y="${height-24}" font-size="19" fill="#526575">Source numbers match the private report. Open it for full findings and links.</text>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
