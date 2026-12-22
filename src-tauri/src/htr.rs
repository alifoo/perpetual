//! Handwriting recognition on every system, with Perpetual's own model. It reads the pen's path
//! (the order and direction of the strokes), not a picture of them: a small network trained in
//! `ml/` and run here with tract, in pure Rust, so macOS, Windows and Linux read the same way,
//! offline, in a few milliseconds a row. What the network sees is turned into text by
//! `decode.rs`, which prefers real words and the words of the person's own notes.
//!
//! The steps from strokes to model input are `ml/features.py`; the two are kept equal by the
//! fixture test at the bottom of this file.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use tract_onnx::prelude::*;

use crate::decode::{decode, Language, List, Spellings, Tuning, Words};

/// The characters the model writes, in its output order after the CTC blank (`ml/synth.py`).
const CHARSET: &str = " abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789áàâãéêíóôõúüçÁÀÂÃÉÊÍÓÔÕÚÇ.,;:!?'\"-()/%&+=*#@$<>[]_→←↔↑↓⇒⇔✓☐☑☒★♥⚡•°²³×÷±≈≠≤≥≡~∞√∑∏∫∂∇∝∈∅∀∃∴∵αβγδεθλμπρστφψωΔΩ£€§{}";
const MODEL_FILE: &str = "htr.onnx";
const NAMES_FILE: &str = "words-names.txt";
/// Distance between resampled points, in rows.
const STEP: f64 = 0.03;
/// A dot of the pen gets as many points as this, or "..." is over before the network can write it down.
const LEAST: usize = 8;
/// Input points per output frame (two convolutions with stride 2).
const FRAME: usize = 4;

/// What a row of handwriting says, and where each character of it is on the page.
#[derive(serde::Serialize, Default, Debug)]
pub struct Reading {
    text: String,
    chars: Vec<CharBox>,
}

#[derive(serde::Serialize, Debug)]
pub struct CharBox {
    /// Index of the character in `text`, counted in characters.
    i: usize,
    /// Left and width on the page, in page units.
    x: f64,
    w: f64,
}

/// A file of the app: the model, a word list. On a computer they are in the folder it is installed
/// in. An Android app has no such folder, only its package, so there they are part of the program.
#[cfg(not(target_os = "android"))]
fn shipped(dir: &Path, name: &str) -> std::io::Result<Vec<u8>> {
    std::fs::read(dir.join(name))
}

#[cfg(target_os = "android")]
fn shipped(_dir: &Path, name: &str) -> std::io::Result<&'static [u8]> {
    macro_rules! files {
        ($($file:literal),*) => { [$(($file, include_bytes!(concat!("../resources/", $file)) as &[u8])),*] };
    }
    files!("htr.onnx", "words-pt.txt", "words-en.txt", "words-names.txt", "pairs-pt.txt", "pairs-en.txt")
        .into_iter()
        .find(|(file, _)| *file == name)
        .map(|(_, bytes)| bytes)
        .ok_or_else(|| std::io::ErrorKind::NotFound.into())
}

fn shipped_text(dir: &Path, name: &str) -> String {
    shipped(dir, name).ok().and_then(|b| String::from_utf8(b.to_vec()).ok()).unwrap_or_default()
}

static MODEL: OnceLock<Mutex<Option<InferenceModel>>> = OnceLock::new();

fn model(dir: &Path) -> Result<InferenceModel, String> {
    let cell = MODEL.get_or_init(|| Mutex::new(None));
    let mut slot = cell.lock().map_err(|e| e.to_string())?;
    if slot.is_none() {
        let file = shipped(dir, MODEL_FILE).map_err(|e| format!("opening the handwriting model: {e}"))?;
        let m = tract_onnx::onnx().model_for_read(&mut &file[..]).map_err(|e| format!("loading the handwriting model: {e}"))?;
        *slot = Some(m);
    }
    Ok(slot.as_ref().map(Clone::clone).unwrap_or_default())
}

