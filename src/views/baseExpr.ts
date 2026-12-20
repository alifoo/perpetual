import { resolveLink, type VaultFile } from "../vault";

/**
 * A linguagem das Bases do Obsidian (filtros e fórmulas): parser próprio, sem
 * eval, com os operadores, os campos file.* e as funções e métodos mais usados.
 */

type Node =
  | { t: "lit"; v: unknown }
  | { t: "id"; name: string }
  | { t: "mem"; obj: Node; prop: string }
  | { t: "idx"; obj: Node; index: Node }
  | { t: "call"; callee: Node; args: Node[] }
  | { t: "un"; op: string; x: Node }
  | { t: "bin"; op: string; a: Node; b: Node }
  | { t: "list"; items: Node[] };

type Tok = { k: "num" | "str" | "id" | "op" | "eof"; v: string };

const OPS = ["==", "!=", ">=", "<=", "&&", "||", ">", "<", "+", "-", "*", "/", "%", "!", "(", ")", "[", "]", ",", "."];

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i] ?? "";
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9]/.test(c)) {
      const m = /^\d+(\.\d+)?/.exec(src.slice(i));
      out.push({ k: "num", v: m?.[0] ?? c });
      i += m?.[0].length ?? 1;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      let s = "";
      while (j < src.length && src[j] !== c) {
        if (src[j] === "\\" && j + 1 < src.length) j++;
        s += src[j];
        j++;
      }
      if (j >= src.length) throw new Error("texto sem aspas de fechamento");
      out.push({ k: "str", v: s });
      i = j + 1;
      continue;
    }
    if (/[\p{L}_$]/u.test(c)) {
      const m = /^[\p{L}\p{N}_$]+/u.exec(src.slice(i));
      out.push({ k: "id", v: m?.[0] ?? c });
      i += m?.[0].length ?? 1;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new Error(`caractere inesperado "${c}"`);
    out.push({ k: "op", v: op });
    i += op.length;
  }
  out.push({ k: "eof", v: "" });
  return out;
}

const PREC: Record<string, number> = {
  "||": 1,
  "&&": 2,
  "==": 3,
  "!=": 3,
  "<": 4,
  ">": 4,
  "<=": 4,
  ">=": 4,
  "+": 5,
  "-": 5,
  "*": 6,
  "/": 6,
  "%": 6,
};

function parse(src: string): Node {
  const toks = tokenize(src);
  let pos = 0;
  const peek = () => toks[pos] ?? { k: "eof", v: "" };
  const next = () => toks[pos++] ?? { k: "eof", v: "" };
  const expect = (v: string) => {
    const t = next();
    if (t.v !== v) throw new Error(`esperava "${v}"`);
  };

  function args(close: string): Node[] {
    const list: Node[] = [];
    if (peek().v === close) {
      next();
      return list;
    }
    for (;;) {
      list.push(expr(0));
      const t = next();
      if (t.v === close) return list;
      if (t.v !== ",") throw new Error(`esperava "," ou "${close}"`);
    }
  }

  function primary(): Node {
    const t = next();
    if (t.k === "num") return { t: "lit", v: Number(t.v) };
    if (t.k === "str") return { t: "lit", v: t.v };
    if (t.k === "id") {
      if (t.v === "true") return { t: "lit", v: true };
      if (t.v === "false") return { t: "lit", v: false };
      if (t.v === "null") return { t: "lit", v: null };
      return { t: "id", name: t.v };
    }
    if (t.v === "(") {
      const e = expr(0);
      expect(")");
      return e;
    }
    if (t.v === "[") return { t: "list", items: args("]") };
    if (t.v === "!" || t.v === "-") return { t: "un", op: t.v, x: unary() };
    throw new Error(t.k === "eof" ? "expressão incompleta" : `"${t.v}" fora do lugar`);
  }

  function unary(): Node {
    let n = primary();
    for (;;) {
      const t = peek();
      if (t.v === ".") {
        next();
        const id = next();
        if (id.k !== "id") throw new Error("esperava um nome depois do ponto");
        n = { t: "mem", obj: n, prop: id.v };
      } else if (t.v === "(") {
        next();
        n = { t: "call", callee: n, args: args(")") };
      } else if (t.v === "[") {
        next();
        const index = expr(0);
        expect("]");
        n = { t: "idx", obj: n, index };
      } else return n;
    }
  }

  function expr(min: number): Node {
    let left = unary();
    for (;;) {
      const t = peek();
      const p = t.k === "op" ? PREC[t.v] : undefined;
      if (p === undefined || p < min) return left;
      next();
      left = { t: "bin", op: t.v, a: left, b: expr(p + 1) };
    }
  }

  const n = expr(0);
  if (peek().k !== "eof") throw new Error(`"${peek().v}" sobrando no fim`);
  return n;
}

