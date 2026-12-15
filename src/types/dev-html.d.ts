// Next's bundled HTML parser reads inert markup. Keep the used surface narrow.
declare module 'next/dist/compiled/node-html-parser' {
  interface Element {
    range: [number,number];
    textContent:string;
    getAttribute(key:string):string|undefined;
    querySelectorAll(selector:string):Element[];
  }
  export function parse(source:string):Element;
}
