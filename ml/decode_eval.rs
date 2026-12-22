//! Letters misread with and without the word search, on the lines of `decode_eval.py`.
//!
//!   rustc -O --edition 2021 ml/decode_eval.rs -o ml/data/eval/run
//!   ml/data/eval/run ml/data/eval src-tauri/resources/words-pt.txt src-tauri/resources/words-en.txt [--grid] [--signs] [--only=notes] [--wrong] [--half=0] [--skip=ml/broken.txt] [--names=src-tauri/resources/words-names.txt]

#[allow(dead_code)]
#[path = "../src-tauri/src/decode.rs"]
mod decode;

use decode::{decode, Language, List, Spellings, Tuning, Words};
use std::collections::BTreeMap;

const CHARSET: &str = " abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789áàâãéêíóôõúüçÁÀÂÃÉÊÍÓÔÕÚÇ.,;:!?'\"-()/%&+=*#@$<>[]_→←↔↑↓⇒⇔✓☐☑☒★♥⚡•°²³×÷±≈≠≤≥≡~∞√∑∏∫∂∇∝∈∅∀∃∴∵αβγδεθλμπρστφψωΔΩ£€§{}";

struct Line {
    kind: String,
    text: String,
    lp: Vec<Vec<f32>>,
}

fn greedy(lp: &[Vec<f32>], chars: &[char]) -> String {
    let mut prev = 0;
    let mut out = String::new();
    for row in lp {
        let best = (0..row.len()).max_by(|&a, &b| row[a].total_cmp(&row[b])).unwrap();
        if best != 0 && best != prev {
            out.push(chars[best - 1]);
        }
        prev = best;
    }
    out
}