export class FileRef {
  constructor(public f: VaultFile) {}
}
export class LinkRef {
  constructor(
    public target: string,
    public file: VaultFile | null,
    public display?: string,
  ) {}
}

const FORMULAS = Symbol("formula");
const THIS = Symbol("this");

export type Ctx = {
  file: VaultFile;
  self: VaultFile | null;
  formulas: Record<string, string>;
  scope: Record<string, unknown>;
  cache: Map<string, unknown>;
  stack: Set<string>;
};

export const makeCtx = (file: VaultFile, self: VaultFile | null, formulas: Record<string, string>): Ctx => ({
  file,
  self,
  formulas,
  scope: {},
  cache: new Map(),
  stack: new Set(),
});

const parsed = new Map<string, Node>();
function compile(src: string): Node {
  let n = parsed.get(src);
  if (!n) {
    n = parse(src);
    parsed.set(src, n);
  }
  return n;
}

export function evaluate(src: string, ctx: Ctx): unknown {
  return ev(compile(src), ctx);
}

/** Filtro de Base: texto com expressão, ou objeto com and/or/not. */
export function evalFilter(filter: unknown, ctx: Ctx): boolean {
  if (filter == null) return true;
  if (typeof filter === "string") return truthy(evaluate(filter, ctx));
  if (typeof filter === "boolean") return filter;
  if (typeof filter === "object") {
    const f = filter as Record<string, unknown>;
    const list = (v: unknown) => (Array.isArray(v) ? v : [v]);
    if ("and" in f) return list(f.and).every((x) => evalFilter(x, ctx));
    if ("or" in f) return list(f.or).some((x) => evalFilter(x, ctx));
    if ("not" in f) return !list(f.not).some((x) => evalFilter(x, ctx));
  }
  throw new Error("filtro em formato desconhecido");
}

/** Valor de uma coluna: file.x, formula.x, note.x ou só o nome da propriedade. */
export function propValue(key: string, ctx: Ctx): unknown {
  if (key.startsWith("file.") || key.startsWith("formula.")) return evaluate(key, ctx);
  const name = key.startsWith("note.") ? key.slice(5) : key;
  return norm(ctx.file.frontmatter[name]);
}

const norm = (v: unknown) => (v === undefined ? null : v);

export function truthy(v: unknown): boolean {
  if (Array.isArray(v)) return v.length > 0;
  if (v instanceof Date) return !Number.isNaN(v.getTime());
  return Boolean(v);
}