/// One row's strokes as the model's input: `[dx, dy, y, pen]` per point, and each point's page x.
/// `strokes` hold page points as `x, y, pressure, ms` fours; `baseline` and `row_h` place them on the row.
pub fn features(strokes: &[Vec<f64>], baseline: f64, row_h: f64) -> (Vec<[f32; 4]>, Vec<f64>) {
    let mut rows = Vec::new();
    let mut xs = Vec::new();
    let mut prev: Option<(f32, f32)> = None;
    let mut first = true;
    for st in strokes {
        let pts: Vec<(f64, f64)> = st.chunks(4).filter(|c| c.len() >= 2).map(|c| (c[0] / row_h, (c[1] - baseline) / row_h)).collect();
        if pts.is_empty() {
            continue;
        }
        for (pi, (x, y)) in resample(&pts).into_iter().enumerate() {
            let (dx, dy) = match prev {
                None => (0.0, 0.0),
                Some((px, py)) => (x - px, y - py),
            };
            let pen = if pi == 0 && !first { 1.0 } else { 0.0 };
            rows.push([
                (dx / STEP as f32).clamp(-60.0, 60.0),
                (dy / STEP as f32).clamp(-60.0, 60.0),
                y * 3.0,
                pen,
            ]);
            xs.push(x as f64 * row_h);
            prev = Some((x, y));
        }
        first = false;
    }
    (rows, xs)
}

/// Points every STEP along the path, its first and last kept, and never fewer than LEAST
/// (`ml/features.py: resample`).
fn resample(pts: &[(f64, f64)]) -> Vec<(f32, f32)> {
    let f = |p: (f64, f64)| (p.0 as f32, p.1 as f32);
    if pts.len() < 2 {
        return vec![f(pts[0]); LEAST];
    }
    let mut cum = vec![0.0];
    for w in pts.windows(2) {
        let d = ((w[1].0 - w[0].0).powi(2) + (w[1].1 - w[0].1).powi(2)).sqrt();
        cum.push(cum.last().copied().unwrap_or(0.0) + d);
    }
    let total = *cum.last().unwrap_or(&0.0);
    if total <= 1e-6 {
        return vec![f(pts[0]); LEAST];
    }
    let n = (total / STEP).floor() as usize;
    let mut at: Vec<f64> = (0..=n).map(|k| k as f64 * STEP).collect();
    if total - at[n] > STEP * 0.25 {
        at.push(total);
    }
    if at.len() < LEAST {
        at = (0..LEAST).map(|k| total * k as f64 / (LEAST - 1) as f64).collect();
    }
    let mut out = Vec::with_capacity(at.len());
    let mut j = 0;
    for a in at {
        while j + 2 < cum.len() && cum[j + 1] < a {
            j += 1;
        }
        let (c0, c1) = (cum[j], cum[j + 1]);
        let t = if c1 > c0 { ((a - c0) / (c1 - c0)).clamp(0.0, 1.0) } else { 0.0 };
        let (p0, p1) = (pts[j], pts[j + 1]);
        out.push(f((p0.0 + (p1.0 - p0.0) * t, p0.1 + (p1.1 - p0.1) * t)));
    }
    out
}

/// Log-probabilities per frame and character, `[frames][1 + CHARSET]`.
fn run(dir: &Path, feats: &[[f32; 4]]) -> Result<Vec<Vec<f32>>, String> {
    let t = feats.len();
    let plan = model(dir)?
        .with_input_fact(0, f32::fact([1, t, 4]).into())
        .and_then(|m| m.into_optimized())
        .and_then(|m| m.into_runnable())
        .map_err(|e| e.to_string())?;
    let flat: Vec<f32> = feats.iter().flatten().copied().collect();
    let input = tract_ndarray::Array3::from_shape_vec((1, t, 4), flat).map_err(|e| e.to_string())?;
    let out = plan.run(tvec!(input.into_tensor().into())).map_err(|e| e.to_string())?;
    let view = out[0].to_plain_array_view::<f32>().map_err(|e| e.to_string())?;
    let shape = view.shape().to_vec();
    let (frames, classes) = (shape[1], shape[2]);
    let data: Vec<f32> = view.iter().copied().collect();
    Ok((0..frames).map(|f| data[f * classes..(f + 1) * classes].to_vec()).collect())
}

static LANGUAGE: OnceLock<Language> = OnceLock::new();

