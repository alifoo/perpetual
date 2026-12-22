//! From the reading model's per-frame letter probabilities to text, preferring real words.
//!
//! The network says how likely each character is at each point of the row; taken one by one, the
//! best characters give "sanata" for a quickly written "sonata". Here a beam search keeps several
//! readings of the row alive and scores each with a small language model: word lists (one per
//! language, plus the words of the person's own notes) and letter patterns for everything else.
//! A name or a made-up word is still read letter by letter, it only needs clearer handwriting.
//!
//! Only the standard library, so `ml/decode_eval.rs` measures this same file.

use std::collections::HashMap;

/// Letters that make up words, folded to lower case. A symbol is its position + 1.
const LETTERS: &str = "abcdefghijklmnopqrstuvwxyzáàâãéêíóôõúüç'-";
/// End of word, in the letter patterns.
const END: u8 = 63;
/// Letter patterns are learned from this many words of each list: more only makes loading slower.
const SPELLINGS: usize = 15_000;
/// Letter patterns look at this many letters before the next one.
const CONTEXT: usize = 4;

fn symbol(c: char) -> Option<u8> {
    let low = c.to_lowercase().next().unwrap_or(c);
    LETTERS.chars().position(|l| l == low).map(|i| i as u8 + 1)
}

/// Arrows, ticks, Greek letters: what the model reads besides the letters and marks of a keyboard.
fn is_sign(c: char) -> bool {
    matches!(c, '~' | '{' | '}') || (!c.is_ascii() && symbol(c).is_none())
}

#[derive(Clone, Debug)]
struct Node {
    symbol: u8,
    child: u32,
    sibling: u32,
    /// Weight of every word that goes through this node, and of the word that ends here.
    through: f32,
    ends: f32,
    /// Which word ends here, by its place in the list.
    word: u32,
}

const NO_WORD: u32 = u32::MAX;

/// A word list as a tree of letters, with how common each word is.
#[derive(Clone, Debug)]
pub struct Words {
    nodes: Vec<Node>,
}

impl Words {
    pub fn new<'a>(words: impl IntoIterator<Item = (&'a str, f32)>) -> Self {
        let mut t = Words { nodes: vec![Node { symbol: 0, child: 0, sibling: 0, through: 0.0, ends: 0.0, word: NO_WORD }] };
        for (number, (word, weight)) in words.into_iter().enumerate() {
            let Some(symbols) = word.chars().map(symbol).collect::<Option<Vec<u8>>>() else { continue };
            if symbols.is_empty() || weight <= 0.0 {
                continue;
            }
            let mut at = 0u32;
            t.nodes[0].through += weight;
            for s in symbols {
                at = match t.next(at, s) {
                    Some(n) => n,
                    None => {
                        let n = t.nodes.len() as u32;
                        let sibling = t.nodes[at as usize].child;
                        t.nodes.push(Node { symbol: s, child: 0, sibling, through: 0.0, ends: 0.0, word: NO_WORD });
                        t.nodes[at as usize].child = n;
                        n
                    }
                };
                t.nodes[at as usize].through += weight;
            }
            t.nodes[at as usize].ends += weight;
            t.nodes[at as usize].word = number as u32;
        }
        t
    }

    fn next(&self, at: u32, s: u8) -> Option<u32> {
        let mut n = self.nodes[at as usize].child;
        while n != 0 {
            let node = &self.nodes[n as usize];
            if node.symbol == s {
                return Some(n);
            }
            n = node.sibling;
        }
        None
    }

    fn has(&self, word: &str) -> bool {
        let end = word.chars().try_fold(0, |at, c| self.next(at, symbol(c)?));
        end.is_some_and(|n| self.nodes[n as usize].ends > 0.0)
    }

    fn is_empty(&self) -> bool {
        self.nodes[0].through <= 0.0
    }
}

/// How the words that are not all small letters are written: "TypeScript", "mRNA", "Kubernetes".
#[derive(Default)]
pub struct Spellings(HashMap<String, Vec<char>>);