export function toDate(v: unknown): Date | null {
  if (v instanceof Date) return v;
  if (typeof v === "number") return new Date(v);
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) {
    const d = new Date(v.length === 10 ? `${v}T00:00:00` : v.replace(" ", "T"));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

const UNIT_MS: Record<string, number> = { w: 6048e5, d: 864e5, h: 36e5, m: 6e4, s: 1e3 };
const UNIT: Record<string, string> = {
  y: "y", year: "y", years: "y", M: "M", month: "M", months: "M",
  w: "w", week: "w", weeks: "w", d: "d", day: "d", days: "d",
  h: "h", hour: "h", hours: "h", m: "m", minute: "m", minutes: "m",
  s: "s", second: "s", seconds: "s",
};

function addDuration(date: Date, dur: string, sign: 1 | -1): Date {
  const d = new Date(date);
  const parts = [...dur.matchAll(/(-?\d+(?:\.\d+)?)\s*([a-zA-Z]+)/g)];
  if (!parts.length) throw new Error(`duração inválida "${dur}"`);
  for (const [, n, u] of parts) {
    const unit = UNIT[u ?? ""] ?? UNIT[(u ?? "").toLowerCase()];
    const amount = Number(n) * sign;
    if (unit === "y") d.setFullYear(d.getFullYear() + amount);
    else if (unit === "M") d.setMonth(d.getMonth() + amount);
    else if (unit) d.setTime(d.getTime() + amount * (UNIT_MS[unit] ?? 0));
    else throw new Error(`unidade de tempo desconhecida "${u}"`);
  }
  return d;
}

const keyOf = (v: unknown): unknown =>
  v instanceof FileRef ? v.f.rel : v instanceof LinkRef ? (v.file?.rel ?? v.target) : v instanceof Date ? v.getTime() : v;

export function eq(a: unknown, b: unknown): boolean {
  if (a == null || b == null) return a == null && b == null;
  const da = a instanceof Date ? a : null;
  const db = b instanceof Date ? b : null;
  if (da || db) {
    const x = toDate(a);
    const y = toDate(b);
    return !!x && !!y && x.getTime() === y.getTime();
  }
  if (a instanceof FileRef || a instanceof LinkRef || b instanceof FileRef || b instanceof LinkRef) {
    const name = (v: unknown) =>
      v instanceof FileRef ? [v.f.rel, v.f.basename] : v instanceof LinkRef ? [v.file?.rel, v.file?.basename, v.target] : [v];
    const na = name(a);
    return name(b).some((x) => x != null && na.includes(x));
  }
  if (Array.isArray(a) || Array.isArray(b)) return JSON.stringify(a) === JSON.stringify(b);
  if (typeof a === "number" && typeof b === "string") return a === Number(b);
  if (typeof b === "number" && typeof a === "string") return b === Number(a);
  return a === b;
}

/** Ordem entre dois valores: datas, números, textos; vazio sempre por último. */
export function compareValues(a: unknown, b: unknown): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  const da = toDate(a);
  const db = toDate(b);
  if ((a instanceof Date || b instanceof Date) && da && db) return da.getTime() - db.getTime();
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  return display(a).localeCompare(display(b), "pt-BR", { numeric: true, sensitivity: "base" });
}

function arith(op: string, a: unknown, b: unknown): unknown {
  if (op === "+") {
    if (a instanceof Date && typeof b === "string") return addDuration(a, b, 1);
    if (Array.isArray(a)) return [...a, ...(Array.isArray(b) ? b : [b])];
    if (typeof a === "string" || typeof b === "string") return display(a) + display(b);
    return Number(a) + Number(b);
  }
  if (op === "-") {
    if (a instanceof Date && typeof b === "string") return addDuration(a, b, -1);
    if (a instanceof Date) {
      const d = toDate(b);
      if (d) return a.getTime() - d.getTime();
    }
    return Number(a) - Number(b);
  }
  if (op === "*") return Number(a) * Number(b);
  if (op === "/") return Number(a) / Number(b);
  return Number(a) % Number(b);
}

function ev(n: Node, ctx: Ctx): unknown {
  switch (n.t) {
    case "lit":
      return n.v;
    case "list":
      return n.items.map((x) => ev(x, ctx));
    case "id":
      return ident(n.name, ctx);
    case "mem":
      return member(ev(n.obj, ctx), n.prop, ctx);
    case "idx": {
      const o = ev(n.obj, ctx);
      const i = ev(n.index, ctx);
      if (Array.isArray(o) || typeof o === "string") return norm(o[Number(i)]);
      if (o && typeof o === "object") return norm((o as Record<string, unknown>)[String(i)]);
      return null;
    }
    case "un": {
      const x = ev(n.x, ctx);
      return n.op === "!" ? !truthy(x) : -Number(x);
    }
    case "bin": {
      if (n.op === "&&") return truthy(ev(n.a, ctx)) && truthy(ev(n.b, ctx));
      if (n.op === "||") {
        const a = ev(n.a, ctx);
        return truthy(a) ? a : ev(n.b, ctx);
      }
      const a = ev(n.a, ctx);
      const b = ev(n.b, ctx);
      if (n.op === "==") return eq(a, b);
      if (n.op === "!=") return !eq(a, b);
      if (n.op === "<" || n.op === ">" || n.op === "<=" || n.op === ">=") {
        if (a == null || b == null) return false;
        const c = compareValues(a, b);
        return n.op === "<" ? c < 0 : n.op === ">" ? c > 0 : n.op === "<=" ? c <= 0 : c >= 0;
      }
      return arith(n.op, a, b);
    }
    case "call":
      if (n.callee.t === "mem") return method(ev(n.callee.obj, ctx), n.callee.prop, n.args, ctx);
      if (n.callee.t === "id") return globalFn(n.callee.name, n.args, ctx);
      throw new Error("chamada inválida");
  }
}