/// The word lists of `ml/words.py`, next to the model. Without them rows are read letter by letter.
fn language(dir: &Path) -> &'static Language {
    LANGUAGE.get_or_init(|| {
        let file = |name: String| shipped_text(dir, &name);
        Language::new(&["pt", "en"].map(|l| List::parse(&file(format!("words-{l}.txt")), &file(format!("pairs-{l}.txt")))))
    })
}

/// The words the reader prefers beyond the two languages, and how they are written, set by `ink_words`.
static OWN: Mutex<Option<Arc<(Words, Spellings)>>> = Mutex::new(None);

fn own(dir: &Path) -> Arc<(Words, Spellings)> {
    let mut own = OWN.lock().unwrap_or_else(|e| e.into_inner());
    own.get_or_insert_with(|| Arc::new(learn(&[], &names_and_terms(dir), language(dir)))).clone()
}

fn learn(names: &[String], words: &[String], language: &Language) -> (Words, Spellings) {
    let new = words.iter().map(String::as_str).filter(|w| !language.knows(w));
    (own_words(names, words, language), Spellings::new(new))
}

/// Names and terms neither language has (`ml/words.py`).
fn names_and_terms(dir: &Path) -> Vec<String> {
    shipped_text(dir, NAMES_FILE).lines().map(str::to_string).collect()
}

/// The words inside names of notes ("Física quântica" gives two), and those of `words` that
/// neither language has, each once.
fn own_words(names: &[String], words: &[String], language: &Language) -> Words {
    let new = words.iter().map(|w| w.to_lowercase()).filter(|w| !language.knows(w));
    let mut words: Vec<String> = names
        .iter()
        .flat_map(|n| n.split(|c: char| !c.is_alphabetic() && c != '-' && c != '\''))
        .map(|w| w.trim_matches(['-', '\'']).to_lowercase())
        .chain(new)
        .filter(|w| w.chars().count() > 1)
        .collect();
    words.sort();
    words.dedup();
    Words::new(words.iter().map(|w| (w.as_str(), 1.0)))
}

/// Reads one row of handwriting. `dir` holds the model and the word lists.
pub fn read(dir: &Path, strokes: &[Vec<f64>], baseline: f64, row_h: f64) -> Result<Reading, String> {
    let (feats, xs) = features(strokes, baseline, row_h);
    if feats.len() < 4 {
        return Ok(Reading::default());
    }
    let lp = run(dir, &feats)?;
    let chars: Vec<char> = CHARSET.chars().collect();
    let own = own(dir);
    let mut decoded = decode(&lp, &chars, language(dir), &own.0, &Tuning::default());
    own.1.apply(&mut decoded);
    // Collapse runs of spaces and trim, keeping each character's frame.
    let mut kept: Vec<(char, usize)> = Vec::new();
    for (c, f) in decoded {
        if c == ' ' && kept.last().is_none_or(|(p, _)| *p == ' ') {
            continue;
        }
        kept.push((c, f));
    }
    while kept.last().is_some_and(|(c, _)| *c == ' ') {
        kept.pop();
    }
    let at = |f: usize| xs[(f * FRAME + FRAME / 2).min(xs.len() - 1)];
    let chars = kept
        .iter()
        .enumerate()
        .map(|(i, &(_, f))| {
            let x = at(f);
            let next = kept.get(i + 1).map(|&(_, g)| at(g)).unwrap_or(x + row_h * 0.25);
            CharBox { i, x: x.min(next), w: (next - x).abs().max(1.0) }
        })
        .collect();
    Ok(Reading { text: kept.iter().map(|(c, _)| *c).collect(), chars })
}