impl Spellings {
    pub fn new<'a>(words: impl IntoIterator<Item = &'a str>) -> Self {
        Spellings(words.into_iter().filter(|w| w.chars().any(char::is_uppercase)).map(|w| (w.to_lowercase(), w.chars().collect())).collect())
    }

    /// Gives the words of a row their usual capitals.
    pub fn apply(&self, read: &mut [(char, usize)]) {
        let in_word = |c: char| c.is_alphabetic() || c == '-' || c == '\'';
        // A row all in capitals was meant that way.
        if !read.iter().any(|r| r.0.is_lowercase()) {
            return;
        }
        for word in read.split_mut(|r| !in_word(r.0)) {
            let written: Vec<char> = word.iter().map(|r| r.0).collect();
            let Some(usual) = self.0.get(&written.iter().collect::<String>().to_lowercase()).filter(|u| u.len() == word.len()) else { continue };
            let changed = word.iter().zip(usual).filter(|(r, u)| r.0 != **u).count();
            // So was a word all in capitals, and api is no slip for API; one letter is, MRNA for mRNA.
            let any = |w: &[char], kind: fn(char) -> bool| w.iter().any(|&c| kind(c));
            let small = any(&written, char::is_lowercase);
            if changed > 1 && (!small || !(any(&written, char::is_uppercase) || any(usual, char::is_lowercase))) {
                continue;
            }
            word.iter_mut().zip(usual).for_each(|(r, u)| r.0 = *u);
        }
    }
}

/// How letters follow each other inside words: counts of up to CONTEXT letters and the next one.
struct Patterns {
    next: HashMap<u64, f32>,
    /// Per context: total weight and number of different next letters.
    seen: HashMap<u64, (f32, f32)>,
}

impl Patterns {
    fn key(context: &[u8]) -> u64 {
        context.iter().fold(1, |k, &s| (k << 6) | s as u64)
    }

    fn new<'a>(words: impl IntoIterator<Item = (&'a str, f32)>) -> Self {
        let mut p = Patterns { next: HashMap::new(), seen: HashMap::new() };
        for (word, weight) in words {
            let Some(mut s) = word.chars().map(symbol).collect::<Option<Vec<u8>>>() else { continue };
            // A word's spelling teaches the patterns more by existing than by being common.
            let weight = weight.max(1.0).sqrt();
            s.insert(0, 0);
            s.push(END);
            for i in 1..s.len() {
                for from in i.saturating_sub(CONTEXT)..=i {
                    let context = Self::key(&s[from..i]);
                    let n = p.next.entry((context << 6) | s[i] as u64).or_insert(0.0);
                    let new = *n == 0.0;
                    *n += weight;
                    let seen = p.seen.entry(context).or_insert((0.0, 0.0));
                    seen.0 += weight;
                    if new {
                        seen.1 += 1.0;
                    }
                }
            }
        }
        p
    }

    /// Probability of `s` after `context`, backing off to shorter contexts (Witten-Bell).
    fn prob(&self, context: &[u8], s: u8) -> f64 {
        let mut p = 1.0 / 42.0;
        for from in (context.len().saturating_sub(CONTEXT)..=context.len()).rev() {
            let k = Self::key(&context[from..]);
            let Some(&(total, kinds)) = self.seen.get(&k) else { break };
            let n = self.next.get(&((k << 6) | s as u64)).copied().unwrap_or(0.0);
            p = (n as f64 + kinds as f64 * p) / (total + kinds) as f64;
        }
        p
    }
}

/// The weights of the search. The defaults were chosen with `ml/decode_eval.rs`.
#[derive(Clone, Copy, Debug)]
pub struct Tuning {
    /// How much the language model counts against the handwriting.
    pub language: f64,
    /// Added per letter: evens out the language model's taste for short readings.
    pub length: f64,
    /// Chance that a word is on no list.
    pub unknown: f64,
    /// How much likelier than others a word with a capital inside a sentence is on no list.
    pub names: f64,
    /// Chance that a word is one of the person's own.
    pub own: f64,
    /// How much the word before decides, from 0 (nothing) to 1.
    pub context: f64,
    /// How rare a sign (→, ✓, π) is next to letters and commas.
    pub sign: f64,
    /// Chance that the first letter of a row is a capital.
    pub start: f64,
    pub beam: usize,
}

impl Default for Tuning {
    fn default() -> Self {
        Tuning { language: 0.45, length: 0.5, unknown: 0.002, names: 8.0, own: 0.15, context: 0.85, sign: 0.01, start: 0.5, beam: 32 }
    }
}

/// One language: its words as `(word, how common)`, most common first, and which follow which, as
/// `(first, next, times seen)` by their places in the list.
#[derive(Default)]
pub struct List {
    pub words: Vec<(String, f32)>,
    pub pairs: Vec<(u32, u32, f32)>,
}

