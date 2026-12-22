"""Stores a model's weights in half precision, each turned back to full when it loads: half the
file, the same reading.

  .venv/bin/python half.py runs/v6/htr.onnx ../src-tauri/resources/htr.onnx
"""

from __future__ import annotations

import sys

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper


def halve(src: str, dst: str) -> None:
    model = onnx.load(src)
    graph = model.graph
    casts = []
    for t in list(graph.initializer):
        a = numpy_helper.to_array(t)
        if a.dtype != np.float32 or a.size < 64:
            continue
        graph.initializer.remove(t)
        graph.initializer.append(numpy_helper.from_array(a.astype(np.float16), t.name + "_half"))
        casts.append(helper.make_node("Cast", [t.name + "_half"], [t.name], to=TensorProto.FLOAT))
    nodes = [*casts, *graph.node]
    del graph.node[:]
    graph.node.extend(nodes)
    onnx.checker.check_model(model)
    onnx.save(model, dst)


if __name__ == "__main__":
    halve(sys.argv[1], sys.argv[2])