function ident(name: string, ctx: Ctx): unknown {
  if (name in ctx.scope) return ctx.scope[name];
  if (name === "file") return new FileRef(ctx.file);
  if (name === "note") return ctx.file.frontmatter;
  if (name === "formula") return FORMULAS;
  if (name === "this") return THIS;
  return norm(ctx.file.frontmatter[name]);
}

function formula(name: string, ctx: Ctx): unknown {
  if (ctx.cache.has(name)) return ctx.cache.get(name);
  const src = ctx.formulas[name];
  if (src == null) throw new Error(`fórmula "${name}" não existe`);
  if (ctx.stack.has(name)) throw new Error(`fórmula "${name}" depende dela mesma`);
  ctx.stack.add(name);
  try {
    const v = evaluate(String(src), ctx);
    ctx.cache.set(name, v);
    return v;
  } finally {
    ctx.stack.delete(name);
  }
}

function fileField(f: VaultFile, prop: string): unknown {
  switch (prop) {
    case "name":
      return f.name;
    case "basename":
      return f.basename;
    case "path":
      return f.rel;
    case "folder":
      return f.folder;
    case "ext":
      return f.ext;
    case "size":
      return f.size;
    case "ctime":
      return new Date(f.ctime);
    case "mtime":
      return new Date(f.mtime);
    case "tags":
      return f.tags.map((t) => `#${t}`);
    case "links":
      return f.links.map((rel) => new LinkRef(rel, resolveLink(rel)));
    case "properties":
      return f.frontmatter;
    case "embeds":
      return [];
    default:
      return null;
  }
}

const MS_IN: Record<string, number> = {
  milliseconds: 1,
  seconds: 1000,
  minutes: 60_000,
  hours: 3_600_000,
  days: 86_400_000,
  weeks: 604_800_000,
  months: 2_629_800_000,
  years: 31_557_600_000,
};

function member(o: unknown, prop: string, ctx: Ctx): unknown {
  if (o === FORMULAS) return formula(prop, ctx);
  if (o === THIS) return prop === "file" && ctx.self ? new FileRef(ctx.self) : null;
  if (o instanceof FileRef) return fileField(o.f, prop);
  if (o instanceof LinkRef) return prop === "file" && o.file ? new FileRef(o.file) : null;
  if (o instanceof Date) {
    const parts: Record<string, number> = {
      year: o.getFullYear(),
      month: o.getMonth() + 1,
      day: o.getDate(),
      hour: o.getHours(),
      minute: o.getMinutes(),
      second: o.getSeconds(),
      millisecond: o.getMilliseconds(),
    };
    return parts[prop] ?? null;
  }
  if ((typeof o === "string" || Array.isArray(o)) && prop === "length") return o.length;
  // Data menos data dá milissegundos; como no Obsidian, (a - b).days lê isso como duração.
  if (typeof o === "number" && prop in MS_IN) return Math.floor(o / (MS_IN[prop] ?? 1));
  if (o && typeof o === "object") return norm((o as Record<string, unknown>)[prop]);
  return null;
}

function pad(n: number, w = 2) {
  return String(n).padStart(w, "0");
}

export function formatDate(d: Date, fmt: string): string {
  return fmt.replace(/YYYY|YY|MM|M|DD|D|HH|H|mm|ss/g, (tok) => {
    switch (tok) {
      case "YYYY":
        return String(d.getFullYear());
      case "YY":
        return pad(d.getFullYear() % 100);
      case "MM":
        return pad(d.getMonth() + 1);
      case "M":
        return String(d.getMonth() + 1);
      case "DD":
        return pad(d.getDate());
      case "D":
        return String(d.getDate());
      case "HH":
        return pad(d.getHours());
      case "H":
        return String(d.getHours());
      case "mm":
        return pad(d.getMinutes());
      default:
        return pad(d.getSeconds());
    }
  });
}