impl List {
    /// From the two files `ml/words.py` writes.
    pub fn parse(words: &str, pairs: &str) -> List {
        let words = words.lines().filter_map(|l| l.split_once('\t')).filter_map(|(w, n)| Some((w.to_string(), n.parse().ok()?))).collect();
        let mut out = Vec::new();
        for (first, line) in pairs.lines().enumerate() {
            let mut n = line.split(' ');
            while let (Some(next), Some(times)) = (n.next(), n.next()) {
                if let (Ok(next), Ok(times)) = (next.parse(), times.parse()) {
                    out.push((first as u32, next, times));
                }
            }
        }
        List { words, pairs: out }
    }
}

/// How often a word follows another.
#[derive(Default)]
struct Pairs {
    seen: HashMap<(u32, u32), f32>,
    after: HashMap<u32, f32>,
}

/// The word lists and letter patterns a row is read with.
pub struct Language {
    lists: Vec<(Words, Pairs)>,
    patterns: Patterns,
}

impl Language {
    pub fn knows(&self, word: &str) -> bool {
        self.lists.iter().any(|(words, _)| words.has(word))
    }

    pub fn new(lists: &[List]) -> Self {
        Language {
            lists: lists
                .iter()
                .map(|l| {
                    let mut pairs = Pairs::default();
                    pairs.seen.reserve(l.pairs.len());
                    for &(a, b, n) in &l.pairs {
                        pairs.seen.insert((a, b), n);
                        *pairs.after.entry(a).or_default() += n;
                    }
                    (Words::new(l.words.iter().map(|(w, n)| (w.as_str(), *n))), pairs)
                })
                .collect(),
            patterns: Patterns::new(lists.iter().flat_map(|l| l.words.iter().take(SPELLINGS)).map(|(w, n)| (w.as_str(), *n))),
        }
    }
}

/// Sources of a word: at most this many lists (languages and the person's words), then the patterns.
const SOURCES: usize = 4;

#[derive(Clone, Copy, PartialEq)]
enum Last {
    Start,
    Letter,
    Digit,
    Space,
    Mark,
}

/// Where a reading is in its current word.
#[derive(Clone)]
struct State {
    last: Last,
    /// Letters of the current word.
    word: Vec<u8>,
    /// Position in each list, `u32::MAX` once the word has left it.
    at: [u32; SOURCES],
    /// Joint probability of the letters so far and each source.
    joint: [f64; SOURCES],
    /// Chance of each source for the next word: a row in Portuguese expects more Portuguese.
    prior: [f64; SOURCES],
    /// The word before, in each list that has it; none after a comma or a number.
    before: [u32; SOURCES],
    /// Capitals in the current word; inside a number, its letters.
    upper: usize,
}

struct Model<'a> {
    lists: Vec<&'a Words>,
    /// For the lists that have them, in the same order.
    pairs: Vec<&'a Pairs>,
    context: f64,
    names: f64,
    sign: f64,
    start: f64,
    patterns: &'a Patterns,
    base: [f64; SOURCES],
}

impl<'a> Model<'a> {
    fn new(language: &'a Language, own: &'a Words, t: &Tuning) -> Self {
        let unknown = t.unknown;
        let mut lists: Vec<&Words> = language.lists.iter().take(SOURCES - 2).map(|l| &l.0).collect();
        let pairs = language.lists.iter().take(SOURCES - 2).map(|l| &l.1).collect();
        let mut base = [0.0; SOURCES];
        let own_share = if own.is_empty() { 0.0 } else { t.own };
        for b in base.iter_mut().take(lists.len()) {
            *b = (1.0 - unknown - own_share) / lists.len() as f64;
        }
        base[lists.len()] = own_share;
        lists.push(own);
        base[SOURCES - 1] = unknown;
        Model { lists, pairs, context: t.context, names: t.names, sign: t.sign, start: t.start, patterns: &language.patterns, base }
    }

    fn start(&self) -> State {
        State { last: Last::Start, word: Vec::new(), at: [0; SOURCES], joint: self.base, prior: self.base, before: [NO_WORD; SOURCES], upper: 0 }
    }

