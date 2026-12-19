import type { Solution } from '../src/lib/projects/model';
declare function engine(model: Solution): {
  calculate: (id: string, entity?: string, period?: string, loss?: number | 'fixed', precise?:boolean) => number | null;
  ask: (
    question: string,
    entity?: string,
    period?: string,
    previous?: string,
  ) => {
    text: string;
    key?: string;
    entity: string;
    period: string;
    view: string;
    status: string;
    evidence: string[];
  };
  format: (value: number | null, unit?: string) => string;
};
export = engine;
