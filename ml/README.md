# The handwriting model

It reads the path of the pen, not a picture of it. Training lines are drawn from handwriting fonts (outlines thinned to a centerline) and distorted the way hands distort them, so no one's handwriting is needed to train it.

```sh
uv venv -p 3.12 && uv pip install torch numpy onnx onnxruntime onnxscript Hershey-Fonts pillow scikit-image fonttools
./fetch.sh                                  # fonts and text, into data/
.venv/bin/python gfonts.py                  # fonts to pen strokes
.venv/bin/python words.py                   # word lists, into ../src-tauri/resources
.venv/bin/python train.py --steps 40000 --out runs/v1
.venv/bin/python decode_eval.py runs/v1/htr.onnx data/eval
rustc -O --edition 2021 decode_eval.rs -o data/eval/run
data/eval/run data/eval ../src-tauri/resources/words-pt.txt ../src-tauri/resources/words-en.txt
```

The last command prints how many letters are misread in handwriting styles left out of training, with and without the word search (`src-tauri/src/decode.rs`). To ship a model, copy its `htr.onnx` to `src-tauri/resources/`, run `fixtures.py` if `features.py` changed, and run `cargo test --lib` in `src-tauri`.