    /// The reading after one more character, and that character's log-probability.
    fn step(&self, s: &State, c: char) -> (State, f64) {
        let in_word = s.last == Last::Letter;
        let kind = match symbol(c) {
            // Letters that touch a number belong to it: 10h30, 15kg, 3x.
            Some(_) if s.last == Last::Digit && c.is_alphabetic() => Last::Digit,
            // An apostrophe or hyphen belongs to a word only inside one.
            Some(sym) if c.is_alphabetic() || in_word => return self.letter(s, c, sym),
            _ if c == ' ' => Last::Space,
            _ if c.is_ascii_digit() => Last::Digit,
            // The comma of 45,90 and the slash of 21/12 leave the number open.
            _ if s.last == Last::Digit && ",./:-".contains(c) => Last::Digit,
            _ => Last::Mark,
        };
        let mut n = s.clone();
        let mut p = if in_word { self.end_word(&mut n) } else { 1.0 };
        // Numbers and marks are read as written: only the ones that rarely follow a letter
        // (a digit or a "!" in the middle of a word is usually a letter) have a price.
        p *= match (s.last, kind) {
            (Last::Letter, Last::Digit) => 0.003,
            (Last::Letter, Last::Mark) if !",.".contains(c) => 0.1,
            // 15kg and 10min, but not a word whose first letter was taken for a digit.
            (Last::Digit, Last::Digit) if c.is_alphabetic() && c != 'h' => [0.1, 0.05, 0.002][s.upper.min(2)],
            (Last::Space | Last::Start, Last::Space) => 0.001,
            (Last::Space | Last::Start, Last::Mark) => 0.2,
            _ => 1.0,
        };
        if is_sign(c) {
            p *= self.sign;
        }
        if kind != Last::Space {
            n.before = [NO_WORD; SOURCES];
        }
        n.last = kind;
        n.word.clear();
        n.at = [0; SOURCES];
        n.joint = n.prior;
        n.upper = if kind == Last::Digit && c.is_alphabetic() { s.upper + 1 } else { 0 };
        (n, p.max(1e-12).ln())
    }

    fn letter(&self, s: &State, c: char, sym: u8) -> (State, f64) {
        let mut n = s.clone();
        let before: f64 = s.joint.iter().sum();
        // Names and acronyms: the lists know less about a word with a capital inside a sentence,
        // and any letter may follow another in one that is all capitals.
        let len = s.word.len();
        let capital = c.is_uppercase();
        let acronym = capital && len > 0 && s.upper == len;
        if capital && ((len == 0 && s.last != Last::Start) || (len == 1 && acronym)) {
            n.joint[SOURCES - 1] *= self.names;
            let share = before / n.joint.iter().sum::<f64>().max(1e-300);
            n.joint.iter_mut().for_each(|j| *j *= share);
        }
        for (i, list) in self.lists.iter().enumerate() {
            if s.joint[i] <= 0.0 {
                continue;
            }
            match list.next(s.at[i], sym) {
                Some(node) => {
                    n.joint[i] *= (list.nodes[node as usize].through / list.nodes[s.at[i] as usize].through) as f64;
                    n.at[i] = node;
                }
                None => {
                    n.joint[i] = 0.0;
                    n.at[i] = u32::MAX;
                }
            }
        }
        let mut context = vec![0u8];
        context.extend(&s.word);
        let usual = self.patterns.prob(&context[context.len().saturating_sub(CONTEXT)..], sym);
        n.joint[SOURCES - 1] *= if acronym { usual.max(1.0 / 26.0) } else { usual };
        let mut p = n.joint.iter().sum::<f64>() / before.max(1e-300);
        p *= match s.last {
            Last::Mark => 0.3,
            _ => 1.0,
        };
        if c.is_alphabetic() {
            let upper = c.is_uppercase();
            let up = match (s.word.len(), s.upper) {
                (0, _) if s.last == Last::Start => self.start,
                (0, _) => 0.12,
                (1, 1) => 0.15,
                (len, u) if u == len => 0.95,
                _ => 0.005,
            };
            p *= if upper { up } else { 1.0 - up };
            n.upper += upper as usize;
        } else {
            // Keeps an all-capitals word going through a hyphen or apostrophe.
            n.upper += (s.upper == s.word.len()) as usize;
        }
        n.word.push(sym);
        n.last = Last::Letter;
        (n, p.max(1e-12).ln())
    }

