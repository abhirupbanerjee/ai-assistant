const languages=new Map(Object.entries({
  html:'html',htm:'html',css:'css',js:'js',jsx:'js',mjs:'js',cjs:'js',
  ts:'ts',mts:'ts',cts:'ts',tsx:'tsx',py:'py',json:'json',
}));
export function syntaxLanguage(path:string) {
  return languages.get(path.slice(path.lastIndexOf('.')+1).toLowerCase());
}
