# The handwriting model

It reads the path of the pen, not a picture of it. Training lines come from four places:

- words people wrote inside the diagrams of [DIDI](https://github.com/google-research/google-research/tree/master/didi_dataset), cut into letters and into runs of two to five joined letters, and put together as other words;
- letters, figures and punctuation of the 104 people in [UJI Pen Characters](https://archive.ics.uci.edu/dataset/177) and [Pen-Based Recognition of Handwritten Digits](https://archive.ics.uci.edu/dataset/81);
- arrows, ticks, Greek letters and other symbols people drew for [Detexify](https://zenodo.org/records/50022);
- handwriting fonts, their outlines thinned to a centerline and distorted the way hands distort them.

Perpetual's users are not a source: nothing written in the app leaves the computer.

```sh
uv venv -p 3.12 && uv pip install torch numpy onnx onnxruntime onnxscript Hershey-Fonts pillow scikit-image fonttools
./fetch.sh                                  # fonts and text, into data/
.venv/bin/python gfonts.py                  # fonts to pen strokes
.venv/bin/python words.py                   # word lists, into ../src-tauri/resources
.venv/bin/python didi.py fetch && .venv/bin/python didi.py words
.venv/bin/python -I letters.py              # whole hands and figures
.venv/bin/python hands.py ../src-tauri/resources/htr.onnx   # today's model finds each letter in people's words
.venv/bin/python hands.py symbols
.venv/bin/python hands.py pieces ../src-tauri/resources/htr.onnx   # and where each word can be cut
.venv/bin/python train.py --steps 60000 --out runs/v1
.venv/bin/python train.py --steps 24000 --lr 8e-4 --init runs/v1/last.pt --out runs/v2   # go on from another run
.venv/bin/python decode_eval.py runs/v2/htr.onnx data/eval
rustc -O --edition 2021 decode_eval.rs -o data/eval/run
data/eval/run data/eval ../src-tauri/resources/words-pt.txt ../src-tauri/resources/words-en.txt --skip=broken.txt
```

DIDI has only about a hundred different words, written by thousands of people. Trained on them whole, the model learns the words and not the letters: it read "v" without a mistake in those words and missed half of them in others. So few lines carry a whole word (`train.py`), and most of the text people's letters write is made of pieces and of words picked as if all were as common.

The last command prints how many letters are misread, with and without the word search (`src-tauri/src/decode.rs`), in handwriting styles left out of training and in words and symbols by people left out of it. `terms.txt` holds names and terms for the training text and for the reader's own list (`words.py names`). To ship a model, run `half.py runs/v2/htr.onnx ../src-tauri/resources/htr.onnx` (weights in half precision, the same reading), then `fixtures.py` if `features.py` changed, and run `cargo test --lib` in `src-tauri`.