    /// The chance that the word ends here; also carries what the word says about the language on.
    fn end_word(&self, n: &mut State) -> f64 {
        let before: f64 = n.joint.iter().sum();
        let mut joint = n.joint;
        for (i, list) in self.lists.iter().enumerate() {
            if joint[i] > 0.0 {
                let node = &list.nodes[n.at[i] as usize];
                joint[i] *= (node.ends / node.through.max(1e-9)) as f64;
                if let Some(pairs) = self.pairs.get(i).filter(|_| node.ends > 0.0) {
                    if let Some(&total) = pairs.after.get(&n.before[i]) {
                        // How much likelier this word is after that one than anywhere.
                        let anywhere = (node.ends / list.nodes[0].through) as f64;
                        let here = pairs.seen.get(&(n.before[i], node.word)).copied().unwrap_or(0.0) as f64 / total as f64;
                        joint[i] *= self.context * here / anywhere + 1.0 - self.context;
                    }
                }
                n.before[i] = node.word;
            } else {
                n.before[i] = NO_WORD;
            }
        }
        let mut context = vec![0u8];
        context.extend(&n.word);
        joint[SOURCES - 1] *= self.patterns.prob(&context[context.len().saturating_sub(CONTEXT)..], END);
        let after: f64 = joint.iter().sum();
        for i in 0..SOURCES {
            // Mostly from the row so far, some from the start: people mix languages.
            n.prior[i] = 0.15 * self.base[i] + 0.85 * joint[i] / after.max(1e-300);
        }
        after / before.max(1e-300)
    }
}

fn add(a: f64, b: f64) -> f64 {
    let (hi, lo) = if a > b { (a, b) } else { (b, a) };
    if lo == f64::NEG_INFINITY { hi } else { hi + (lo - hi).exp().ln_1p() }
}

/// A reading in the search: its last character, and the reading it extends.
struct Prefix {
    parent: usize,
    class: usize,
    state: State,
    /// Language model and length score so far.
    score: f64,
    children: Vec<(usize, usize)>,
}

/// The likeliest character of each frame, with no word list.
fn letter_by_letter(lp: &[Vec<f32>], chars: &[char]) -> Vec<(char, usize)> {
    let mut last = 0;
    let mut out = Vec::new();
    for (frame, row) in lp.iter().enumerate() {
        let best = (0..row.len()).fold(0, |b, c| if row[c] > row[b] { c } else { b });
        if best != 0 && best != last {
            out.push((chars[best - 1], frame));
        }
        last = best;
    }
    out
}

/// Whether a reading is a formula: it has a mathematical sign and no words, only letters that stand
/// for something (`E = mc²`) and the names of functions.
fn is_formula(read: &[(char, usize)]) -> bool {
    const SIGNS: &str = "=<>+×÷±≈≠≤≥≡∞√∑∏∫∂∇∝∈∅∀∃∴∵²³°";
    const FUNCTIONS: [&str; 10] = ["sen", "sin", "cos", "tan", "log", "lim", "max", "min", "mod", "exp"];
    let text: String = read.iter().map(|r| r.0).collect();
    // Greek letters are signs here, not letters of a word.
    let mut words = text.split(|c: char| !c.is_alphabetic() || is_sign(c));
    text.contains(|c| SIGNS.contains(c)) && words.all(|w| w.chars().count() < 3 || FUNCTIONS.contains(&w.to_lowercase().as_str()))
}

