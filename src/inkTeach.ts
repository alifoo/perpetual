import { invoke } from "@tauri-apps/api/core";
import { brush, finishStroke, PenPath, speedPressure, Stabilizer } from "./brush";
import { INK, ROW_H, STRIDE, TOP, baselineOf, drawStroke } from "./inkWrite";

/**
 * Teaching the page your handwriting: it shows a sentence, you copy it by hand on one ruled row,
 * and the strokes are kept with the sentence (ink/samples.jsonl in the app's data). The samples
 * measure how well Perpetual reads your hand and train its model on it. What the model reads is
 * shown under each line, so you see where it stands.
 */

const PROMPTS = [
  "o que você já aprendeu hoje",
  "reunião amanhã às 10h30",
  "ação, reação e consequência",
  "não esqueça de ligar para a Júlia",
  "pôr do sol na praia de Ipanema",
  "teoria dos jogos e equilíbrio de Nash",
  "comprar pão, leite, café e açúcar",
  "Perpetual é um caderno para a vida toda",
  "física quântica: ondas e partículas",
  "próximos passos do projeto",
  "a memória de longo prazo precisa de revisão",
  "orçamento de março: R$ 1.250,00",
  "você está lendo o capítulo 7?",
  "as ideias se conectam com o tempo",
  "também já vi isso em algum lugar",
  "exercícios 1 a 15 da página 42",
  "coração, emoção e razão",
  "quarta-feira, 14/05/2027",
  "Brasil, São Paulo, Belo Horizonte",
  "aprendizado contínuo e perpétuo",
  "the quick brown fox jumps over the lazy dog",
  "meeting notes from Tuesday",
  "first principles thinking",
  "what did I learn this week?",
  "spaced repetition beats cramming",
  "call Mike about the budget (urgent)",
  "linear algebra: eigenvalues and vectors",
  "buy milk, eggs & bread",
  "Quick zephyrs blow, vexing daft Jim",
  "100% of 25 is 25; 50% is 12,5",
  "Uma Vez Xavier Zangou Kátia",
  "fiz o jogo de xadrez com Wagner",
  "hoje o céu está azul e limpo",
  "jamais deixe de questionar tudo",
  "zebra, quiosque, hífen e ônibus",
  "gente, isso é muito importante!",
  "sabedoria vem da prática diária",
  "escrever à mão ajuda a lembrar",
  "notes on chapter 3: the cell",
  "Questions for Dr. Silva",
];

type Sample = { text: string; strokes: number[][]; baseline: number; rowH: number; device: string; read: string; at: number };

function distance(a: string, b: string): number {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0] ?? 0;
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = d[j] ?? 0;
      d[j] = Math.min(cur + 1, (d[j - 1] ?? 0) + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return d[b.length] ?? 0;
}

