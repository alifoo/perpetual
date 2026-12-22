# The handwriting model

It reads the path of the pen, not a picture of it. Training lines come from three places:

- words people wrote inside the diagrams of [DIDI](https://github.com/google-research/google-research/tree/master/didi_dataset), whole or cut into letters and put together as other words;
- arrows, ticks, Greek letters and other symbols people drew for [Detexify](https://zenodo.org/records/50022);
- handwriting fonts, their outlines thinned to a centerline and distorted the way hands distort them.

Perpetual's users are not a source: nothing written in the app leaves the computer.

```sh
uv venv -p 3.12 && uv pip install torch numpy onnx onnxruntime onnxscript Hershey-Fonts pillow scikit-image fonttools
./fetch.sh                                  # fonts and text, into data/
.venv/bin/python gfonts.py                  # fonts to pen strokes
.venv/bin/python words.py                   # word lists, into ../src-tauri/resources
.venv/bin/python train.py --steps 40000 --out runs/v1
.venv/bin/python didi.py fetch && .venv/bin/python didi.py words
.venv/bin/python hands.py runs/v1/htr.onnx  # finds each letter in people's words
.venv/bin/python hands.py symbols
.venv/bin/python train.py --steps 42000 --init runs/v1/best.pt --lr 1.2e-3 --out runs/v2
.venv/bin/python decode_eval.py runs/v2/htr.onnx data/eval
rustc -O --edition 2021 decode_eval.rs -o data/eval/run
data/eval/run data/eval ../src-tauri/resources/words-pt.txt ../src-tauri/resources/words-en.txt
```

The last command prints how many letters are misread, with and without the word search (`src-tauri/src/decode.rs`), in handwriting styles left out of training and in words and symbols by people left out of it. To ship a model, copy its `htr.onnx` to `src-tauri/resources/`, run `fixtures.py` if `features.py` changed, and run `cargo test --lib` in `src-tauri`.
