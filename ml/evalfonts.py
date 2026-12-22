"""CER of a checkpoint on lines written in the held-out handwriting styles."""
import sys
import torch
from model import HTR
from train import val_set, evaluate

torch.backends.mkldnn.enabled = False
ck = torch.load(sys.argv[1], map_location="cpu")
m = HTR()
m.load_state_dict(ck["model"])
cer, ex = evaluate(m, val_set(9002, 400, held_out=True), torch.device("cpu"))
print(f"held-out styles CER {cer:.3f}")
for t, h in ex[:6]:
    print(f"  {t!r:40} -> {h!r}")
