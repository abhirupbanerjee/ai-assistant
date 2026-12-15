export const supported=(path:string)=>/\.(?:html?|[cm]?[jt]sx?|css|py)$|(?:^|\/)(?:package\.json|tsconfig\.json|requirements\.txt|Dockerfile)$/i.test(path);