fn resources(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    app.path().resolve("resources", tauri::path::BaseDirectory::Resource).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ink_read(app: tauri::AppHandle, strokes: Vec<Vec<f64>>, baseline: f64, row_h: f64) -> Result<Reading, String> {
    let dir = resources(&app)?;
    tokio::task::spawn_blocking(move || read(&dir, &strokes, baseline, row_h)).await.map_err(|e| e.to_string())?
}

/// `perpetual --read=rows.json` reads rows of strokes (as in `tests/features.json`) with the model
/// the app was installed with, and writes the text beside the file, a row a line.
pub fn read_rows(app: &tauri::AppHandle, file: &Path) -> Result<(), String> {
    let dir = resources(app)?;
    let raw = std::fs::read_to_string(file).map_err(|e| e.to_string())?;
    let rows: Vec<serde_json::Value> = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let mut text = String::new();
    for row in rows {
        let strokes: Vec<Vec<f64>> = serde_json::from_value(row["strokes"].clone()).map_err(|e| e.to_string())?;
        let number = |key: &str| row[key].as_f64().ok_or_else(|| format!("a row has no {key}"));
        text += &read(&dir, &strokes, number("baseline")?, number("row_h")?)?.text;
        text.push('\n');
    }
    std::fs::write(file.with_extension("txt"), text).map_err(|e| e.to_string())
}

/// Teaches the reader the person's own words: the names of the notes, and words written in them.
#[tauri::command]
pub async fn ink_words(app: tauri::AppHandle, names: Vec<String>, words: Vec<String>) -> Result<(), String> {
    let dir = resources(&app)?;
    tokio::task::spawn_blocking(move || {
        let mut all = names_and_terms(&dir);
        all.extend(words);
        let learned = learn(&names, &all, language(&dir));
        *OWN.lock().unwrap_or_else(|e| e.into_inner()) = Some(Arc::new(learned));
    })
    .await
    .map_err(|e| e.to_string())
}

/// Loads the model and the word lists before the first row is written, so the first reading is as
/// quick as the rest.
#[tauri::command]
pub async fn ink_read_warm(app: tauri::AppHandle) -> Result<(), String> {
    let dir = resources(&app)?;
    tokio::task::spawn_blocking(move || {
        language(&dir);
        model(&dir).map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `tests/features.json` is written by `ml/fixtures.py`: strokes in page units and the features
    /// Python computes for them. Both sides must agree.
    #[test]
    fn features_match_python() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/features.json");
        let raw = std::fs::read_to_string(&path).expect("fixtures");
        let cases: Vec<serde_json::Value> = serde_json::from_str(&raw).unwrap();
        for case in cases {
            let strokes: Vec<Vec<f64>> = serde_json::from_value(case["strokes"].clone()).unwrap();
            let want: Vec<[f32; 4]> = serde_json::from_value(case["features"].clone()).unwrap();
            let baseline = case["baseline"].as_f64().unwrap();
            let row_h = case["row_h"].as_f64().unwrap();
            let (got, _) = features(&strokes, baseline, row_h);
            assert_eq!(got.len(), want.len(), "point count");
            for (g, w) in got.iter().zip(want.iter()) {
                for k in 0..4 {
                    assert!((g[k] - w[k]).abs() < 2e-3, "{g:?} vs {w:?}");
                }
            }
        }
    }

    /// With `HTR_DIR` set to a folder with the model and the word lists, reads the fixture lines and
    /// prints the text and the time each took.
    #[test]
    fn reads_fixture_lines() {
        let Ok(dir) = std::env::var("HTR_DIR") else { return };
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/features.json");
        let cases: Vec<serde_json::Value> = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        let t0 = std::time::Instant::now();
        language(Path::new(&dir));
        eprintln!("word lists: {:?}", t0.elapsed());
        for case in cases {
            let strokes: Vec<Vec<f64>> = serde_json::from_value(case["strokes"].clone()).unwrap();
            let t0 = std::time::Instant::now();
            let r = read(Path::new(&dir), &strokes, case["baseline"].as_f64().unwrap(), case["row_h"].as_f64().unwrap()).unwrap();
            assert_eq!(r.text.chars().count(), r.chars.len());
            eprintln!("{:?} -> {:?} ({:?})", case["text"].as_str().unwrap_or(""), r.text, t0.elapsed());
        }
    }

    #[test]
    fn splits_names_into_words() {
        let none = Language::new(&[]);
        let words = own_words(&["Física quântica (aula 3)".into(), "física".into(), "- R".into()], &[], &none);
        let one = own_words(&["física quântica aula".into()], &[], &none);
        assert_eq!(format!("{words:?}"), format!("{one:?}"));
    }

    #[test]
    fn learns_only_words_no_language_has() {
        let language = Language::new(&[List::parse("casa\t10\n", "")]);
        let words = own_words(&[], &["Casa".into(), "Kubernetes".into(), "cas".into()], &language);
        let two = own_words(&["cas kubernetes".into()], &[], &language);
        assert_eq!(format!("{words:?}"), format!("{two:?}"));
    }
}