export function openTeach() {
  const W = 760;
  const H = TOP + ROW_H * 2;
  const base = baselineOf(0);
  const shade = document.createElement("div");
  shade.className = "ink-teach-shade";
  const box = document.createElement("div");
  box.className = "ink-teach";
  shade.append(box);
  const title = document.createElement("div");
  title.className = "ink-teach-title";
  title.textContent = "Teach the page your handwriting";
  const prompt = document.createElement("div");
  prompt.className = "ink-teach-prompt";
  const canvas = document.createElement("canvas");
  canvas.className = "ink-teach-canvas";
  const read = document.createElement("div");
  read.className = "ink-teach-read";
  const score = document.createElement("div");
  score.className = "ink-teach-score";
  const row = document.createElement("div");
  row.className = "ink-teach-buttons";
  const clear = document.createElement("button");
  clear.textContent = "Clear";
  const skip = document.createElement("button");
  skip.textContent = "Skip";
  const next = document.createElement("button");
  next.textContent = "Save and next";
  next.className = "is-primary";
  const close = document.createElement("button");
  close.textContent = "Done";
  row.append(score, clear, skip, close, next);
  box.append(title, prompt, canvas, read, row);
  document.body.append(shade);

  const dpr = window.devicePixelRatio || 1;
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  canvas.style.width = `${W}px`;
  canvas.style.height = `${H}px`;
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;

  let order = PROMPTS.map((p, i) => ({ p, k: Math.random() + (i < 3 ? -1 : 0) }))
    .sort((a, b) => a.k - b.k)
    .map((x) => x.p);
  let at = 0;
  /** What is drawn, and where the pen went: the second is read and saved. */
  let strokes: number[][] = [];
  let paths: number[][] = [];
  let device = "mouse";
  let lastRead = "";
  let errs = 0;
  let chars = 0;
  let saved = 0;

  const paint = () => {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "#d7dee8";
    ctx.lineWidth = 1;
    for (const y of [TOP + ROW_H, TOP + ROW_H * 2]) {
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(W, y + 0.5);
      ctx.stroke();
    }
    for (const s of strokes) drawStroke(ctx, s, INK, 1);
  };
  const show = () => {
    prompt.textContent = order[at % order.length] ?? "";
    strokes = [];
    paths = [];
    lastRead = "";
    read.textContent = "";
    score.textContent = saved ? `${saved} saved, ${chars ? Math.round((100 * errs) / chars) : 0}% of letters misread` : "";
    paint();
  };

  let reading = 0;
  const readNow = () => {
    const id = ++reading;
    if (!strokes.length) {
      read.textContent = "";
      lastRead = "";
      return;
    }
    void invoke<{ text: string }>("ink_read", { strokes: paths, baseline: base, rowH: ROW_H, words: [] }).then(
      (r) => {
        if (id !== reading) return;
        lastRead = r.text;
        read.textContent = `Read: ${r.text}`;
      },
      (e) => (read.textContent = String(e)),
    );
  };

  let current: number[] | null = null;
  let stab = new Stabilizer(0);
  let path = new PenPath();
  let pen = brush();
  let simulated = 0.6;
  let lastMove: { x: number; y: number; t: number } | null = null;
  let startStamp = 0;
  const toCanvas = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    return [((e.clientX - r.left) * W) / r.width, ((e.clientY - r.top) * H) / r.height] as const;
  };
  const pressure = (e: PointerEvent, x: number, y: number) => {
    if (!pen.pressure) return 0.5;
    if (e.pointerType === "pen" && e.pressure > 0) return e.pressure;
    if (lastMove) {
      const dt = Math.max(1, e.timeStamp - lastMove.t);
      simulated += (speedPressure(Math.hypot(x - lastMove.x, y - lastMove.y) / dt) - simulated) * 0.18;
    }
    lastMove = { x, y, t: e.timeStamp };
    return simulated;
  };
  /** The pointer that is writing now: a palm or a nudged mouse does not join its stroke. */
  let writer: number | null = null;
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || (writer !== null && writer !== e.pointerId)) return;
    writer = e.pointerId;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    device = e.pointerType;
    pen = brush();
    stab = new Stabilizer(pen.stabilize);
    simulated = 0.6;
    lastMove = null;
    startStamp = e.timeStamp;
    const [x, y] = toCanvas(e);
    stab.push(x, y);
    current = [x, y, pressure(e, x, y), 0];
    path = new PenPath();
    path.add(x, y, current[2] ?? 0.5, 0);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!current || e.pointerId !== writer) return;
    const events = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [e];
    for (const ev of events.length ? events : [e]) {
      const [rx, ry] = toCanvas(ev);
      const p = pressure(ev, rx, ry);
      path.add(rx, ry, p, ev.timeStamp - startStamp);
      const [x, y] = stab.push(rx, ry);
      const lx = current[current.length - STRIDE] ?? 0;
      const ly = current[current.length - STRIDE + 1] ?? 0;
      if (Math.hypot(x - lx, y - ly) < 0.6) continue;
      current.push(Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round(p * 100) / 100, Math.max(0, Math.round(ev.timeStamp - startStamp)));
    }
    paint();
    drawStroke(ctx, current, INK, 1);
  });
  const end = (e: PointerEvent) => {
    if (e.pointerId !== writer) return;
    writer = null;
    if (!current) return;
    const pts = current;
    current = null;
    const t = pts[pts.length - 1] ?? 0;
    const p = pts[pts.length - 2] ?? 0.5;
    for (const [x, y] of stab.flush()) pts.push(Math.round(x * 10) / 10, Math.round(y * 10) / 10, p, t);
    strokes.push(finishStroke(pts, pen));
    paths.push(path.pts);
    paint();
    readNow();
  };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
  canvas.addEventListener("lostpointercapture", end);

  clear.onclick = () => {
    strokes = [];
    paths = [];
    paint();
    readNow();
  };
  skip.onclick = () => {
    at++;
    show();
  };
  next.onclick = () => {
    if (!strokes.length) return;
    const text = order[at % order.length] ?? "";
    const sample: Sample = { text, strokes: paths, baseline: base, rowH: ROW_H, device, read: lastRead, at: Date.now() };
    void invoke("ink_sample_add", { line: JSON.stringify(sample) }).then(
      () => {
        errs += distance(lastRead, text);
        chars += text.length;
        saved++;
        at++;
        if (at >= order.length) {
          order = order.slice().reverse();
          at = 0;
        }
        show();
      },
      (e) => (read.textContent = String(e)),
    );
  };
  const done = () => {
    shade.remove();
    window.removeEventListener("keydown", onKey, true);
  };
  close.onclick = done;
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") done();
    else if (e.key === "Enter") next.click();
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      strokes.pop();
      paths.pop();
      paint();
      readNow();
    } else return;
    e.stopPropagation();
  };
  window.addEventListener("keydown", onKey, true);
  show();
}