function relative(d: Date): string {
  const rtf = new Intl.RelativeTimeFormat("pt-BR", { numeric: "auto" });
  const diff = (d.getTime() - Date.now()) / 1000;
  const steps: [number, Intl.RelativeTimeFormatUnit][] = [
    [60, "second"],
    [3600, "minute"],
    [86400, "hour"],
    [604800, "day"],
    [2629800, "week"],
    [31557600, "month"],
    [Infinity, "year"],
  ];
  let prev = 1;
  for (const [limit, unit] of steps) {
    if (Math.abs(diff) < limit) return rtf.format(Math.round(diff / prev), unit);
    prev = limit;
  }
  return "";
}

function isEmpty(o: unknown) {
  if (o == null || o === "") return true;
  if (Array.isArray(o)) return o.length === 0;
  if (o && typeof o === "object" && !(o instanceof Date) && !(o instanceof FileRef) && !(o instanceof LinkRef))
    return Object.keys(o).length === 0;
  return false;
}

function typeName(o: unknown) {
  if (o == null) return "null";
  if (Array.isArray(o)) return "list";
  if (o instanceof Date) return "date";
  if (o instanceof FileRef) return "file";
  if (o instanceof LinkRef) return "link";
  return typeof o === "object" ? "object" : typeof o;
}