/// The app leaves out the spaces at the ends and the doubled ones (`htr.rs`).
fn tidy(s: String) -> String {
    s.split(' ').filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

fn edit(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut d: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.chars().enumerate() {
        let mut diagonal = d[0];
        d[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let next = (d[j + 1] + 1).min(d[j] + 1).min(diagonal + (ca != *cb) as usize);
            diagonal = std::mem::replace(&mut d[j + 1], next);
        }
    }
    d[b.len()]
}

/// Characters misread per kind of line, reading in parallel.
fn score(lines: &[Line], read: impl Fn(&Line) -> String + Sync) -> (BTreeMap<String, f64>, Vec<String>) {
    let threads = 4;
    let read = &read;
    let texts: Vec<String> = std::thread::scope(|s| {
        let jobs: Vec<_> = lines.chunks(lines.len().div_ceil(threads)).map(|part| s.spawn(move || part.iter().map(|l| tidy(read(l))).collect::<Vec<_>>())).collect();
        jobs.into_iter().flat_map(|j| j.join().unwrap()).collect()
    });
    let mut sums: BTreeMap<String, (usize, usize)> = BTreeMap::new();
    for (l, t) in lines.iter().zip(&texts) {
        for k in [l.kind.as_str(), "all"] {
            let e = sums.entry(k.to_string()).or_default();
            e.0 += edit(t, &l.text);
            e.1 += l.text.chars().count();
        }
    }
    (sums.into_iter().map(|(k, (e, n))| (k, 100.0 * e as f64 / n as f64)).collect(), texts)
}

/// How many of the signs are read, and how many are seen in lines that have none.
fn signs(lines: &[Line], texts: &[String]) -> String {
    let sign = |c: char| CHARSET.chars().skip_while(|&c| c != '→').any(|s| s == c);
    let (mut read, mut all, mut seen) = (0, 0, 0);
    let mut missed: BTreeMap<char, usize> = BTreeMap::new();
    for (l, t) in lines.iter().zip(texts) {
        match l.text.chars().find(|&c| sign(c)) {
            Some(c) if l.kind == "signs" => {
                all += 1;
                if t.contains(c) { read += 1 } else { *missed.entry(c).or_default() += 1 }
            }
            None if l.kind != "madeup" => seen += t.chars().filter(|&c| sign(c)).count(),
            _ => {}
        }
    }
    format!("signs read {read} of {all}, {seen} seen where there are none; missed {missed:?}")
}

fn show(name: &str, s: &BTreeMap<String, f64>) {
    let cells: Vec<String> = s.iter().map(|(k, v)| format!("{k} {v:5.2}%")).collect();
    println!("{name:44} {}", cells.join("  "));
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let dir = &args[0];
    let grid = args.iter().any(|a| a == "--grid");
    // --only=number shows the changed lines of one kind.
    let only = args.iter().find_map(|a| a.strip_prefix("--only=")).unwrap_or("");
    let files: Vec<String> = args[1..].iter().filter(|a| !a.starts_with("--")).cloned().collect();
    let chars: Vec<char> = CHARSET.chars().collect();
    let classes = chars.len() + 1;
    let bin = std::fs::read(format!("{dir}/lines.bin")).unwrap();
    let floats: Vec<f32> = bin.chunks_exact(4).map(|b| f32::from_le_bytes(b.try_into().unwrap())).collect();
    let mut at = 0;
    let lines: Vec<Line> = std::fs::read_to_string(format!("{dir}/lines.tsv"))
        .unwrap()
        .lines()
        .map(|l| {
            let mut p = l.splitn(3, '\t');
            let kind = p.next().unwrap().to_string();
            let n: usize = p.next().unwrap().parse().unwrap();
            let lp = floats[at..at + n * classes].chunks(classes).map(<[f32]>::to_vec).collect();
            at += n * classes;
            Line { kind, text: p.next().unwrap().to_string(), lp }
        })
        .collect();
    // --skip=broken.txt leaves out lines whose drawing is not what its label says: the kind, which
    // one of that kind (from 0) and the text, a line each.
    let mut lines = lines;
    if let Some(f) = args.iter().find_map(|a| a.strip_prefix("--skip=")) {
        let skip: std::collections::HashSet<String> = std::fs::read_to_string(f).unwrap().lines().map(str::to_string).collect();
        let mut nth: BTreeMap<String, usize> = BTreeMap::new();
        let before = lines.len();
        lines.retain(|l| {
            let n = nth.entry(l.kind.clone()).or_default();
            *n += 1;
            !skip.contains(&format!("{}\t{}\t{}", l.kind, *n - 1, l.text))
        });
        assert_eq!(before - lines.len(), skip.len(), "{f} is not about these lines");
    }
    // --half=0 or --half=1: weights picked on one half of the lines are checked on the other.
    if let Some(half) = args.iter().find_map(|a| a.strip_prefix("--half=")).map(|h| h.parse::<usize>().unwrap()) {
        let mut i = 0;
        lines.retain(|_| {
            i += 1;
            ((i - 1) / 8) % 2 == half
        });
    }
    let t0 = std::time::Instant::now();
    let lists: Vec<List> = files
        .iter()
        .map(|f| List::parse(&std::fs::read_to_string(f).unwrap(), &std::fs::read_to_string(f.replace("words-", "pairs-")).unwrap()))
        .collect();
    let language = Language::new(&lists);
    println!("{} lines; words {:?}, pairs {:?}, loaded in {:?}", lines.len(), lists.iter().map(|l| l.words.len()).collect::<Vec<_>>(), lists.iter().map(|l| l.pairs.len()).collect::<Vec<_>>(), t0.elapsed());
    // --own=file: the person's words, one a line, as the app takes them from the notes.
    let mine = args.iter().find_map(|a| a.strip_prefix("--own=")).map(|f| std::fs::read_to_string(f).unwrap()).unwrap_or_default();
    let own = Words::new(mine.lines().map(|w| (w, 1.0)));
    // --names=file: the names and terms, as they are written.
    let names = args.iter().find_map(|a| a.strip_prefix("--names=")).map(|f| std::fs::read_to_string(f).unwrap()).unwrap_or_default();
    let spellings = Spellings::new(names.lines());
    let (plain, before) = score(&lines, |l| greedy(&l.lp, &chars));
    show("letter by letter", &plain);
    println!("{}", signs(&lines, &before));
    // Tuned on the even lines, reported on the odd ones.
    let run = |set: &[Line], t: Tuning| score(set, |l| {
        let mut read = decode(&l.lp, &chars, &language, &own, &t);
        spellings.apply(&mut read);
        read.iter().map(|x| x.0).collect()
    });
    let mut best = Tuning::default();
    // --with=unknown=0.01,names=4 tries other weights.
    for (k, v) in args.iter().filter_map(|a| a.strip_prefix("--with=")).flat_map(|a| a.split(',')).filter_map(|p| p.split_once('=')) {
        let v: f64 = v.parse().unwrap();
        match k {
            "language" => best.language = v,
            "length" => best.length = v,
            "unknown" => best.unknown = v,
            "names" => best.names = v,
            "own" => best.own = v,
            "context" => best.context = v,
            "sign" => best.sign = v,
            "start" => best.start = v,
            "beam" => best.beam = v as usize,
            _ => panic!("no weight called {k}"),
        }
    }
    if args.iter().any(|a| a == "--signs") {
        for sign in [1.0, 0.1, 0.03, 0.01, 0.003, 0.001] {
            let (s, texts) = run(&lines, Tuning { sign, ..best });
            show(&format!("sign {sign}"), &s);
            println!("  {}", signs(&lines, &texts).split("; missed").next().unwrap());
        }
        return;
    }
    if grid {
        let (mut tune, mut test) = (Vec::new(), Vec::new());
        for (i, l) in lines.into_iter().enumerate() {
            // Kinds repeat every 8 lines.
            if (i / 8) % 2 == 0 { tune.push(l) } else { test.push(l) }
        }
        let mut low = f64::MAX;
        for language in [0.4, 0.55, 0.7, 0.85, 1.0, 1.2] {
            for length in [0.3, 0.6, 1.0] {
                for unknown in [0.05, 0.1, 0.2] {
                    let t = Tuning { language, length, unknown, beam: 12, ..Tuning::default() };
                    let (s, _) = run(&tune, t);
                    // Random letters are left out: nobody writes them.
                    let errors = s["modern"] * 2.0 + s["notes"] + s["outside"] + s["number"] + s["unseen"];
                    if errors < low {
                        low = errors;
                        best = t;
                        show(&format!("{language} {length} {unknown}"), &s);
                    }
                }
            }
        }
        println!("best on the tuning half: {best:?}");
        show("test half, letter by letter", &score(&test, |l| greedy(&l.lp, &chars)).0);
        for beam in [8, 16, 32] {
            let t0 = std::time::Instant::now();
            let (s, _) = run(&test, Tuning { beam, ..best });
            show(&format!("test half, beam {beam} ({:.1} ms a line)", 4.0 * t0.elapsed().as_secs_f64() * 1000.0 / test.len() as f64), &s);
        }
        return;
    }
    let (s, after) = run(&lines, best);
    show("with the word search", &s);
    println!("{}", signs(&lines, &after));
    if std::env::args().any(|a| a == "--wrong") {
        for ((l, b), a) in lines.iter().zip(&before).zip(&after).filter(|((l, _), a)| **a != l.text && (only.is_empty() || l.kind == only)) {
            println!("{} {:?}: {b:?} -> {a:?}", edit(a, &l.text), l.text);
        }
        return;
    }
    for ((l, b), a) in lines.iter().zip(&before).zip(&after).filter(|((l, b), a)| b != a && (only.is_empty() || l.kind == only)).take(24) {
        let (eb, ea) = (edit(b, &l.text), edit(a, &l.text));
        println!("{} {:?}: {b:?} -> {a:?}", if ea < eb { "better" } else if ea > eb { "WORSE " } else { "same  " }, l.text);
    }
}