/// Reads a row: `lp[frame][class]`, class 0 the CTC blank and class i + 1 `chars[i]`. Returns the
/// characters, each with the frame where it was read. `own` are the person's words.
pub fn decode(lp: &[Vec<f32>], chars: &[char], language: &Language, own: &Words, t: &Tuning) -> Vec<(char, usize)> {
    const NONE: f64 = f64::NEG_INFINITY;
    let plain = letter_by_letter(lp, chars);
    // The word lists would take the x of a formula for a slip of the pen.
    if is_formula(&plain) {
        return plain;
    }
    let model = Model::new(language, own, t);
    let mut all = vec![Prefix { parent: 0, class: 0, state: model.start(), score: 0.0, children: Vec::new() }];
    // Each live reading's probability when the last frame was a blank, and when it was its last character.
    let mut beam: Vec<(usize, f64, f64)> = vec![(0, 0.0, NONE)];
    for row in lp {
        let best = row.iter().copied().fold(f32::MIN, f32::max);
        let classes: Vec<usize> = (1..row.len()).filter(|&c| row[c] > best - 9.0 && row[c] > -9.0).collect();
        let blank = row[0] as f64;
        let mut next: HashMap<usize, (f64, f64)> = HashMap::with_capacity(beam.len() * 4);
        for &(id, pb, pn) in &beam {
            let total = add(pb, pn);
            let e = next.entry(id).or_insert((NONE, NONE));
            e.0 = add(e.0, total + blank);
            if id != 0 {
                e.1 = add(e.1, pn + row[all[id].class] as f64);
            }
            for &c in &classes {
                // The same letter twice needs a blank between.
                let from = if id != 0 && all[id].class == c { pb } else { total };
                if from == NONE {
                    continue;
                }
                let child = match all[id].children.iter().find(|(k, _)| *k == c) {
                    Some(&(_, n)) => n,
                    None => {
                        let (state, p) = model.step(&all[id].state, chars[c - 1]);
                        let bonus = if state.last == Last::Letter { t.length } else { 0.0 };
                        let score = all[id].score + t.language * p + bonus;
                        let n = all.len();
                        all.push(Prefix { parent: id, class: c, state, score, children: Vec::new() });
                        all[id].children.push((c, n));
                        n
                    }
                };
                let e = next.entry(child).or_insert((NONE, NONE));
                e.1 = add(e.1, from + row[c] as f64);
            }
        }
        beam = next.into_iter().map(|(id, (b, n))| (id, b, n)).collect();
        let rank = |x: &(usize, f64, f64)| add(x.1, x.2) + all[x.0].score;
        beam.sort_by(|a, b| rank(b).total_cmp(&rank(a)).then(a.0.cmp(&b.0)));
        beam.truncate(t.beam);
    }
    // A reading that stops in the middle of a word pays for it.
    let best = beam.iter().max_by(|a, b| {
        let end = |x: &(usize, f64, f64)| {
            let s = &all[x.0].state;
            let word = if s.last == Last::Letter { model.end_word(&mut s.clone()).max(1e-12).ln() } else { 0.0 };
            add(x.1, x.2) + all[x.0].score + t.language * word
        };
        end(a).total_cmp(&end(b))
    });
    let mut classes = Vec::new();
    let mut id = best.map_or(0, |b| b.0);
    while id != 0 {
        classes.push(all[id].class);
        id = all[id].parent;
    }
    classes.reverse();
    let frames = align(lp, &classes);
    classes.iter().zip(frames).map(|(&c, f)| (chars[c - 1], f)).collect()
}