function method(o: unknown, name: string, argNodes: Node[], ctx: Ctx): unknown {
  // filter, map e reduce avaliam o argumento uma vez por item, com value, index e acc.
  if (Array.isArray(o) && (name === "filter" || name === "map" || name === "reduce")) {
    const body = argNodes[0];
    if (!body) throw new Error(`${name} precisa de uma expressão`);
    const run = (scope: Record<string, unknown>) => {
      const saved = ctx.scope;
      ctx.scope = { ...saved, ...scope };
      try {
        return ev(body, ctx);
      } finally {
        ctx.scope = saved;
      }
    };
    if (name === "filter") return o.filter((value, index) => truthy(run({ value, index })));
    if (name === "map") return o.map((value, index) => run({ value, index }));
    let acc = argNodes[1] ? ev(argNodes[1], ctx) : null;
    o.forEach((value, index) => {
      acc = run({ value, index, acc });
    });
    return acc;
  }
  const args = argNodes.map((a) => ev(a, ctx));
  const a0 = args[0];

  if (name === "isTruthy") return truthy(o);
  if (name === "isType") return typeName(o) === String(a0);
  if (name === "isEmpty") return isEmpty(o);
  if (name === "toString") return display(o);

  if (o instanceof FileRef) {
    const f = o.f;
    switch (name) {
      case "hasTag": {
        const tags = f.tags.map((t) => t.toLowerCase());
        return args.some((q) => {
          const t = String(q).replace(/^#/, "").toLowerCase();
          return tags.some((x) => x === t || x.startsWith(`${t}/`));
        });
      }
      case "inFolder": {
        const dir = String(a0 ?? "").replace(/^\/+|\/+$/g, "");
        return dir === "" || f.folder === dir || f.folder.startsWith(`${dir}/`);
      }
      case "hasLink": {
        const target =
          a0 instanceof FileRef ? a0.f.rel : a0 instanceof LinkRef ? (a0.file?.rel ?? a0.target) : (resolveLink(String(a0))?.rel ?? String(a0));
        return f.links.includes(target);
      }
      case "hasProperty":
        return Object.prototype.hasOwnProperty.call(f.frontmatter, String(a0));
      case "asLink":
        return new LinkRef(f.rel, f, a0 == null ? undefined : String(a0));
    }
  }
  if (o instanceof LinkRef) {
    if (name === "asFile") return o.file ? new FileRef(o.file) : null;
    if (name === "linksTo") return !!o.file && o.file.links.includes(a0 instanceof FileRef ? a0.f.rel : String(a0));
  }
  if (o instanceof Date) {
    switch (name) {
      case "date":
        return new Date(o.getFullYear(), o.getMonth(), o.getDate());
      case "time":
        return formatDate(o, "HH:mm:ss");
      case "format":
        return formatDate(o, String(a0 ?? "YYYY-MM-DD"));
      case "relative":
        return relative(o);
    }
  }
  if (typeof o === "string") {
    const s = o;
    switch (name) {
      case "contains":
        return s.includes(String(a0));
      case "containsAll":
        return args.every((x) => s.includes(String(x)));
      case "containsAny":
        return args.some((x) => s.includes(String(x)));
      case "startsWith":
        return s.startsWith(String(a0));
      case "endsWith":
        return s.endsWith(String(a0));
      case "lower":
        return s.toLowerCase();
      case "upper":
        return s.toUpperCase();
      case "title":
        return s.replace(/\p{L}+/gu, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
      case "trim":
        return s.trim();
      case "replace":
        return s.split(String(a0)).join(String(args[1] ?? ""));
      case "repeat":
        return s.repeat(Number(a0));
      case "reverse":
        return [...s].reverse().join("");
      case "slice":
        return s.slice(Number(a0), args[1] == null ? undefined : Number(args[1]));
      case "split":
        return s.split(String(a0)).slice(0, args[1] == null ? undefined : Number(args[1]));
    }
  }
  if (typeof o === "number") {
    switch (name) {
      case "abs":
        return Math.abs(o);
      case "ceil":
        return Math.ceil(o);
      case "floor":
        return Math.floor(o);
      case "round": {
        const p = 10 ** Number(a0 ?? 0);
        return Math.round(o * p) / p;
      }
      case "toFixed":
        return o.toFixed(Number(a0 ?? 0));
    }
  }
  if (Array.isArray(o)) {
    const has = (x: unknown) => o.some((y) => eq(y, x));
    switch (name) {
      case "contains":
        return has(a0);
      case "containsAll":
        return args.every(has);
      case "containsAny":
        return args.some(has);
      case "join":
        return o.map(display).join(String(a0 ?? ","));
      case "slice":
        return o.slice(Number(a0 ?? 0), args[1] == null ? undefined : Number(args[1]));
      case "sort":
        return [...o].sort(compareValues);
      case "reverse":
        return [...o].reverse();
      case "unique":
        return o.filter((x, i) => o.findIndex((y) => keyOf(y) === keyOf(x) || eq(x, y)) === i);
      case "flat":
        return o.flat(Infinity);
    }
  }
  if (o && typeof o === "object") {
    if (name === "keys") return Object.keys(o);
    if (name === "values") return Object.values(o);
  }
  if (o == null) return null;
  throw new Error(`${typeName(o)} não tem o método ${name}()`);
}

function globalFn(name: string, argNodes: Node[], ctx: Ctx): unknown {
  if (name === "if") {
    const [c, a, b] = argNodes;
    if (!c) throw new Error("if precisa de uma condição");
    return truthy(ev(c, ctx)) ? (a ? ev(a, ctx) : null) : b ? ev(b, ctx) : null;
  }
  const args = argNodes.map((a) => ev(a, ctx));
  const a0 = args[0];
  switch (name) {
    case "now":
      return new Date();
    case "today": {
      const d = new Date();
      return new Date(d.getFullYear(), d.getMonth(), d.getDate());
    }
    case "date":
      return toDate(a0);
    case "duration":
      return addDuration(new Date(0), String(a0), 1).getTime();
    case "number":
      return a0 instanceof Date ? a0.getTime() : typeof a0 === "boolean" ? Number(a0) : Number(a0);
    case "list":
      return Array.isArray(a0) ? a0 : a0 == null ? [] : [a0];
    case "link": {
      const s = a0 instanceof FileRef ? a0.f.rel : String(a0 ?? "");
      return new LinkRef(s, resolveLink(s, ctx.file.rel), args[1] == null ? undefined : String(args[1]));
    }
    case "file": {
      const f = a0 instanceof FileRef ? a0.f : resolveLink(String(a0 ?? ""), ctx.file.rel);
      return f ? new FileRef(f) : null;
    }
    case "max":
      return Math.max(...args.map(Number));
    case "min":
      return Math.min(...args.map(Number));
    case "random":
      return Math.random();
    case "escapeHTML":
    case "html":
    case "image":
    case "icon":
      return a0 == null ? null : display(a0);
  }
  throw new Error(`função ${name}() não existe`);
}

/** Valor como texto, para a tabela e para juntar textos. */
export function display(v: unknown): string {
  if (v == null) return "";
  if (v instanceof FileRef) return v.f.basename;
  if (v instanceof LinkRef) return v.display ?? v.file?.basename ?? v.target;
  if (v instanceof Date) {
    const hasTime = v.getHours() || v.getMinutes() || v.getSeconds();
    return formatDate(v, hasTime ? "YYYY-MM-DD HH:mm" : "YYYY-MM-DD");
  }
  if (Array.isArray(v)) return v.map(display).join(", ");
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}
