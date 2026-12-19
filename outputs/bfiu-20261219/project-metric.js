// Approved project metric
(()=>{
const metric={"alias":"K05","name":"TPR window coverage","unit":"%","version":2,"values":[{"period":"Q1 2026","value":80},{"period":"Q2 2026","value":90},{"period":"Q3 2026","value":80}]};
const panel=document.createElement('details');
panel.id='project-metric';
const title=document.createElement('summary');
title.textContent=metric.alias+' · '+metric.name+' · Sector · v'+metric.version;
const period=document.createElement('select');
period.setAttribute('aria-label','Approved metric period');
const output=document.createElement('output');
for(const row of metric.values)period.add(new Option(row.period,row.period));
period.selectedIndex=metric.values.length-1;
function show(){
const row=metric.values[period.selectedIndex];
output.textContent=row.period+' · '+(row.value===null?'Missing data':row.value+' '+metric.unit);
}
period.addEventListener('change',show);
panel.append(title,period,output);
document.body.append(panel);
show();
})();