/// The frame each character of a known reading was written at (the likeliest path through it).
fn align(lp: &[Vec<f32>], classes: &[usize]) -> Vec<usize> {
    if classes.is_empty() || lp.is_empty() {
        return Vec::new();
    }
    let states = classes.len() * 2 + 1;
    let class = |s: usize| if s % 2 == 0 { 0 } else { classes[s / 2] };
    let mut score = vec![f32::NEG_INFINITY; states];
    score[0] = lp[0][0];
    score[1] = lp[0][class(1)];
    let mut back = vec![vec![0u8; states]; lp.len()];
    for f in 1..lp.len() {
        let mut now = vec![f32::NEG_INFINITY; states];
        for s in 0..states {
            let mut from = (score[s], 0u8);
            if s >= 1 && score[s - 1] > from.0 {
                from = (score[s - 1], 1);
            }
            if s >= 2 && s % 2 == 1 && class(s) != class(s - 2) && score[s - 2] > from.0 {
                from = (score[s - 2], 2);
            }
            now[s] = from.0 + lp[f][class(s)];
            back[f][s] = from.1;
        }
        score = now;
    }
    let mut s = if score[states - 1] >= score[states - 2] { states - 1 } else { states - 2 };
    let mut frames = vec![(0usize, f32::NEG_INFINITY); classes.len()];
    for f in (0..lp.len()).rev() {
        if s % 2 == 1 && lp[f][class(s)] >= frames[s / 2].1 {
            frames[s / 2] = (f, lp[f][class(s)]);
        }
        s -= back[f][s] as usize;
    }
    frames.into_iter().map(|(f, _)| f).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const CHARS: &str = " abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789áàâãéêíóôõúüçÁÀÂÃÉÊÍÓÔÕÚÇ.,;:!?'\"-()/%&+=*#@$<>[]_";

    /// Frames that say `best` clearly, except where `also` gives the runner-up and its probability.
    fn frames(best: &str, also: &[(usize, char, f32)]) -> Vec<Vec<f32>> {
        let chars: Vec<char> = CHARS.chars().collect();
        let class = |c: char| chars.iter().position(|&x| x == c).unwrap() + 1;
        let mut out = Vec::new();
        for (i, c) in best.chars().enumerate() {
            let mut row = vec![1e-5f32; chars.len() + 1];
            row[class(c)] = 0.98;
            if let Some(&(_, other, p)) = also.iter().find(|a| a.0 == i) {
                row[class(other)] = p;
                row[class(c)] = 0.98 - p;
            }
            out.push(row.iter().map(|p| p.ln()).collect());
            let mut blank = vec![1e-5f32; chars.len() + 1];
            blank[0] = 0.99;
            out.push(blank.iter().map(|p| p.ln()).collect());
        }
        out
    }

    fn language() -> Language {
        let words = |s: &str| s.split(' ').map(|w| format!("{w}\t10\n")).collect::<String>();
        // "the cost" is common: word 0 is followed by word 6.
        Language::new(&[
            List::parse(&words("a sonata mãos casa nova é uma"), ""),
            List::parse(&words("the house is new and old cost cast"), "6 9 1 9\n"),
        ])
    }

    fn read(lp: &[Vec<f32>], own: &Words) -> String {
        let chars: Vec<char> = CHARS.chars().collect();
        decode(lp, &chars, &language(), own, &Tuning::default()).iter().map(|x| x.0).collect()
    }

    #[test]
    fn prefers_a_real_word_when_the_writing_is_unclear() {
        let none = Words::new([]);
        assert_eq!(read(&frames("a sanata", &[(3, 'o', 0.3)]), &none), "a sonata");
    }

    #[test]
    fn keeps_what_is_clearly_written() {
        let none = Words::new([]);
        assert_eq!(read(&frames("a zoltrex 10h30, R$ 45,90", &[]), &none), "a zoltrex 10h30, R$ 45,90");
    }

    #[test]
    fn prefers_the_persons_own_words() {
        let unclear = frames("zoltrax", &[(5, 'e', 0.25)]);
        assert_eq!(read(&unclear, &Words::new([])), "zoltrax");
        assert_eq!(read(&unclear, &Words::new([("zoltrex", 1.0)])), "zoltrex");
    }

    #[test]
    fn the_word_before_decides_between_two_real_words() {
        let unclear = [(5, 'o', 0.45)];
        assert_eq!(read(&frames("the cast", &unclear), &Words::new([])), "the cost");
        assert_eq!(read(&frames("old cast", &unclear), &Words::new([])), "old cast");
    }

    #[test]
    fn a_letter_in_a_formula_does_not_become_a_word() {
        let unclear = [(0, 'a', 0.3)];
        assert_eq!(read(&frames("x = 3", &unclear), &Words::new([])), "x = 3");
        assert_eq!(read(&frames("x casa", &unclear), &Words::new([])), "a casa");
    }

    #[test]
    fn a_word_on_no_list_does_not_become_a_number() {
        let unclear = [(4, '5', 0.45)];
        assert_eq!(read(&frames("the sonovasa", &unclear), &Words::new([])), "the sonovasa");
        assert_eq!(read(&frames("a 15kg", &[]), &Words::new([])), "a 15kg");
    }

    #[test]
    fn gives_names_and_terms_their_usual_capitals() {
        let usual = Spellings::new(["TypeScript", "mRNA", "API", "Krebs", "commit"]);
        let read = |s: &str| {
            let mut r: Vec<(char, usize)> = s.chars().map(|c| (c, 0)).collect();
            usual.apply(&mut r);
            r.iter().map(|x| x.0).collect::<String>()
        };
        assert_eq!(read("o typescript, MRNA e krebs"), "o TypeScript, mRNA e Krebs");
        // What was written that way on purpose stays.
        assert_eq!(read("ciclo de KREBS na api"), "ciclo de KREBS na api");
        assert_eq!(read("TYPESCRIPT E MRNA"), "TYPESCRIPT E MRNA");
        assert_eq!(read("Commit"), "Commit");
    }

    #[test]
    fn places_each_character_at_its_frame() {
        let chars: Vec<char> = CHARS.chars().collect();
        let out = decode(&frames("casa", &[]), &chars, &language(), &Words::new([]), &Tuning::default());
        assert_eq!(out, vec![('c', 0), ('a', 2), ('s', 4), ('a', 6)]);
    }
}
